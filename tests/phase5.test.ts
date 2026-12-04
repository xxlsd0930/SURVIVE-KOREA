// Phase 5 단위 테스트 — 최종 구역·보스·제어 장치·정상화 버튼·휴전·출생 제한·치료 기여·승패 확정·결과 저장·DB v3.
// 통제센터가 있는 가짜 월드(400x300) 위에서 실제 GameSim(+NpcManager +FinalSim)·RoomSocial(Justice)·PersistenceManager 경로를 그대로 쓴다.
// 서버 판정 조건(거리·벽·생존·접속·단계)은 완화하지 않는다. 시간은 테스트 시계(now)로 진행.
// 실행: node build.mjs && node dist/tests/phase5.test.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { T, TILES } from '../shared/tiles';
import { GameSim } from '../server/game/GameSim';
import { REGIONS } from '../server/data';
import { Player } from '../server/match/PlayerManager';
import { RoomSocial, type SocialRoom } from '../server/social/RoomSocial';
import { PersistenceManager, faults, SCHEMA_VERSION, MIGRATIONS } from '../server/persistence/PersistenceManager';
import { giveItem } from '../server/game/InventorySystem';
import { applyDamage } from '../server/game/DamageSystem';
import { MatchOutcome } from '../server/final/MatchOutcome';
import { P5, BOSS_SRC, type FinalMode } from '../server/final/config';
import type { SimWorld } from '../server/game/core';

type R = { name: string; ok: boolean; detail?: string };
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

// ------------------------------------------------------------------ 통제센터가 있는 가짜 월드
// 400x300 풀밭. 통제센터 건물 (150..209, 120..159) 벽·통제시설 바닥, 남쪽 문 (179..181,159)·북쪽 문 (180,120).
// 출생 후보는 world.__cands (기본: 휴전 구역 안 한 곳 → 부산 (30.5,30.5)) — RespawnSystem 의 출생 금지 필터를 그대로 통과해야 한다.
export function makeArenaWorld(): SimWorld & { __cands: { x: number; y: number }[]; set: (x: number, y: number, v: number) => void; tiles: Uint8Array } {
  const W = 400, H = 300;
  const t = new Uint8Array(W * H).fill(T.GRASS);
  const set = (x: number, y: number, v: number) => { x = Math.floor(x); y = Math.floor(y); if (x < 0 || y < 0 || x >= W || y >= H) return; t[y * W + x] = v; };
  const B = { x: 150, y: 120, w: 60, h: 40 };
  for (let y = B.y; y < B.y + B.h; y++) for (let x = B.x; x < B.x + B.w; x++) set(x, y, x === B.x || x === B.x + B.w - 1 || y === B.y || y === B.y + B.h - 1 ? T.WALL : T.CONTROL);
  for (const x of [179, 180, 181]) set(x, B.y + B.h - 1, T.CONTROL);
  set(180, B.y, T.CONTROL);
  const busan = REGIONS.find(r => r.id === 'busan')!;
  const gen: any = {
    seed: 777, tiles: t, containers: [], vehicles: [],
    regions: [{ def: busan, cx: 30, cy: 30, r: 40, spawnPts: [[30.5, 30.5]] }],
    buildings: [{ id: 0, type: 'control', x: B.x, y: B.y, w: B.w, h: B.h, region: 'busan', door: [180, 159] }],
    towns: [], npcs: [], ports: [], control: { x: 180, y: 140 }, source: 'procedural',
  };
  const get = (x: number, y: number) => { x = Math.floor(x); y = Math.floor(y); return x < 0 || y < 0 || x >= W || y >= H ? T.DEEP : t[y * W + x]; };
  const w: any = {
    gen, get, set, tiles: t,
    regionIdAt: () => 'busan', placeName: () => '부산',
    __cands: [{ x: 180.5, y: 175.5 }, { x: 30.5, y: 30.5 }],
    spawnPoint(_r: string, _avoid: unknown, _rnd: unknown, reject?: (x: number, y: number) => boolean) {
      for (const p of w.__cands) if (!reject?.(p.x, p.y)) return { ...p };
      return null;
    },
  };
  return w;
}

/** 방 하나: GameSim(npcs+final) + RoomSocial + SQLite + MatchOutcome. 시간은 now (bossAt 직전에서 시작 가능) */
function room5(n = 2, o: { mode?: FinalMode; dbFile?: string; disasters?: boolean; start?: number; roomMode?: 'multi' | 'practice' } = {}) {
  let now = o.start ?? 0;
  const world = makeArenaWorld();
  const sim = new GameSim(world, { seed: 777, practice: o.roomMode === 'practice', now: () => now, npcs: true, ambientNpcs: false, disasters: !!o.disasters, director: false, final: o.mode ?? 'normal' } as any);
  const fin = sim.final!;
  const db = new PersistenceManager(o.dbFile ?? ':memory:');
  const players = new Map<number, Player>();
  const alerts: string[] = [];
  const r: SocialRoom = { id: 'room-p5', db, players, sim, world: world as any, elapsedSec: () => now, comms: () => false, alertAll: tx => { alerts.push(tx); } };
  const social = new RoomSocial(r);
  social.attachSim(sim);
  const oroom = { id: 'room-p5', mode: (o.roomMode ?? 'multi') as any, players, sim, db, social, startedAt: Date.now(), elapsedSec: () => now };
  const outcome = new MatchOutcome(oroom);
  outcome.taint.clear(); // 환경 변수(SESSION_SEC 등)로 생긴 표시는 이 단위 테스트의 일반/개발 구분 검사와 무관 — 각 테스트가 직접 지정
  let decided = 0;
  fin.onButtonDone = pid => { const ok = outcome.decide('victory', '정상화', pid); if (ok) decided++; return ok; };
  for (let i = 1; i <= n; i++) {
    const prof = db.hello(`s${i}`)!;
    const p = new Player(i, prof.guestId, `s${i}`);
    p.connected = true;
    players.set(i, p);
    const sp = sim.spawn(i, `s${i}`, 'busan', 'unemployed');
    if (!sp.ok) throw new Error(`spawn ${i}: ${sp.msg}`);
    const c = sim.core.chars.get(i)!;
    c.protectUntil = 0;
    p.syncFrom(sim);
  }
  const ch = (pid: number) => sim.core.chars.get(pid)!;
  const place = (pid: number, x: number, y: number) => { const c = ch(pid); c.x = x; c.y = y; players.get(pid)?.syncFrom(sim); };
  const adv = (sec: number, perTick?: (dt: number) => void) => { const dt = 0.05; for (let i = 0; i < Math.round(sec / dt); i++) { perTick?.(dt); now += dt; sim.tick(dt); } };
  const activate = () => { now = Math.max(now, fin.bossAt - 0.05); adv(0.1); };
  const hit = (a: number, b: number) => { ch(a).attackReadyAt = 0; return sim.handleAction(a, { k: 'attack', aim: Math.atan2(ch(b).y - ch(a).y, ch(b).x - ch(a).x) }); };
  /** 장치 옆 (아래쪽 1.2타일) */
  const nearDev = (pid: number, id: 'A' | 'B') => { const d = fin.arena.devices.find(x => x.id === id)!; place(pid, d.x, d.y + 1.2); };
  const nearBtn = (pid: number) => { const b = fin.arena.button; place(pid, b.x, b.y + 1.2); };
  return { sim, fin, world, db, players, social, alerts, outcome, ch, place, adv, activate, hit, nearDev, nearBtn, getNow: () => now, setNow: (v: number) => { now = v; }, decided: () => decided, J: social.justice! };
}
type Room5 = ReturnType<typeof room5>;

/** A·B 를 서로 다른 두 사람이 연속 조작 → 성공까지 */
function pairDevices(R: Room5, a = 1, b = 2) {
  R.nearDev(a, 'A'); R.nearDev(b, 'B');
  const ra = R.sim.handleAction(a, { k: 'device', id: 'A' });
  const rb = R.sim.handleAction(b, { k: 'device', id: 'B' });
  R.adv(R.fin.cfg.holdSec + 0.2);
  return { ra, rb };
}
/** 보스 처치 (약화 → 1단계 바닥 → 무적 해제 → 2단계 바닥 → 3단계 → 0) — 실제 bossDamage 경로 */
function killBoss(R: Room5, by = 1) {
  const n = R.fin.boss!;
  pairDevices(R);
  for (let k = 0; k < 3 && !R.fin.bossDead; k++) {
    R.sim.npcs!.damage(n, 1e6, R.ch(by));
    R.adv(P5.boss.phaseInvulnSec + 0.2);
    if (R.fin.phase === 1) pairDevices(R);
  }
}

export function phase5Tests(): R[] {
  const out: R[] = [];
  const test = (name: string, fn: () => string | void) => {
    try { const r = fn(); out.push({ name, ok: !(typeof r === 'string' && r.startsWith('✗')), detail: r || undefined }); } catch (e: any) { out.push({ name, ok: false, detail: String(e?.stack || e).slice(0, 400) }); }
  };
  const assert = (cond: unknown, msg: string) => { if (!cond) throw new Error(msg); };

  // ------------------------------------------------------------------ 배치
  test('통제센터 배치: 장치 A·B·버튼·보스 출현 지점 도보 도달, 보스 크기, A-B 거리', () => {
    const R = room5(1);
    const c = R.fin.arena.check;
    assert(c.ok, c.detail);
    for (const d of R.fin.arena.devices) assert(TILES[R.world.get(Math.floor(d.x), Math.floor(d.y))].walk, `장치 ${d.id} 바닥`);
    return c.detail;
  });

  test('출생 금지: 휴전 구역(+여유) 안 출생점 거부 → 바깥 출생점, 바깥 후보가 없으면 출생 실패', () => {
    const R = room5(1);
    const c = R.ch(1);
    assert(!R.fin.arena.spawnBlocked(c.x, c.y) && c.x === 30.5, `출생 ${c.x},${c.y}`);
    R.world.__cands = [{ x: 180.5, y: 175.5 }];
    const r = R.sim.spawn(9, 'x', 'busan', 'unemployed');
    assert(!r.ok && !R.sim.core.chars.get(9)?.alive, `출생 결과 ${JSON.stringify(r)}`);
    return `정상 출생 (${c.x},${c.y}) / 구역 안 후보만: "${r.msg}"`;
  });

  // ------------------------------------------------------------------ 단계
  test('개방 전: 장치·버튼 잠김, 보스 없음, 휴전 아님', () => {
    const R = room5(1);
    R.nearDev(1, 'A');
    const d = R.sim.handleAction(1, { k: 'device', id: 'A' });
    R.nearBtn(1);
    const b = R.sim.handleAction(1, { k: 'button' });
    assert(!d.ok && !b.ok && !R.fin.boss && R.fin.stage === 'SURVIVAL' && !R.fin.truceOn(), `${d.msg} / ${b.msg}`);
    return `장치 "${d.msg}" / 버튼 "${b.msg}"`;
  });

  test('bossAt 에 정확히 한 번 개방: 보스 1마리, onActivate 1회', () => {
    const R = room5(1);
    let calls = 0; R.fin.onActivate = () => { calls++; };
    R.activate(); R.adv(1); R.fin.activate();
    const bosses = [...R.sim.npcs!.npcs.values()].filter(n => n.def.ai === 'boss').length;
    assert(R.fin.stage === 'FINAL_ACTIVE' && calls === 1 && bosses === 1 && R.fin.boss!.hp === R.fin.cfg.hp, `stage=${R.fin.stage} calls=${calls} bosses=${bosses}`);
    return `t=${R.getNow().toFixed(2)} (bossAt ${R.fin.bossAt}) 보스 hp ${R.fin.boss!.hp}`;
  });

  test('개방: 구역 안 무장 세력·약탈자 철수(전리품 없음), 이후 구역 안 일반 NPC 생성 금지 — 바깥·좀비 이동은 그대로', () => {
    const R = room5(1);
    const z = R.fin.arena.zone, npcs = R.sim.npcs!;
    const g1 = npcs.spawn('armed', R.fin.arena.cx + 3, R.fin.arena.cy + 10)!, g2 = npcs.spawn('armed', z.x0 + 4, z.y1 - 4)!, out = npcs.spawn('armed', 30.5, 80.5)!;
    const zb = npcs.spawn('zombie', z.x0 + 6, z.y1 - 6)!;
    const drops0 = R.sim.core.drops.size;
    R.activate();
    const after = npcs.spawn('raider', z.x0 + 8, z.y1 - 8), outside = npcs.spawn('raider', 40.5, 80.5);
    assert(g1 && g2 && out && zb && !npcs.npcs.has(g1.id) && !npcs.npcs.has(g2.id) && npcs.npcs.has(out.id) && npcs.npcs.has(zb.id) && R.fin.withdrawn === 2 && !after && !!outside && R.sim.core.drops.size === drops0,
      `withdrawn=${R.fin.withdrawn} after=${!!after} outside=${!!outside}`);
    return `철수 ${R.fin.withdrawn}명 · 구역 안 새 약탈자 거부 · 바깥 생성 허용 · 구역 안 좀비 유지`;
  });

  // ------------------------------------------------------------------ 방어막·장치
  test('1단계 방어막: 약화 전 피해 0 (차단 집계)', () => {
    const R = room5(1); R.activate();
    const n = R.fin.boss!, hp0 = n.hp;
    const dealt = R.sim.npcs!.damage(n, 300, R.ch(1));
    assert(dealt === 0 && n.hp === hp0 && R.fin.stats.blockedHits === 1, `dealt=${dealt}`);
    return `hp ${hp0} 유지, 차단 ${R.fin.stats.blockedHits}`;
  });

  test('제어 장치: 같은 사람이 A·B 모두 → 실패 (일반 모드)', () => {
    const R = room5(2); R.activate();
    R.nearDev(1, 'A');
    assert(R.sim.handleAction(1, { k: 'device', id: 'A' }).ok, 'A 시작');
    R.adv(R.fin.cfg.holdSec + 0.2);
    R.nearDev(1, 'B');
    assert(R.sim.handleAction(1, { k: 'device', id: 'B' }).ok, 'B 시작');
    R.adv(R.fin.cfg.holdSec + 0.2);
    assert(R.fin.stats.deviceOk === 0 && R.fin.weakUntil === 0, `ok=${R.fin.stats.deviceOk}`);
    return `혼자 A→B: 성공 ${R.fin.stats.deviceOk}회 (방어막 유지)`;
  });

  test('제어 장치: 서로 다른 두 사람 → 방어막 약화, 두 사람 모두 기여', () => {
    const R = room5(2); R.activate();
    const { ra, rb } = pairDevices(R);
    const now = R.getNow();
    assert(ra.ok && rb.ok && R.fin.stats.deviceOk === 1 && R.fin.weakUntil > now, `${ra.msg} ${rb.msg} weak=${R.fin.weakUntil}`);
    assert(R.fin.c(1).deviceOps === 1 && R.fin.c(2).deviceOps === 1, '기여');
    const n = R.fin.boss!, hp0 = n.hp;
    const dealt = R.sim.npcs!.damage(n, 100, R.ch(1));
    assert(dealt > 0 && n.hp < hp0 && R.fin.c(1).bossDmg === dealt, `dealt=${dealt}`);
    return `약화 ${(R.fin.weakUntil - now).toFixed(1)}초, 피해 ${dealt.toFixed(1)}`;
  });

  test('제어 장치: 동기화 시간 초과 → 실패', () => {
    const R = room5(2); R.activate();
    R.nearDev(1, 'A'); R.sim.handleAction(1, { k: 'device', id: 'A' });
    R.adv(R.fin.cfg.holdSec + R.fin.cfg.syncWindow + 0.5);
    R.nearDev(2, 'B'); R.sim.handleAction(2, { k: 'device', id: 'B' });
    R.adv(R.fin.cfg.holdSec + 0.2);
    assert(R.fin.stats.deviceOk === 0, `ok=${R.fin.stats.deviceOk}`);
    return `동기화 ${R.fin.cfg.syncWindow}초 초과 → 실패`;
  });

  test('제어 장치: 이동하면 조작 취소, 거리·벽 너머·차량·다른 작업 거부', () => {
    const R = room5(2); R.activate();
    const d = R.fin.arena.devices[0];
    R.place(1, d.x, d.y + 3.5);
    const far = R.sim.handleAction(1, { k: 'device', id: 'A' });
    // 벽: 장치와 사람 사이에 벽 기둥 (배치 후에 세움)
    R.place(1, d.x + 2.1, d.y);
    for (let y = -2; y <= 2; y++) R.world.set(Math.floor(d.x) + 1, Math.floor(d.y) + y, T.WALL);
    const wall = R.sim.handleAction(1, { k: 'device', id: 'A' });
    for (let y = -2; y <= 2; y++) R.world.set(Math.floor(d.x) + 1, Math.floor(d.y) + y, T.CONTROL);
    R.nearDev(1, 'A');
    const ok = R.sim.handleAction(1, { k: 'device', id: 'A' });
    const busy = R.sim.handleAction(1, { k: 'device', id: 'A' });
    R.nearDev(2, 'A');
    const taken = R.sim.handleAction(2, { k: 'device', id: 'A' });
    // 이동 입력 → 작업 취소 (서버 이동 경로)
    for (let i = 0; i < 10; i++) R.sim.applyInput(1, { seq: i + 1, mx: 1, my: 0, run: false, aim: 0 } as any, 0.05);
    R.adv(0.1);
    const v = R.fin.view(false).devices[0];
    assert(!far.ok && !wall.ok && ok.ok && !busy.ok && !taken.ok && !R.ch(1).job && v.state !== 'holding', `${far.msg}/${wall.msg}/${busy.msg}/${taken.msg}/${v.state}`);
    return `거리 "${far.msg}" · 벽 "${wall.msg}" · 중복 "${busy.msg}" · 점유 "${taken.msg}" · 이동 후 ${v.state}`;
  });

  test('연습 모드: 혼자 A → B 차례 조작으로 약화', () => {
    const R = room5(1, { mode: 'practice', roomMode: 'practice' }); R.activate();
    R.nearDev(1, 'A'); R.sim.handleAction(1, { k: 'device', id: 'A' }); R.adv(R.fin.cfg.holdSec + 0.2);
    R.nearDev(1, 'B'); R.sim.handleAction(1, { k: 'device', id: 'B' }); R.adv(R.fin.cfg.holdSec + 0.2);
    assert(R.fin.stats.deviceOk === 1 && R.fin.weakUntil > R.getNow(), `ok=${R.fin.stats.deviceOk}`);
    return `연습 보스 hp ${R.fin.boss!.maxHp}, 약화 성공`;
  });

  // ------------------------------------------------------------------ 단계 전환·처치
  test('단계 전환: 70%·30% 바닥에서 멈춤(한 번에 건너뛰지 않음), 전환 무적', () => {
    const R = room5(2); R.activate(); pairDevices(R);
    const n = R.fin.boss!;
    R.sim.npcs!.damage(n, 1e6, R.ch(1));
    const p2 = R.fin.phase, hp2 = n.hp;
    const blocked = R.sim.npcs!.damage(n, 500, R.ch(1));
    R.adv(P5.boss.phaseInvulnSec + 0.2);
    R.sim.npcs!.damage(n, 1e6, R.ch(1));
    const p3 = R.fin.phase, hp3 = n.hp;
    assert(p2 === 2 && Math.abs(hp2 - n.maxHp * P5.boss.phase2At) < 1 && blocked === 0 && p3 === 3 && Math.abs(hp3 - n.maxHp * P5.boss.phase3At) < 1 && !R.fin.bossDead, `p2=${p2} hp2=${hp2} blocked=${blocked} p3=${p3} hp3=${hp3}`);
    return `2단계 hp ${Math.round(hp2)} · 무적 중 피해 ${blocked} · 3단계 hp ${Math.round(hp3)}`;
  });

  test('보스 처치 정확히 한 번 → 소환체 정리 → 2.5초 뒤 정상화 준비', () => {
    const R = room5(2); R.activate();
    let defeated = 0; R.fin.onBossDefeated = () => { defeated++; };
    R.fin.forceHp(0.25);
    R.fin.forceAttack('summon'); R.adv(P5.attacks.summon.warn + 0.3);
    const sum0 = R.fin.summonsAlive();
    R.adv(P5.boss.phaseInvulnSec);
    const n = R.fin.boss!;
    R.sim.npcs!.damage(n, 1e6, R.ch(1));
    R.sim.npcs!.damage(n, 1e6, R.ch(2));
    const st1 = R.fin.stage;
    R.adv(2.7);
    const zeros = [...R.sim.npcs!.npcs.values()].filter(m => m.def.ai === 'boss' && m.state !== 'dead').length;
    assert(R.fin.bossDead && defeated === 1 && st1 === 'BOSS_DEFEATED' && R.fin.stage === 'NORMALIZATION_READY' && R.fin.summonsAlive() === 0 && zeros === 0 && n.hp === 0, `defeated=${defeated} st=${R.fin.stage} sum=${R.fin.summonsAlive()}`);
    return `소환체 ${sum0} → 0, 처치 콜백 ${defeated}회, ${R.fin.stage}`;
  });

  test('보스 공격 예고: 지진 충격파 — 예고 시간 보장, 반경 안만 피해', () => {
    const R = room5(2); R.activate();
    const b = R.fin.boss!;
    R.place(1, b.x + 2, b.y); R.place(2, b.x + 14, b.y);
    R.adv(0.1);
    assert(R.fin.forceAttack('quake'), 'cast');
    const h = R.fin.view(true).hz!.find(z => z.k === 'quake')!;
    const hp1 = R.ch(1).hp, hp2 = R.ch(2).hp;
    R.adv(h.hitAt - h.warnAt - 0.2);
    const midHp = R.ch(1).hp;
    R.adv(0.5);
    assert(h.hitAt - h.warnAt >= P5.attacks.quake.warn - 1e-6 && midHp === hp1 && R.ch(1).hp < hp1 && R.ch(2).hp === hp2, `warn=${h.hitAt - h.warnAt} mid=${midHp} p1 ${hp1}→${R.ch(1).hp} p2 ${hp2}→${R.ch(2).hp}`);
    return `예고 ${(h.hitAt - h.warnAt).toFixed(1)}초, 반경 ${h.r} — 안쪽 ${hp1}→${Math.round(R.ch(1).hp)}, 바깥 피해 없음`;
  });

  test('지대 공격은 장치·버튼 주변에 깔리지 않고 최대 개수 제한', () => {
    const R = room5(5); R.activate(); R.fin.forceHp(0.25); R.adv(P5.boss.phaseInvulnSec + 0.1);
    const cx = R.fin.arena.cx, cy = R.fin.arena.cy;
    // 1 은 장치 A 바로 옆(거부돼야 함), 2~5 는 장치·버튼과 먼 서로 떨어진 곳
    R.nearDev(1, 'A'); R.place(2, cx + 10, cy - 12); R.place(3, cx - 10, cy + 12); R.place(4, cx + 10, cy + 12); R.place(5, cx - 10, cy - 12);
    const casts = ['fire', 'infect', 'fire', 'infect', 'fire', 'infect'].map(k => R.fin.forceAttack(k));
    const zones = R.fin.hazards.filter(h => (h.k === 'fire' || h.k === 'infect') && !h.done);
    const near = zones.filter(z => R.fin.arena.devices.some(d => Math.hypot(d.x - z.x, d.y - z.y) < (z.r ?? 0) + P5.arena.deviceClear) || Math.hypot(R.fin.arena.button.x - z.x, R.fin.arena.button.y - z.y) < (z.r ?? 0) + P5.arena.buttonClear);
    const overlap = zones.some((a, i) => zones.some((b, j) => i < j && Math.hypot(a.x - b.x, a.y - b.y) < (a.r ?? 0) + (b.r ?? 0) + P5.boss.zoneSpacing - 1e-6));
    assert(zones.length >= 1 && zones.length === P5.boss.maxGroundZones && near.length === 0 && !overlap && casts.filter(Boolean).length === zones.length, `zones=${zones.length} near=${near.length} overlap=${overlap} casts=${casts}`);
    return `지대 ${zones.length}개 (상한 ${P5.boss.maxGroundZones}), 장치 주변 0`;
  });

  // ------------------------------------------------------------------ 버튼·승리
  test('정상화 버튼: 보스 생존 중 잠김 → 처치 후 3초 유지 → 승리 1회, 이동 시 취소', () => {
    const R = room5(2); R.activate();
    R.nearBtn(1);
    const locked = R.sim.handleAction(1, { k: 'button' });
    killBoss(R); R.adv(2.7);
    R.nearBtn(1);
    const s1 = R.sim.handleAction(1, { k: 'button' });
    R.adv(1);
    for (let i = 0; i < 10; i++) R.sim.applyInput(1, { seq: 100 + i, mx: 1, my: 0, run: false, aim: 0 } as any, 0.05);
    R.adv(P5.button.holdSec);
    const cancelled = R.decided() === 0 && R.fin.buttonBy === null;
    R.nearBtn(1);
    const s2 = R.sim.handleAction(1, { k: 'button' });
    R.nearBtn(2);
    const s3 = R.sim.handleAction(2, { k: 'button' }); // 동시에 눌러도 승리는 한 번
    R.adv(P5.button.holdSec + 0.2);
    assert(!locked.ok && s1.ok && cancelled && s2.ok && s3.ok && R.decided() === 1 && R.outcome.result?.outcome === 'victory' && R.fin.stage === 'VICTORY', `locked=${locked.msg} decided=${R.decided()} st=${R.fin.stage}`);
    return `잠김 "${locked.msg}" · 이동 취소 · 동시 유지 2명 → 승리 1회 (버튼 ${R.outcome.result!.buttonBy})`;
  });

  test('승리 대상: 살아 있고 접속 중 / 유예 내 끊김 O, 사망·유예 초과 X', () => {
    const R = room5(4); R.activate(); killBoss(R); R.adv(2.7);
    applyDamage(R.sim.core, R.ch(2), 1e6, 'npc'); R.adv(0.1); // 실제 사망 처리 경로
    const dead = !R.ch(2).alive;
    const p3 = R.players.get(3)!, p4 = R.players.get(4)!;
    p3.connected = false; p3.disconnectedAt = Date.now() - 60_000; R.sim.setConnected(3, false);
    p4.connected = false; p4.disconnectedAt = Date.now() - (P5.timeline.reconnectGraceSec + 30) * 1000; R.sim.setConnected(4, false);
    R.nearBtn(1); R.sim.handleAction(1, { k: 'button' }); R.adv(P5.button.holdSec + 0.2);
    const res = R.outcome.result!;
    const w = res.players.filter(p => p.winner).map(p => p.id).sort().join(',');
    assert(res.outcome === 'victory' && dead && w === '1,3', `winners=${w} dead=${dead}`);
    return `승리 대상 [${w}] (2 사망, 4 유예 초과)`;
  });

  test('승패 확정은 한 번: 승리 후 패배 시도 무시, 결과 불변', () => {
    const R = room5(2); R.activate(); killBoss(R); R.adv(2.7);
    R.nearBtn(1); R.sim.handleAction(1, { k: 'button' }); R.adv(P5.button.holdSec + 0.2);
    const sid = R.outcome.result!.sessionId;
    const again = R.outcome.decide('defeat', 'late');
    assert(!again && R.outcome.result!.outcome === 'victory' && R.outcome.result!.sessionId === sid, 'again');
    return '두 번째 확정 거부';
  });

  test('결과·시상: 버튼 영웅, 기여 점수에 버튼 반영, 행동 없는 시상은 생략', () => {
    const R = room5(2); R.activate(); killBoss(R, 1); R.adv(2.7);
    R.nearBtn(2); R.sim.handleAction(2, { k: 'button' }); R.adv(P5.button.holdSec + 0.2);
    const res = R.outcome.result!;
    const hero = res.awards.find(a => a.id === 'hero'), strong = res.awards.find(a => a.id === 'strongest');
    const p2 = res.players.find(p => p.id === 2)!;
    assert(hero?.name === 's2' && strong?.name === 's1' && p2.contrib.button && !res.awards.some(a => a.id === 'medic') && !res.awards.some(a => a.id === 'enemy'), JSON.stringify(res.awards));
    return res.awards.map(a => `${a.title}=${a.name}`).join(', ');
  });

  test('시간 초과 패배 (보스 미처치): 승리 대상 없음', () => {
    const R = room5(2); R.activate();
    const ok = R.outcome.decide('defeat', '제한시간');
    const res = R.outcome.result!;
    assert(ok && res.outcome === 'defeat' && res.players.every(p => !p.winner) && R.fin.stage === 'DEFEAT' && !res.bossDefeated, JSON.stringify({ o: res.outcome }));
    return `패배, 보스 체력 ${res.bossHpPct}%`;
  });

  // ------------------------------------------------------------------ 휴전
  test('휴전: 개방 전 구역 안 공격 가능 → 개방 후 구역 안·경계 넘는 공격 차단(피해·범죄 0), 바깥끼리는 기존 규칙', () => {
    const R = room5(3);
    const z = R.fin.arena.zone;
    const ix = z.x0 + 6, iy = z.y1 - 6; // 구역 안 풀밭
    R.place(1, ix, iy); R.place(2, ix + 1.1, iy);
    const hp0 = R.ch(2).hp; R.hit(1, 2); const before = R.ch(2).hp < hp0;
    R.activate();
    R.ch(1).hp = R.ch(2).hp = 100;
    const ill0 = R.J.log.filter(e => e.kind === 'illegal_hit').length;
    const a = R.hit(1, 2); const inZone = R.ch(2).hp === 100;
    R.place(1, z.x0 - 0.6, iy); R.place(2, z.x0 + 0.5, iy);
    const b = R.hit(1, 2); const cross = R.ch(2).hp === 100;
    R.place(1, z.x0 - 30, iy); R.place(3, z.x0 - 28.9, iy);
    R.hit(1, 3); const outside = R.ch(3).hp < 100;
    const ill1 = R.J.log.filter(e => e.kind === 'illegal_hit').length;
    const truceLogs = R.J.log.filter(e => e.kind === 'blocked' && e.basis === 'truce').length;
    assert(before && inZone && cross && outside && ill1 === ill0 + 1 && truceLogs === 2, `before=${before} in=${inZone} cross=${cross} out=${outside} ill ${ill0}→${ill1} truce=${truceLogs} ${a.msg} ${b.msg}`);
    return `구역 안 "${a.msg}" · 경계 "${b.msg}" · 바깥끼리는 피해 O`;
  });

  // ------------------------------------------------------------------ 치료
  test('타인 치료: 서버가 의료품 선택, 거리·벽 확인, 실제 회복량만 기여 + 분당 상한', () => {
    const R = room5(2);
    R.place(1, 60.5, 60.5); R.place(2, 61.6, 60.5);
    giveItem(R.sim.core, R.ch(1), 'firstaid', 3);
    giveItem(R.sim.core, R.ch(1), 'bandage', 2);
    R.ch(2).hp = 20;
    const r1 = R.sim.handleAction(1, { k: 'treat', target: 2 });
    const healed1 = R.ch(2).hp - 20;
    const self = R.sim.handleAction(1, { k: 'treat', target: 1 });
    R.ch(2).hp = 10;
    R.sim.handleAction(1, { k: 'treat', target: 2 });
    const k = R.fin.c(1);
    const capOk = k.heal <= P5.contribution.healCapPerTargetPerMin + 1e-6;
    R.place(2, 70.5, 60.5); R.ch(2).hp = 10;
    const far = R.sim.handleAction(1, { k: 'treat', target: 2 });
    assert(r1.ok && healed1 > 0 && !self.ok && capOk && !far.ok && R.ch(2).hp === 10, `${r1.msg} self=${self.msg} heal=${k.heal} far=${far.msg}`);
    return `"${r1.msg}" · 기여 ${Math.round(k.heal)} (상한 ${P5.contribution.healCapPerTargetPerMin}/분) · 원거리 "${far.msg}"`;
  });

  test('타인 치료: 최근 내가 때린 사람 치료는 기여 아님', () => {
    const R = room5(2);
    R.place(1, 60.5, 60.5); R.place(2, 61.6, 60.5);
    R.hit(1, 2);
    giveItem(R.sim.core, R.ch(1), 'firstaid', 1);
    R.ch(2).hp = 30;
    const r = R.sim.handleAction(1, { k: 'treat', target: 2 });
    assert(r.ok && R.ch(2).hp > 30 && R.fin.c(1).heal === 0, `heal=${R.fin.c(1).heal}`);
    return '치료는 되지만 기여 0';
  });

  // ------------------------------------------------------------------ 재난 보호
  test('개방 후 재난이 통제센터 단지 타일을 바꾸지 않음 (바깥은 그대로)', () => {
    const R = room5(1, { disasters: true });
    const mut = R.sim.disasters!.mut;
    const ix = R.fin.arena.cx + 2, iy = R.fin.arena.cy + 25;
    const pre = mut.placeTemp(ix, iy, 1, 'fire');
    mut.clearTemp(ix, iy, 1);
    R.activate();
    const t0 = R.world.get(ix + 1, iy);
    const inZone = mut.placeTemp(ix + 1, iy, 1, 'fire');
    mut.setPerm(ix + 2, iy, T.RUBBLE);
    const outside = mut.placeTemp(20, 80, 1, 'fire');
    assert(pre && !inZone && R.world.get(ix + 1, iy) === t0 && R.world.get(ix + 2, iy) !== T.RUBBLE && outside && mut.protectedSkips === 2, `pre=${pre} in=${inZone} out=${outside} skips=${mut.protectedSkips}`);
    return `개방 전 허용 · 개방 후 거부 ${mut.protectedSkips}건 · 바깥 허용`;
  });

  // ------------------------------------------------------------------ 저장
  test('결과 저장: 한 트랜잭션, 같은 세션 재저장은 dup (전적·업적 중복 없음)', () => {
    const R = room5(2); R.activate(); killBoss(R); R.adv(2.7);
    R.nearBtn(1); R.sim.handleAction(1, { k: 'button' }); R.adv(P5.button.holdSec + 0.2);
    const res = R.outcome.result!;
    const acc1 = R.players.get(1)!.guestId;
    const rec = R.db.accountRecord(acc1), ach = R.db.achievementsOf(acc1).map(a => a.id);
    const save = (R.outcome as any).save;
    const again = R.db.saveMatch(save);
    const rec2 = R.db.accountRecord(acc1), cnt = R.db.matchCount();
    assert(res.saved === 'ok' && again.status === 'dup' && rec.wins === 1 && rec2.wins === 1 && rec2.games === 1 && cnt.results === 1 && cnt.players === 2
      && ach.includes('first_savior') && ach.includes('last_hope') && ach.includes('problem_solver') && ach.includes('zero_slayer'), `saved=${res.saved} again=${again.status} rec=${JSON.stringify(rec2)} ach=${ach}`);
    return `저장 ${res.saved} (${res.saveMs}ms) · 재저장 ${again.status} · 업적 [${ach}]`;
  });

  test('결과 저장 장애: 롤백 후 실패 상태 표시 → 재시도 성공 (부분 저장 없음)', () => {
    const R = room5(2); R.activate();
    faults.matchAfterInsert = true;
    try { R.outcome.decide('defeat', 'x'); } finally { faults.matchAfterInsert = false; }
    const failed = R.outcome.result!.saved, msg = R.outcome.result!.saveMsg, c0 = R.db.matchCount();
    R.outcome.trySave();
    const c1 = R.db.matchCount();
    assert(failed === 'failed' && c0.results === 0 && c0.players === 0 && R.outcome.result!.saved === 'ok' && c1.results === 1, `failed=${failed} c0=${JSON.stringify(c0)} c1=${JSON.stringify(c1)}`);
    return `"${msg}" → 재시도 ${R.outcome.result!.saved}`;
  });

  test('개발 테스트·연습 결과는 일반 전적·업적 아님 (test_games 만)', () => {
    const R = room5(1); R.activate(); R.outcome.taint.add('p5Kill');
    R.fin.forceKill(); R.adv(2.7);
    R.nearBtn(1); R.sim.handleAction(1, { k: 'button' }); R.adv(P5.button.holdSec + 0.2);
    const acc = R.players.get(1)!.guestId, rec = R.db.accountRecord(acc);
    const P = room5(1, { mode: 'practice', roomMode: 'practice' }); P.activate();
    P.fin.forceKill(); P.adv(2.7); P.nearBtn(1); P.sim.handleAction(1, { k: 'button' }); P.adv(P5.button.holdSec + 0.2);
    const pr = P.db.accountRecord(P.players.get(1)!.guestId);
    assert(R.outcome.result!.test && rec.wins === 0 && rec.games === 0 && rec.testGames === 1 && R.db.achievementsOf(acc).length === 0
      && P.outcome.result!.practice && pr.wins === 0 && pr.testGames === 1, `rec=${JSON.stringify(rec)} pr=${JSON.stringify(pr)}`);
    return `개발 테스트 승리: wins ${rec.wins}, test_games ${rec.testGames} · 연습: wins ${pr.wins}`;
  });

  test('DB 마이그레이션 v3: 빈 DB / v2 DB / 사용자 DB 복사본 — 기존 행 보존, 재실행 재적용 없음', () => {
    const tmp = (n: string) => path.join(os.tmpdir(), `sk-p5-${n}-${process.pid}-${Date.now()}.db`);
    // 빈 DB
    const f0 = tmp('empty');
    const a = new PersistenceManager(f0); const apA = [...a.applied]; a.close();
    const a2 = new PersistenceManager(f0); const apA2 = [...a2.applied]; a2.close(); fs.rmSync(f0, { force: true });
    // v2 DB: v1·v2 만 적용한 DB 를 직접 만들고 계정·범죄 기록을 넣는다
    const f1 = tmp('v2');
    const raw = new DatabaseSync(f1);
    for (const m of MIGRATIONS.filter(x => x.v <= 2)) raw.exec(m.sql);
    raw.exec('PRAGMA user_version = 2');
    raw.close();
    const b0 = new PersistenceManager(f1); // 이미 v2 → v3 만 적용
    const apB = [...b0.applied], vB = b0.schemaVersion();
    b0.close(); fs.rmSync(f1, { force: true });
    // 사용자 DB 복사본 (Phase 5 시작 전 백업)
    const src = path.join(__dirname, '..', '..', 'var', 'backup', 'pre-phase5', 'survive.db');
    let userNote = '사용자 DB 백업 없음 — 미실행';
    if (fs.existsSync(src)) {
      const f2 = tmp('user');
      fs.copyFileSync(src, f2);
      const r0 = new DatabaseSync(f2);
      const v0 = (r0.prepare('PRAGMA user_version').get() as any).user_version;
      const cnt0 = (r0.prepare('SELECT COUNT(*) AS c FROM profiles').get() as any).c;
      r0.close();
      const m = new PersistenceManager(f2);
      const v = m.schemaVersion(), cnt = m.profileCount(), ap = [...m.applied];
      m.close(); fs.rmSync(f2, { force: true });
      assert(v === SCHEMA_VERSION && cnt === cnt0, `user v=${v} cnt ${cnt0}→${cnt}`);
      userNote = `사용자 DB 복사본 v${v0}→v${v}, 계정 ${cnt0}→${cnt}, 적용 [${ap}]`;
    }
    assert(apA.join(',') === MIGRATIONS.map(x => x.v).join(',') && apA2.length === 0 && apB.join(',') === '3' && vB === SCHEMA_VERSION, `A=${apA} A2=${apA2} B=${apB}`);
    return `빈 DB [${apA}] → 재실행 [] · v2 DB [${apB}] · ${userNote}`;
  });

  test('업적: 끝까지 살아남기·부산에서 서울까지(순간이동 제외)·생존 전문의·과거를 짊어진 영웅, 다음 판에도 계정당 1회', () => {
    const f = path.join(os.tmpdir(), `sk-p5-ach-${process.pid}-${Date.now()}.db`);
    try {
      const R = room5(3, { dbFile: f }); R.activate();
      const acc = (pid: number) => R.players.get(pid)!.guestId;
      R.J.notorious.add(acc(2)); // 2 = 영구 악명 (빨간 닉네임)
      R.fin.markTeleport(3); // 3 = 순간이동 훅 사용 → 이동 업적 제외
      R.place(3, R.fin.arena.button.x + 2, R.fin.arena.button.y + 1.5);
      R.fin.c(3).heal = 120; // 치료 집계 자체는 위 타인 치료 테스트에서 확인 — 여기는 업적 판정만
      killBoss(R); R.adv(2.7);
      R.nearBtn(1); R.sim.handleAction(1, { k: 'button' }); R.adv(P5.button.holdSec + 0.2);
      const res = R.outcome.result!;
      const got = (pid: number) => res.players.find(p => p.id === pid)!.achievements;
      const a1 = got(1), a2 = got(2), a3 = got(3);
      assert(res.outcome === 'victory' && !res.test, 'victory');
      assert(['first_savior', 'last_hope', 'zero_slayer', 'problem_solver', 'deathless', 'busan_to_seoul'].every(x => a1.includes(x)) && !a1.includes('burdened_hero') && !a1.includes('survival_doctor'), `p1 ${a1}`);
      assert(a2.includes('burdened_hero') && a2.includes('busan_to_seoul') && !a2.includes('last_hope'), `p2 ${a2}`);
      assert(a3.includes('survival_doctor') && !a3.includes('busan_to_seoul') && !a3.includes('burdened_hero') && !a3.includes('problem_solver'), `p3 ${a3}`);
      const acc1 = acc(1);
      const n1 = R.db.achievementsOf(acc1).length;
      R.db.close();
      // 다음 판 (같은 DB, 같은 계정 1): 같은 업적을 다시 달성해도 계정당 1회, 전적은 누적
      const R2 = room5(2, { dbFile: f }); R2.activate();
      R2.players.get(1)!.guestId = acc1;
      killBoss(R2); R2.adv(2.7);
      R2.nearBtn(1); R2.sim.handleAction(1, { k: 'button' }); R2.adv(P5.button.holdSec + 0.2);
      const all = R2.db.achievementsOf(acc1).map(a => a.id), rec = R2.db.accountRecord(acc1);
      const dupFree = all.length === new Set(all).size && all.length === n1;
      R2.db.close();
      assert(R2.outcome.result!.saved === 'ok' && dupFree && rec.wins === 2 && rec.games === 2, `all=${all} rec=${JSON.stringify(rec)}`);
      return `p1 [${a1}] · p2 [${a2}] · p3 [${a3}] · 2판 후 계정 업적 ${all.length}개(중복 0), 승 ${rec.wins}`;
    } finally { for (const s of ['', '-wal', '-shm']) fs.rmSync(f + s, { force: true }); }
  });

  test('보스 소환체 처치 = 소환 기여, 보스 NPC 는 일반 처치로 세지 않음', () => {
    const R = room5(1); R.activate(); R.fin.forceHp(0.5); R.adv(P5.boss.phaseInvulnSec + 0.1);
    R.place(1, R.fin.boss!.x + 3, R.fin.boss!.y);
    R.fin.forceAttack('summon'); R.adv(P5.attacks.summon.warn + 0.3);
    const ms = [...R.sim.npcs!.npcs.values()].filter(m => m.src === BOSS_SRC && m.state !== 'dead');
    for (const m of ms) R.sim.npcs!.damage(m, 1e6, R.ch(1));
    const k = R.fin.c(1);
    assert(ms.length > 0 && k.summonKills === ms.length && k.hostileKills === 0, `ms=${ms.length} sk=${k.summonKills}`);
    return `소환 ${ms.length} → 처치 기여 ${k.summonKills}`;
  });

  return out;
}

if (/phase5\.test\.js$/.test(process.argv[1] ?? '')) {
  const res = phase5Tests();
  let fail = 0;
  for (const r of res) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`); }
  console.log(`\nPhase 5 단위 테스트: ${res.length - fail}/${res.length} 통과`);
  process.exit(fail ? 1 : 0);
}
