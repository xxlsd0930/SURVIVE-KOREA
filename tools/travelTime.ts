// 지역 간 실제 차량 이동 시간 측정 (Phase 2 지시서 12절).
// 최고속도로 나누지 않고, 실제 도로 경로를 따라 shared/vehicle.ts 의 stepVehicle(가속·감속·회전·지형 배율 포함)로
// 주행 시뮬레이션을 돌려 걸린 시간을 잰다. 목적지는 서울 통제센터 남쪽 게이트 앞(차량 접근 가능 지점).
// 사용: node dist/tools/travelTime.js [seed] [vehicleType]   (기본: 실제 지도, SK_REAL_MAP=0 이면 절차 생성)
import { generateMap, MapGen } from '../server/world/gen';
import { VEHICLES } from '../server/data';
import { TILES } from '../shared/tiles';
import { blockedAt } from '../shared/physics';
import { WORLD_W as W, WORLD_H as H, MAP_SCALE as S } from '../shared/constants';
import { stepVehicle, terrainSpeedMul, VehiclePhysDef, VehicleState, VehicleTuning, DEFAULT_TUNING } from '../shared/vehicle';

type Get = (x: number, y: number) => number;

function loadTuning(): VehicleTuning {
  try {
    // Game Agent 의 실제 운행 튜닝(밸런스 파일)을 그대로 쓴다. 없으면 shared 기본값.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('../server/game/VehicleSystem').TUNING as VehicleTuning;
  } catch { return DEFAULT_TUNING; }
}

/** 차체 반폭 여유를 둔 통과 격자(step 다운샘플) 위 Dijkstra, 비용 = 거리 / 지형 속도 배율 */
export function drivePath(get: Get, def: VehiclePhysDef, tun: VehicleTuning, from: [number, number], to: [number, number], step = 2): [number, number][] | null {
  const gw = Math.ceil(W / step), gh = Math.ceil(H / step), N = gw * gh;
  const dist = new Float64Array(N).fill(Infinity); // Float32 는 힙 키와 비교 시 반올림 오차로 노드를 건너뛴다
  const prev = new Int32Array(N).fill(-1);
  const rad = (def.wid * S) / 2 * 1.15; // 회전하는 차체 여유
  const pc = new Int8Array(N);
  const cx = (i: number) => (i % gw) * step + step / 2, cy = (i: number) => Math.floor(i / gw) * step + step / 2;
  const pass = (i: number) => { if (pc[i]) return pc[i] === 1; const ok = !blockedAt(get, cx(i), cy(i), rad, def.mode === 'boat' ? 'boat' : 'drive'); pc[i] = ok ? 1 : 2; return ok; };
  // 벽에 붙은 칸은 비용을 키워 도로 가운데로 달리게 한다(사람 운전자처럼 코너를 넓게)
  const wide = new Int8Array(N);
  const clear = (i: number) => { if (wide[i]) return wide[i] === 1; const ok = !blockedAt(get, cx(i), cy(i), rad + 1.5, def.mode === 'boat' ? 'boat' : 'drive'); wide[i] = ok ? 1 : 2; return ok; };
  const cost = (i: number) => { const m = terrainSpeedMul(def, get(Math.floor(cx(i)), Math.floor(cy(i))), tun); return m > 0 ? (step / m) * (clear(i) ? 1 : 2.5) : Infinity; };
  const snap = (p: [number, number]) => {
    const x0 = Math.floor(p[0] / step), y0 = Math.floor(p[1] / step);
    for (let r = 0; r < 40; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const x = x0 + dx, y = y0 + dy;
      if (x >= 0 && y >= 0 && x < gw && y < gh && pass(y * gw + x)) return y * gw + x;
    }
    return -1;
  };
  const s = snap(from), g = snap(to);
  if (s < 0 || g < 0) return null;
  const hp: number[] = [], hk: number[] = [];
  const push = (i: number, k: number) => { hp.push(i); hk.push(k); let j = hp.length - 1; while (j > 0) { const p = (j - 1) >> 1; if (hk[p] <= hk[j]) break; [hp[p], hp[j]] = [hp[j], hp[p]]; [hk[p], hk[j]] = [hk[j], hk[p]]; j = p; } };
  const pop = (): [number, number] => { const t = hp[0], tk = hk[0]; const li = hp.pop()!, lk = hk.pop()!; if (hp.length) { hp[0] = li; hk[0] = lk; let j = 0; for (;;) { const l = 2 * j + 1, r = l + 1; let m = j; if (l < hp.length && hk[l] < hk[m]) m = l; if (r < hp.length && hk[r] < hk[m]) m = r; if (m === j) break; [hp[m], hp[j]] = [hp[j], hp[m]]; [hk[m], hk[j]] = [hk[j], hk[m]]; j = m; } } return [t, tk]; };
  dist[s] = 0; push(s, 0);
  const nb = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
  while (hp.length) {
    const [i, k] = pop();
    if (k > dist[i]) continue;
    if (i === g) break;
    const x = i % gw, y = Math.floor(i / gw);
    for (const [dx, dy, m] of nb) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
      const j = ny * gw + nx;
      if (!pass(j)) continue;
      const nd = k + cost(j) * m;
      if (nd < dist[j]) { dist[j] = nd; prev[j] = i; push(j, nd); }
    }
  }
  if (!isFinite(dist[g])) return null;
  const path: [number, number][] = [];
  for (let i = g; i !== -1; i = prev[i]) path.push([cx(i), cy(i)]);
  return path.reverse();
}

/** 경로 추종 주행 (곡선 앞 감속·브레이크·막힘 시 짧은 후진) */
export function driveAlong(get: Get, path: [number, number][], def: VehiclePhysDef, tun: VehicleTuning, maxSec = 1500) {
  const k0 = Math.min(3, path.length - 1);
  const st: VehicleState = { x: path[0][0], y: path[0][1], a: Math.atan2(path[k0][1] - path[0][1], path[k0][0] - path[0][0]), v: 0 };
  const dt = 0.05;
  let t = 0, idx = 0, dist = 0, stuck = 0, lastProg = 0, revUntil = -1, topV = 0, stuckAt: [number, number] | null = null;
  while (t < maxSec) {
    while (idx < path.length - 1 && Math.hypot(path[idx][0] - st.x, path[idx][1] - st.y) < 4 + Math.abs(st.v) * 0.5) idx++;
    const [tx, ty] = path[idx];
    if (idx >= path.length - 1 && Math.hypot(tx - st.x, ty - st.y) < 4) return { sec: t, arrived: true, dist, stuck, topV };
    let da = Math.atan2(ty - st.y, tx - st.x) - st.a; da = Math.atan2(Math.sin(da), Math.cos(da));
    const look = path[Math.min(path.length - 1, idx + 6)];
    let da2 = Math.atan2(look[1] - st.y, look[0] - st.x) - st.a; da2 = Math.atan2(Math.sin(da2), Math.cos(da2));
    const bend = Math.max(Math.abs(da), Math.abs(da2) * 0.7);
    const targetV = bend > 1.0 ? 2.5 : bend > 0.5 ? 4.5 : bend > 0.25 ? 6.5 : 99;
    const ctl = t < revUntil ? { thr: -1, steer: -Math.sign(da), brake: false } : { thr: st.v > targetV ? 0 : 1, steer: Math.max(-1, Math.min(1, da * 2.2)), brake: st.v > targetV + 1.5 };
    const r = stepVehicle(st, ctl, dt, get, def, { speedMul: 1, grip: 1, hasFuel: true }, tun);
    dist += r.moved; t += dt; topV = Math.max(topV, st.v);
    if (r.moved > 0.01) lastProg = t;
    else if (t - lastProg > 3) { stuck++; revUntil = t + 1.2; lastProg = t; stuckAt = [Math.round(st.x), Math.round(st.y)]; }
  }
  return { sec: t, arrived: false, dist, stuck, topV, stuckAt };
}

export interface TravelRow { from: string; target: string; pathTiles: number | null; sec: number | null; arrived: boolean; stuck: number; inTarget: boolean | null }

export function measureTravel(m: MapGen, vehicleType = 'sedan'): TravelRow[] {
  const get: Get = (x, y) => { x = Math.floor(x); y = Math.floor(y); return x < 0 || y < 0 || x >= W || y >= H ? 0 : m.tiles[y * W + x]; };
  const def = VEHICLES[vehicleType] as unknown as VehiclePhysDef;
  const tun = loadTuning();
  const drivable = (x: number, y: number): [number, number] => {
    for (let r = 0; r < 80; r++) for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2, px = x + Math.cos(a) * r, py = y + Math.sin(a) * r;
      if (!blockedAt(get, px, py, def.wid * S * 0.55, 'drive') && TILES[get(px, py)].offroad === 0) return [px, py];
    }
    return [x, y];
  };
  // 목적지: 통제센터 네 게이트 바로 앞 광장(바리케이드 밖) 중 출발지에서 가까운 곳
  const cxg = m.control.x, cyg = m.control.y, hw = 26 * S + 3 * S, hh = 22 * S + 3 * S;
  const gates: [number, number][] = [[cxg, cyg + hh], [cxg, cyg - hh], [cxg - hw, cyg], [cxg + hw, cyg]].map(([x, y]) => drivable(x, y));
  const targets: Record<string, [number, number, string]> = { namyangju: [60, 120, '1~2분'], daejeon: [120, 180, '2~3분'], daegu: [180, 240, '3~4분'], busan: [240, 360, '4~6분'] };
  const rows: TravelRow[] = [];
  for (const id of Object.keys(targets)) {
    const rg = m.regions.find(r => r.def.id === id)!;
    const start = drivable(rg.cx, rg.cy);
    // 네 게이트 중 실제 도로 경로가 가장 짧은 곳 (직선 거리로 고르면 울타리 안을 가로지르는 경로가 나온다)
    let path: [number, number][] | null = null, best = Infinity;
    // 경로 탐색은 차폭을 1.3배로 잡아 좁은 틈(건물 사이 1~2칸)을 피한다 — 실제 운전자처럼 넓은 길 선호
    const wideDef = { ...def, wid: def.wid * 1.3 } as VehiclePhysDef;
    for (const goal of gates) {
      const p = drivePath(get, wideDef, tun, start, goal) ?? drivePath(get, def, tun, start, goal);
      if (!p) continue;
      let L = 0; for (let i = 1; i < p.length; i++) L += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
      if (L < best) { best = L; path = p; }
    }
    if (!path) { rows.push({ from: rg.def.name, target: targets[id][2], pathTiles: null, sec: null, arrived: false, stuck: 0, inTarget: null }); continue; }
    let len = 0; for (let i = 1; i < path.length; i++) len += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    const d = driveAlong(get, path, def, tun);
    rows.push({ from: rg.def.name, target: targets[id][2], pathTiles: Math.round(len), sec: Math.round(d.sec), arrived: d.arrived, stuck: d.stuck, inTarget: d.arrived ? d.sec >= targets[id][0] && d.sec <= targets[id][1] : null });
    if (!d.arrived && process.env.TT_DEBUG) console.log('stuck at', JSON.stringify((d as any).stuckAt), 'tile', TILES[get((d as any).stuckAt?.[0] ?? 0, (d as any).stuckAt?.[1] ?? 0)].name);
  }
  return rows;
}

if (/travelTime\.(js|ts)$/.test(process.argv[1] || '')) {
  const seed = Number(process.argv[2] || 12345), vt = process.argv[3] || 'sedan';
  const m = generateMap(seed);
  console.log(`source=${m.source} seed=${seed} 차량=${vt} (튜닝: ${JSON.stringify(loadTuning())})`);
  console.log('| 출발 | 목표 | 경로(타일) | 주행 시간 | 도착 | 막힘 | 판정 |');
  console.log('|---|---|---|---|---|---|---|');
  for (const r of measureTravel(m, vt)) console.log(`| ${r.from}→서울 통제센터 | ${r.target} | ${r.pathTiles ?? '-'} | ${r.sec === null ? '-' : (r.sec / 60).toFixed(2) + '분'} | ${r.arrived ? 'O' : 'X'} | ${r.stuck} | ${r.inTarget === null ? '측정 실패' : r.inTarget ? '목표 범위' : '범위 밖'} |`);
}
