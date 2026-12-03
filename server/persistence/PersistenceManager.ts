// PersistenceManager — 영구 저장소 (node:sqlite).
// Phase 1: 게스트 프로필(guestId, guestKey, name). Phase 4에서 악명/범죄 기록 테이블을 추가한다.
// 한계: 게스트 계정은 브라우저 localStorage 의 guestId/guestKey 로만 식별된다.
//       저장소를 지우거나 다른 브라우저를 쓰면 다른 사람으로 취급된다 (영구 악명 설계 시 고려 필요).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Profile } from '../../shared/protocol';

// node:sqlite 는 실험 기능이라 require 시 경고가 출력된다. (실행 시 --no-warnings 권장)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

const NAME_RE = /^[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9_]{2,12}$/;

/** 닉네임 검증. 유효하면 정리된 이름, 아니면 null */
export function validName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const n = raw.trim();
  return NAME_RE.test(n) ? n : null;
}

export class PersistenceManager {
  private db: InstanceType<typeof DatabaseSync>;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (
        guest_id   TEXT PRIMARY KEY,
        guest_key  TEXT NOT NULL,
        name       TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen  INTEGER NOT NULL
      );
    `);
  }

  /** hello 처리: id+key 가 맞으면 기존 프로필, 아니면 새로 발급 */
  hello(name: string, guestId?: string, guestKey?: string): Profile {
    const now = Date.now();
    if (guestId && guestKey) {
      const row = this.db.prepare('SELECT guest_id, guest_key, name FROM profiles WHERE guest_id = ?').get(guestId) as
        | { guest_id: string; guest_key: string; name: string } | undefined;
      if (row && timingSafeEq(row.guest_key, guestKey)) {
        this.db.prepare('UPDATE profiles SET name = ?, last_seen = ? WHERE guest_id = ?').run(name, now, guestId);
        return { guestId: row.guest_id, guestKey: row.guest_key, name };
      }
    }
    const id = crypto.randomUUID();
    const key = crypto.randomBytes(24).toString('base64url');
    this.db.prepare('INSERT INTO profiles (guest_id, guest_key, name, created_at, last_seen) VALUES (?, ?, ?, ?, ?)').run(id, key, name, now, now);
    return { guestId: id, guestKey: key, name };
  }

  setName(guestId: string, name: string) {
    this.db.prepare('UPDATE profiles SET name = ?, last_seen = ? WHERE guest_id = ?').run(name, Date.now(), guestId);
  }

  profileCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM profiles').get() as { c: number }).c;
  }

  close() { this.db.close(); }
}

function timingSafeEq(a: string, b: string) {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
