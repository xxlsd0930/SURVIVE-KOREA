// World Agent 검사: World API, Phase 1 필수 지역 품질, 도로망 연결성·예상 이동 시간
import { World } from '../server/world/World';
import { T, TILES, isFurniture } from '../shared/tiles';
import { latToY } from '../shared/constants';
import { regionSupply } from '../tools/regionSupply';
import { checkMap } from '../tools/facilityCheck';
import { WORLD_W as W, WORLD_H as H, CHUNK, CHUNKS_X, CHUNKS_Y, MAP_SCALE } from '../shared/constants';

export interface TestResult { name: string; ok: boolean; detail?: string }

const ROADISH = new Set<number>([T.HIGHWAY, T.ROAD, T.BRIDGE, T.TUNNEL, T.CONCRETE, T.ALLEY, T.STEEP, T.LANE, T.RUNWAY]);
const CAR_SPEED = 7.5; // 타일/초 (차량 기준 가정치)

/** 8방향 다익스트라(직선 10, 대각 14). pass(i) 통과 가능, 목표 집합 도달 시 거리(타일) 반환 */
function dijkstra(tiles: Uint8Array, start: number, isGoal: (i: number) => boolean, pass: (t: number) => boolean, maxCost = 1e9): number | null {
  const dist = new Map<number, number>();
  // 이진 힙
  const hk: number[] = [], hv: number[] = [];
  const push = (k: number, v: number) => {
    hk.push(k); hv.push(v);
    let i = hk.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= hk[i]) break; [hk[p], hk[i]] = [hk[i], hk[p]]; [hv[p], hv[i]] = [hv[i], hv[p]]; i = p; }
  };
  const pop = () => {
    const k = hk[0], v = hv[0];
    const lk = hk.pop()!, lv = hv.pop()!;
    if (hk.length) {
      hk[0] = lk; hv[0] = lv;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1, r = l + 1; let m = i;
        if (l < hk.length && hk[l] < hk[m]) m = l;
        if (r < hk.length && hk[r] < hk[m]) m = r;
        if (m === i) break;
        [hk[m], hk[i]] = [hk[i], hk[m]]; [hv[m], hv[i]] = [hv[i], hv[m]]; i = m;
      }
    }
    return [k, v];
  };
  dist.set(start, 0); push(0, start);
  const nb = [[1, 0, 10], [-1, 0, 10], [0, 1, 10], [0, -1, 10], [1, 1, 14], [1, -1, 14], [-1, 1, 14], [-1, -1, 14]];
  while (hk.length) {
    const [d, i] = pop();
    if (d !== dist.get(i)) continue;
    if (isGoal(i)) return d / 10;
    if (d > maxCost * 10) return null;
    const x = i % W, y = (i / W) | 0;
    for (const [dx, dy, c] of nb) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx;
      if (!pass(tiles[j])) continue;
      if (dx && dy && (!pass(tiles[y * W + nx]) || !pass(tiles[ny * W + x]))) continue; // 모서리 끼임 방지
      const nd = d + c;
      const od = dist.get(j);
      if (od === undefined || nd < od) { dist.set(j, nd); push(nd, j); }
    }
  }
  return null;
}

function nearestTile(w: World, x: number, y: number, ok: (t: number) => boolean, R = 80): number | null {
  for (let r = 0; r <= R; r++) for (let yy = y - r; yy <= y + r; yy++) for (let xx = x - r; xx <= x + r; xx++) {
    if (Math.max(Math.abs(xx - x), Math.abs(yy - y)) !== r) continue;
    if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
    if (ok(w.tiles[yy * W + xx])) return yy * W + xx;
  }
  return null;
}

export interface RouteResult { from: string; to: string; tiles: number | null; carSec: number | null }
export function measureRoutes(w: World): RouteResult[] {
  // Phase 2: 서울 도심은 버려진 차량 차단선·잔해로 막혀 있으므로 목적지는 통제센터 네 게이트 앞(차량 접근 지점).
  // 통행 판정은 차량 통행 가능 타일 전체(도로·콘크리트·비포장). 실제 주행 시간은 tools/travelTime.ts(stepVehicle 시뮬레이션)로 잰다.
  const S2 = MAP_SCALE, cx = w.gen.control.x, cy = w.gen.control.y, hw = 26 * S2 + 3 * S2, hh = 22 * S2 + 3 * S2;
  const gates = [[cx, cy + hh], [cx, cy - hh], [cx - hw, cy], [cx + hw, cy]];
  const atGate = (i: number) => { const x = i % W, y = (i / W) | 0; return gates.some(([gx, gy]) => Math.abs(x - gx) <= 4 * S2 && Math.abs(y - gy) <= 4 * S2); };
  const drv = (t: number) => TILES[t].drive;
  const out: RouteResult[] = [];
  for (const id of ['namyangju', 'daejeon', 'daegu', 'busan']) {
    const rg = w.gen.regions.find(r => r.def.id === id)!;
    const start = nearestTile(w, rg.cx, rg.cy, t => ROADISH.has(t));
    const d = start === null ? null : dijkstra(w.tiles, start, atGate, drv);
    out.push({ from: rg.def.name, to: '서울 통제센터 게이트', tiles: d, carSec: d === null ? null : Math.round(d / CAR_SPEED) });
  }
  return out;
}

export async function runWorldTests(seed = 12345, world?: World): Promise<TestResult[]> {
  const res: TestResult[] = [];
  const t0 = Date.now();
  const w = world ?? await World.create(seed);
  res.push({ name: 'world.create', ok: w.tiles.length === W * H, detail: `${Date.now() - t0}ms, buildings=${w.gen.buildings.length}` });

  // 청크 인코딩
  const key = 30 + 10 * CHUNKS_X;
  const b = Buffer.from(w.encodeChunk(key), 'base64');
  let match = b.length === CHUNK * CHUNK;
  for (let y = 0; y < CHUNK && match; y++) for (let x = 0; x < CHUNK; x++) if (b[y * CHUNK + x] !== w.get(30 * CHUNK + x, 10 * CHUNK + y)) { match = false; break; }
  res.push({ name: 'encodeChunk 행 우선 32x32', ok: match });

  // set → 버전/dirty
  const v0 = w.chunkVersion(key), old = w.get(30 * CHUNK + 1, 10 * CHUNK + 1);
  w.set(30 * CHUNK + 1, 10 * CHUNK + 1, old === T.RUBBLE ? T.GRASS : T.RUBBLE);
  const dirty = w.takeDirtyChunks();
  res.push({ name: 'set → chunkVersion 증가·dirty', ok: w.chunkVersion(key) === v0 + 1 && dirty.includes(key) && w.takeDirtyChunks().length === 0 });
  w.set(30 * CHUNK + 1, 10 * CHUNK + 1, old); w.takeDirtyChunks();
  res.push({ name: 'get 범위 밖 = DEEP', ok: w.get(-5, 3) === T.DEEP && w.get(W + 1, 0) === T.DEEP });
  res.push({ name: 'encodeChunk 잘못된 키', ok: w.encodeChunk(-1) === '' && w.encodeChunk(CHUNKS_X * CHUNKS_Y) === '' });

  const ov = w.overview();
  res.push({ name: 'overview 크기', ok: Buffer.from(ov.data, 'base64').length === ov.w * ov.h, detail: `${ov.w}x${ov.h}` });
  const bp = w.buildingsPacked();
  res.push({ name: 'buildingsPacked 형식', ok: bp.buildings.length === w.gen.buildings.length * 7 && bp.buildings.every((v, i) => i % 7 !== 4 || v < bp.types.length) });
  res.push({ name: 'placeName', ok: w.placeName(w.gen.regions[0].cx, w.gen.regions[0].cy) === '서울', detail: `${w.placeName(10, 10)}` });

  // ---- Phase 2.5 ----
  {
    const { reports, unreachableIds } = checkMap(w.gen);
    const lack = reports.filter(r => r.missing.length);
    res.push({ name: 'P2.5 지역별 필수 시설(식량·시장/마트·의료·장비·주유) + 특산품 보장, 걸어서 조사 가능', ok: lack.length === 0, detail: lack.map(r => `${r.name}: ${r.missing.join(',')}`).join(' / ') || `${reports.length}개 지역 충족` });
    res.push({ name: 'P2.5 모든 컨테이너 도보 접근 가능(출생점 BFS + 사거리 2.2·시야)', ok: unreachableIds.length === 0, detail: `접근 불가 ${unreachableIds.length}/${w.gen.containers.length}` });
    const busan = reports.find(r => r.id === 'busan')!;
    res.push({ name: 'P2.5 부산 특산품(어묵) 보장 컨테이너 1개(시장·마트)', ok: busan.specialtyGuaranteed === 1, detail: `보장 ${busan.specialtyGuaranteed}, 시장·마트 ${busan.specialtyBuildings}` });
    // 잔해: 1대 = 오브젝트 1개, 오브젝트 칸 = WRECK 타일 (보이지 않는 충돌 없음)
    const wr = w.gen.wrecks || [];
    let wreckTiles = 0; for (const t of w.tiles) if (t === T.WRECK) wreckTiles++;
    let covered = 0; const seen = new Set<number>();
    for (const o of wr) for (let y = o.y; y < o.y + o.h; y++) for (let x = o.x; x < o.x + o.w; x++) { const k = y * W + x; if (!seen.has(k) && w.tiles[k] === T.WRECK) { seen.add(k); covered++; } }
    res.push({ name: 'P2.5 서울 잔해 400~600대, 모든 WRECK 타일이 잔해 오브젝트에 속함', ok: wr.length >= 400 && wr.length <= 600 && covered === wreckTiles, detail: `오브젝트 ${wr.length}, WRECK 타일 ${wreckTiles}, 오브젝트가 덮는 타일 ${covered}` });
    const bp = w.buildingRegionsPacked();
    res.push({ name: 'P2.5 gameStart 건물 지역 표(buildingRegions) 길이·인덱스', ok: bp.regions.length === w.gen.buildings.length && bp.regions.every(i => i >= -1 && i < bp.ids.length) && w.wrecksPacked().length === wr.length * 5 });
  }

  // Phase 1 필수 지역
  const ctl = w.gen.control;
  for (const id of ['seoul', 'namyangju', 'daejeon', 'busan']) {
    const rg = w.gen.regions.find(r => r.def.id === id)!;
    const bad = rg.spawnPts.filter(([x, y]) => !TILES[w.get(x, y)].walk);
    res.push({ name: `${rg.def.name} 출생점 보행 가능`, ok: rg.spawnPts.length >= 20 && bad.length === 0, detail: `${rg.spawnPts.length}개, 불가 ${bad.length}` });
    if (id === 'seoul') {
      const minD = Math.min(...rg.spawnPts.map(([x, y]) => Math.hypot(x - ctl.x, y - ctl.y)));
      res.push({ name: '서울 출생점이 통제센터와 떨어져 있음', ok: minD >= 45 * MAP_SCALE, detail: `최소 ${minD.toFixed(0)}타일` });
    }
    // 출생점 → 고속도로 도보 연결 (최대 비용 제한)
    let reach = 0;
    const sample = rg.spawnPts.slice(0, 6);
    for (const [x, y] of sample) {
      const d = dijkstra(w.tiles, Math.floor(y) * W + Math.floor(x), i => w.tiles[i] === T.HIGHWAY || w.tiles[i] === T.BRIDGE, t => TILES[t].walk, rg.r * 3);
      if (d !== null) reach++;
    }
    res.push({ name: `${rg.def.name} 출생점→고속도로 도보 연결`, ok: reach === sample.length, detail: `${reach}/${sample.length}` });
    const sp = w.spawnPoint(id, [{ x: rg.spawnPts[0][0], y: rg.spawnPts[0][1] }]);
    res.push({ name: `${rg.def.name} spawnPoint 회피`, ok: !!sp && Math.hypot(sp.x - rg.spawnPts[0][0], sp.y - rg.spawnPts[0][1]) >= 25 });
  }

  // ---------- Phase 2-A/2-C: 가구·컨테이너·차량·제주 ----------
  res.push(...phase2Checks(w));

  // 차량 통행 연결성 (출발 도시 → 서울 통제센터 게이트). 실제 주행 시간 표는 tools/travelTime.ts 로 측정한다.
  for (const r of measureRoutes(w)) {
    res.push({
      name: `차량 통행 연결 ${r.from}→서울 통제센터`, ok: r.tiles !== null,
      detail: r.tiles === null ? '연결 안 됨' : `격자 최단 ${r.tiles.toFixed(0)}타일 (실주행 시간은 travelTime 도구)`,
    });
  }
  return res;
}

/** Phase 2 지도 검사 (가구 위 컨테이너 접근성, 중복, 주유기, 서울 잔해, 제주 탈출, 지역별 파밍 가능성) */
export function phase2Checks(w: World): TestResult[] {
  const res: TestResult[] = [];
  const g = w.gen;
  const at = (x: number, y: number) => w.get(x, y);
  // 1) 컨테이너 id·위치 중복, 가구 위
  const posSet = new Set<number>();
  let dupPos = 0, badId = 0, notFurn = 0;
  g.containers.forEach((c, i) => {
    if (c.id !== i) badId++;
    const k = Math.floor(c.y) * W + Math.floor(c.x);
    if (posSet.has(k)) dupPos++; posSet.add(k);
    if (!isFurniture(at(c.x, c.y)) || at(c.x, c.y) !== c.furn) notFurn++;
  });
  res.push({ name: '컨테이너 id=인덱스, 위치 중복 0, 가구 위', ok: badId === 0 && dupPos === 0 && notFurn === 0 && g.containers.length > 0, detail: `${g.containers.length}개, id오류 ${badId}, 중복 ${dupPos}, 가구아님 ${notFurn}` });
  // 2) 각 컨테이너는 건물 문에서 도보로 닿는 인접 칸이 있다
  let unreachable = 0, doorBlocked = 0;
  const byB = new Map<number, typeof g.containers>();
  for (const c of g.containers) { const a = byB.get(c.building) || []; a.push(c); byB.set(c.building, a); }
  for (const b of g.buildings) {
    const inX = b.door[0] + (b.door[0] === b.x ? 1 : b.door[0] === b.x + b.w - 1 ? -1 : 0);
    const inY = b.door[1] + (b.door[1] === b.y ? 1 : b.door[1] === b.y + b.h - 1 ? -1 : 0);
    if (!TILES[at(inX, inY)].walk) { doorBlocked++; continue; }
    const cs = byB.get(b.id);
    if (!cs) continue;
    const seen = new Set<number>([inY * W + inX]);
    const q = [inY * W + inX];
    while (q.length) {
      const c = q.pop()!; const x = c % W, y = (c / W) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < b.x || ny < b.y || nx >= b.x + b.w || ny >= b.y + b.h) continue;
        const k = ny * W + nx;
        if (seen.has(k) || !TILES[at(nx, ny)].walk) continue;
        seen.add(k); q.push(k);
      }
    }
    for (const c of cs) {
      const cx = Math.floor(c.x), cy = Math.floor(c.y);
      if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => seen.has((cy + dy) * W + cx + dx))) { unreachable++; if (process.env.WDBG) console.log('unreach', b.type, b.x, b.y, b.w, b.h, b.door, cx, cy); }
    }
  }
  res.push({ name: '모든 컨테이너가 문에서 도보로 조사 가능', ok: unreachable === 0, detail: `도달 불가 ${unreachable}/${g.containers.length}` });
  res.push({ name: '가구가 문 안쪽을 막지 않음', ok: doorBlocked === 0, detail: `막힌 문 ${doorBlocked}/${g.buildings.length}` });
  // 3) 주유소 주유기
  const gas = g.buildings.filter(b => b.type === 'gas');
  let gasWithPump = 0;
  for (const b of gas) {
    let found = false;
    for (let y = b.y - 14; y <= b.y + b.h + 14 && !found; y++) for (let x = b.x - 14; x <= b.x + b.w + 14; x++) if (at(x, y) === T.F_PUMP) { found = true; break; }
    if (found) gasWithPump++;
  }
  res.push({ name: '주유소 옥외 주유기', ok: gas.length > 0 && gasWithPump / gas.length >= 0.8, detail: `${gasWithPump}/${gas.length} 주유소에 주유기` });
  // 4) 서울 버려진 차량
  const ws = g.stats?.seoulWrecks;
  res.push({ name: '서울 도심 버려진 차량 + 통제센터 차량 경로 유지', ok: !!ws && ws.baseOk && ws.wrecks > 0, detail: ws ? `덩어리 ${ws.clusters}, 차량 잔해 ${ws.wrecks}, 경로 끊겨 취소 ${ws.rejected}` : '통계 없음' });
  const seoul = g.regions.find(r => r.def.id === 'seoul')!;
  const inner = g.vehicles.filter(v => v.type !== 'boat' && Math.hypot(v.x - seoul.cx, v.y - seoul.cy) < seoul.r * 0.55).length;
  res.push({ name: '서울 도심(0.55r) 운전 가능 차량 없음', ok: inner === 0, detail: `${inner}대` });
  // 서울 외곽 출생점 → 통제센터 게이트 도보 도달
  {
    const sp = seoul.spawnPts[0];
    const ctl = g.control;
    const d = dijkstra(w.tiles, Math.floor(sp[1]) * W + Math.floor(sp[0]), i => Math.hypot((i % W) - ctl.x, ((i / W) | 0) - ctl.y) < 30 * MAP_SCALE, t => TILES[t].walk, 2000);
    res.push({ name: '서울 출생점→통제센터 도보 경로', ok: d !== null, detail: d === null ? '없음' : `${d.toFixed(0)}타일` });
  }
  // 5) 차량 스폰이 차량 통행 타일 위
  const badVeh = g.vehicles.filter(v => !(v.type === 'boat' ? TILES[at(v.x, v.y)].boat : TILES[at(v.x, v.y)].drive)).length;
  res.push({ name: '차량 스폰 위치 통행 가능', ok: badVeh === 0, detail: `${g.vehicles.length}대 중 불가 ${badVeh}` });
  // 6) 제주 탈출
  res.push(jejuEscape(w));
  // 7) 지역별 파밍 가능성
  const sup = regionSupply(g);
  const bad = sup.filter(r => !r.ok);
  res.push({ name: '22개 출생 지역 파밍 가능성(식량·의료·장비·컨테이너·차량)', ok: bad.length === 0, detail: bad.length ? bad.map(r => `${r.name}: ${r.why.join('/')}`).join('; ') : `전부 충분 (최소 컨테이너 ${Math.min(...sup.map(r => r.containers))})` });
  return res;
}

/** 제주·서귀포 항구 선박 → 본토 항구(부두 인접 물) 도달 BFS */
export function jejuEscape(w: World): TestResult {
  const g = w.gen;
  const jejuY = latToY(34.0);
  const boats = g.vehicles.filter(v => v.type === 'boat' && v.y > jejuY);
  if (!boats.length) return { name: '제주 탈출(선박→본토 항구)', ok: false, detail: '제주 선박 없음' };
  const seen = new Uint8Array(W * H);
  const q = new Int32Array(W * H);
  let qh = 0, qt = 0;
  for (const b of boats) { const k = Math.floor(b.y) * W + Math.floor(b.x); if (!seen[k]) { seen[k] = 1; q[qt++] = k; } }
  const reachedPorts = new Set<string>();
  const mainland = g.ports.filter(p => p.y < jejuY);
  while (qh < qt) {
    const c = q[qh++]; const x = c % W, y = (c / W) | 0;
    for (const p of mainland) if (Math.abs(x - p.x) <= 4 && Math.abs(y - p.y) <= 4) reachedPorts.add(p.region);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const k = ny * W + nx;
      if (seen[k] || !TILES[w.tiles[k]].boat) continue;
      seen[k] = 1; q[qt++] = k;
    }
  }
  // 하차: 본토 항구 부두(PIER)가 걸을 수 있고 도로로 이어지는지
  const landOk = [...reachedPorts].filter(id => { const p = mainland.find(pp => pp.region === id)!; for (let r = 0; r < 12; r++) for (let yy = p.y - r; yy <= p.y + r; yy++) for (let xx = p.x - r; xx <= p.x + r; xx++) if (w.get(xx, yy) === T.PIER) return true; return false; });
  return { name: '제주 탈출(선박→본토 항구)', ok: landOk.length >= 2, detail: `제주권 선박 ${boats.length}척, 도달 가능 본토 항구: ${landOk.join(', ') || '없음'} (본토 항구 ${mainland.length}곳)` };
}

if (/world\.test\.(js|ts)$/.test(process.argv[1] || '')) {
  runWorldTests(Number(process.argv[2] || 12345)).then(rs => {
    for (const r of rs) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
    process.exit(rs.every(r => r.ok) ? 0 : 1);
  });
}
