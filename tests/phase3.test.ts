// Phase 3 단위 테스트 — 활성 청크·공간 격자·소음(3-i), 재난(3-ii~iii), NPC·전투(3-iv).
// 서버 없이 GameSim 을 가짜 월드로 돌린다. 실행: node build.mjs && node dist/tests/phase3.test.js
import { GameSim } from '../server/game/GameSim';
import { SpatialHash } from '../server/game/spatial';
import { ActiveArea, NoiseSystem } from '../server/game/ActiveArea';
import { BAL } from '../server/game/config';
import { CHUNK, CHUNKS_X } from '../shared/constants';
import { makeFakeWorld } from './game.test';

export type R = { name: string; ok: boolean; detail?: string };

export function makeSim3(opts: Record<string, unknown> = {}) {
  let now = 0;
  const world = makeFakeWorld();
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
    try { const r = fn(); out.push({ name, ok: r !== false, detail: typeof r === 'string' ? r : undefined }); }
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

if (/phase3\.test\.js$/.test(process.argv[1] ?? '')) {
  (async () => {
    const res: R[] = [...stepITests()];
    let fail = 0;
    for (const r of res) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`); }
    console.log(`\nPhase 3 단위 테스트: ${res.length - fail}/${res.length} 통과`);
    process.exit(fail ? 1 : 0);
  })();
}
