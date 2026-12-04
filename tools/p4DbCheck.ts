// Phase 4 DB 마이그레이션·재실행·복원 점검 (원본 DB 는 읽기만 한다)
// 실행: node build.mjs && node --no-warnings dist/tools/p4DbCheck.js [원본DB=var/survive.db]
// 1) 원본을 임시 경로로 복제 → PersistenceManager 로 열어 v2 마이그레이션 → 기존 계정·이름 보존, 무결성 검사
// 2) 같은 파일을 다시 열어 재실행(적용 0건) → 서버 재시작 정리(closeStale) → 악명 기록 쓰기·다시 읽기
// 3) 복원: 마이그레이션 전 복제본(백업)으로 되돌려 sha256 이 원본과 같은지, 되돌린 파일을 다시 마이그레이션할 수 있는지
// 4) 빈 DB: 새 파일 → v2, 재실행 0건
// 5) 원본 파일 sha256 이 점검 전후 같은지
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { PersistenceManager, SCHEMA_VERSION } from '../server/persistence/PersistenceManager';

const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
const rows: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { rows.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); };
const sha = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function peek(f: string) {
  const db = new DatabaseSync(f, { readOnly: true });
  const v = (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  const hasProfiles = !!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='profiles'").get();
  const profiles = hasProfiles ? (db.prepare('SELECT guest_id AS id, name FROM profiles ORDER BY guest_id').all() as { id: string; name: string }[]) : [];
  const ic = (db.prepare('PRAGMA integrity_check').get() as Record<string, string>)['integrity_check'];
  const fk = db.prepare('PRAGMA foreign_key_check').all().length;
  db.close();
  return { v, profiles, ic, fk };
}

const ROOT = path.resolve(__dirname, '..', '..');
const src = path.resolve(process.argv[2] || path.join(ROOT, 'var', 'survive.db'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sk-p4db-'));
try {
  // ------------------------------------------------ 복제본
  if (fs.existsSync(src)) {
    const sha0 = sha(src);
    const clone = path.join(tmp, 'clone.db'), backup = path.join(tmp, 'clone-backup.db');
    fs.copyFileSync(src, clone); fs.copyFileSync(src, backup);
    const before = peek(clone);
    console.log(`원본 ${src} sha256 ${sha0.slice(0, 12)}… user_version ${before.v}, 계정 ${before.profiles.length}개`);
    const m = new PersistenceManager(clone);
    const applied = [...m.applied], v = m.schemaVersion();
    const integ = m.integrity();
    m.close();
    const after = peek(clone);
    const same = JSON.stringify(before.profiles) === JSON.stringify(after.profiles);
    check('복제 DB 마이그레이션 → v2, 계정·이름 그대로', v === SCHEMA_VERSION && same && after.ic === 'ok' && after.fk === 0, `적용 [${applied}], 계정 ${after.profiles.length}개, integrity ${after.ic}, FK 위반 ${after.fk}, 원장 ${JSON.stringify(integ)}`);
    const m2 = new PersistenceManager(clone);
    const ap2 = [...m2.applied];
    const st = m2.closeStale('server_restart', Date.now());
    const acc = after.profiles[0]?.id;
    let red = false;
    if (acc) {
      m2.recordCrime({ incidentId: 'p4dbcheck-1', roomId: 'chk', kind: 'illegal_kill', offender: acc, victim: null, offenderLife: 1, victimLife: null, cause: 'dbcheck', basis: 'dbcheck', damage: 0, place: null, gameTime: 0, at: Date.now() });
      red = m2.isNotorious(acc);
    }
    m2.close();
    const m3 = new PersistenceManager(clone);
    const red2 = acc ? m3.isNotorious(acc) : true;
    m3.close();
    check('재실행(적용 0건)·재시작 정리·악명 기록 → 다시 열어도 유지', ap2.length === 0 && red && red2, `재실행 적용 [${ap2}], 정리 ${JSON.stringify(st)}`);
    // 복원
    fs.copyFileSync(backup, clone);
    const rsha = sha(clone);
    const m4 = new PersistenceManager(clone); const ap4 = [...m4.applied]; m4.close();
    check('복원(마이그레이션 전 백업으로 덮어쓰기) → 원본과 sha256 동일, 다시 마이그레이션 가능', rsha === sha0 && ap4.join(',') === (before.v >= 2 ? '' : before.v === 1 ? '2' : '1,2'), `복원 sha ${rsha.slice(0, 12)}…, 재적용 [${ap4}]`);
    check('원본 DB 파일 변경 없음', sha(src) === sha0, sha0.slice(0, 12));
  } else {
    check('원본 DB 복제 점검 (미실행: 원본 없음)', false, src);
  }
  // ------------------------------------------------ 빈 DB
  const empty = path.join(tmp, 'empty.db');
  const e1 = new PersistenceManager(empty); const ap = [...e1.applied]; e1.hello('첫계정'); e1.close();
  const e2 = new PersistenceManager(empty); const ap2 = [...e2.applied]; const n = e2.profileCount(); e2.close();
  const pe = peek(empty);
  check('빈 DB → v2, 재실행 0건', ap.join(',') === '1,2' && ap2.length === 0 && n === 1 && pe.ic === 'ok', `첫 적용 [${ap}], 재실행 [${ap2}], integrity ${pe.ic}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
const fail = rows.filter(r => !r.ok).length;
console.log(`\nDB 점검: ${rows.length - fail}/${rows.length} 통과`);
process.exit(fail ? 1 : 0);
