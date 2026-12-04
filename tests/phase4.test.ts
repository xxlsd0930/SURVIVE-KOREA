// Phase 4 단위 테스트 — 서버 권한 PvP·정당방위·악명·현상금·파티·거래·지도 공개 규칙·시야 (GameSim + RoomSocial + SQLite)
// 가짜 월드(tests/game.test.ts makeFakeWorld) 위에서 실제 GameSim·EquipmentSystem.attack·DamageSystem·RespawnSystem 경로를 그대로 쓴다.
// 실행: node build.mjs && node dist/tests/phase4.test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeSim3 } from './phase3.test';
import { ledger } from './phase35.test';
import { Player } from '../server/match/PlayerManager';
import { RoomSocial, type SocialRoom } from '../server/social/RoomSocial';
import { PersistenceManager, faults, SCHEMA_VERSION, MIGRATIONS } from '../server/persistence/PersistenceManager';
import { P4, P4CFG } from '../server/social/config';
import { giveItem } from '../server/game/InventorySystem';
import { ID_CONTAINER } from '../server/game/core';
import type { GameSim } from '../server/game/GameSim';
import type { MapPlayer } from '../shared/protocol';

type R = { name: string; ok: boolean; detail?: string };
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

/** 방 하나: 실제 GameSim + RoomSocial(Justice·Parties·Trades) + SQLite. 플레이어는 열린 풀밭(80~95, 36~46)에 둔다 */
function room(n = 2, opts: { npcs?: boolean; dbFile?: string; db?: PersistenceManager } = {}) {
  const { sim, adv, setNow, getNow } = makeSim3(opts.npcs ? { npcs: true, ambientNpcs: false } : {});
  const db = opts.db ?? new PersistenceManager(opts.dbFile ?? ':memory:');
  const players = new Map<number, Player>();
  const alerts: string[] = [];
  let comms = false;
  const r: SocialRoom = { id: 'room-t', db, players, sim, world: sim.core.world as any, elapsedSec: () => sim.core.now(), comms: () => comms, alertAll: t => { alerts.push(t); } };
  const social = new RoomSocial(r);
  social.attachSim(sim);
  const accounts: string[] = [];
  for (let i = 1; i <= n; i++) {
    const prof = db.hello(`p${i}`)!;
    accounts.push(prof.guestId);
    const p = new Player(i, prof.guestId, `p${i}`);
    p.connected = true;
    players.set(i, p);
    sim.spawn(i, `p${i}`, 'busan', 'unemployed');
    const c = sim.core.chars.get(i)!;
    c.x = 80 + i * 1.2; c.y = 40.5; c.protectUntil = 0; c.a = 0;
    p.syncFrom(sim);
  }
  const ch = (pid: number) => sim.core.chars.get(pid)!;
  const place = (pid: number, x: number, y: number) => { const c = ch(pid); c.x = x; c.y = y; players.get(pid)!.syncFrom(sim); };
  const aimAt = (a: number, b: number) => Math.atan2(ch(b).y - ch(a).y, ch(b).x - ch(a).x);
  /** 공격 (재사용 대기 해제 후) */
  const hit = (a: number, b: number) => { ch(a).attackReadyAt = 0; return sim.handleAction(a, { k: 'attack', aim: aimAt(a, b) }); };
  const sync = () => { for (const p of players.values()) p.syncFrom(sim); };
  return { sim, adv, setNow, getNow, db, players, social, alerts, accounts, ch, place, hit, sync, setComms: (v: boolean) => { comms = v; }, J: social.justice! };
}
function crimeCount(db: PersistenceManager, acc: string, kind: string) { return db.crimesOf(acc, 1000).filter(c => c.kind === kind).length; }

export function phase4Tests(): R[] {
  const out: R[] = [];
  const test = (name: string, fn: () => string | void) => {
    try { const r = fn(); out.push({ name, ok: !(typeof r === 'string' && r.startsWith('✗')), detail: r || undefined }); } catch (e: any) { out.push({ name, ok: false, detail: String(e?.stack || e).slice(0, 400) }); }
  };
  const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };

  // ------------------------------------------------------------------ DB 마이그레이션
  test('DB 마이그레이션: 빈 DB → v2, 재실행 시 재적용 없음', () => {
    const f = path.join(os.tmpdir(), `sk-p4-mig-${process.pid}-${Date.now()}.db`);
    const a = new PersistenceManager(f);
    const v1 = a.schemaVersion(), ap1 = [...a.applied];
    a.hello('first'); a.close();
    const b = new PersistenceManager(f);
    const v2 = b.schemaVersion(), ap2 = [...b.applied], cnt = b.profileCount();
    b.close(); fs.rmSync(f, { force: true });
    assert(v1 === SCHEMA_VERSION && ap1.join(',') === MIGRATIONS.map(m => m.v).join(',') && v2 === SCHEMA_VERSION && ap2.length === 0 && cnt === 1, `v1=${v1} ap1=${ap1} v2=${v2} ap2=${ap2} cnt=${cnt}`);
    return `v${v1}, 첫 실행 적용 [${ap1}], 재실행 적용 [${ap2}]`;
  });

  test('DB 마이그레이션: Phase 3.5 DB(user_version 0, profiles) → v2, 기존 계정 보존', () => {
    const f = path.join(os.tmpdir(), `sk-p4-old-${process.pid}-${Date.now()}.db`);
    const raw = new DatabaseSync(f);
    raw.exec(`CREATE TABLE profiles (guest_id TEXT PRIMARY KEY, guest_key TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL);
      INSERT INTO profiles VALUES ('00000000-0000-4000-8000-000000000001', 'k', '옛사람', 1, 1);`);
    raw.close();
    const m = new PersistenceManager(f);
    const v = m.schemaVersion(), ap = [...m.applied], n = m.profileCount(), name = m.nameOf('00000000-0000-4000-8000-000000000001');
    const j = m.justice('00000000-0000-4000-8000-000000000001');
    m.close(); fs.rmSync(f, { force: true });
    assert(v === SCHEMA_VERSION && n === 1 && name === '옛사람' && !j.notorious, `v=${v} n=${n} name=${name}`);
    return `적용 [${ap}], 계정 ${n}개 보존`;
  });

  // ------------------------------------------------------------------ 대상 선택·차단
  test('대상 우선순위: 적대 NPC 와 생존자가 겹치면 NPC 를 맞힌다 (회귀 고정)', () => {
    const R = room(2, { npcs: true });
    R.place(1, 85.5, 40.5); R.place(2, 86.4, 40.5);
    const z = R.sim.npcs!.spawn('zombie', 86.3, 40.7, { force: true })!;
    const hp0 = R.ch(2).hp, zhp0 = z.hp;
    const r = R.sim.handleAction(1, { k: 'attack', aim: 0 });
    assert(r.ok && z.hp < zhp0 && R.ch(2).hp === hp0 && R.J.stats.illegalHits === 0, `npc ${zhp0}→${z.hp} p2 ${hp0}→${R.ch(2).hp} ${r.msg}`);
    // NPC 를 치우면 같은 조준으로 생존자를 맞힌다
    R.sim.npcs!.npcs.delete(z.id); R.sim.npcs!.grid.remove(z);
    R.hit(1, 2);
    assert(R.ch(2).hp < hp0, 'NPC 없을 때 생존자 피해 없음');
    return `NPC ${zhp0}→${Math.round(z.hp)}, 생존자 무피해 → NPC 제거 후 생존자 ${hp0}→${Math.round(R.ch(2).hp)}`;
  });

  test('출생 보호: 공격자·피해자 모두 같은 서버 시각으로 차단, 만료 직후 허용', () => {
    const R = room(2);
    const now = R.getNow();
    R.ch(2).protectUntil = now + 5;
    const hp0 = R.ch(2).hp;
    const r1 = R.hit(1, 2);
    R.ch(2).protectUntil = 0; R.ch(1).protectUntil = now + 5;
    const r2 = R.hit(1, 2);
    const hp1 = R.ch(2).hp;
    R.setNow(now + 4.95); const r3 = R.hit(1, 2); const hp2 = R.ch(2).hp;
    R.setNow(now + 5.05); const r4 = R.hit(1, 2); const hp3 = R.ch(2).hp;
    assert(hp1 === hp0 && hp2 === hp0 && hp3 < hp0, `hp ${hp0} ${hp1} ${hp2} ${hp3}`);
    assert(/차단/.test(r1.msg ?? '') && /차단/.test(r2.msg ?? '') && /차단/.test(r3.msg ?? '') && !r4.msg, `${r1.msg} / ${r2.msg} / ${r3.msg} / ${r4.msg}`);
    assert(crimeCount(R.db, R.accounts[0], 'illegal_hit') === 1 && R.J.rightsView(2).mine.length === 1, '차단 중 범죄·권리 발생');
    return `피해자 보호 "${r1.msg}", 공격자 보호 "${r2.msg}", 만료 0.05초 전 차단, 0.05초 후 피해 ${Math.round(hp0 - hp3)}`;
  });

  test('벽 너머 생존자는 맞지 않음 (빗맞음 — 피해·범죄 없음)', () => {
    const R = room(2);
    R.place(1, 30.5, 18.5); R.place(2, 30.5, 21.5); // 벽 y=20 사이
    const hp0 = R.ch(2).hp;
    R.ch(1).attackReadyAt = 0;
    const r = R.sim.handleAction(1, { k: 'attack', aim: Math.PI / 2 });
    assert(R.ch(2).hp === hp0 && R.J.stats.illegalHits === 0 && crimeCount(R.db, R.accounts[0], 'illegal_hit') === 0, `hp ${R.ch(2).hp}`);
    return `결과 "${r.msg}"`;
  });

  test('차량 탑승자는 도보 무기 PvP 대상이 아님', () => {
    const R = room(2);
    R.place(2, 40.5, 62.5); R.place(1, 40.5, 60.2);
    const v = [...R.sim.core.vehicles.values()].find(x => Math.hypot(x.st.x - 40.5, x.st.y - 61.5) < 1)!;
    const e = R.sim.handleAction(2, { k: 'enterVehicle', vehicle: v.id });
    const hp0 = R.ch(2).hp;
    R.ch(1).attackReadyAt = 0;
    R.sim.handleAction(1, { k: 'attack', aim: Math.PI / 2 });
    assert(e.ok && R.ch(2).hp === hp0 && R.J.stats.illegalHits === 0, `enter=${e.ok}(${e.msg}) hp ${R.ch(2).hp}`);
    return '탑승자 피해 없음';
  });

  // ------------------------------------------------------------------ 정당방위
  test('정당방위: 첫 불법 유효타 → 피해자에게 그 가해자 한정 45초, 반격은 합법(범죄·역권리 없음)', () => {
    const R = room(3);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5); R.place(3, 87.4, 40.5);
    R.hit(1, 2);
    const v = R.J.rightsView(2);
    assert(v.mine.length === 1 && v.mine[0].id === 1 && Math.abs(v.mine[0].left - P4CFG.pvp.selfDefenseSec) < 0.01, JSON.stringify(v));
    const c0 = crimeCount(R.db, R.accounts[1], 'illegal_hit');
    R.hit(2, 1); // 합법 반격
    const v1 = R.J.rightsView(1);
    assert(crimeCount(R.db, R.accounts[1], 'illegal_hit') === c0 && v1.mine.length === 0, `반격 범죄 ${crimeCount(R.db, R.accounts[1], 'illegal_hit')} 역권리 ${JSON.stringify(v1)}`);
    // 권리는 그 가해자에게만: 피해자(2)가 제3자(3)를 치면 불법
    R.hit(2, 3);
    assert(crimeCount(R.db, R.accounts[1], 'illegal_hit') === 1, '제3자 공격이 합법 처리됨');
    return `권리 ${v.mine[0].left}초, 반격 합법(범죄 0·역권리 0), 제3자 공격은 불법`;
  });

  test('정당방위 연장: 가해자의 추가 불법 유효타만 연장, 방어자 합법 반격은 연장·부여 없음', () => {
    const R = room(2);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
    const t0 = R.getNow();
    R.hit(1, 2);
    R.setNow(t0 + 20); R.hit(2, 1); // 합법 반격
    const after = R.J.rightsView(2).mine[0].left;
    R.setNow(t0 + 30); R.hit(1, 2); // 추가 불법 → 연장
    const ext = R.J.rightsView(2).mine[0].left;
    assert(Math.abs(after - 25) < 0.06 && Math.abs(ext - 45) < 0.06 && R.J.rightsView(1).mine.length === 0, `after=${after} ext=${ext}`);
    return `반격 후 남은 ${after}초(연장 없음) → 추가 불법 공격으로 ${ext}초`;
  });

  test('정당방위 만료 직전 합법·직후 불법 (서버 시각 기준)', () => {
    const R = room(2);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
    const t0 = R.getNow();
    R.hit(1, 2);
    R.setNow(t0 + P4CFG.pvp.selfDefenseSec - 0.05); R.hit(2, 1);
    const c1 = crimeCount(R.db, R.accounts[1], 'illegal_hit');
    R.setNow(t0 + P4CFG.pvp.selfDefenseSec + 0.05); R.hit(2, 1);
    const c2 = crimeCount(R.db, R.accounts[1], 'illegal_hit');
    assert(c1 === 0 && c2 === 1, `c1=${c1} c2=${c2}`);
    return '만료 0.05초 전 반격 합법, 0.05초 후 불법';
  });

  test('정당방위: 같은 생명 재접속은 만료 시각 유지, 사망·재출생이면 소멸', () => {
    const R = room(2);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
    R.hit(1, 2);
    const u0 = R.J.rights.get('2>1')!.until;
    R.sim.setConnected(2, false); R.adv(3); R.sim.setConnected(2, true);
    const u1 = R.J.rights.get('2>1')?.until;
    assert(u0 === u1 && R.J.hasRight(R.ch(2), R.ch(1)), `u0=${u0} u1=${u1}`);
    // 가해자 사망·재출생 → 새 생명에는 권리 없음
    R.sim.damage(1, 1e6, 'environment'); R.adv(BAL_RESPAWN() + 0.5);
    R.sim.spawn(1, 'p1', 'busan', 'unemployed'); R.ch(1).protectUntil = 0; R.place(1, 85.5, 40.5);
    assert(!R.J.hasRight(R.ch(2), R.ch(1)), '재출생한 가해자에게 권리가 남음');
    R.hit(2, 1);
    assert(crimeCount(R.db, R.accounts[1], 'illegal_hit') === 1, '새 생명 공격이 합법 처리됨');
    return `재접속 전후 until ${u0}=${u1}, 재출생 후 권리 소멸(공격은 불법)`;
  });

  // ------------------------------------------------------------------ 파티 규칙
  test('파티: 아군 피해 차단, 전투 중 가입 불가, 탈퇴 직후 유예 차단, 권리는 초기화되지 않음', () => {
    const R = room(3);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5); R.place(3, 84.5, 40.5);
    const t0 = R.getNow();
    assert(R.social.parties.invite(1, 2).ok && R.social.parties.accept(2, 1).ok, '파티 결성 실패');
    const hp0 = R.ch(2).hp;
    const r = R.hit(1, 2);
    assert(R.ch(2).hp === hp0 && /같은 파티/.test(r.msg ?? ''), `파티원 피해 ${hp0}→${R.ch(2).hp} ${r.msg}`);
    // 3 이 1 을 공격 → 1 은 전투 중 → 1 이 3 을 초대해도 수락 불가
    R.hit(3, 1);
    R.social.parties.invite(1, 3);
    const acc = R.social.parties.accept(3, 1);
    assert(!acc.ok && /전투 중/.test(acc.msg ?? ''), `전투 중 가입 ${acc.ok} ${acc.msg}`);
    // 권리는 파티 변경과 무관하게 유지
    assert(R.J.hasRight(R.ch(1), R.ch(3)), '권리 없음');
    // 2 가 탈퇴 → 30초 동안 1·2 서로 공격 차단
    R.setNow(t0 + 1);
    R.social.parties.leave(2);
    const r2 = R.hit(2, 1);
    R.setNow(t0 + 1 + P4CFG.pvp.partyLeaveGraceSec + 0.1);
    const hpb = R.ch(1).hp; R.hit(2, 1);
    assert(/떠난 직후/.test(r2.msg ?? '') && R.ch(1).hp < hpb && R.J.hasRight(R.ch(1), R.ch(3)) === true, `유예 ${r2.msg}`);
    return `파티원 "${r.msg}", 전투 중 "${acc.msg}", 탈퇴 직후 "${r2.msg}", 유예 후 피해`;
  });

  test('파티: 최대 4인, 중복 가입 금지, 초대 만료', () => {
    const R = room(6);
    for (let i = 2; i <= 4; i++) { R.social.parties.invite(1, i); R.social.parties.accept(i, 1); }
    const size = R.social.parties.partyOf(1)!.members.length;
    const inv5 = R.social.parties.invite(1, 5);
    assert(!inv5.ok && size === 4, `size=${size} inv5=${inv5.msg}`);
    // 다른 파티 소속은 초대 불가
    const inv2 = R.social.parties.invite(6, 2);
    assert(!inv2.ok && /이미 다른 파티/.test(inv2.msg ?? ''), `inv2 ${inv2.msg}`);
    // 초대 만료
    R.social.parties.invite(6, 5);
    R.setNow(R.getNow() + P4CFG.party.inviteSec + 0.1);
    const late = R.social.parties.accept(5, 6);
    assert(!late.ok && /만료/.test(late.msg ?? ''), `late ${late.msg}`);
    return `4명 꽉 참 "${inv5.msg}", 중복 "${inv2.msg}", 만료 "${late.msg}"`;
  });

  // ------------------------------------------------------------------ 처치 귀속·악명
  test('불법 살해: 영구 악명·수배·계약 발행, 사망·유품·처치 각 1회', () => {
    const R = room(2);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
    R.ch(2).hp = 2;
    const drops0 = R.sim.core.drops.size;
    R.hit(1, 2); R.hit(1, 2); // 두 번째는 이미 사망
    const w = R.J.wanted.get(R.accounts[0]);
    const kills = R.J.log.filter(l => l.kind === 'illegal_kill').length;
    assert(!R.ch(2).alive && R.sim.core.drops.size === drops0 + 1 && kills === 1, `alive=${R.ch(2).alive} drops ${drops0}→${R.sim.core.drops.size} kills=${kills}`);
    assert(R.db.isNotorious(R.accounts[0]) && !!w && w.contractId > 0 && crimeCount(R.db, R.accounts[0], 'illegal_kill') === 1, '악명·수배 없음');
    assert(R.alerts.some(a => /\[수배\]/.test(a) && /부산/.test(a)), `알림 ${R.alerts}`);
    return `악명 O, 수배 계약 #${w!.contractId}, 알림 "${R.alerts[0]}"`;
  });

  test('같은 틱 여러 피해·중복 요청: 사망·유품·처치 1회', () => {
    const R = room(3);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5); R.place(3, 87.5, 40.5);
    R.ch(2).hp = 3;
    const drops0 = R.sim.core.drops.size;
    const l0 = ledger(R.sim);
    R.hit(1, 2); R.hit(3, 2); R.sim.damage(2, 50, 'npc'); R.hit(1, 2);
    const deaths = R.sim.core.events.filter(e => e.msg.t === 'death').length;
    const kills = R.J.log.filter(l => l.kind === 'illegal_kill' || l.kind === 'legal_kill').length;
    const l1 = ledger(R.sim);
    assert(deaths === 1 && kills === 1 && R.sim.core.drops.size === drops0 + 1 && !l1.dup.length && JSON.stringify(l0.tot) === JSON.stringify(l1.tot), `deaths=${deaths} kills=${kills} drops=${R.sim.core.drops.size - drops0}`);
    return '사망 1·처치 1·유품 1, 원장 동일';
  });

  test('환경·재난·NPC·자해 사망은 플레이어 처치가 아님', () => {
    const R = room(2);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
    R.hit(1, 2); // 불법 유효타 기록만
    R.sim.damage(2, 1e6, 'disaster');
    const kills = R.J.log.filter(l => l.kind.endsWith('kill')).length;
    assert(kills === 0 && !R.db.isNotorious(R.accounts[0]) && crimeCount(R.db, R.accounts[0], 'illegal_kill') === 0, `kills=${kills}`);
    // 'player' 원인이라도 가해 기록(hit)이 없으면 처치 아님 (debug 경로)
    R.sim.damage(1, 1e6, 'player');
    assert(R.J.log.filter(l => l.kind.endsWith('kill')).length === 0, 'hit 없는 player 원인 처치 성립');
    return '재난 사망·귀속 없는 사망 → 처치·악명 없음';
  });

  test('지연 출혈 처치 귀속: PvP 출혈 사망은 가해자 귀속, 붕대로 멈추면 귀속 해제, 가해자 재출생이면 무효', () => {
    const save = P4CFG.pvp.pvpBleedChance;
    P4CFG.pvp.pvpBleedChance = 1;
    try {
      // (1) 출혈 사망 → 귀속
      let R = room(2);
      R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
      R.hit(1, 2);
      assert(R.ch(2).bleedBy?.pid === 1, '출혈 귀속 없음');
      R.ch(2).hp = 0.5; R.adv(2);
      const k = R.J.log.find(l => l.kind === 'illegal_kill');
      assert(!R.ch(2).alive && !!k && /bleeding\/bleed/.test(k.cause), `kill ${JSON.stringify(k)}`);
      // (2) 붕대로 멈춘 뒤 다른 원인(NPC) 출혈로 사망 → 귀속 없음
      R = room(2);
      R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
      R.hit(1, 2);
      giveItem(R.sim.core, R.ch(2), 'bandage', 1);
      const b = R.ch(2).inv.find(s => s?.id === 'bandage')!;
      R.sim.handleAction(2, { k: 'use', uid: b.uid });
      const cleared = R.ch(2).bleedBy === null;
      R.sim.addBleed(2, 2); R.ch(2).hp = 0.3; R.adv(2);
      const k2 = R.J.log.filter(l => l.kind.endsWith('kill')).length;
      // (3) 가해자 재출생 후 출혈 사망 → 이전 생명 기록이므로 무효
      R = room(2);
      R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
      R.hit(1, 2);
      R.sim.damage(1, 1e6, 'environment'); R.adv(BAL_RESPAWN() + 0.2);
      R.sim.spawn(1, 'p1', 'busan', 'unemployed');
      R.ch(2).hp = 0.3; R.ch(2).bleed = 2; R.adv(2);
      const k3 = R.J.log.filter(l => l.kind.endsWith('kill')).length;
      assert(cleared && k2 === 0 && k3 === 0 && !R.ch(2).alive, `cleared=${cleared} k2=${k2} k3=${k3}`);
      return `출혈 사망 귀속 "${k!.cause}", 붕대 후 귀속 해제, 재출생 가해자 무효`;
    } finally { P4CFG.pvp.pvpBleedChance = save; }
  });

  test('빨간 닉네임 영속: 재출생·이름 변경·다음 판·서버 재시작 후에도 유지, 수배는 재시작 시 종료', () => {
    const f = path.join(os.tmpdir(), `sk-p4-red-${process.pid}-${Date.now()}.db`);
    const R = room(2, { dbFile: f });
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
    R.ch(2).hp = 1; R.hit(1, 2);
    const acc = R.accounts[0];
    R.db.setName(acc, '새이름');
    R.db.close();
    // 서버 재시작 → 새 방(다음 판)
    const db2 = new PersistenceManager(f);
    const st = db2.closeStale('server_restart', Date.now());
    const R2 = room(1, { db: db2 });
    const p = R2.players.get(1)!; p.guestId = acc; p.name = '새이름';
    R2.social.loadNotoriety(acc);
    const red = R2.social.isRed(acc), wanted = R2.social.isWanted(acc);
    const crimesN = db2.crimesOf(acc).length;
    db2.close(); fs.rmSync(f, { force: true });
    assert(red && !wanted && st.wanted === 1 && st.contracts === 1 && crimesN === 2, `red=${red} wanted=${wanted} st=${JSON.stringify(st)} crimes=${crimesN}`);
    return `재시작 후 악명 유지, 범죄 ${crimesN}건 유지, 이전 수배 ${st.wanted}·계약 ${st.contracts} 종료`;
  });

  // ------------------------------------------------------------------ 현상금
  const bountySetup = () => {
    const R = room(4);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5); R.place(3, 87.5, 40.5); R.place(4, 89.5, 40.5);
    R.ch(2).hp = 1; R.hit(1, 2); // 1 = 수배자
    const w = R.J.wanted.get(R.accounts[0])!;
    return { R, w };
  };

  test('현상금: 수락한 헌터만 합법 공격, 처치 시 1회 지급 (트랜잭션), 중복 청구 거부', () => {
    const { R, w } = bountySetup();
    const a = R.J.acceptContract(3, w.contractId);
    assert(a.ok, `accept ${a.msg}`);
    const self = R.J.acceptContract(1, w.contractId);
    const dup = R.J.acceptContract(3, w.contractId);
    assert(!self.ok && !dup.ok, `self=${self.msg} dup=${dup.msg}`);
    // 수락하지 않은 4 의 공격은 불법
    R.place(4, 84.6, 40.5); R.hit(4, 1); R.place(3, 85.5, 41.4);
    assert(crimeCount(R.db, R.accounts[3], 'illegal_hit') === 1, '미수락 공격 합법 처리됨');
    R.ch(1).hp = 1; R.hit(3, 1);
    const j = R.db.justice(R.accounts[2]);
    const c = R.db.contract(w.contractId)!;
    const again = R.db.claimBounty({ contractId: w.contractId, hunter: R.accounts[2], target: R.accounts[0], incidentId: 'x-dup', now: Date.now(), pairWindowMs: 864e5, pairMax: 99 });
    const integ = R.db.integrity();
    assert(!R.ch(1).alive && j.points === P4CFG.bounty.reward && c.status === 'paid' && !again.ok && R.db.payoutCount() === 1 && crimeCount(R.db, R.accounts[2], 'illegal_hit') === 0, `points=${j.points} status=${c.status} again=${again.msg}`);
    assert(integ.paidWithoutPayout === 0 && integ.payoutWithoutPaid === 0 && integ.pointsSum === integ.payoutSum, JSON.stringify(integ));
    return `자기 "${self.msg}", 중복 수락 "${dup.msg}", 지급 ${j.points}, 재청구 "${again.msg}", 정합성 OK`;
  });

  test('현상금 수락 거부: 현재 파티원·같은 판 이전 파티원·만료·반복 계정 쌍', () => {
    const { R, w } = bountySetup();
    R.setNow(R.getNow() + P4CFG.pvp.combatLockSec + 1); // 전투 잠금 해제
    R.social.parties.invite(1, 3); const j = R.social.parties.accept(3, 1);
    const inParty = R.J.acceptContract(3, w.contractId);
    R.social.parties.leave(3);
    const exParty = R.J.acceptContract(3, w.contractId);
    // 반복 계정 쌍: 4 가 이미 24시간 안에 같은 대상으로 지급받았다고 기록
    // (이전 판에서 같은 대상의 계약을 실제 경로로 청구해 둔다)
    const old = R.db.openWanted('room-old', R.accounts[0], 'inc-old', Date.now(), 60000, 10, 60000);
    R.db.acceptContract(old.contractId, R.accounts[3], Date.now());
    const pre = R.db.claimBounty({ contractId: old.contractId, hunter: R.accounts[3], target: R.accounts[0], incidentId: 'inc-old-kill', now: Date.now(), pairWindowMs: 864e5, pairMax: 1 });
    assert(pre.ok, `사전 지급 ${pre.msg}`);
    const pair = R.J.acceptContract(4, w.contractId);
    R.setNow(R.getNow() + P4CFG.wanted.durationSec + 1); R.J.tick();
    const expired = R.J.acceptContract(2, w.contractId);
    const c = R.db.contract(w.contractId)!;
    assert(j.ok && !inParty.ok && !exParty.ok && !pair.ok && !expired.ok && c.status === 'expired', `${inParty.msg} / ${exParty.msg} / ${pair.msg} / ${expired.msg} / ${c.status}`);
    return `파티원 "${inParty.msg}", 이전 파티원 "${exParty.msg}", 쌍 "${pair.msg}", 만료 "${expired.msg}"(계약 ${c.status})`;
  });

  test('현상금 지급 중 장애 → 전부 롤백 (누락·중복 없음), 계약은 열린 채 남음', () => {
    const { R, w } = bountySetup();
    R.J.acceptContract(3, w.contractId);
    faults.payoutAfterInsert = true;
    let threw = false;
    try { R.ch(1).hp = 1; R.hit(3, 1); } catch { threw = true; } finally { faults.payoutAfterInsert = false; }
    const c = R.db.contract(w.contractId)!;
    const pts = R.db.justice(R.accounts[2]).points;
    const integ = R.db.integrity();
    assert(R.db.payoutCount() === 0 && pts === 0 && integ.pointsSum === integ.payoutSum, `payouts=${R.db.payoutCount()} pts=${pts} c=${c.status}`);
    return `예외 전파=${threw}, 지급 0, 포인트 0, 계약 ${c.status}`;
  });

  // ------------------------------------------------------------------ 우호 NPC 충돌
  test('우호 NPC 차량 충돌: 실제 운전자에게 별도 범죄, 같은 접촉은 1건', () => {
    const R = room(1, { npcs: true });
    const J = R.J;
    const c = R.ch(1);
    J.onNpcCollision(c, 5_000_001, 1_000_001);
    R.setNow(R.getNow() + 1); J.onNpcCollision(c, 5_000_001, 1_000_001);
    R.setNow(R.getNow() + 1); J.onNpcCollision(c, 5_000_001, 1_000_001);
    const n1 = crimeCount(R.db, R.accounts[0], 'npc_collision');
    R.setNow(R.getNow() + P4CFG.npcCollision.contactGapSec + 1); J.onNpcCollision(c, 5_000_001, 1_000_001);
    const n2 = crimeCount(R.db, R.accounts[0], 'npc_collision');
    assert(n1 === 1 && n2 === 2 && !R.db.isNotorious(R.accounts[0]), `n1=${n1} n2=${n2}`);
    return `연속 접촉 3회 → 1건, 떨어졌다 다시 → 2건, 악명 없음`;
  });

  test('우호 NPC 실제 주행 충돌: 운전자 귀속, 면역 유지', () => {
    const R = room(1, { npcs: true });
    const v = [...R.sim.core.vehicles.values()].find(x => x.def.id === 'sedan')!;
    R.place(1, v.st.x, v.st.y - 1.2);
    const e = R.sim.handleAction(1, { k: 'enterVehicle', vehicle: v.id });
    const n = R.sim.npcs!.spawn('merchant', v.st.x + 6, v.st.y, { force: true })!;
    const hp0 = n.hp;
    for (let i = 0; i < 60; i++) { R.sim.applyInput(1, { seq: i, mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 0 }, 0.05); R.adv(0.05); if (crimeCount(R.db, R.accounts[0], 'npc_collision')) break; }
    const k = crimeCount(R.db, R.accounts[0], 'npc_collision');
    assert(e.ok && k === 1 && n.hp === hp0, `enter=${e.ok} crimes=${k} hp ${hp0}→${n.hp}`);
    return `충돌 범죄 ${k}건, 우호 NPC 체력 ${hp0} 유지`;
  });

  // ------------------------------------------------------------------ 거래
  const tradeSetup = () => {
    const R = room(2);
    R.place(1, 85.5, 40.5); R.place(2, 86.8, 40.5);
    const T = R.social.trades;
    assert(T.request(1, 2).ok && T.respond(2, 1, true).ok, '거래 시작 실패');
    return { R, T };
  };

  test('거래 성공: 같은 버전 양쪽 승인 → 한 번에 교환, 원장·uid 보존', () => {
    const { R, T } = tradeSetup();
    giveItem(R.sim.core, R.ch(1), 'bandage', 3); giveItem(R.sim.core, R.ch(2), 'water', 2);
    const b = R.ch(1).inv.find(s => s?.id === 'bandage')!, w = R.ch(2).inv.filter(s => s?.id === 'water');
    const l0 = ledger(R.sim);
    T.offer(1, [{ uid: b.uid, q: 2 }]);
    T.offer(2, w.map(s => ({ uid: s!.uid, q: s!.q })));
    const ver = T.view(1)!.ver;
    const c1 = T.confirm(1, ver);
    const c2 = T.confirm(2, ver);
    const l1 = ledger(R.sim);
    const diff = Object.keys({ ...l0.tot, ...l1.tot }).filter(k => (l0.tot[k] ?? 0) !== (l1.tot[k] ?? 0));
    const count = (pid: number, id: string) => R.ch(pid).inv.reduce((a, s) => a + (s?.id === id ? s.q : 0), 0);
    assert(c1.ok && c2.ok && !T.sessionOf(1) && !diff.length && !l1.dup.length, `c1=${c1.msg} c2=${c2.msg} diff=${diff} dup=${l1.dup}`);
    assert(count(2, 'bandage') >= 2 && count(1, 'water') >= 3 && count(1, 'bandage') === 1 + (l0.tot.bandage - 3 - count(2, 'bandage') + 2), '수량');
    return `교환 완료, 총수량 동일(${Object.keys(l1.tot).length}종), uid 중복 0`;
  });

  test('거래: 제안 변경 시 양쪽 승인 초기화, 이전 버전 승인 거부, 중복 승인 무해', () => {
    const { R, T } = tradeSetup();
    giveItem(R.sim.core, R.ch(1), 'bandage', 2);
    const b = R.ch(1).inv.find(s => s?.id === 'bandage')!;
    T.offer(1, [{ uid: b.uid, q: 1 }]);
    const v1 = T.view(1)!.ver;
    T.confirm(2, v1);
    const d1 = T.confirm(2, v1);
    T.offer(1, [{ uid: b.uid, q: 2 }]); // 바뀜 → 초기화
    const v = T.view(2)!;
    const stale = T.confirm(1, v1);
    assert(/이미 승인/.test(d1.msg ?? '') && !v.myOk && !v.theirOk && v.ver === v1 + 1 && !stale.ok && T.sessionOf(1), `d1=${d1.msg} v=${JSON.stringify(v)} stale=${stale.msg}`);
    return `중복 승인 "${d1.msg}", 변경 후 승인 초기화(ver ${v1}→${v.ver}), 이전 버전 "${stale.msg}"`;
  });

  test('거래: 한쪽 용량 부족 → 교환 전 상태 유지 (원장·인벤토리 동일)', () => {
    const { R, T } = tradeSetup();
    const c2 = R.ch(2);
    for (let i = 0; i < c2.inv.length; i++) if (!c2.inv[i]) c2.inv[i] = { uid: R.sim.core.uid(), id: 'pipe', q: 1, d: 50 }; // 2 의 칸을 가득
    giveItem(R.sim.core, R.ch(1), 'bandage', 1);
    const b = R.ch(1).inv.find(s => s?.id === 'bandage')!;
    T.offer(1, [{ uid: b.uid, q: 1 }]);
    const inv1 = JSON.stringify(R.ch(1).inv), inv2 = JSON.stringify(c2.inv), l0 = ledger(R.sim);
    const ver = T.view(1)!.ver;
    T.confirm(1, ver); const r = T.confirm(2, ver);
    const l1 = ledger(R.sim);
    assert(!r.ok && JSON.stringify(R.ch(1).inv) === inv1 && JSON.stringify(c2.inv) === inv2 && JSON.stringify(l0.tot) === JSON.stringify(l1.tot) && !l1.dup.length && !!T.sessionOf(1), `r=${r.msg}`);
    return `"${r.msg}" — 양쪽 인벤토리 그대로, 거래 창 유지(승인 초기화)`;
  });

  test('거래 잠금: 올린 물자는 버리기·사용·분할·이동·장착·트렁크·제작 불가, 공격 불가', () => {
    const { R, T } = tradeSetup();
    giveItem(R.sim.core, R.ch(1), 'bandage', 3); giveItem(R.sim.core, R.ch(1), 'knife', 1);
    const b = R.ch(1).inv.find(s => s?.id === 'bandage')!, k = R.ch(1).inv.find(s => s?.id === 'knife')!;
    T.offer(1, [{ uid: b.uid, q: 3 }, { uid: k.uid, q: 1 }]);
    const tries = [
      R.sim.handleAction(1, { k: 'drop', uid: b.uid }),
      R.sim.handleAction(1, { k: 'use', uid: b.uid }),
      R.sim.handleAction(1, { k: 'split', uid: b.uid, q: 1 }),
      R.sim.handleAction(1, { k: 'move', uid: b.uid, slot: 0 }),
      R.sim.handleAction(1, { k: 'equip', uid: k.uid }),
      R.sim.handleAction(1, { k: 'put', box: { t: 'v', id: 1_000_001 }, uid: b.uid }),
      R.sim.handleAction(1, { k: 'craft', recipe: 'bandage' }),
      R.sim.handleAction(1, { k: 'attack', aim: 0 }),
    ];
    const bad = tries.filter(t => t.ok);
    assert(!bad.length && R.ch(1).inv.some(s => s?.uid === b.uid && s.q === 3), `통과한 요청 ${bad.length}: ${tries.map(t => t.msg).join(' | ')}`);
    return tries.map(t => t.msg).slice(0, 3).join(' / ');
  });

  test('거래 취소: 사망·끊김·거리 이탈·만료·명시 취소 / 취소 후 승인 실패 / 동시 거래 거부 / 벽 너머 시작 불가', () => {
    let { R, T } = tradeSetup();
    R.sim.damage(2, 1e6, 'environment');
    const dead = !T.sessionOf(1);
    ({ R, T } = tradeSetup());
    R.social.onDisconnect(R.players.get(2)!); R.sim.setConnected(2, false);
    const dc = !T.sessionOf(1);
    ({ R, T } = tradeSetup());
    R.place(2, 92, 40.5); T.tick();
    const far = !T.sessionOf(1);
    ({ R, T } = tradeSetup());
    R.setNow(R.getNow() + P4CFG.trade.sessionSec + 1); T.tick();
    const exp = !T.sessionOf(1);
    ({ R, T } = tradeSetup());
    const ver = T.view(1)!.ver;
    T.confirm(1, ver); T.cancel(2, 'x');
    const after = T.confirm(1, ver);
    // 동시 거래: 3 번째 플레이어
    const R3 = room(3); R3.place(1, 85.5, 40.5); R3.place(2, 86.8, 40.5); R3.place(3, 85.5, 41.8);
    R3.social.trades.request(1, 2); R3.social.trades.respond(2, 1, true);
    const conc = R3.social.trades.request(3, 1);
    // 벽 너머
    const R4 = room(2); R4.place(1, 30.5, 19.2); R4.place(2, 30.5, 21.2);
    const wall = R4.social.trades.request(1, 2);
    assert(dead && dc && far && exp && !after.ok && !conc.ok && !wall.ok, `dead=${dead} dc=${dc} far=${far} exp=${exp} after=${after.ok} conc=${conc.msg} wall=${wall.msg}`);
    return `사망·끊김·거리·만료 취소, 취소 후 승인 "${after.msg}", 동시 "${conc.msg}", 벽 "${wall.msg}"`;
  });

  // ------------------------------------------------------------------ 지도·시야
  const mapOf = (R: ReturnType<typeof room>, pid: number) => {
    R.sync();
    const legacy: MapPlayer[] = [...R.players.values()].filter(p => p.spawned).map(p => ({ id: p.id, n: p.name, x: Math.round(p.x), y: Math.round(p.y) }));
    return R.social.mapFor(R.players.get(pid)!, legacy, { busan: 3 });
  };

  test('지도 공개: 본인·파티원 정확 좌표, 일반 생존자 닉네임·도시만, 수배자 최근 확인 구역만', () => {
    const R = room(4);
    R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5); R.place(3, 120.5, 45.5); R.place(4, 70.5, 45.5);
    R.social.parties.invite(1, 2); R.social.parties.accept(2, 1);
    R.ch(4).hp = 1; R.place(3, 71.5, 45.5); R.hit(3, 4); // 3 = 수배자
    R.place(3, 120.5, 45.5);
    const m = mapOf(R, 1);
    const by = (id: number) => m.players.find(p => p.id === id)!;
    const raw = JSON.stringify(m);
    assert(by(1).me && by(1).x !== undefined && by(2).pt && by(2).x !== undefined, '본인·파티 좌표 없음');
    assert(by(3).x === undefined && !!by(3).wz && by(3).city === '부산', `수배자 ${JSON.stringify(by(3))}`);
    assert(!m.players.find(p => p.id === 4), '사망자 목록 표시');
    assert(!raw.includes('"x":120') && !raw.includes('"x":121'), `정확 좌표 유출 ${raw}`);
    return `파티 좌표 O, 수배 구역 ${JSON.stringify(by(3).wz)}, 일반 좌표 없음`;
  });

  test('통신망 마비: 지도에 본인만 (파티·도시 목록·인원 집계·수배 제거), 복구하면 권한대로 재계산', () => {
    const R = room(3);
    R.social.parties.invite(1, 2); R.social.parties.accept(2, 1);
    R.setComms(true);
    const m = mapOf(R, 1);
    R.setComms(false);
    const m2 = mapOf(R, 1);
    assert(m.players.length === 1 && m.players[0].me && !Object.keys(m.regionCounts).length && m.comms, JSON.stringify(m));
    assert(m2.players.length === 3 && m2.players.some(p => p.pt && p.x !== undefined), JSON.stringify(m2));
    return `마비 ${m.players.length}명·집계 0, 복구 ${m2.players.length}명`;
  });

  test('사망한 파티원은 좌표 없이 사망 표시, 끊긴 파티원도 좌표 없음', () => {
    const R = room(3);
    R.social.parties.invite(1, 2); R.social.parties.accept(2, 1);
    R.social.parties.invite(1, 3); R.social.parties.accept(3, 1);
    R.sim.damage(2, 1e6, 'environment');
    R.sim.setConnected(3, false); R.players.get(3)!.connected = false;
    const m = mapOf(R, 1);
    const p2 = m.players.find(p => p.id === 2)!, p3 = m.players.find(p => p.id === 3)!;
    assert(p2.dead && p2.x === undefined && p3.x === undefined, JSON.stringify(m.players));
    return `사망 ${JSON.stringify(p2)}, 끊김 ${JSON.stringify(p3)}`;
  });

  test('근거리 시야: 벽 너머 생존자·피격 효과 숨김, 파티원은 표시', () => {
    const R = room(3);
    R.place(1, 30.5, 18.5); R.place(2, 30.5, 22.5); R.place(3, 33.5, 18.5);
    R.sync();
    const P = (id: number) => R.players.get(id)!;
    const hidden = !R.social.canSee(P(1), P(2)), seen = R.social.canSee(P(1), P(3));
    const ents = R.social.visibleEnts(P(1)).map(e => e.i);
    const fx = { t: 'fx' as const, kind: 'hit' as const, x: 30.5, y: 22.5, id: 2 };
    const fxHidden = !R.social.fxVisible(P(1), fx);
    R.social.parties.invite(1, 2); R.social.parties.accept(2, 1);
    const party = R.social.canSee(P(1), P(2)) && R.social.visibleEnts(P(1)).some(e => e.i === 2 && e.pt === 1);
    assert(hidden && seen && !ents.includes(2) && ents.includes(3) && fxHidden && party, `hidden=${hidden} seen=${seen} ents=${ents} fx=${fxHidden} party=${party}`);
    return '벽 너머 숨김(스냅샷·fx), 파티원 표시';
  });

  test('출생점이 주차 차량과 겹치면 그 출생점은 쓰지 않음 (Phase 4 중 발견된 기존 버그)', () => {
    const { sim } = makeSim3();
    const v = [...sim.core.vehicles.values()][0];
    const { World } = require('../server/world/World') as typeof import('../server/world/World');
    const pts = [[v.st.x, v.st.y], [85.5, 40.5]];
    const fake = { gen: { regions: [{ def: { id: 'busan' }, spawnPts: pts }] } };
    const w = sim.core.world as any;
    const orig = w.spawnPoint;
    w.spawnPoint = (r: string, a: any[], rng: () => number, blocked?: (x: number, y: number) => boolean) => World.prototype.spawnPoint.call(fake as any, r, a, rng, blocked);
    let onCar = 0;
    try {
      for (let i = 0; i < 30; i++) {
        sim.core.chars.delete(900 + i);
        sim.spawn(900 + i, 'x', 'busan', 'unemployed');
        const c = sim.core.chars.get(900 + i)!;
        if (Math.hypot(c.x - v.st.x, c.y - v.st.y) < 0.5) onCar++;
        c.alive = false; sim.core.chars.delete(900 + i);
      }
    } finally { w.spawnPoint = orig; }
    assert(onCar === 0, `차량 위 출생 ${onCar}/30`);
    return '30회 출생 중 차량 위 0회';
  });

  test('기능 스위치: P4.pvp 끄면 생존자는 공격 대상이 아님 (Phase 3.5 동작)', () => {
    const save = { ...P4 };
    P4.pvp = false;
    try {
      const R = room(2);
      R.place(1, 85.5, 40.5); R.place(2, 86.5, 40.5);
      const hp0 = R.ch(2).hp;
      const r = R.hit(1, 2);
      assert(!R.social.justice && R.ch(2).hp === hp0 && r.msg === '빗나감', `hp ${R.ch(2).hp} ${r.msg}`);
      return `PvP 끔: "${r.msg}"`;
    } finally { Object.assign(P4, save); }
  });

  return out;
}

function BAL_RESPAWN(): number { const { BAL } = require('../server/game/config'); return BAL.respawn.respawnSec; }
void ID_CONTAINER;
export type { GameSim };

if (/phase4\.test\.js$/.test(process.argv[1] ?? '')) {
  const res = phase4Tests();
  let fail = 0;
  for (const r of res) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`); }
  console.log(`\nPhase 4 단위 테스트: ${res.length - fail}/${res.length} 통과`);
  process.exit(fail ? 1 : 0);
}
