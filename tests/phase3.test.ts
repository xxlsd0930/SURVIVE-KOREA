// Phase 3 단위 테스트 — 활성 청크·공간 격자·소음(3-i), 재난(3-ii~iii), NPC·전투(3-iv).
// 서버 없이 GameSim 을 가짜 월드로 돌린다. 실행: node build.mjs && node dist/tests/phase3.test.js
import { GameSim } from '../server/game/GameSim';
import { SpatialHash } from '../server/game/spatial';
import { ActiveArea, NoiseSystem } from '../server/game/ActiveArea';
import { BAL } from '../server/game/config';
import { CHUNK, CHUNKS_X } from '../shared/constants';
import { makeFakeWorld } from './game.test';
import { T } from '../shared/tiles';
import { DISASTERS } from '../server/data';
import { DCFG } from '../server/disaster/config';
import { phaseAt } from '../shared/disaster';
import { rollLoot } from '../server/game/LootSystem';
import { giveItem } from '../server/game/InventorySystem';
import type { SimWorld } from '../server/game/core';

/** 지형 변경(set)을 지원하는 가짜 월드 + 해안 지형 보강: y=95 산맥(x 60..199), (40..60, 56..59) 산지(산사태용) */
export function makeMutableWorld(): SimWorld {
  const w = makeFakeWorld() as any;
  const t: Uint8Array = w.gen.tiles;
  const W = 200;
  const set = (x: number, y: number, v: number) => { x = Math.floor(x); y = Math.floor(y); if (x < 0 || y < 0 || x >= W || y >= W) return; t[y * W + x] = v; };
  for (let x = 60; x < 200; x++) set(x, 95, T.MOUNTAIN);
  for (let x = 40; x <= 60; x++) for (let y = 56; y <= 59; y++) set(x, y, T.MOUNTAIN);
  for (let x = 60; x <= 80; x++) for (let y = 70; y <= 80; y++) set(x, y, T.FOREST);
  w.set = set;
  return w as SimWorld;
}

export type R = { name: string; ok: boolean; detail?: string };

export function makeSim3(opts: Record<string, unknown> = {}) {
  let now = 0;
  const world = opts.disasters ? makeMutableWorld() : makeFakeWorld();
  const sim = new GameSim(world, { seed: 777, practice: false, now: () => now, ...opts } as any);
  const adv = (sec: number, perTick?: (dt: number) => void) => {
    const dt = 0.05;
    for (let i = 0; i < Math.round(sec / dt); i++) { perTick?.(dt); now += dt; sim.tick(dt); }
  };
  return { sim, world, adv, setNow: (v: number) => { now = v; }, getNow: () => now };
}

export function stepITests(): R[] {
  const out: R[] = [];
  const test = (name: string, fn: () => string | boolean | void) => {
    try { const r = fn(); const bad = r === false || (typeof r === 'string' && r.startsWith('✗')); out.push({ name, ok: !bad, detail: typeof r === 'string' ? r : undefined }); }
    catch (e) { out.push({ name, ok: false, detail: String((e as Error)?.stack || e).slice(0, 300) }); }
  };

  test('공간 격자: 삽입·이동·반경 검색·삭제', () => {
    const g = new SpatialHash<{ x: number; y: number; id: number }>(16);
    const a = { x: 5, y: 5, id: 1 }, b = { x: 40, y: 40, id: 2 }, c = { x: 7, y: 6, id: 3 };
    g.insert(a); g.insert(b); g.insert(c);
    if (g.query(5, 5, 3).length !== 2) return false;
    b.x = 6; b.y = 5; g.update(b);
    if (g.query(5, 5, 3).length !== 3) return false;
    g.remove(a);
    const ids = g.query(5, 5, 3).map(o => o.id).sort().join(',');
    return ids === '2,3' && g.size === 2 ? `검색 결과 ${ids}` : false;
  });

  test('공간 격자: 셀 경계를 넘는 반경 검색 (원형 판정)', () => {
    const g = new SpatialHash<{ x: number; y: number }>(16);
    for (let i = 0; i < 100; i++) g.insert({ x: (i % 10) * 4 + 0.5, y: Math.floor(i / 10) * 4 + 0.5 });
    const brute = (x: number, y: number, r: number) => { let n = 0; for (let i = 0; i < 100; i++) { const px = (i % 10) * 4 + 0.5, py = Math.floor(i / 10) * 4 + 0.5; if ((px - x) ** 2 + (py - y) ** 2 <= r * r) n++; } return n; };
    for (const [x, y, r] of [[16, 16, 9], [0, 0, 20], [31, 7, 5.5]]) if (g.query(x, y, r).length !== brute(x, y, r)) return false;
    return true;
  });

  test('활성 청크: 플레이어 주변 HOT(2)·WARM(1)·원거리 0, 겹침은 하나로', () => {
    const a = new ActiveArea(2, 4);
    a.recompute([{ x: 1000, y: 1000 }, { x: 1010, y: 1000 }]);
    const hot = a.tierAt(1000, 1000), warm = a.tierAt(1000 + CHUNK * 4, 1000), cold = a.tierAt(1000 + CHUNK * 6, 1000);
    // 두 플레이어가 같은 청크 → 활성 청크 수는 한 명일 때와 같다
    const single = new ActiveArea(2, 4); single.recompute([{ x: 1000, y: 1000 }]);
    return hot === 2 && warm === 1 && cold === 0 && a.hotChunks === single.hotChunks ? `hot ${a.hotChunks} · warm ${a.warmChunks}` : false;
  });

  test('활성 청크: 플레이어가 떠나면 이전 영역은 0으로 초기화', () => {
    const a = new ActiveArea(2, 4);
    a.recompute([{ x: 500, y: 500 }]);
    a.recompute([{ x: 2000, y: 2000 }]);
    let stale = 0;
    for (let k = 0; k < a.tier.length; k++) if (a.tier[k]) { const cx = k % CHUNKS_X, cy = Math.floor(k / CHUNKS_X); if (Math.abs(cx * CHUNK - 2000) > CHUNK * 6 || Math.abs(cy * CHUNK - 2000) > CHUNK * 6) stale++; }
    return stale === 0;
  });

  test('활성 청크: 달리는 차량은 진행 방향 앞쪽 청크를 미리 활성화', () => {
    const a = new ActiveArea(2, 4, 2.5);
    a.recompute([{ x: 1000, y: 1000, vx: 40, vy: 0 }]); // 2.5초 뒤 100타일 앞
    const ahead = a.tierAt(1000 + 100 + CHUNK * 2, 1000), behind = a.tierAt(1000 - CHUNK * 6, 1000);
    return ahead === 2 && behind === 0 ? '앞쪽 HOT' : false;
  });

  test('소음: 같은 출처는 하나로 갱신, 만료 후 정리, 반경 판정', () => {
    const n = new NoiseSystem(8);
    n.emit(0, 10, 10, 5, 'run', 1, 'run:1');
    n.emit(0.5, 11, 10, 5, 'run', 1, 'run:1');
    if (n.list.length !== 1) return false;
    n.emit(0.5, 50, 50, 40, 'horn', 3, 'horn:1');
    const heard = n.loudestAt(70, 50)?.kind, far = n.loudestAt(200, 200);
    n.prune(2);
    return heard === 'horn' && far === null && n.list.length === 1 ? `들림 ${heard}, 2초 후 남은 소음 ${n.list.length}` : false;
  });

  test('소음: 상한 초과 시 오래된 것부터 버림 (메모리 일정)', () => {
    const n = new NoiseSystem(16);
    for (let i = 0; i < 500; i++) n.emit(i * 0.01, i, i, 5, 'x', 10, `k${i}`);
    return n.list.length === 16 && n.list[0].key === 'k484';
  });

  test('GameSim: 달리기·경적·공격이 소음을 만들고 걷기는 만들지 않음', () => {
    const { sim, adv } = makeSim3();
    sim.spawn(1, 'A', 'busan', 'athlete');
    const c = sim.core.chars.get(1)!;
    adv(0.1, dt => sim.applyInput(1, { seq: 1, mx: 1, my: 0, run: false, aim: 0 }, dt));
    const walkNoise = sim.core.noise.list.filter(x => x.kind === 'run').length;
    adv(0.3, dt => sim.applyInput(1, { seq: 1, mx: 1, my: 0, run: true, aim: 0 }, dt));
    const runNoise = sim.core.noise.list.filter(x => x.kind === 'run').length;
    c.attackReadyAt = 0;
    sim.handleAction(1, { k: 'attack', aim: 0 });
    const melee = sim.core.noise.list.some(x => x.kind === 'melee' && x.r === BAL.noise.melee);
    return walkNoise === 0 && runNoise === 1 && melee ? `달리기 r=${BAL.noise.run}, 근접 r=${BAL.noise.melee}` : false;
  });

  test('GameSim: 활성 청크는 접속 중·생존 플레이어 기준 (끊김·사망 제외)', () => {
    const { sim, adv } = makeSim3();
    sim.spawn(1, 'A', 'busan', 'athlete');
    adv(0.6);
    const on = sim.core.active.hotChunks;
    sim.setConnected(1, false);
    adv(0.6);
    const off = sim.core.active.hotChunks;
    return on > 0 && off === 0 ? `접속 ${on} → 끊김 ${off}` : false;
  });

  test('GameSim: 차량 주행·경적 소음 (반경은 속도 비례)', () => {
    const { sim, adv } = makeSim3();
    sim.spawn(1, 'A', 'busan', 'mechanic');
    const c = sim.core.chars.get(1)!;
    c.x = 40.5; c.y = 59.4;
    const v = [...sim.core.vehicles.values()].find(v => v.def.id === 'sedan')!;
    v.fuel = 30; v.hp = v.hpMax;
    const r = sim.handleAction(1, { k: 'enterVehicle', vehicle: v.id });
    if (!r.ok) return `탑승 실패 ${r.msg}`;
    adv(1.5, dt => sim.applyInput(1, { seq: 1, mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 0 }, dt));
    const vn = sim.core.noise.list.find(x => x.kind === 'vehicle');
    sim.handleAction(1, { k: 'horn' });
    const hn = sim.core.noise.list.find(x => x.kind === 'horn');
    return !!vn && vn.r > BAL.noise.vehicleBase && hn?.r === BAL.noise.horn ? `주행 r=${vn.r.toFixed(1)}, 경적 r=${hn?.r}` : false;
  });

  return out;
}

export function stepIITests(): R[] {
  const out: R[] = [];
  const test = (name: string, fn: () => string | boolean | void) => {
    try { const r = fn(); const bad = r === false || (typeof r === 'string' && r.startsWith('✗')); out.push({ name, ok: !bad, detail: typeof r === 'string' ? r : undefined }); }
    catch (e) { out.push({ name, ok: false, detail: String((e as Error)?.stack || e).slice(0, 400) }); }
  };
  const mk = () => { const s = makeSim3({ disasters: true }); return { ...s, mgr: s.sim.disasters! }; };
  const tile = (sim: GameSim, x: number, y: number) => sim.core.get(x, y);

  test('재난 수명주기: 예고 → 발생 → 확산 → 약화 → 종료 (서버 시간 기준)', () => {
    const { mgr, adv } = mk();
    const d = mgr.create('heatwave', { region: 'busan', x: 50, y: 50, warn: 5, dur: 40, mag: 1 })!;
    const seen: string[] = [];
    const note = () => { const ph = mgr.phaseOf(d); if (seen[seen.length - 1] !== ph) seen.push(ph); };
    note();
    for (let i = 0; i < 50; i++) { adv(1); note(); }
    return seen.join('→') === 'warn→active→spread→weaken→ended' ? seen.join('→') : `✗ 순서 ${seen.join('→')}`;
  });

  test('재난 수명주기: 예고 단계에는 효과 없음, 발생 후 구역 효과 적용', () => {
    const { mgr, adv, sim } = mk();
    mgr.create('heatwave', { region: 'busan', x: 50, y: 50, warn: 5, dur: 60, mag: 2 });
    const before = sim.core.env.zone(50, 50).thirst;
    adv(9);
    const after = sim.core.env.zone(50, 50).thirst, far = sim.core.env.zone(50 + 400, 50).thirst;
    return before === 1 && after > 1.5 && far === 1 ? `갈증 배율 예고 ${before} → 발생 ${after.toFixed(2)} (범위 밖 ${far})` : false;
  });

  test('쓰나미: 바다에서 이어진 해안 지면만 침수, 산맥 너머·원형 범위 바깥은 안전', () => {
    const { mgr, adv, sim } = mk();
    const d = mgr.create('tsunami', { region: 'busan', x: 130, y: 110, warn: 2, dur: 60, mag: 2 })!;
    adv(12);
    const coastFlooded = [tile(sim, 130, 99), tile(sim, 120, 98)].every(t => t === T.FLOOD || t === T.SHALLOW);
    const behindRidge = tile(sim, 130, 92);
    return coastFlooded && behindRidge === T.GRASS && d.floodIdx.size > 50 ? `침수 ${d.floodIdx.size}칸, 산맥 너머 (130,92)=풀밭` : `✗ 해안 ${tile(sim, 130, 99)}/${tile(sim, 120, 98)} 산맥너머 ${behindRidge} 침수 ${d.floodIdx.size}`;
  });

  test('쓰나미: 종료 후 침수가 빠지고 원래 지형 복원 (영구 손상 없음)', () => {
    const { mgr, adv, sim } = mk();
    mgr.create('tsunami', { region: 'busan', x: 130, y: 110, warn: 2, dur: 30, mag: 2 });
    adv(40);
    const c = mgr.mut.counts();
    return tile(sim, 130, 99) === T.GRASS && c.flood + c.shallow === 0 ? '복원됨' : `✗ 남은 침수 ${c.flood + c.shallow}, (130,99)=${tile(sim, 130, 99)}`;
  });

  test('쓰나미 파도: 해안 생존자 피해, 내륙 생존자 무피해, 차량 내구도 감소', () => {
    const { mgr, adv, sim } = mk();
    sim.spawn(1, 'A', 'busan', 'athlete'); sim.spawn(2, 'B', 'busan', 'athlete');
    const a = sim.core.chars.get(1)!, b = sim.core.chars.get(2)!;
    a.x = 130.5; a.y = 98.5; b.x = 30.5; b.y = 45.5;
    const v = [...sim.core.vehicles.values()].find(v => v.def.id === 'sedan')!;
    v.st.x = 125.5; v.st.y = 98.3; const vhp0 = v.hp = v.hpMax;
    mgr.create('tsunami', { region: 'busan', x: 130, y: 110, warn: 1, dur: 60, mag: 2 });
    adv(6, () => { a.gotInput = true; b.gotInput = true; });
    return a.hp < 80 && b.hp === 100 && v.hp < vhp0 ? `해안 ${Math.round(a.hp)} · 내륙 ${Math.round(b.hp)} · 차량 ${Math.round(v.hp)}/${vhp0}` : `✗ 해안 ${a.hp} 내륙 ${b.hp} 차량 ${v.hp}`;
  });

  test('겹친 재난: 한 재난이 끝나도 다른 재난의 침수는 유지', () => {
    const { mgr, adv, sim } = mk();
    const d1 = mgr.create('flood', { region: 'busan', x: 130, y: 105, warn: 1, dur: 200, mag: 2 })!;
    d1.def = { ...d1.def, effects: [{ type: 'flood', mode: 'coastal', depth: 6, recede: true }] } as any;
    mgr.create('tsunami', { region: 'busan', x: 130, y: 110, warn: 1, dur: 25, mag: 1 });
    adv(15);
    const shared = [...d1.floodIdx].filter(i => mgr.mut.temp.get(i)!.length >= 2).length;
    adv(20);
    const stillFlooded = [...d1.floodIdx].every(i => { const t = sim.core.get(i % 1920, Math.floor(i / 1920)); return t === T.FLOOD || t === T.SHALLOW; });
    return shared > 0 && stillFlooded && d1.floodIdx.size > 0 ? `공유 칸 ${shared}, 쓰나미 종료 후 홍수 칸 ${d1.floodIdx.size} 유지` : `✗ shared ${shared} still ${stillFlooded}`;
  });

  test('도로 손상: 균열은 통행 불가 → 응급 복구 시간 후 원래 도로', () => {
    const { mgr, adv, sim } = mk();
    const d = mgr.create('sinkhole', { region: 'busan', x: 80, y: 61, warn: 1, dur: 8, mag: 3 })!;
    adv(3);
    const cracked = [...d.blockIdx].length;
    const anyCrack = [...d.blockIdx].every(i => sim.core.get(i % 1920, Math.floor(i / 1920)) === T.CRACK);
    adv(DCFG.limits.repairSec[1] + 5);
    const restored = [...mgr.mut.base.entries()].filter(([i]) => d.blockIdx.has(i) || true).every(([i, b]) => sim.core.get(i % 1920, Math.floor(i / 1920)) === b || mgr.mut.perm.has(i));
    return cracked > 0 && anyCrack && restored && mgr.mut.road.size === 0 ? `균열 ${cracked}칸 → 복구 완료` : `✗ 균열 ${cracked} crack ${anyCrack} restored ${restored} road ${mgr.mut.road.size}`;
  });

  test('산사태: 산지 옆 도로에 토사(차량 불가·도보 가능), 산지 밖 도로는 무사, 복구 후 통행', () => {
    const { mgr, adv, sim } = mk();
    const d = mgr.create('landslide', { region: 'busan', x: 50, y: 60, warn: 1, dur: 10, mag: 3 })!;
    adv(2);
    const blocked = [...d.blockIdx].map(i => [i % 1920, Math.floor(i / 1920)]);
    const nearSlope = blocked.every(([x]) => x >= 36 && x <= 64);
    const rubble = blocked.length > 0 && blocked.every(([x, y]) => sim.core.get(x, y) === T.RUBBLE);
    adv(DCFG.limits.repairSec[1] + 5);
    return rubble && nearSlope && mgr.mut.road.size === 0 ? `토사 ${blocked.length}칸 (산지 옆) → 복구` : `✗ rubble ${rubble} nearSlope ${nearSlope} n ${blocked.length}`;
  });

  test('지진 붕괴: 건물 안 생존자 큰 피해, 개활지 생존자 무피해, 잔해는 종료 후에도 유지', () => {
    const { mgr, adv, sim } = mk();
    const def = DISASTERS.earthquake;
    const saved = def.effects;
    def.effects = [{ type: 'shake' }, { type: 'collapse', chance: 1, dmg: 35 }];
    try {
      sim.spawn(1, 'A', 'busan', 'athlete'); sim.spawn(2, 'B', 'busan', 'athlete');
      const a = sim.core.chars.get(1)!, b = sim.core.chars.get(2)!;
      a.x = 30.5; a.y = 24.5; b.x = 70.5; b.y = 40.5;
      const d = mgr.create('earthquake', { region: 'busan', x: 30, y: 30, warn: 1, dur: 15, mag: 2 })!;
      adv(3);
      const ahp = a.hp, bhp = b.hp;
      adv(20);
      const rubble = [...d.damageIdx].filter(i => sim.core.get(i % 1920, Math.floor(i / 1920)) === T.RUBBLE).length;
      const damaged = sim.core.containers.filter(c => c.damaged).length;
      return ahp < 75 && bhp === 100 && rubble > 0 && d.stats.collapsed === 1 && damaged > 0 ? `실내 ${Math.round(ahp)} · 개활지 ${bhp} · 잔해 ${rubble}칸 유지 · 손상 상자 ${damaged}` : `✗ a ${ahp} b ${bhp} rubble ${rubble} col ${d.stats.collapsed}`;
    } finally { def.effects = saved; }
  });

  test('산불: 숲에서 번지고 도로는 타지 않음, 불 위 생존자 피해(소방관은 덜), 끝나면 불탄 땅(영구)', () => {
    const { mgr, adv, sim } = mk();
    sim.spawn(1, 'A', 'busan', 'athlete'); sim.spawn(2, 'F', 'busan', 'firefighter');
    const a = sim.core.chars.get(1)!, f = sim.core.chars.get(2)!;
    const d = mgr.create('wildfire', { region: 'busan', x: 70, y: 75, warn: 1, dur: 40, mag: 3 })!;
    adv(6);
    const burning = [...d.fire!.burning.keys()];
    if (!burning.length) return '불씨 없음';
    const [bx, by] = [burning[0] % 1920, Math.floor(burning[0] / 1920)];
    a.x = bx + 0.5; a.y = by + 0.5; f.x = bx + 0.5; f.y = by + 0.5;
    const h0a = a.hp, h0f = f.hp;
    adv(2, () => { a.gotInput = true; f.gotInput = true; });
    const lossA = h0a - a.hp, lossF = h0f - f.hp;
    const roadsSafe = [...d.fire!.burned, ...d.fire!.burning.keys()].every(i => { const g = mgr.mut.baseAt(i % 1920, Math.floor(i / 1920)); return g === T.FOREST || g === T.GRASS || g === T.FARM || g === T.MOUNTAIN; });
    adv(60);
    const burnt = [...d.fire!.burned].filter(i => sim.core.get(i % 1920, Math.floor(i / 1920)) === T.BURNT).length;
    return lossA > 0 && lossF < lossA && roadsSafe && burnt > 0 && mgr.mut.counts().fire === 0 ? `피해 일반 ${lossA.toFixed(1)} / 소방관 ${lossF.toFixed(1)}, 불탄 땅 ${burnt}칸` : `✗ lossA ${lossA} lossF ${lossF} roads ${roadsSafe} burnt ${burnt}`;
  });

  test('폭염: 실외는 갈증·체온 크게, 실내는 완화', () => {
    const { mgr, adv, sim } = mk();
    sim.spawn(1, 'A', 'busan', 'athlete'); sim.spawn(2, 'B', 'busan', 'athlete');
    const a = sim.core.chars.get(1)!, b = sim.core.chars.get(2)!;
    a.x = 50.5; a.y = 45.5; b.x = 30.5; b.y = 24.5; // b 는 건물 안
    mgr.create('heatwave', { region: 'busan', x: 40, y: 40, warn: 1, dur: 200, mag: 3 });
    const wa = a.water, wb = b.water;
    adv(60, () => { a.gotInput = true; b.gotInput = true; });
    const da = wa - a.water, db = wb - b.water;
    return da > db * 1.3 && a.temp > b.temp ? `수분 감소 실외 ${da.toFixed(1)} / 실내 ${db.toFixed(1)}, 체온 ${a.temp.toFixed(1)} / ${b.temp.toFixed(1)}` : `✗ da ${da} db ${db} temp ${a.temp} ${b.temp}`;
  });

  test('폭설: 실외 보행 속도·차량 접지력 감소 (클라이언트 예측과 같은 sm)', () => {
    const { mgr, adv, sim } = mk();
    sim.spawn(1, 'A', 'busan', 'athlete');
    const a = sim.core.chars.get(1)!;
    a.x = 50.5; a.y = 45.5;
    adv(0.2); const sm0 = a.sm;
    mgr.create('blizzard', { region: 'busan', x: 50, y: 50, warn: 1, dur: 120, mag: 2 });
    adv(6);
    const grip = sim.core.env.gripAt(50, 61);
    return a.sm < sm0 * 0.85 && grip < 0.7 ? `sm ${sm0} → ${a.sm}, 접지력 ${grip.toFixed(2)}` : `✗ sm ${sm0}->${a.sm} grip ${grip}`;
  });

  test('정전(전국): 주유기 작동 중지, 종료 후 복구', () => {
    const { mgr, adv, sim } = mk();
    mgr.create('blackout', { warn: 1, dur: 20 });
    adv(3);
    const off = !sim.core.env.pumpsWork() && mgr.flags.blackout;
    adv(25);
    return off && sim.core.env.pumpsWork() ? '정전 → 복구' : false;
  });

  test('식량 부족: 새로 여는 상자의 음식 가중치 절반, 이미 가진 음식은 그대로', () => {
    const { mgr, adv, sim } = mk();
    sim.spawn(1, 'A', 'busan', 'farmer');
    const a = sim.core.chars.get(1)!;
    giveItem(sim.core, a, 'canned', 2);
    const have = a.inv.reduce((n, s) => n + (s?.id === 'canned' ? s.q : 0), 0);
    mgr.create('famine', { warn: 1, dur: 100 });
    adv(3);
    const mul = sim.core.env.lootMul(10, 10, 'canned'), water = sim.core.env.lootMul(10, 10, 'bandage');
    const have2 = a.inv.reduce((n, s) => n + (s?.id === 'canned' ? s.q : 0), 0);
    void rollLoot;
    return mul === 0.5 && water === 1 && have === have2 ? `음식 ×${mul}, 의료품 ×${water}, 보유 통조림 ${have2} 유지` : false;
  });

  test('연쇄 재난: 깊이 제한·같은 종류 반복 금지·지역 조건(쓰나미는 해안만)', () => {
    const { mgr } = mk();
    const root = mgr.create('earthquake', { region: 'busan', x: 50, y: 50, warn: 1, dur: 20 })!;
    const c1 = mgr.spawnChain('tsunami', root);
    const c2 = c1 ? mgr.spawnChain('blackout', c1) : null; // 깊이 2 허용
    const c3 = c2 ? mgr.spawnChain('famine', c2) : null; // 깊이 3 → 차단
    const cyc = c1 ? mgr.spawnChain('earthquake', c1) : 'x'; // 조상과 같은 종류 → 차단
    const fakeInland = { ...root, region: 'daegu', ancestry: [] as string[], depth: 0, def: root.def };
    const inland = mgr.spawnChain('tsunami', fakeInland as any); // 대구는 해안 아님 → 차단
    return !!c1 && !!c2 && c3 === null && cyc === null && inland === null ? `생성 ${mgr.chainsSpawned}, 차단 ${mgr.chainsBlocked}` : `✗ c1 ${!!c1} c2 ${!!c2} c3 ${c3} cyc ${cyc} inland ${inland}`;
  });

  test('연쇄 재난: 같은 지역 같은 재난은 새로 만들지 않고 강화', () => {
    const { mgr } = mk();
    const t = mgr.create('typhoon', { region: 'busan', x: 50, y: 50, warn: 1, dur: 60, mag: 1 })!;
    const fl = mgr.create('flood', { region: 'busan', x: 50, y: 50, warn: 1, dur: 60, mag: 1 })!;
    const end0 = fl.endAt, n0 = mgr.list.length;
    const r = mgr.spawnChain('flood', t);
    return r === null && mgr.list.length === n0 && fl.endAt > end0 && fl.mag === 2 ? `기존 홍수 강화: 규모 ${fl.mag}, 종료 +${(fl.endAt - end0).toFixed(0)}초` : false;
  });

  test('연쇄 재난: 무한 연쇄 없음 (지진·태풍·폭염을 반복 실행해도 깊이 ≤ 제한)', () => {
    const { mgr, adv } = mk();
    for (let k = 0; k < 6; k++) { mgr.create(['earthquake', 'typhoon', 'heatwave'][k % 3], { region: 'busan', x: 50, y: 50, warn: 1, dur: 30 }); adv(40); }
    adv(120);
    const maxDepth = mgr.maxDepthSeen;
    return mgr.chainsSpawned > 0 && maxDepth <= DCFG.limits.chainMaxDepth && mgr.active().length === 0 ? `생성 ${mgr.createdTotal} (연쇄 ${mgr.chainsSpawned}, 차단 ${mgr.chainsBlocked}), 최대 깊이 ${maxDepth}` : `✗ depth ${maxDepth} active ${mgr.active().length}`;
  });

  test('재현성: 같은 시드·같은 입력이면 같은 재난 결과', () => {
    const run = () => { const { mgr, adv } = mk(); const d = mgr.create('tsunami', { region: 'busan', x: 130, y: 110, warn: 1, dur: 30 })!; adv(10); return `${d.r.toFixed(3)}|${d.mag}|${d.floodIdx.size}|${[...d.floodIdx].slice(0, 20).join(',')}`; };
    const a = run(), b = run();
    return a === b ? a.split('|').slice(0, 3).join(' / ') : false;
  });

  test('경보 대상: 범위 근처 플레이어만 지역 경보, 전국 재난은 모두', () => {
    const { mgr } = mk();
    const d = mgr.create('flood', { region: 'busan', x: 50, y: 50, warn: 10, dur: 30, mag: 1 })!;
    const g = mgr.create('comms', { warn: 10, dur: 30 })!;
    const near = mgr.alertsFor(55, 55, true), far = mgr.alertsFor(55 + d.r * 3, 55, true);
    return near.includes(d.id) && near.includes(g.id) && !far.includes(d.id) && far.includes(g.id) ? '지역/전국 경보 구분' : false;
  });

  test('공용 진행 단계 식: phaseAt 경계값', () => {
    const t = { warnAt: 0, startAt: 10, spreadAt: 15, weakenAt: 40, endAt: 50 };
    return [phaseAt(t, 9.99), phaseAt(t, 10), phaseAt(t, 15), phaseAt(t, 40), phaseAt(t, 50)].join(',') === 'warn,active,spread,weaken,ended';
  });

  test('도로 장애물 상한: 교통망 마비를 반복해도 전체 상한 이하', () => {
    const { mgr, adv } = mk();
    for (let k = 0; k < 30; k++) { mgr.create('traffic', { region: 'busan', x: 100, y: 61, warn: 1, dur: 5, mag: 3 }); adv(2); }
    return mgr.mut.road.size <= DCFG.limits.roadObstacleCap && mgr.mut.road.size <= DCFG.limits.regionObstacleCap ? `장애물 ${mgr.mut.road.size}칸 (지역 상한 ${DCFG.limits.regionObstacleCap})` : false;
  });

  return out;
}

export function stepIIITests(): R[] {
  const out: R[] = [];
  const test = (name: string, fn: () => string | boolean | void) => {
    try { const r = fn(); const bad = r === false || (typeof r === 'string' && r.startsWith('✗')); out.push({ name, ok: !bad, detail: typeof r === 'string' ? r : undefined }); }
    catch (e) { out.push({ name, ok: false, detail: String((e as Error)?.stack || e).slice(0, 400) }); }
  };
  const mk = () => { const s = makeSim3({ disasters: true, director: true }); s.sim.spawn(1, 'A', 'busan', 'athlete'); s.sim.spawn(2, 'B', 'busan', 'doctor'); return { ...s, mgr: s.sim.disasters! }; };
  // 긴 실행 1회를 여러 검사에서 공유 (25분, 1초마다 표본)
  type Sample = { t: number; active: number; perRegion: number; ids: string[] };
  let long: { samples: Sample[]; created: { t: number; id: string; forced: boolean; depth: number; region: string | null; mag: number }[]; maxActive: number } | null = null;
  const runLong = () => {
    if (long) return long;
    const { mgr, adv, sim, getNow } = mk();
    const created: { t: number; id: string; forced: boolean; depth: number; region: string | null; mag: number }[] = [];
    const seen = new Set<number>();
    const samples: Sample[] = [];
    let maxActive = 0;
    for (let s = 0; s < 1500; s++) {
      adv(1, () => { for (const c of sim.core.chars.values()) { c.gotInput = true; c.food = 100; c.water = 100; c.hp = Math.max(c.hp, 60); } });
      for (const d of mgr.list) if (!seen.has(d.id)) { seen.add(d.id); created.push({ t: d.warnAt, id: d.def.id, forced: d.forced, depth: d.depth, region: d.region, mag: d.mag }); }
      const act = mgr.active();
      maxActive = Math.max(maxActive, act.length);
      samples.push({ t: getNow(), active: act.length, perRegion: act.filter(d => d.region === 'busan').length, ids: act.map(d => d.def.id) });
    }
    long = { samples, created, maxActive };
    return long;
  };

  test('디렉터: 첫 재난은 firstAt 이후, 초반(0~3분)은 위험도 1 이하·연쇄 없음', () => {
    const L2 = runLong();
    const first = L2.created[0];
    const early = L2.created.filter(c => c.t < 180);
    const sevOk = early.every(c => (DCFG.severity[c.id] ?? 2) <= 1 && c.depth === 0);
    return first && first.t >= DCFG.director.firstAt && sevOk ? `첫 재난 ${first.t.toFixed(0)}초 ${first.id}, 초반 ${early.length}건` : `✗ first ${first?.t} ${first?.id} early ${early.map(c => c.id + '@' + c.t.toFixed(0)).join(',')}`;
  });

  test('디렉터: 동시 재난 ≤ 상한, 지역당 ≤ 상한 (연쇄 포함, 25분 내내)', () => {
    const L2 = runLong();
    const badA = L2.samples.filter(s => s.active > DCFG.limits.maxConcurrent).length;
    const badR = L2.samples.filter(s => s.perRegion > DCFG.limits.maxPerRegion).length;
    return badA === 0 && badR === 0 && L2.maxActive >= 2 ? `최대 동시 ${L2.maxActive}, 생성 ${L2.created.length}건` : `✗ 초과 ${badA}/${badR} 최대 ${L2.maxActive}`;
  });

  test('디렉터: 시간이 지날수록 강해짐 (후반 평균 위험도·동시 수 > 초반)', () => {
    const L2 = runLong();
    const sev = (a: typeof L2.created) => a.reduce((x, c) => x + (DCFG.severity[c.id] ?? 2) + c.mag, 0) / Math.max(1, a.length);
    const early = L2.created.filter(c => c.t < 600), late = L2.created.filter(c => c.t >= 900);
    const actE = L2.samples.filter(s => s.t < 600).reduce((a, s) => a + s.active, 0) / 600;
    const actL = L2.samples.filter(s => s.t >= 900).reduce((a, s) => a + s.active, 0) / Math.max(1, L2.samples.filter(s => s.t >= 900).length);
    return sev(late) > sev(early) && actL > actE ? `위험도+규모 평균 초반 ${sev(early).toFixed(2)} → 후반 ${sev(late).toFixed(2)}, 평균 동시 ${actE.toFixed(2)} → ${actL.toFixed(2)}` : `✗ ${sev(early)} ${sev(late)} ${actE} ${actL}`;
  });

  test('디렉터: 구현된 재난만 후보 (NPC 시스템이 꺼진 방에서는 NPC 등장 재난 제외), 랜덤 발생은 forced=false', () => {
    const L2 = runLong();
    const spawnTypes = Object.values(DISASTERS).filter(d => d.effects.some(e => e.type === 'spawn')).map(d => d.id);
    const { mgr } = mk();
    const npcReady = mgr.effects.has('spawn');
    const bad = L2.created.filter(c => c.depth === 0 && (!npcReady && spawnTypes.includes(c.id)));
    return bad.length === 0 && L2.created.every(c => !c.forced) ? `발생 종류 ${[...new Set(L2.created.map(c => c.id))].join(',')}` : `✗ ${bad.map(c => c.id).join(',')}`;
  });

  test('디렉터: 같은 지역 재사용 대기 (지역 재난 간격 ≥ regionCooldown, 연쇄 제외)', () => {
    const L2 = runLong();
    const reg = L2.created.filter(c => c.region === 'busan' && c.depth === 0);
    let minGap = 1e9;
    for (let i = 1; i < reg.length; i++) minGap = Math.min(minGap, reg[i].t - reg[i - 1].t);
    return reg.length < 2 || minGap >= DCFG.limits.regionCooldown - 0.01 ? `부산 지역 재난 ${reg.length}건, 최소 간격 ${reg.length < 2 ? '-' : minGap.toFixed(0)}초` : `✗ 최소 간격 ${minGap}`;
  });

  test('디렉터: 재현성 (같은 시드·같은 입력 → 같은 재난 순서)', () => {
    const seq = () => { const { mgr, adv } = mk(); adv(700); return mgr.list.map(d => `${d.def.id}@${d.warnAt.toFixed(1)}`).join(','); };
    const a = seq(), b = seq();
    return a === b && a.length > 0 ? a.slice(0, 120) : `✗ ${a.slice(0, 80)} / ${b.slice(0, 80)}`;
  });

  test('디렉터 공정성: 최근 재난에 많이 노출된 생존자의 지역은 가중치 감소', () => {
    const { mgr, setNow } = mk();
    setNow(700);
    const st = mgr.director.step(700);
    const w0 = mgr.director.candidates(700, st).filter(c => c.region === 'busan').reduce((a, c) => a + c.weight, 0);
    mgr.exposure.set(1, [{ at: 650, sev: 3 }, { at: 680, sev: 3 }]);
    const w1 = mgr.director.candidates(700, st).filter(c => c.region === 'busan').reduce((a, c) => a + c.weight, 0);
    return w1 < w0 * 0.5 ? `부산 가중치 ${w0.toFixed(2)} → ${w1.toFixed(2)}` : `✗ ${w0} ${w1}`;
  });

  test('디렉터: 서버 틱 부하가 높으면 새 재난 보류', () => {
    const { mgr, adv } = mk();
    mgr.director.lastTickMs = 80;
    adv(400, () => { mgr.director.lastTickMs = 80; });
    return mgr.createdTotal === 0 && mgr.director.skippedLoad > 0 ? `보류 ${mgr.director.skippedLoad}회` : `✗ created ${mgr.createdTotal}`;
  });

  test('지역 위험도: 진행 중 재난이 걸친 지역만 표시', () => {
    const { mgr } = mk();
    const r0 = mgr.director.regionRisk();
    mgr.create('tsunami', { region: 'busan', x: 130, y: 110, warn: 10, dur: 60, mag: 2 });
    const r1 = mgr.director.regionRisk();
    return Object.keys(r0).length === 0 && r1.busan === 3 ? `부산 ${r1.busan}` : `✗ ${JSON.stringify(r0)} ${JSON.stringify(r1)}`;
  });

  return out;
}

export function stepIVTests(): R[] {
  const out: R[] = [];
  const test = (name: string, fn: () => string | boolean | void) => {
    try { const r = fn(); const bad = r === false || (typeof r === 'string' && r.startsWith('✗')); out.push({ name, ok: !bad, detail: typeof r === 'string' ? r : undefined }); }
    catch (e) { out.push({ name, ok: false, detail: String((e as Error)?.stack || e).slice(0, 400) }); }
  };
  /** NPC 켠 시뮬레이션 (자연 발생은 끔 — 각 테스트가 직접 배치) */
  const mk = (o: Record<string, unknown> = {}) => {
    const s = makeSim3({ disasters: true, npcs: true, ambientNpcs: false, ...o });
    return { ...s, npcs: s.sim.npcs!, mgr: s.sim.disasters! };
  };
  const keep = (sim: GameSim) => () => { for (const c of sim.core.chars.values()) { c.gotInput = true; c.food = 100; c.water = 100; } };
  const spawnP = (sim: GameSim, pid: number, x: number, y: number, prof = 'athlete') => { sim.spawn(pid, `P${pid}`, 'busan', prof as any); const c = sim.core.chars.get(pid)!; c.x = x; c.y = y; return c; };

  test('좀비: 시야 안 생존자 추적 → 근접 공격(피해·감염)', () => {
    const { sim, adv, npcs } = mk();
    const c = spawnP(sim, 1, 60.5, 45.5);
    const z = npcs.spawn('zombie', 66.5, 45.5)!;
    const hp0 = c.hp;
    adv(6, keep(sim));
    return c.hp < hp0 && c.infection > 0 && npcs.stats.bites > 0 ? `체력 ${hp0}→${Math.round(c.hp)}, 감염 ${c.infection.toFixed(1)}, 물림 ${npcs.stats.bites} (상태 ${z.state})` : `✗ hp ${c.hp} inf ${c.infection} st ${z.state} d ${Math.hypot(z.x - c.x, z.y - c.y).toFixed(1)}`;
  });

  test('좀비: 벽 너머 생존자는 보지 못함 (시야 차단)', () => {
    const { sim, adv, npcs } = mk();
    const c = spawnP(sim, 1, 30.5, 23.5); // 건물 안 (북쪽 벽 y=20)
    const z = npcs.spawn('zombie', 30.5, 15.5)!;
    adv(3, keep(sim));
    return z.target === null && z.state !== 'chase' && z.state !== 'attack' ? `상태 ${z.state}` : `✗ ${z.state} target ${z.target}`;
  });

  test('좀비: 소음(경적·총성)을 듣고 조사하러 이동', () => {
    const { sim, adv, npcs } = mk();
    const c = spawnP(sim, 1, 30.5, 23.5);
    const z = npcs.spawn('zombie', 70.5, 45.5)!;
    const d0 = Math.hypot(z.x - 30.5, z.y - 23.5);
    sim.core.noise.emit(sim.core.now(), 30.5, 31.5, 50, 'horn', 3, 'test');
    adv(4, keep(sim));
    const d1 = Math.hypot(z.x - 30.5, z.y - 23.5);
    void c;
    return z.state === 'investigate' && d1 < d0 - 4 ? `조사 이동 ${d0.toFixed(1)} → ${d1.toFixed(1)}타일` : `✗ ${z.state} ${d0.toFixed(1)}→${d1.toFixed(1)}`;
  });

  test('좀비 경로: 벽을 돌아 문으로 들어와 실내 생존자에게 도달 (A*)', () => {
    const { sim, adv, npcs } = mk();
    const c = spawnP(sim, 1, 30.5, 26.5);
    c.indoor = true;
    const z = npcs.spawn('zombie', 30.5, 34.5)!; // 문(30,30) 바깥 남쪽 — 직선은 문으로 열려 있음 → 더 어려운 동쪽 출발
    z.x = 45.5; z.y = 25.5; npcs.grid.update(z);
    z.target = 1; z.state = 'chase'; z.lostAt = sim.core.now() + 100;
    adv(14, keep(sim));
    const inside = z.x > 20 && z.x < 40 && z.y > 20 && z.y < 30;
    return inside && sim.core.perf.pathReq >= 0 && npcs.stats.pathFail === 0 ? `실내 도달 (${z.x.toFixed(1)},${z.y.toFixed(1)}), 체력 ${Math.round(c.hp)}` : `✗ (${z.x.toFixed(1)},${z.y.toFixed(1)}) ${z.state} fail ${npcs.stats.pathFail}`;
  });

  test('PvE: 근접 공격으로 좀비 처치 → 전리품 정확히 1회, 처치 경험치', () => {
    const { sim, adv, npcs } = mk();
    const c = spawnP(sim, 1, 60.5, 45.5, 'soldier');
    const z = npcs.spawn('zombie', 61.6, 45.5)!;
    z.def = { ...z.def, drops: [['cloth', 9, 1, 1]] }; // 드롭 확정
    const xp0 = c.skills.combat.xp + c.skills.combat.lv * 1000;
    let swings = 0;
    for (let i = 0; i < 40 && z.state !== 'dead'; i++) { c.attackReadyAt = 0; sim.handleAction(1, { k: 'attack', aim: Math.atan2(z.y - c.y, z.x - c.x) }); swings++; adv(0.1, keep(sim)); }
    const drops1 = sim.core.drops.size;
    npcs.kill(z, c); npcs.damage(z, 100, c); // 이미 죽은 대상: 다시 드롭하면 안 됨
    const drops2 = sim.core.drops.size;
    const xp1 = c.skills.combat.xp + c.skills.combat.lv * 1000;
    return z.state === 'dead' && drops1 === 1 && drops2 === 1 && xp1 > xp0 ? `${swings}회 공격, 드롭 ${drops2}개, 전투 경험치 +${(xp1 - xp0).toFixed(1)}` : `✗ st ${z.state} drops ${drops1}/${drops2} xp ${xp0}→${xp1}`;
  });

  test('처치 경험치 반복 감쇠: 같은 종류를 연속 처치하면 경험치 감소', () => {
    const { sim, npcs } = mk();
    const c = spawnP(sim, 1, 60.5, 45.5);
    const gains: number[] = [];
    for (let k = 0; k < 6; k++) {
      const z = npcs.spawn('zombie', 62.5, 45.5, { force: true })!;
      const before = c.skills.combat.xp + c.skills.combat.lv * 1000;
      npcs.kill(z, c);
      gains.push(c.skills.combat.xp + c.skills.combat.lv * 1000 - before);
    }
    return gains[5] < gains[0] * 0.8 ? `처치 경험치 ${gains.map(g => g.toFixed(1)).join(' → ')}` : `✗ ${gains.join(',')}`;
  });

  test('우호 NPC: 공격 대상이 아님, 의료진 치료(재사용 대기)·구조대원 구호품(1회)', () => {
    const { sim, npcs } = mk();
    const c = spawnP(sim, 1, 60.5, 45.5);
    const med = npcs.spawn('medic', 61.5, 45.5)!;
    const res = npcs.spawn('rescuer', 60.5, 46.6)!;
    c.attackReadyAt = 0;
    sim.handleAction(1, { k: 'attack', aim: 0 });
    const medHp = med.hp;
    c.hp = 40; c.bleed = 1; c.infection = 40;
    const r1 = sim.handleAction(1, { k: 'talk', npc: med.id });
    const hp1 = c.hp;
    const r2 = sim.handleAction(1, { k: 'talk', npc: med.id });
    const n0 = c.inv.filter(Boolean).length;
    const r3 = sim.handleAction(1, { k: 'talk', npc: res.id });
    const n1 = c.inv.filter(Boolean).length;
    const r4 = sim.handleAction(1, { k: 'talk', npc: res.id });
    return medHp === med.maxHp && r1.ok && hp1 > 40 && c.bleed === 0 && !r2.ok && r3.ok && n1 > n0 && !r4.ok ? `의료진 공격 무효, 치료 체력 40→${Math.round(hp1)}, 재사용 대기 거부, 구호품 +${n1 - n0}칸, 2회차 거부` : `✗ medHp ${med.hp} r1 ${r1.ok} hp ${hp1} r2 ${r2.ok} r3 ${r3.ok} ${n0}->${n1} r4 ${r4.ok}`;
  });

  test('상호작용 서버 검증: 먼 NPC·없는 NPC·벽 너머 NPC 거부', () => {
    const { sim, npcs } = mk();
    spawnP(sim, 1, 30.5, 23.5);
    const far = npcs.spawn('medic', 50.5, 45.5)!;
    const wall = npcs.spawn('medic', 30.5, 18.5)!;
    const a = sim.handleAction(1, { k: 'talk', npc: far.id }), b = sim.handleAction(1, { k: 'talk', npc: 999 }), d = sim.handleAction(1, { k: 'talk', npc: wall.id });
    return !a.ok && !b.ok && !d.ok ? `${a.msg} / ${b.msg} / ${d.msg}` : `✗ ${a.ok} ${b.ok} ${d.ok}`;
  });

  test('차량 충돌: 달리는 차가 좀비를 치면 좀비 피해·처치, 차량 내구도 소폭 감소', () => {
    const { sim, adv, npcs } = mk();
    const c = spawnP(sim, 1, 39.5, 61.5);
    const v = [...sim.core.vehicles.values()].find(v => v.def.id === 'sedan')!;
    sim.handleAction(1, { k: 'enterVehicle', vehicle: v.id, seat: 0 });
    const zs = [0, 1, 2].map(k => npcs.spawn('zombie', 52.5 + k * 3, 61.5)!);
    const hp0 = v.hp;
    let seq = 1;
    adv(3, dt => { keep(sim)(); sim.applyInput(1, { seq: seq++, mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 0, brake: false } as any, dt); });
    const dead = zs.filter(z => z.state === 'dead' || z.hp < z.maxHp).length;
    return npcs.stats.vehicleHits > 0 && dead > 0 && v.hp < hp0 && v.hp > hp0 * 0.7 ? `충돌 ${npcs.stats.vehicleHits}회, 피해 입은 좀비 ${dead}, 차량 ${Math.round(hp0)}→${Math.round(v.hp)}` : `✗ hits ${npcs.stats.vehicleHits} dead ${dead} hp ${hp0}->${v.hp} c(${c.x.toFixed(1)}) v(${v.st.x.toFixed(1)}, sp ${v.st.v.toFixed(1)})`;
  });

  test('활성 등급: 생존자에게서 먼 NPC는 판단·이동 정지, 자연 발생 NPC는 멀면 정리', () => {
    const { sim, adv, npcs } = mk();
    spawnP(sim, 1, 30.5, 40.5);
    const far = npcs.spawn('zombie', 190.5, 70.5, { ambient: true })!;
    far.state = 'wander'; far.tx = 180; far.ty = 70;
    adv(1, keep(sim));
    const x0 = far.x;
    adv(3, keep(sim));
    const frozen = far.x === x0;
    adv(60, keep(sim));
    const gone = !npcs.npcs.has(far.id);
    return frozen && gone ? '정지 확인 → 45초 후 정리' : `✗ frozen ${frozen} gone ${gone} tier ${sim.core.active.tierAt(far.x, far.y)}`;
  });

  test('자연 발생: 시간이 지나면 생존자 주변(보이지 않는 고리)에 좀비 생성, 근처 상한 준수', () => {
    const { sim, adv, npcs } = mk({ ambientNpcs: true });
    const c = spawnP(sim, 1, 50.5, 45.5);
    adv(700, () => { keep(sim)(); c.hp = 100; c.infection = 0; c.bleed = 0; });
    const near: any[] = [];
    npcs.near(c.x, c.y, 45, near);
    const hostile = near.filter(n => n.state !== 'dead' && (n.def.ai === 'zombie' || n.def.hostile)).length;
    return npcs.stats.spawned > 0 && hostile <= 18 ? `생성 ${npcs.stats.spawned}, 처치/정리 ${npcs.stats.killed}/${npcs.stats.despawned}, 근처 적대 ${hostile}` : `✗ spawned ${npcs.stats.spawned} hostile ${hostile}`;
  });

  test('재난 NPC: 좀비 확산 재난이 범위 안 생존자 주변에 좀비를 만든다 (출처 표시·상한)', () => {
    const { sim, adv, npcs, mgr } = mk();
    spawnP(sim, 1, 50.5, 45.5);
    const d = mgr.create('zombie', { region: 'busan', x: 50, y: 45, warn: 1, dur: 60, mag: 2 })!;
    adv(3, keep(sim));
    const mine = [...npcs.npcs.values()].filter(n => n.src === d.id);
    return mine.length >= 4 && mine.length <= 40 && mgr.implemented(d.def) ? `재난 #${d.id} 좀비 ${mine.length}마리 (구현 목록에 spawn 포함)` : `✗ ${mine.length} impl ${mgr.implemented(d.def)}`;
  });

  test('약탈자: 사거리 안에서 총격(소음 발생), 무장 집단원은 방어구로 피해 감소', () => {
    const { sim, adv, npcs } = mk();
    const c = spawnP(sim, 1, 60.5, 45.5);
    const r = npcs.spawn('armed', 70.5, 45.5)!;
    adv(8, () => { keep(sim)(); c.hp = Math.max(c.hp, 50); });
    const armed = npcs.spawn('armed', 62.5, 45.5)!;
    const got = npcs.damage(armed, 20, c);
    return npcs.stats.shots > 0 && got < 20 ? `사격 ${npcs.stats.shots}회, 무장 피해 20→${got.toFixed(1)} (상태 ${r.state})` : `✗ shots ${npcs.stats.shots} got ${got}`;
  });

  test('차량 안 생존자: 좀비는 차체를 공격 (탑승자 직접 피해 없음)', () => {
    const { sim, adv, npcs } = mk();
    const c = spawnP(sim, 1, 39.5, 61.5);
    const v = [...sim.core.vehicles.values()].find(v => v.def.id === 'sedan')!;
    sim.handleAction(1, { k: 'enterVehicle', vehicle: v.id, seat: 0 });
    const hp0 = v.hp, chp = c.hp;
    npcs.spawn('zombie', v.st.x + 2.5, v.st.y + 2.2);
    adv(6, keep(sim));
    return v.hp < hp0 && c.hp === chp ? `차량 ${Math.round(hp0)}→${Math.round(v.hp)}, 탑승자 ${chp}` : `✗ v ${hp0}->${v.hp} c ${chp}->${c.hp}`;
  });

  test('밤: 좀비 시야·속도 증가', () => {
    const { sim, npcs, setNow } = mk();
    const z = npcs.spawn('zombie', 60.5, 45.5)!;
    const c = spawnP(sim, 1, 60.5 + 22, 45.5);
    const s = (npcs as any).sightOf(z, c);
    const sp = (npcs as any).speedOf({ ...z, state: 'chase' });
    // 밤으로 이동
    let nightAt = 0;
    for (let t = 0; t < 1800; t += 5) { setNow(t); if (sim.core.isNight()) { nightAt = t; break; } }
    const s2 = (npcs as any).sightOf(z, c), sp2 = (npcs as any).speedOf({ ...z, state: 'chase' });
    return nightAt > 0 && s2 > s && sp2 > sp ? `시야 ${s}→${s2}, 속도 ${sp}→${sp2} (밤 ${nightAt}초)` : `✗ night ${nightAt} ${s}->${s2} ${sp}->${sp2}`;
  });

  test('성능: 좀비 200마리 + 생존자 4명 — NPC 처리 시간', () => {
    const { sim, adv, npcs } = mk();
    const ps = [[50.5, 45.5], [70.5, 45.5], [50.5, 75.5], [30.5, 50.5]];
    ps.forEach(([x, y], i) => spawnP(sim, i + 1, x, y));
    for (let k = 0; k < 200; k++) npcs.spawn('zombie', 10.5 + (k % 20) * 4.3, 36.5 + Math.floor(k / 20) * 5.1, { force: true });
    const ms: number[] = [];
    for (let i = 0; i < 200; i++) { adv(0.05, () => { keep(sim)(); for (const c of sim.core.chars.values()) { c.hp = 100; c.infection = 0; } }); ms.push(sim.core.perf.npcMs); }
    ms.sort((a, b) => a - b);
    const avg = ms.reduce((a, b) => a + b, 0) / ms.length, p95 = ms[Math.floor(ms.length * 0.95)];
    return p95 < 8 ? `NPC ${npcs.count()}마리, 평균 ${avg.toFixed(2)}ms, p95 ${p95.toFixed(2)}ms, 최대 ${ms[ms.length - 1].toFixed(2)}ms` : `✗ avg ${avg} p95 ${p95}`;
  });

  return out;
}

if (/phase3\.test\.js$/.test(process.argv[1] ?? '')) {
  (async () => {
    const res: R[] = [...stepITests(), ...stepIITests(), ...stepIIITests(), ...stepIVTests()];
    let fail = 0;
    for (const r of res) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`); }
    console.log(`\nPhase 3 단위 테스트: ${res.length - fail}/${res.length} 통과`);
    process.exit(fail ? 1 : 0);
  })();
}
