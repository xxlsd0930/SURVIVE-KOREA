// 대한민국 게임용 지도 절차 생성기 (WorldManager 의 지형 생성 단계).
// 실제 측량 데이터가 아니라 data/geo.json 의 손수 입력한 윤곽선·강·고속도로 꼭짓점을 바탕으로
// 노이즈를 섞어 타일맵을 만든다. 같은 시드 → 같은 지도 (재현 가능한 시드 기반 생성).
// 모든 길이는 기준 해상도(960x1664) 단위로 적고 S(=MAP_SCALE)를 곱해 쓴다.
import { T, TILES, isRoadLike } from '../../shared/tiles';
import { WORLD_W as W, WORLD_H as H, MAP_SCALE as S, lonToX, latToY } from '../../shared/constants';
import { REGIONS, GEO, BUILDINGS, CITY_MIX, REQUIRED_BUILDINGS, RegionDef, VEHICLES, WORLDGEN } from '../data';

const VEHICLE_LEN: Record<string, number> = Object.fromEntries(Object.values(VEHICLES).map(v => [v.id, v.len]));
import { mulberry32, Noise, rint, weighted, Rng } from '../util';
import { ROOT_DIR } from '../data';
import { RealBase, PROV, realMapDir, loadRealBase } from './realBase';
import { furnishBuilding, placePumps } from './furnish';
import { localReach, canSearchFrom, reachableContainers, regionReach, REQUIRED_KINDS, FALLBACK_TYPES, facilityKindsOf } from './access';

export interface Building { id: number; type: string; x: number; y: number; w: number; h: number; region: string | null; door: [number, number] }
/** 파밍 컨테이너 스폰. id = 배열 인덱스(시드 고정), furn = 놓인 가구 타일 ID (Phase 2 계약 P2-3) */
export interface ContainerSpawn { id: number; x: number; y: number; btype: string; region: string | null; building: number; furn: number;
  /** Phase 2.5: 지역 특산품 보장 컨테이너 (첫 조사 시 특산품 1개 이상 확정) */
  specialty?: boolean }
export interface VehicleSpawn { x: number; y: number; type: string; angle: number }
export interface NpcSpawn { x: number; y: number; npc: string; region: string | null }
export interface RegionPlace { def: RegionDef; cx: number; cy: number; r: number; spawnPts: [number, number][] }
export interface MapGen {
  seed: number; tiles: Uint8Array; buildings: Building[]; containers: ContainerSpawn[]; vehicles: VehicleSpawn[]; npcs: NpcSpawn[];
  regions: RegionPlace[]; towns: { name: string; x: number; y: number }[]; control: { x: number; y: number }; ports: { x: number; y: number; region: string }[];
  coastDist: Uint8Array; genMs: number;
  /** Phase 3: 게임용 상대 고도 0~255 (지형 생성 단계의 추정값 — 실측 고도 아님). 침수 확산 판정용 */
  elev?: Uint8Array;
  /** 실제 지리 데이터 사용 시 타일별 출처 비트 (realBase.PROV). 절차 생성만 쓰면 undefined */
  provenance?: Uint8Array;
  source: 'procedural' | 'real';
  /** 생성 통계 (검증·문서용) */
  stats?: {
    seoulWrecks: { clusters: number; wrecks: number; rejected: number; baseOk: boolean; corridors?: number; ringTiles?: number; ringR?: number; tiles?: number; target?: number; ringCars?: number; checkpointCars?: number; undone?: number };
    /** Phase 2.5: 필수 시설 보충·검증 로그 */
    facilities?: string[];
    /** Phase 2.5: 최종 접근성 검사 (출생점 도보 BFS + 조사 거리·벽 판정) */
    access?: { containers: number; unreachable: number; relocated: number; missing: string[] };
    /** 차량 스폰 중 다른 차량과 겹쳐 거부된 수 */
    vehicleOverlapRejected?: number;
  };
  /** Phase 2.5: 버려진 차량 잔해 오브젝트 (충돌은 WRECK 타일, 렌더링은 오브젝트 1개). [x, y, w, h] 타일 사각형 + 방향(0 가로, 1 세로) */
  wrecks?: { x: number; y: number; w: number; h: number; dir: 0 | 1 }[];
}

const idx = (x: number, y: number) => y * W + x;
const inb = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H;
const BUILDABLE = new Set<number>([T.GRASS, T.FARM, T.FOREST, T.SAND, T.CONCRETE, T.BURNT]);
const s = (v: number) => Math.round(v * S);

export function generateMap(seed: number, onProgress?: (msg: string) => void, opts: { real?: RealBase | null } = {}): MapGen {
  const t0 = Date.now();
  // 실제 지리 데이터 기반 모드가 기본 (data/processed 존재 시). SK_REAL_MAP=0 이면 절차 생성.
  let real: RealBase | null = opts.real !== undefined ? opts.real : null;
  if (opts.real === undefined) { const d = realMapDir(ROOT_DIR); if (d) real = loadRealBase(d); }
  const prog = (m: string) => { if (onProgress) onProgress(m); };
  prog('해안선');
  // 필수 시설 보충 단계에서는 별도 난수열로 바꿔 끼운다(보충이 없을 때 기존 지도와 동일하게 유지)
  let rng: Rng = mulberry32(seed);
  const nz = new Noise(seed ^ 0x9e3779b9);
  const nz2 = new Noise(seed * 7 + 13);
  const tiles = new Uint8Array(W * H);
  const reserved = new Uint8Array(W * H);
  const elev = new Float32Array(W * H);

  // ---------- 1. 육지 마스크 (스캔라인 + 도메인 워프) ----------
  const base = new Uint8Array(W * H);
  for (const poly of GEO.land) {
    const pts = poly.pts.map(([lo, la]) => [lonToX(lo), latToY(la)] as [number, number]);
    for (let y = 0; y < H; y++) {
      const yc = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
        if ((y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc)) xs.push(x1 + ((yc - y1) / (y2 - y1)) * (x2 - x1));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        const a = Math.max(0, Math.ceil(xs[i] - 0.5)), b = Math.min(W - 1, Math.floor(xs[i + 1] - 0.5));
        for (let x = a; x <= b; x++) base[idx(x, y)] = 1;
      }
    }
  }
  const land = new Uint8Array(W * H);
  if (real) {
    for (let i = 0; i < W * H; i++) { const t = real.tiles[i]; land[i] = t === T.DEEP || t === T.WATER ? 0 : 1; }
  } else for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const wx = Math.round((nz.fbm(x / (22 * S), y / (22 * S), 3) - 0.5) * 16 * S + (nz2.noise(x / 5, y / 5) - 0.5) * 3);
    const wy = Math.round((nz.fbm(x / (22 * S) + 50, y / (22 * S) + 50, 3) - 0.5) * 16 * S + (nz2.noise(x / 5 + 9, y / 5 + 9) - 0.5) * 3);
    const sx = x + wx, sy = y + wy;
    land[idx(x, y)] = inb(sx, sy) ? base[idx(sx, sy)] : 0;
  }
  // 다도해 (남·서해 작은 섬)
  let landDist = bfsDist(land, 1);
  if (!real) for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = idx(x, y);
    if (land[i]) continue;
    const d = landDist[i];
    const south = y > latToY(35.3), west = x < lonToX(126.7);
    if ((south || west) && d > 4 * S && d < 45 * S && y < latToY(33.95)) {
      if (nz2.fbm(x / (9 * S), y / (9 * S), 3) > 0.71) land[i] = 1;
    }
  }
  landDist = bfsDist(land, 1);
  const waterDist = bfsDist(land, 0);

  // ---------- 2. 고도 ----------
  prog('지형');
  const ridge = [[128.3, 38.5], [128.7, 37.9], [128.95, 37.4], [129.0, 37.0], [128.6, 36.8], [128.2, 36.6], [127.9, 36.05], [127.7, 35.55], [127.6, 35.3]]
    .map(([lo, la]) => [lonToX(lo), latToY(la)]);
  const hallaX = lonToX(126.53), hallaY = latToY(33.36);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = idx(x, y);
    if (!land[i]) { elev[i] = 0; continue; }
    let e = Math.pow(nz.fbm(x / (55 * S), y / (55 * S), 5), 1.25) * 0.95;
    const dr = distToPolyline(x, y, ridge) / S;
    e += Math.pow(Math.max(0, 1 - dr / 55), 1.3) * 0.42;
    const dh = Math.hypot(x - hallaX, y - hallaY) / S;
    if (dh < 40) e += Math.pow(1 - dh / 40, 1.5) * 0.75;
    e += (nz2.fbm(x / (16 * S), y / (16 * S), 3) - 0.5) * 0.18;
    const wd = waterDist[i] / S;
    if (wd < 10) e *= 0.35 + 0.065 * wd;
    elev[i] = real && real.meta.hasElevation ? (real.elev[i] * 10) / 1600 : e;
  }
  // 실제 지도 모드에서는 실제 해안선 기준으로 도심 좌표를 보정한 값(realLonLat)이 있으면 그것을 쓴다
  const centerOf = (def: RegionDef): [number, number] => {
    const ll = real && (def as any).realLonLat ? (def as any).realLonLat as [number, number] : [def.lon, def.lat];
    return [Math.round(lonToX(ll[0])), Math.round(latToY(ll[1]))];
  };
  const regions: RegionPlace[] = REGIONS.map(def => ({ def, cx: centerOf(def)[0], cy: centerOf(def)[1], r: Math.round((real && (def as any).realRadius ? (def as any).realRadius : def.radius * (real ? 1.15 : 1)) * S), spawnPts: [] }));
  for (const rg of regions) {
    const R = rg.r * 1.5;
    for (let y = Math.max(0, rg.cy - R); y < Math.min(H, rg.cy + R); y++) for (let x = Math.max(0, rg.cx - R); x < Math.min(W, rg.cx + R); x++) {
      const d = Math.hypot(x - rg.cx, y - rg.cy) / R;
      if (d < 1) elev[idx(x, y)] *= rg.def.style === 'busan' ? 0.55 + 0.45 * d : 0.25 + 0.75 * d * d;
    }
  }

  // ---------- 3. 기본 지형 ----------
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = idx(x, y);
    if (real) {
      // 실제 데이터 타일을 그대로 사용. 표고 데이터가 없으면 산지만 노이즈로 보충(generated).
      tiles[i] = real.tiles[i];
      if (!real.meta.hasElevation && (tiles[i] === T.GRASS || tiles[i] === T.FOREST)) {
        const e = elev[i];
        if (e > 0.8) tiles[i] = T.ROCK; else if (e > 0.6) tiles[i] = T.MOUNTAIN;
      }
      continue;
    }
    if (!land[i]) { tiles[i] = landDist[i] > 6 * S ? T.DEEP : T.WATER; continue; }
    const e = elev[i];
    let t: number = T.GRASS;
    if (e > 0.8) t = T.ROCK; else if (e > 0.6) t = T.MOUNTAIN; else if (e > 0.45) t = T.FOREST;
    else if (waterDist[i] <= 2 * S && e < 0.3) t = T.SAND;
    else if (e < 0.36 && nz2.fbm(x / (26 * S) + 100, y / (26 * S), 3) > 0.52) t = T.FARM;
    tiles[i] = t;
  }

  // ---------- 4. 강 ----------
  prog('하천');
  if (!real) for (const rv of GEO.rivers) {
    const pts = rv.pts.map(([lo, la]) => [lonToX(lo), latToY(la)] as [number, number]);
    stampPolyline(meander(pts, rng, 18 * S, 3 * S), (rv.w * S) / 2, (x, y) => { const i = idx(x, y); if (tiles[i] !== T.DEEP) tiles[i] = T.WATER; });
  }

  // ---------- 5. 고속도로 ----------
  prog('도로');
  const regionById = new Map(regions.map(r => [r.def.id, r]));
  const resolve = (v: string | [number, number]): [number, number] => {
    if (typeof v === 'string') { const r = regionById.get(v)!; return [r.cx, r.cy]; }
    return [lonToX(v[0]), latToY(v[1])];
  };
  // 도시 중심부에서는 고속도로 대신 도시 격자 도로가 연결을 담당한다
  const cityCore = new Uint8Array(W * H);
  for (const rg of regions) {
    const R = rg.r * 0.8;
    for (let y = Math.floor(rg.cy - R); y <= rg.cy + R; y++) for (let x = Math.floor(rg.cx - R); x <= rg.cx + R; x++) if (inb(x, y) && Math.hypot(x - rg.cx, y - rg.cy) <= R) cityCore[idx(x, y)] = 1;
  }
  if (real) {
    // 도시 안의 실제 일반 도로·터널은 게임용 도시 격자로 대체 (축척상 실제 도로를 그리면 블록이 사라짐).
    // Phase 2: 범위를 도시 반경 전체로 넓히고, 고속도로(roadcls 1 = motorway)는 도시 밖 중심부(0.8r 바깥)에서 유지한다.
    const cityAll = new Uint8Array(W * H);
    const seoulCore = new Uint8Array(W * H);
    { const sr = regions.find(r => r.def.id === 'seoul')!; const R = sr.r * 0.8;
      for (let y = Math.floor(sr.cy - R); y <= sr.cy + R; y++) for (let x = Math.floor(sr.cx - R); x <= sr.cx + R; x++) if (inb(x, y) && Math.hypot(x - sr.cx, y - sr.cy) <= R) seoulCore[idx(x, y)] = 1; }
    for (const rg of regions) {
      const R = rg.r * 1.02;
      for (let y = Math.floor(rg.cy - R); y <= rg.cy + R; y++) for (let x = Math.floor(rg.cx - R); x <= rg.cx + R; x++) if (inb(x, y) && Math.hypot(x - rg.cx, y - rg.cy) <= R) cityAll[idx(x, y)] = 1;
    }
    for (let i = 0; i < W * H; i++) {
      if (!cityAll[i]) continue;
      const t = tiles[i];
      const motorway = real.roadcls[i] === 1;
      // 고속도로(motorway)는 도시를 관통해 그대로 유지 — 대전·천안·수원 등을 지나는 간선 연결(이동 시간 목표).
      // 서울 도심만 예외: 서울은 차단선·잔해로 차량 진입을 어렵게 만드는 설정.
      if ((cityCore[i] && seoulCore[i]) || !motorway) {
        if (t === T.ROAD || t === T.HIGHWAY || t === T.TUNNEL) tiles[i] = T.GRASS;
        else if (t === T.BRIDGE) tiles[i] = T.WATER;
      }
    }
    // 도시 중심부의 폭 3타일 미만 실개천·수로는 축척상 블록을 잘게 끊으므로 제거(모폴로지 열림, 반경 1).
    // 큰 강(한강 등)은 유지된다. 바뀐 타일은 provenance 비교로 generated 표시된다.
    const isW = (i: number) => tiles[i] === T.WATER;
    const eroded = new Uint8Array(W * H);
    for (let i = 0; i < W * H; i++) {
      if (!cityCore[i] || !isW(i)) continue;
      const x = i % W, y = (i / W) | 0;
      let all = true;
      for (let dy = -1; dy <= 1 && all; dy++) for (let dx = -1; dx <= 1; dx++) { if (!inb(x + dx, y + dy) || !isW(idx(x + dx, y + dy))) { all = false; break; } }
      if (all) eroded[i] = 1;
    }
    for (let i = 0; i < W * H; i++) {
      if (!cityCore[i] || !isW(i)) continue;
      const x = i % W, y = (i / W) | 0;
      let keep = false;
      for (let dy = -1; dy <= 1 && !keep; dy++) for (let dx = -1; dx <= 1; dx++) if (inb(x + dx, y + dy) && eroded[idx(x + dx, y + dy)]) { keep = true; break; }
      if (!keep) tiles[i] = T.GRASS;
    }
  } else for (const hw of GEO.highways) {
    const pts = meander(hw.via.map(resolve), rng, 22 * S, 3 * S);
    const isRoad = hw.type === 'road';
    stampPolyline(pts, isRoad ? 1.0 * S : 1.5 * S, (x, y) => {
      const i = idx(x, y);
      if (cityCore[i]) return;
      const cur = tiles[i];
      if (cur === T.WATER || cur === T.DEEP || cur === T.BRIDGE) tiles[i] = T.BRIDGE;
      else if (cur === T.ROCK || cur === T.MOUNTAIN || cur === T.TUNNEL) tiles[i] = T.TUNNEL;
      else if (cur !== T.HIGHWAY) tiles[i] = isRoad ? T.ROAD : T.HIGHWAY;
    });
  }

  const buildings: Building[] = [];
  const containers: ContainerSpawn[] = [];
  const vehicles: VehicleSpawn[] = [];
  const npcs: NpcSpawn[] = [];
  const ports: { x: number; y: number; region: string }[] = [];
  const bConts = new Map<number, number[]>(); // 건물 id → 컨테이너 id 목록

  const regionOf = (x: number, y: number): string | null => {
    let best: string | null = null, bd = 1e9;
    for (const r of regions) { const d = Math.hypot(x - r.cx, y - r.cy) / r.r; if (d < 1.8 && d < bd) { bd = d; best = r.def.id; } }
    return best;
  };

  const writeBuilding = (type: string, x: number, y: number, w: number, h: number, door: [number, number], region: string | null, floor: number = T.FLOOR, before?: () => void) => {
    const id = buildings.length;
    for (let yy = y - 1; yy <= y + h; yy++) for (let xx = x - 1; xx <= x + w; xx++) if (inb(xx, yy)) reserved[idx(xx, yy)] = 1;
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) {
      const edge = xx === x || yy === y || xx === x + w - 1 || yy === y + h - 1;
      tiles[idx(xx, yy)] = edge ? T.WALL : floor;
    }
    // 내부 칸막이 (방). 2칸 통로를 남긴다.
    if (floor === T.FLOOR) {
      const mx = x + Math.floor(w / 2), my = y + Math.floor(h / 2);
      if (w >= 12) {
        const gap = y + 1 + rint(rng, 1, Math.max(1, h - 5));
        for (let yy = y + 1; yy < y + h - 1; yy++) if (yy !== gap && yy !== gap + 1) tiles[idx(mx, yy)] = T.WALL;
      }
      if (h >= 12) {
        const gap = x + 1 + rint(rng, 1, Math.max(1, w - 5));
        for (let xx = x + 1; xx < x + w - 1; xx++) if (xx !== gap && xx !== gap + 1) tiles[idx(xx, my)] = T.WALL;
        if (w >= 12) { tiles[idx(mx + 1, my)] = floor; tiles[idx(mx - 1, my)] = floor; tiles[idx(mx, my + 1)] = floor; tiles[idx(mx, my - 1)] = floor; }
      }
    }
    tiles[idx(door[0], door[1])] = T.DOOR;
    // [QA 수정] 문 바로 안쪽이 칸막이 벽이면 막다른 문이 되므로 한 칸을 바닥으로 연다
    const inX = door[0] + (door[0] === x ? 1 : door[0] === x + w - 1 ? -1 : 0), inY = door[1] + (door[1] === y ? 1 : door[1] === y + h - 1 ? -1 : 0);
    if (tiles[idx(inX, inY)] === T.WALL) tiles[idx(inX, inY)] = floor;
    before?.();
    const def = BUILDINGS[type];
    const b: Building = { id, type, x, y, w, h, region, door };
    buildings.push(b);
    const nC = def ? rint(rng, def.containers[0], def.containers[1]) : 1;
    // Phase 2: 시설별 가구 배치 → 컨테이너는 가구 위에 놓인다 (furnish.ts)
    const items = furnishBuilding(tiles, rng, type, b, floor, nC);
    const cl: number[] = [];
    for (const it of items) if (it.box) { cl.push(containers.length); containers.push({ id: containers.length, x: it.x + 0.5, y: it.y + 0.5, btype: type, region, building: id, furn: it.furn }); }
    bConts.set(id, cl);
    if (type === 'gas') placePumps(tiles, reserved, rng, b, S);
    return b;
  };

  const bsize = (type: string): [[number, number], [number, number]] => {
    const [a, b] = BUILDINGS[type].size;
    return [[s(a[0]), s(a[1])], [s(b[0]), s(b[1])]];
  };
  const rectFree = (x: number, y: number, w: number, h: number) => {
    if (x < 2 || y < 2 || x + w >= W - 2 || y + h >= H - 2) return false;
    for (let yy = y - 1; yy <= y + h; yy++) for (let xx = x - 1; xx <= x + w; xx++) {
      const i = idx(xx, yy);
      const inner = xx >= x && yy >= y && xx < x + w && yy < y + h;
      if (reserved[i]) return false;
      if (inner ? !BUILDABLE.has(tiles[i]) : !(BUILDABLE.has(tiles[i]) || isRoadLike(tiles[i]))) return false;
    }
    return true;
  };
  const findDoor = (x: number, y: number, w: number, h: number, needRoad: boolean): [number, number] | null => {
    const cands: [number, number, number][] = [];
    const sides: [number, number, number, number][] = [];
    for (let xx = x + 2; xx < x + w - 2; xx++) { sides.push([xx, y, 0, -1]); sides.push([xx, y + h - 1, 0, 1]); }
    for (let yy = y + 2; yy < y + h - 2; yy++) { sides.push([x, yy, -1, 0]); sides.push([x + w - 1, yy, 1, 0]); }
    for (const [dx0, dy0, ox, oy] of sides) {
      // 칸막이 벽 바로 앞은 문으로 쓰지 않는다
      if (tiles[idx(dx0 - ox, dy0 - oy)] === T.WALL) continue;
      let score = 0;
      for (let k = 1; k <= 3 * S; k++) {
        const tx = dx0 + ox * k, ty = dy0 + oy * k;
        if (!inb(tx, ty)) break;
        const t = tiles[idx(tx, ty)];
        // [Phase 2.5 수정] 울타리·벽·물 너머의 도로를 보고 문을 내던 버그 — 걸을 수 없는 칸에서 탐색을 멈춘다
        if (!TILES[t].walk) { if (k === 1) score = -1; break; }
        if (isRoadLike(t)) { score = 10 - k; break; }
        if (t === T.CONCRETE) score = Math.max(score, 2);
      }
      // 카메라(남·동쪽)를 향한 문 선호 → 아이소메트릭에서 입구가 잘 보인다
      if (oy === 1 || ox === 1) score += 0.5;
      if (score > 0 || (!needRoad && score >= 0)) cands.push([dx0, dy0, score + rng()]);
    }
    if (!cands.length) return null;
    cands.sort((a, b) => b[2] - a[2]);
    return [cands[0][0], cands[0][1]];
  };
  const tryPlace = (type: string, cx: number, cy: number, radius: number, region: string | null, attempts = 30, needRoad = true, shrink = 1): Building | null => {
    const [b0, b1] = bsize(type);
    const s0: [number, number] = [Math.max(6, Math.round(b0[0] * shrink)), Math.max(6, Math.round(b0[1] * shrink))];
    const s1: [number, number] = [Math.max(s0[0], Math.round(b1[0] * shrink)), Math.max(s0[1], Math.round(b1[1] * shrink))];
    for (let a = 0; a < attempts; a++) {
      let w = rint(rng, s0[0], s1[0]), h = rint(rng, s0[1], s1[1]);
      if (rng() < 0.5) [w, h] = [h, w];
      const ang = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * radius;
      const x = Math.round(cx + Math.cos(ang) * rr - w / 2), y = Math.round(cy + Math.sin(ang) * rr - h / 2);
      if (!rectFree(x, y, w, h)) continue;
      // 칸막이 생성 전에 문 위치를 정하므로 임시로 바닥을 깔아둔 상태가 아님 → 외곽 기준으로만 판단
      const door = findDoor(x, y, w, h, needRoad);
      if (!door) continue;
      return writeBuilding(type, x, y, w, h, door, region);
    }
    return null;
  };
  /** 도시 블록(필지) 안에 맞춰 건물 배치 */
  const placeInLot = (type: string, lx: number, ly: number, lw: number, lh: number, region: string | null): Building | null => {
    const [s0, s1] = bsize(type);
    for (const flip of rng() < 0.5 ? [false, true, false, true, false, true] : [true, false, true, false, true, false]) {
      const minW = flip ? s0[1] : s0[0], minH = flip ? s0[0] : s0[1];
      const maxW = flip ? s1[1] : s1[0], maxH = flip ? s1[0] : s1[1];
      if (lw < minW || lh < minH) continue;
      const w = Math.min(lw, rint(rng, minW, maxW)), h = Math.min(lh, rint(rng, minH, maxH));
      const x = lx + rint(rng, 0, lw - w), y = ly + rint(rng, 0, lh - h);
      let ok = true;
      for (let yy = y; yy < y + h && ok; yy++) for (let xx = x; xx < x + w; xx++) if (reserved[idx(xx, yy)] || !BUILDABLE.has(tiles[idx(xx, yy)])) { ok = false; break; }
      if (!ok) continue;
      const door = findDoor(x, y, w, h, true);
      if (!door) continue;
      return writeBuilding(type, x, y, w, h, door, region);
    }
    return null;
  };
  const cityLots = new Map<string, [number, number, number, number][]>();
  const lotCollectors: (() => void)[] = [];

  // ---------- 6. 공항 ----------
  for (const ap of GEO.airports) {
    const ax = Math.round(lonToX(ap.lon)), ay = Math.round(latToY(ap.lat));
    const horiz = ap.dir === 'h';
    const rw = horiz ? s(ap.len) : s(4), rh = horiz ? s(4) : s(ap.len);
    const x0 = ax - Math.floor(rw / 2), y0 = ay - Math.floor(rh / 2);
    const m = s(3);
    for (let y = y0 - m; y < y0 + rh + m; y++) for (let x = x0 - m; x < x0 + rw + m; x++) {
      if (!inb(x, y)) continue;
      const i = idx(x, y);
      const inRw = x >= x0 && x < x0 + rw && y >= y0 && y < y0 + rh;
      if (tiles[i] === T.DEEP) continue;
      tiles[i] = inRw ? T.RUNWAY : T.CONCRETE;
      reserved[i] = 1;
    }
    const tw = s(16), th = s(10);
    const tx = horiz ? ax - s(8) : x0 + rw + s(4), ty = horiz ? y0 + rh + s(4) : ay - s(5);
    for (let y = ty - 1; y < ty + th + s(3); y++) for (let x = tx - 1; x < tx + tw + 1; x++) if (inb(x, y) && tiles[idx(x, y)] !== T.DEEP && tiles[idx(x, y)] !== T.RUNWAY) tiles[idx(x, y)] = T.CONCRETE;
    writeBuilding('terminal', tx, ty, tw, th, [tx + (tw >> 1), ty + th - 1], regionOf(tx, ty));
    drawRoadTo(tx + (tw >> 1), ty + th + s(2), 2);
  }

  // ---------- 7. 가상의 재난통제센터 (서울 중심부) ----------
  const ctlX = Math.round(lonToX(126.98)), ctlY = Math.round(latToY(37.64));
  {
    const CW = s(52), CH = s(44);
    const x0 = ctlX - (CW >> 1), y0 = ctlY - (CH >> 1);
    // 통제센터 둘레 광장(차량이 게이트까지 접근할 수 있도록 건물을 짓지 않는 콘크리트 띠)
    const APRON = s(6);
    for (let y = y0 - APRON; y < y0 + CH + APRON; y++) for (let x = x0 - APRON; x < x0 + CW + APRON; x++) {
      if (!inb(x, y)) continue;
      const i = idx(x, y);
      if (tiles[i] === T.DEEP || tiles[i] === T.WATER) continue;
      tiles[i] = T.CONCRETE; reserved[i] = 1;
    }
    for (let y = y0; y < y0 + CH; y++) for (let x = x0; x < x0 + CW; x++) {
      const i = idx(x, y);
      const edge = x === x0 || y === y0 || x === x0 + CW - 1 || y === y0 + CH - 1;
      const gate = (Math.abs(x - ctlX) <= s(2) && (y === y0 || y === y0 + CH - 1)) || (Math.abs(y - ctlY) <= s(2) && (x === x0 || x === x0 + CW - 1));
      tiles[i] = edge && !gate ? T.BARRICADE : T.CONCRETE;
      reserved[i] = 1;
    }
    for (let k = 0; k < 40; k++) {
      const bx = rint(rng, x0 + 4, x0 + CW - 8), by = rint(rng, y0 + 4, y0 + CH - 8);
      if (Math.abs(bx - ctlX) < s(16) && Math.abs(by - ctlY) < s(13)) continue;
      const hz = rng() < 0.5;
      for (let j = 0; j < s(3); j++) tiles[idx(bx + (hz ? j : 0), by + (hz ? 0 : j))] = T.BARRICADE;
    }
    const bw = s(26), bh = s(20), bx0 = ctlX - (bw >> 1), by0 = ctlY - (bh >> 1);
    for (let y = by0; y < by0 + bh; y++) for (let x = bx0; x < bx0 + bw; x++) tiles[idx(x, y)] = T.CONCRETE;
    writeBuilding('control', bx0, by0, bw, bh, [ctlX, by0 + bh - 1], 'seoul', T.CONTROL, () => {
      tiles[idx(ctlX, by0)] = T.DOOR; tiles[idx(bx0, ctlY)] = T.DOOR; tiles[idx(bx0 + bw - 1, ctlY)] = T.DOOR;
      for (const [px, py] of [[-6, -5], [6, -5], [-6, 5], [6, 5]]) for (let j = 0; j < S * 2; j++) for (let k = 0; k < S * 2; k++) tiles[idx(ctlX + s(px) + j, ctlY + s(py) + k)] = T.WALL;
      // 중앙(Phase 5 정상화 버튼 자리)은 가구 금지 구역 — 콘크리트 바닥으로 비워 둔다
      for (let yy = ctlY - s(3); yy <= ctlY + s(3); yy++) for (let xx = ctlX - s(3); xx <= ctlX + s(3); xx++) tiles[idx(xx, yy)] = T.CONCRETE;
    });
    for (let k = 0; k < 6; k++) npcs.push({ x: ctlX + rint(rng, -s(10), s(10)) + 0.5, y: ctlY + rint(rng, -s(7), s(7)) + 0.5, npc: 'armed', region: 'seoul' });
  }

  // ---------- 8. 가상 군사시설 ----------
  for (const mb of GEO.military) {
    const mx = Math.round(lonToX(mb.lon)), my = Math.round(latToY(mb.lat));
    const MW = s(30), MH = s(22), x0 = mx - (MW >> 1), y0 = my - (MH >> 1);
    let ok = true;
    for (let y = y0; y < y0 + MH && ok; y++) for (let x = x0; x < x0 + MW; x++) if (!inb(x, y) || tiles[idx(x, y)] === T.DEEP || reserved[idx(x, y)]) { ok = false; break; }
    if (!ok) continue;
    for (let y = y0; y < y0 + MH; y++) for (let x = x0; x < x0 + MW; x++) {
      const i = idx(x, y);
      const edge = x === x0 || y === y0 || x === x0 + MW - 1 || y === y0 + MH - 1;
      const gate = Math.abs(x - mx) <= s(2) && y === y0 + MH - 1;
      tiles[i] = edge && !gate ? T.FENCE : T.CONCRETE;
      reserved[i] = 1;
    }
    const reg = regionOf(mx, my);
    writeBuilding('military', x0 + s(3), y0 + s(3), s(11), s(7), [x0 + s(8), y0 + s(10) - 1], reg);
    writeBuilding('military', x0 + s(16), y0 + s(3), s(11), s(7), [x0 + s(21), y0 + s(10) - 1], reg);
    vehicles.push({ x: x0 + s(7) + 0.5, y: y0 + s(15) + 0.5, type: 'military', angle: 0 }, { x: x0 + s(20) + 0.5, y: y0 + s(15) + 0.5, type: 'military', angle: 0 });
    if (mb.armed) for (let k = 0; k < 4; k++) npcs.push({ x: x0 + rint(rng, s(3), MW - s(4)) + 0.5, y: y0 + rint(rng, s(11), MH - s(3)) + 0.5, npc: 'armed', region: reg });
    drawRoadTo(mx, y0 + MH + S, 2);
  }

  // ---------- 9. 도시 도로망 ----------
  prog('도시');
  // 먼저 그린 도시가 차지한 타일은 다음 도시가 덮어쓰지 않는다 (수도권처럼 도시가 겹칠 때)
  const claimed = new Uint8Array(W * H);
  for (const rg of regions) {
    const { cx, cy, r, def } = rg;
    if (def.style === 'busan') { genBusanRoads(rg); continue; }
    const B = s(def.style === 'dense' ? 12 : def.style === 'island' ? 9 : 10);
    const RW = s(2), P = B + RW;
    const ox = rint(rng, 0, P - 1), oy = rint(rng, 0, P - 1);
    const lots: [number, number, number, number][] = [];
    cityLots.set(def.id, lots);
    for (let y = cy - r - 8; y <= cy + r + 8; y++) for (let x = cx - r - 8; x <= cx + r + 8; x++) {
      if (!inb(x, y)) continue;
      const i = idx(x, y);
      const lim = r * (0.85 + 0.3 * nz.fbm(x / (15 * S), y / (15 * S), 2));
      if (Math.hypot(x - cx, y - cy) > lim || reserved[i] || claimed[i]) continue;
      const cur = tiles[i];
      // 실제 지도 모드: 도시 토지이용(CONCRETE)도 게임용 격자 블록으로 다시 짠다 (실제 도로는 유지)
      if (cur === T.DEEP || cur === T.HIGHWAY || cur === T.BRIDGE || cur === T.TUNNEL || cur === T.RUNWAY || cur === T.ROAD || cur === T.ALLEY || cur === T.STEEP) continue;
      if (cur === T.CONCRETE && !real) continue;
      const lx = x - cx + ox + 1000 * P, ly = y - cy + oy + 1000 * P;
      const onRoad = lx % P < RW || ly % P < RW;
      const major = (Math.floor(lx / P) % 2 === 0 && lx % P < RW) || (Math.floor(ly / P) % 2 === 0 && ly % P < RW);
      if (cur === T.WATER) { if (onRoad && major) { tiles[i] = T.BRIDGE; claimed[i] = 1; } continue; }
      tiles[i] = onRoad ? T.ROAD : T.CONCRETE;
      claimed[i] = 1;
    }
    lotCollectors.push(() => {
      const n = Math.ceil(r / P) + 1;
      const hB = B >> 1;
      for (let by = -n; by <= n; by++) for (let bx = -n; bx <= n; bx++) {
        const x0 = cx - ox + bx * P + RW, y0 = cy - oy + by * P + RW;
        const subs: [number, number, number, number][] = [[x0, y0, B, B], [x0, y0, hB, B], [x0 + hB, y0, B - hB, B], [x0, y0, B, hB], [x0, y0 + hB, B, B - hB],
          [x0, y0, hB, hB], [x0 + hB, y0, B - hB, hB], [x0, y0 + hB, hB, B - hB], [x0 + hB, y0 + hB, B - hB, B - hB]];
        for (const [sx, sy, sw, sh] of subs) {
          let bad = 0;
          for (let yy = sy; yy < sy + sh; yy++) for (let xx = sx; xx < sx + sw; xx++) if (!inb(xx, yy) || tiles[idx(xx, yy)] !== T.CONCRETE || reserved[idx(xx, yy)]) bad++;
          if (bad <= sw * sh * 0.12) { lots.push([sx, sy, sw, sh]); if (sw === B && sh === B) break; }
        }
      }
    });
  }

  // ---------- 10. 항구 ----------
  for (const rg of regions) {
    if (!rg.def.tags.includes('port')) continue;
    const best = findCoast(rg.cx, rg.cy, rg.r * 1.8);
    if (!best) continue;
    const [px, py, dx, dy] = best;
    const L = s(10), Wd = S + 1;
    for (let k = -1; k < L; k++) for (let wv = -Wd; wv <= Wd; wv++) {
      const x = px + dx * k + (dy !== 0 ? wv : 0), y = py + dy * k + (dx !== 0 ? wv : 0);
      if (inb(x, y)) { tiles[idx(x, y)] = T.PIER; reserved[idx(x, y)] = 1; }
    }
    const ex = px + dx * L, ey = py + dy * L;
    for (let b = 0; b < 3; b++) {
      const sx = ex + (dy !== 0 ? (b - 1) * s(3) : dx * s(2)), sy = ey + (dx !== 0 ? (b - 1) * s(3) : dy * s(2));
      if (inb(sx, sy) && TILES[tiles[idx(sx, sy)]].boat) vehicles.push({ x: sx + 0.5, y: sy + 0.5, type: 'boat', angle: Math.atan2(dy, dx) });
    }
    ports.push({ x: ex, y: ey, region: rg.def.id });
    drawRoadTo(px - dx * 2, py - dy * 2, 2, rg.cx, rg.cy);
    tryPlace('port_wh', px - dx * s(6), py - dy * s(6), s(8), rg.def.id, 40);
  }

  // ---------- 11. 산업단지 ----------
  for (const ind of GEO.industrial) {
    const ix = Math.round(lonToX(ind.lon)), iy = Math.round(latToY(ind.lat));
    const P = s(21), R = ind.r * 2 * S;
    for (let y = iy - R; y <= iy + R; y++) for (let x = ix - R; x <= ix + R; x++) {
      if (!inb(x, y) || Math.hypot(x - ix, y - iy) > R) continue;
      const i = idx(x, y);
      const cur = tiles[i];
      if (reserved[i] || cur === T.DEEP || cur === T.WATER || cur === T.HIGHWAY || cur === T.BRIDGE || cur === T.TUNNEL) continue;
      const lx = x - ix + 1000 * P, ly = y - iy + 1000 * P;
      tiles[i] = lx % P < S * 2 || ly % P < S * 2 ? T.ROAD : T.CONCRETE;
    }
    const n = Math.round(ind.r * 1.4);
    for (let k = 0; k < n; k++) tryPlace(rng() < 0.65 ? 'factory' : 'warehouse', ix, iy, R * 0.9, regionOf(ix, iy), 25);
  }

  // ---------- 12. 도시 건물 ----------
  prog('건물');
  for (const fn of lotCollectors) fn();
  if (process.env.WDBG) for (const [k, v] of cityLots) console.log("lots", k, v.length, v.filter(l => l[2] >= 18).length);
  for (const rg of regions) {
    const { cx, cy, r, def } = rg;
    const mix: Record<string, number> = { ...(def.style === 'dense' ? CITY_MIX.dense : CITY_MIX.default) };
    if (def.tags.includes('industrial')) for (const [k, v] of Object.entries(CITY_MIX.industrial)) mix[k] = (mix[k] || 0) + v;
    if (def.tags.includes('research')) for (const [k, v] of Object.entries(CITY_MIX.research)) mix[k] = (mix[k] || 0) + v;
    if (def.tags.includes('farmland')) for (const [k, v] of Object.entries(CITY_MIX.farmland)) mix[k] = (mix[k] || 0) + v;
    const req = [...REQUIRED_BUILDINGS];
    if (def.radius >= 20) req.push('hospital', 'police', 'mart', 'convenience', 'convenience', 'gas', 'school');
    if (def.id === 'seoul') req.push('hospital', 'police', 'police', 'mart', 'lab', 'convenience', 'convenience', 'gas', 'hospital');
    const lots = cityLots.get(def.id);
    if (lots && lots.length) {
      for (let i = lots.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [lots[i], lots[j]] = [lots[j], lots[i]]; }
      const byCenter = [...lots].sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy));
      for (const type of req) {
        let ok = false;
        for (const L of byCenter) if (placeInLot(type, L[0], L[1], L[2], L[3], def.id)) { ok = true; break; }
        // 필지에 안 맞으면(작은 블록 도시) 도시 안 빈터에 크기를 줄여서라도 배치 — 출생 지역마다 필수 시설 보장
        for (const shrink of [1, 0.8, 0.65]) { if (ok) break; ok = !!tryPlace(type, cx, cy, r * 0.95, def.id, 120, true, shrink); }
        if (!ok) ok = !!tryPlace(type, cx, cy, r * 1.6, def.id, 200, true, 0.65); // 도심이 좁으면(바다·산) 외곽에라도
      }
      // 도시 규모별 밀집도: 소도시는 빈 필지(공터·공원)를 더 남긴다
      const skipLot = def.id === 'seoul' ? 0 : def.radius >= 28 ? 0.05 : def.radius >= 20 ? 0.1 : 0.18;
      const SMALL = new Set(['house', 'convenience', 'gas', 'farmhouse']);
      const smallMix = def.style === 'dense' ? { house: 3, apartment: 6, convenience: 1.4, gas: 0.2 } : { house: 7, apartment: 2.5, convenience: 1.3, gas: 0.3 };
      for (const [lx, ly, lw, lh] of lots) {
        if (rng() < skipLot) continue;
        const type = weighted<string>(rng, mix);
        // 큰 건물을 놓은 뒤에도 남는 사분면은 작은 건물로 채운다 (필지 밀도 ↑)
        const big = !SMALL.has(type) && !!placeInLot(type, lx, ly, lw, lh, def.id);
        if (big && rng() < (def.id === 'seoul' ? 0.2 : 0.4)) continue;
        const hw = lw >= s(9) ? lw >> 1 : lw, hh = lh >= s(9) ? lh >> 1 : lh;
        for (let qy = ly; qy + hh <= ly + lh; qy += hh) for (let qx = lx; qx + hw <= lx + lw; qx += hw) {
          const t = SMALL.has(type) && rng() < 0.4 ? type : weighted<string>(rng, smallMix);
          placeInLot(t, qx, qy, hw - 1, hh - 1, def.id);
        }
      }
      const extra = Math.round((r * r) / (S * S) * (real ? 1.8 : 0.8));
      for (let a = 0; a < extra; a++) tryPlace(weighted(rng, { house: 6, convenience: 2, apartment: 2, gas: 0.6, warehouse: 0.6 }), cx, cy, r, def.id, 1);
    } else {
      for (const type of req) {
        let b: Building | null = null;
        for (let k = 0; k < 4 && !b; k++) b = tryPlace(type, cx, cy, r * (0.6 + k * 0.15), def.id, 80);
        for (const shrink of [0.8, 0.65]) if (!b) b = tryPlace(type, cx, cy, r * 0.95, def.id, 120, true, shrink);
      }
      const attempts = Math.round(((r * r) / (S * S)) * (def.style === 'busan' ? 9 : 2.5));
      for (let a = 0; a < attempts; a++) tryPlace(weighted(rng, mix), cx, cy, r * 0.98, def.id, 2);
    }
  }

  // ---------- 13. 소도시·농촌 ----------
  prog('농촌');
  const towns: { name: string; x: number; y: number }[] = [];
  for (const [lo, la, name] of GEO.towns) {
    const tx = Math.round(lonToX(lo)), ty = Math.round(latToY(la));
    towns.push({ name, x: tx, y: ty });
    const P = s(10), R = s(9);
    for (let y = ty - R; y <= ty + R; y++) for (let x = tx - R; x <= tx + R; x++) {
      if (!inb(x, y) || Math.hypot(x - tx, y - ty) > R) continue;
      const i = idx(x, y);
      const cur = tiles[i];
      if (reserved[i] || (!BUILDABLE.has(cur) && cur !== T.MOUNTAIN && cur !== T.ROCK)) continue;
      const lx = x - tx + 1000 * P, ly = y - ty + 1000 * P;
      tiles[i] = lx % P < S * 2 || ly % P < S * 2 ? T.ROAD : T.CONCRETE;
    }
    for (const type of ['convenience', 'gas', 'house', 'house', 'farmhouse', 'house', 'market', 'house']) tryPlace(type, tx, ty, R, null, 25);
  }
  // 실제 지도 모드: 도시 원 밖의 실제 시가지(OSM landuse: 주거·상업·공업)에 게임용 건물을 채운다.
  // 위치는 실제 토지이용을 따르지만 건물 자체는 생성물 → provenance GENERATED 로 구분된다.
  if (real) {
    const inCity = (x: number, y: number) => regions.some(rg => Math.hypot(x - rg.cx, y - rg.cy) <= rg.r * 1.05);
    const MIX: Record<number, Record<string, number>> = {
      1: { house: 6, apartment: 3, convenience: 1.2, gas: 0.3 },
      2: { convenience: 3, mart: 1, market: 1, house: 2, apartment: 2, gas: 0.7, hospital: 0.4, police: 0.4 },
      3: { factory: 3, warehouse: 3, gas: 0.6, convenience: 0.4 },
    };
    const step = 5 * S;
    let added = 0; const dbg = [0, 0, 0];
    for (let y = step; y < H - step && added < 1400; y += step) for (let x = step; x < W - step && added < 1400; x += step) {
      const jx = x + rint(rng, -S, S), jy = y + rint(rng, -S, S);
      const u = real.urban[idx(jx, jy)];
      if (!u || u > 3) continue;
      dbg[0]++;
      if (inCity(jx, jy)) continue;
      dbg[1]++;
      if (!nearRoad(jx, jy, s(4))) continue;
      dbg[2]++;
      if (rng() > (u === 3 ? 0.35 : 0.6)) continue;
      if (tryPlace(weighted<string>(rng, MIX[u]), jx, jy, s(6), regionOf(jx, jy), 10, true, 0.75)) added++;
    }
    if (process.env.WDBG) console.log('urban fill', added, dbg);
  }
  for (let a = 0; a < 7000; a++) {
    const x = rint(rng, 4, W - 5), y = rint(rng, 4, H - 5);
    const t = tiles[idx(x, y)];
    if (t !== T.FARM && t !== T.GRASS) continue;
    if (!nearRoad(x, y, s(4))) continue;
    tryPlace('farmhouse', x, y, s(2), regionOf(x, y), 3);
  }


  // ---------- 13.4 필수 시설 보장 (Phase 2.5-A) ----------
  // 출생 지역마다 식량·시장/마트·의료·장비·주유 시설이 "걸어서 조사 가능한 컨테이너"와 함께 있어야 한다.
  // 기존 배치에서 빠진 것만 별도 난수열로 보충한다(빠진 것이 없으면 지도는 이전과 같다).
  prog('필수 시설 검증');
  const facLog: string[] = [];
  const mainRng = rng;
  rng = mulberry32((seed ^ 0x2545f491) >>> 0);
  /** 건물 주변에서 걸어 들어가 조사할 수 있는 컨테이너가 하나라도 있는가 */
  const bOk = (b: Building) => {
    const cl = bConts.get(b.id);
    if (!cl || !cl.length) return false;
    const reached = localReach(tiles, b);
    return cl.some(ci => canSearchFrom(tiles, reached, containers[ci].x, containers[ci].y));
  };
  const placeFallback = (type: string, rg: RegionPlace): Building | null => {
    const lots = cityLots.get(rg.def.id);
    if (lots) {
      const byC = [...lots].sort((a, b) => Math.hypot(a[0] - rg.cx, a[1] - rg.cy) - Math.hypot(b[0] - rg.cx, b[1] - rg.cy));
      for (const L of byC) { const b = placeInLot(type, L[0], L[1], L[2], L[3], rg.def.id); if (b && bOk(b)) return b; }
    }
    // 필지가 없거나(부산 등) 다 찼으면 도시 안 빈터에, 크기를 단계적으로 줄여서라도(소형 시장·마트)
    for (const [shrink, rad, road] of [[1, 0.9, true], [0.8, 0.95, true], [0.65, 1.1, true], [0.5, 1.25, true], [0.5, 1.5, true], [0.5, 1.5, false], [0.4, 1.8, false]] as const) {
      // 마지막 두 단계: 문 앞 도로 조건 대신 "건물 밖에서 걸어 들어와 조사 가능"(bOk)만 요구하고, 최종 검증에서 출생점 도보 연결을 다시 확인한다
      const b = tryPlace(type, rg.cx, rg.cy, rg.r * rad, rg.def.id, road ? 160 : 400, road, shrink);
      if (b && bOk(b)) return b;
    }
    return null;
  };
  const hasKind = (rid: string, kind: string) => buildings.some(b => b.region === rid && facilityKindsOf(b.type).includes(kind as never) && bOk(b));
  const reqTypes = [...new Set(REQUIRED_BUILDINGS)];
  for (const rg of regions) {
    const rid = rg.def.id;
    for (const type of reqTypes) {
      if (buildings.some(b => b.region === rid && b.type === type && bOk(b))) continue;
      const b = placeFallback(type, rg);
      facLog.push(`${rg.def.name}: ${BUILDINGS[type]?.label ?? type} ${b ? `보충(${b.w}x${b.h} #${b.id})` : '보충 실패'}`);
    }
    for (const kind of REQUIRED_KINDS) {
      if (hasKind(rid, kind)) continue;
      let b: Building | null = null;
      for (const type of FALLBACK_TYPES[kind]) if (!b) b = placeFallback(type, rg);
      facLog.push(`${rg.def.name}: ${kind} 시설 ${b ? `대체 보충(${b.type} #${b.id})` : '확보 실패'}`);
    }
  }
  rng = mainRng;

  // ---------- 13.5 서울 도심 버려진 차량 (WRECK) ----------
  // 외곽 → 통제센터로 갈수록 밀도가 높다. 도보는 항상 통과 가능(WRECK 은 느리게 걸을 수 있음),
  // 차량은 외곽에서 통제센터 게이트 앞까지 최소 한 경로가 남도록 덩어리마다 BFS 로 확인한다.
  const seoulRg = regionById.get('seoul')!;
  const wreckObjs: { x: number; y: number; w: number; h: number; dir: 0 | 1 }[] = [];
  const wreckStats = placeSeoulWrecks(seoulRg);

  // ---------- 14. 차량 스폰 ----------
  const carFits = (x: number, y: number, ang: number, len: number) => {
    // 차체(길이 len, 폭 ~2타일)가 놓일 자리가 모두 차량 통행 가능한지
    const ca = Math.cos(ang), sa = Math.sin(ang);
    for (let k = -len / 2; k <= len / 2; k += 0.5) for (const w of [-0.7, 0.7]) {
      const px = x + ca * k - sa * w, py = y + sa * k + ca * w;
      if (!inb(Math.floor(px), Math.floor(py)) || !TILES[tiles[idx(Math.floor(px), Math.floor(py))]].drive) return false;
    }
    return true;
  };
  const roadAngle = (x: number, y: number): number => {
    let hx = 0, hy = 0;
    for (let k = -6; k <= 6; k++) { if (inb(x + k, y) && TILES[tiles[idx(x + k, y)]].drive) hx++; if (inb(x, y + k) && TILES[tiles[idx(x, y + k)]].drive) hy++; }
    const base = hx >= hy ? 0 : Math.PI / 2;
    return base + (rng() < 0.5 ? 0 : Math.PI) + (rng() - 0.5) * 0.25;
  };
  let vehOverlapRejected = 0;
  const pushVehicle = (x: number, y: number, type: string, ang?: number) => {
    // 서울 도심(0.55r) 안에는 어느 지역 스폰이든 운전 가능한 차량을 두지 않는다
    if (Math.hypot(x - seoulRg.cx, y - seoulRg.cy) < seoulRg.r * 0.55) return false;
    const a = ang ?? roadAngle(x, y);
    const len = (VEHICLE_LEN[type] ?? 2) * S;
    if (!carFits(x + 0.5, y + 0.5, a, len)) return false;
    // Phase 2.5: 차량끼리 겹치거나 붙어서 생성되지 않게 (차체 길이 + 여유 1.5타일)
    const minD = Math.max(len, 2.2 * S) + 1.5;
    if (vehicles.some(v => Math.abs(v.x - x - 0.5) < minD && Math.abs(v.y - y - 0.5) < minD && Math.hypot(v.x - x - 0.5, v.y - y - 0.5) < minD)) { vehOverlapRejected++; return false; }
    vehicles.push({ x: x + 0.5, y: y + 0.5, type, angle: a });
    return true;
  };
  for (const rg of regions) {
    // vehicleDifficulty 1(쉬움)~5(어려움). 서울 도심(0.55r 안)에는 운전 가능한 차량을 두지 않는다.
    const n = Math.round((rg.r / S) * 1.4 * (6 - rg.def.vehicleDifficulty) / 3);
    const minD = rg.def.id === 'seoul' ? rg.r * 0.55 : 0;
    let placed = 0;
    for (let a = 0; a < n * 40 && placed < n; a++) {
      const x = rint(rng, rg.cx - rg.r, rg.cx + rg.r), y = rint(rng, rg.cy - rg.r, rg.cy + rg.r);
      if (!inb(x, y) || Math.hypot(x - rg.cx, y - rg.cy) < minD) continue;
      const t = tiles[idx(x, y)];
      if (t !== T.ROAD && t !== T.ALLEY && t !== T.STEEP) continue;
      if (pushVehicle(x, y, weighted(rng, { compact: 3, sedan: 6, suv: 3, motorbike: 2.5, truck: 1.2 }))) placed++;
    }
  }
  for (const b of buildings) {
    const vt = b.type === 'police' ? 'police' : b.type === 'hospital' ? 'ambulance' : b.type === 'gas' ? weighted(rng, { sedan: 2, suv: 1, truck: 1, motorbike: 1 }) : null;
    if (!vt) continue;
    if (b.region === 'seoul' && Math.hypot(b.door[0] - seoulRg.cx, b.door[1] - seoulRg.cy) < seoulRg.r * 0.55) continue; // 서울 도심 제외
    // 문 근처 도로·콘크리트 중 차체가 들어가는 자리
    let done = false;
    for (let rr = 2; rr <= s(6) && !done; rr++) for (let k = 0; k < 16 && !done; k++) {
      const a = (k / 16) * Math.PI * 2;
      const xx = Math.round(b.door[0] + Math.cos(a) * rr), yy = Math.round(b.door[1] + Math.sin(a) * rr);
      if (!inb(xx, yy)) continue;
      const t = tiles[idx(xx, yy)];
      if (t !== T.ROAD && t !== T.CONCRETE) continue;
      done = pushVehicle(xx, yy, vt);
    }
  }

  // ---------- 15. 고정 NPC (Phase 3에서 사용) ----------
  for (const b of buildings) {
    if (b.type === 'market' || (b.type === 'mart' && rng() < 0.5)) {
      const sp = freeNear(b.door[0], b.door[1], s(3), t => t === T.CONCRETE || t === T.ROAD);
      if (sp) npcs.push({ x: sp[0] + 0.5, y: sp[1] + 0.5, npc: 'merchant', region: b.region });
    }
    if (b.type === 'hospital' && rng() < 0.6) npcs.push({ x: b.x + b.w / 2, y: b.y + b.h / 2, npc: 'medic', region: b.region });
  }

  // ---------- 16. 출생 지점 ----------
  prog('출생 지점');
  // 서울은 외곽의 지정 출생 구역에서만 (통제센터 근처 출생 금지)
  for (const rg of regions) {
    const minR = rg.def.id === 'seoul' ? 0.6 : 0;
    for (let a = 0; a < 6000 && rg.spawnPts.length < 48; a++) {
      const ang = rng() * Math.PI * 2, rr = (minR + Math.sqrt(rng()) * (0.85 - minR)) * rg.r;
      const x = Math.round(rg.cx + Math.cos(ang) * rr), y = Math.round(rg.cy + Math.sin(ang) * rr);
      if (!inb(x, y)) continue;
      const t = tiles[idx(x, y)];
      if (rg.def.id === 'seoul' && Math.hypot(x - ctlX, y - ctlY) < s(45)) continue;
      if (!((t === T.ROAD || t === T.CONCRETE || t === T.ALLEY || t === T.STEEP) && !reserved[idx(x, y)])) continue;
      // 고립된 조각(물·암벽에 둘러싸인 해안 바위 등) 금지: 반경 20 안에서 걸어서 닿는 칸이 200 이상이어야 한다
      if (spawnReach(x, y, 20, 200) < 200) continue;
      // 출생 직후 갇힌 느낌 방지: 상하좌우 중 한 방향은 6칸 이상 곧게 걸을 수 있어야 한다
      if (![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => { for (let k = 1; k <= 6; k++) { const xx = x + dx * k, yy = y + dy * k; if (!inb(xx, yy) || !TILES[tiles[idx(xx, yy)]].walk) return false; } return true; })) continue;
      rg.spawnPts.push([x + 0.5, y + 0.5]);
    }
  }
  function spawnReach(sx: number, sy: number, R: number, cap: number): number {
    const seen = new Set<number>([idx(sx, sy)]);
    const q: number[] = [idx(sx, sy)];
    while (q.length && seen.size < cap) {
      const k = q.pop()!, x = k % W, y = (k / W) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (!inb(nx, ny) || Math.abs(nx - sx) > R || Math.abs(ny - sy) > R) continue;
        const nk = idx(nx, ny);
        if (seen.has(nk) || !TILES[tiles[nk]].walk) continue;
        seen.add(nk); q.push(nk);
      }
    }
    return seen.size;
  }


  // ---------- 17. 최종 접근성 검증 (Phase 2.5-A) ----------
  // 출생점에서의 도보 BFS + 서버 조사 조건(거리 2.2·벽 차단)으로 모든 컨테이너를 검사한다.
  // 닿지 않는 컨테이너는 같은 건물 안 닿는 자리로 옮기고(ID 유지), 지역 특산품 보장 컨테이너를 지정한다.
  prog('접근성 검증');
  const tmp = { tiles, buildings, containers, regions } as unknown as MapGen;
  let reach = reachableContainers(tmp);
  let relocated = 0, extraDoors = 0;
  // 1) 건물 자체가 출생점 도보망과 끊겼으면(문 앞이 고립된 조각 등) 바깥이 연결된 벽에 출입문을 하나 더 낸다
  for (const bid of new Set(reach.bad.map(ci => containers[ci].building))) {
    const b = buildings[bid];
    const outer = regionReach(tmp, b.region) ?? localReach(tiles, b, 24);
    if (addDoor(b, outer)) extraDoors++;
  }
  if (extraDoors) reach = reachableContainers(tmp);
  // 2) 건물 안에서 가구에 갇힌 컨테이너는 닿는 자리로 옮긴다(ID 유지)
  for (const ci of reach.bad) if (relocateContainer(containers[ci])) relocated++;
  if (relocated) reach = reachableContainers(tmp);
  if (extraDoors) facLog.push(`출입문 보충 ${extraDoors}곳 (문 앞이 도보망과 끊긴 건물)`);
  const missing: string[] = [];
  for (const rg of regions) {
    const rid = rg.def.id;
    const okB = new Set(containers.filter(c => c.region === rid && reach.ok.has(c.id)).map(c => c.building));
    for (const kind of REQUIRED_KINDS) if (!buildings.some(b => b.region === rid && okB.has(b.id) && facilityKindsOf(b.type).includes(kind))) missing.push(`${rg.def.name}:${kind}`);
    if (!rg.def.specialty) continue;
    // 특산품 보장: 지역 소속 시장(우선)·마트 중 도심에 가까운 곳의, 출생점에서 걸어서 조사 가능한 컨테이너 1개 (판매대 우선)
    const cands = buildings.filter(b => b.region === rid && (b.type === 'market' || b.type === 'mart') && okB.has(b.id))
      .sort((a, b) => (a.type === 'market' ? 0 : 1) - (b.type === 'market' ? 0 : 1) || Math.hypot(a.x - rg.cx, a.y - rg.cy) - Math.hypot(b.x - rg.cx, b.y - rg.cy));
    let marked = false;
    for (const b of cands) {
      const cs = (bConts.get(b.id) || []).map(ci => containers[ci]).filter(c => reach.ok.has(c.id)).sort((a, c) => (a.furn === T.F_STALL ? 0 : 1) - (c.furn === T.F_STALL ? 0 : 1));
      if (!cs.length) continue;
      cs[0].specialty = true; marked = true;
      facLog.push(`${rg.def.name}: 특산품 보장 컨테이너 #${cs[0].id} (${BUILDINGS[b.type]?.label ?? b.type} #${b.id}, (${Math.floor(cs[0].x)},${Math.floor(cs[0].y)}))`);
      break;
    }
    if (!marked) missing.push(`${rg.def.name}:specialty`);
  }
  if (missing.length) facLog.push(`최종 검증 부족: ${missing.join(', ')}`);
  if (reach.bad.length) facLog.push(`접근 불가 컨테이너 ${reach.bad.length}개 (이동 ${relocated}개)`);
  if (process.env.WDBG || missing.length) for (const l of facLog) console.log(`[gen ${seed}] ${l}`);

  let provenance: Uint8Array | undefined;
  if (real) {
    provenance = Uint8Array.from(real.prov);
    for (let i = 0; i < W * H; i++) if (tiles[i] !== real.tiles[i]) provenance[i] |= PROV.GENERATED;
  }
  const elev8 = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) elev8[i] = Math.max(0, Math.min(255, Math.round(elev[i] * 160)));
  return { seed, tiles, buildings, containers, vehicles, npcs, regions, towns, control: { x: ctlX + 0.5, y: ctlY + 0.5 }, ports, coastDist: waterDist, elev: elev8, genMs: Date.now() - t0, provenance, source: real ? 'real' : 'procedural', stats: { seoulWrecks: wreckStats, facilities: facLog, vehicleOverlapRejected: vehOverlapRejected, access: { containers: containers.length, unreachable: reach.bad.length - relocated, relocated, missing } }, wrecks: wreckObjs };

  // ================= helpers =================
  /**
   * 서울 버려진 차량 잔해 (Phase 2.5 재설계, 설정: data/worldgen.json seoulWrecks).
   * - 차량 1대 = 충돌 타일(WRECK, 2x4) + 렌더 오브젝트 1개(wreckObjs). 클라이언트는 타일이 아니라 오브젝트를 그린다.
   * - 도로를 가로막지 않는다: 도로 가장자리(반은 인도)에 세로로 주차된 형태, 사고 구역은 양쪽에 엇갈려 놓아 지그재그로 지나가게.
   *   잔해 옆에는 항상 laneMin 타일 이상의 연속 도로가 남는다(승용차 차폭 1.9타일).
   * - 외곽 검문선: 원형 차단 띠 대신 링과 만나는 도로마다 지그재그 잔해(감속 구간).
   * - 밀도: 도심(coreRadius) > 중간 > 외곽. 인접 도시(남양주·성남 등) 반경 안은 제외.
   * - 마지막에 외곽 → 통제센터 게이트 차량 BFS 로 확인하고, 끊기면 나중에 놓은 잔해부터 되돌린다.
   */
  function placeSeoulWrecks(rg: RegionPlace) {
    const C = WORLDGEN.seoulWrecks;
    const target = Number(process.env.SK_WRECK_TARGET) > 0 ? Number(process.env.SK_WRECK_TARGET) : C.target;
    const R = Math.round(rg.r * C.radiusMul);
    const bx0 = Math.max(1, rg.cx - R), by0 = Math.max(1, rg.cy - R), bw = Math.min(W - 2, rg.cx + R) - bx0, bh = Math.min(H - 2, rg.cy + R) - by0;
    const CW = s(52), CH = s(44);
    const gates: [number, number][] = [[ctlX, ctlY + (CH >> 1) + s(3)], [ctlX, ctlY - (CH >> 1) - s(3)], [ctlX - (CW >> 1) - s(3), ctlY], [ctlX + (CW >> 1) + s(3), ctlY]];
    const isTarget = (x: number, y: number) => gates.some(([gx, gy]) => Math.abs(x - gx) <= s(3) && Math.abs(y - gy) <= s(3));
    const lid = (x: number, y: number) => (y - by0) * bw + (x - bx0);
    const seen = new Uint8Array(bw * bh);
    const q = new Int32Array(bw * bh);
    const drv = (x: number, y: number) => TILES[tiles[idx(x, y)]].drive;
    /** 외곽 경계(반경 R 근처)의 도로에서 출발해 게이트마다 차량(5칸 십자 여유)으로 도달 가능한 게이트 수 */
    const gatesReached = (): number => {
      seen.fill(0);
      let qh = 0, qt = 0;
      for (let y = by0; y < by0 + bh; y++) for (let x = bx0; x < bx0 + bw; x++) {
        const d = Math.hypot(x - rg.cx, y - rg.cy);
        if (d < R - 3 || d > R) continue;
        const t = tiles[idx(x, y)];
        if (t !== T.ROAD && t !== T.HIGHWAY && t !== T.BRIDGE) continue;
        seen[lid(x, y)] = 1; q[qt++] = lid(x, y);
      }
      const hit = new Set<number>();
      while (qh < qt) {
        const c = q[qh++];
        const x = (c % bw) + bx0, y = ((c / bw) | 0) + by0;
        gates.forEach(([gx, gy], gi) => { if (Math.abs(x - gx) <= s(3) && Math.abs(y - gy) <= s(3)) hit.add(gi); });
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < bx0 + 1 || ny < by0 + 1 || nx >= bx0 + bw - 1 || ny >= by0 + bh - 1) continue;
          const k = lid(nx, ny);
          if (seen[k]) continue;
          if (!drv(nx, ny) || !drv(nx + 1, ny) || !drv(nx - 1, ny) || !drv(nx, ny + 1) || !drv(nx, ny - 1)) continue;
          seen[k] = 1; q[qt++] = k;
        }
      }
      return hit.size;
    };
    const base = gatesReached();
    void isTarget;
    const stats = { clusters: 0, wrecks: 0, rejected: 0, baseOk: base > 0, corridors: 0, ringTiles: 0, ringR: 0, tiles: 0, target, ringCars: 0, checkpointCars: 0, undone: 0 };
    const ringPlaced: { cells: number[]; prev: number[]; obj: { x: number; y: number; w: number; h: number; dir: 0 | 1 } }[] = [];
    if (!base) return stats;
    const road = (x: number, y: number) => inb(x, y) && isRoadLike(tiles[idx(x, y)]);
    const SIDE = new Set<number>([T.CONCRETE, T.GRASS, T.SAND, T.FARM, T.BURNT]);
    const inBox = (x: number, y: number) => x >= bx0 + 2 && y >= by0 + 2 && x < bx0 + bw - 2 && y < by0 + bh - 2;
    const otherCities = regions.filter(o => o !== rg && Math.hypot(o.cx - rg.cx, o.cy - rg.cy) < R + o.r);
    const blockedNear = (x: number, y: number) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const t = tiles[idx(x + dx, y + dy)]; if (t === T.DOOR || t === T.F_PUMP || t === T.BARRICADE) return true; } return false; };
    const alongXAt = (x: number, y: number) => { let hx = 0, hy = 0; for (let k = -5; k <= 5; k++) { if (road(x + k, y)) hx++; if (road(x, y + k)) hy++; } return hx >= hy; };
    /** (x,y)를 지나는 도로 단면 [a,b] (alongX 면 y 범위, 아니면 x 범위) */
    const span = (x: number, y: number, alongX: boolean): [number, number] => {
      let a = alongX ? y : x, b = a;
      const at = (v: number) => (alongX ? road(x, v) : road(v, y));
      for (let k = 0; k < 14 && at(a - 1); k++) a--;
      for (let k = 0; k < 14 && at(b + 1); k++) b++;
      return [a, b];
    };
    const placed: { cells: number[]; prev: number[]; obj: { x: number; y: number; w: number; h: number; dir: 0 | 1 } }[] = [];
    /** 도로 위 한 점(x,y)에서 진행 방향 along 으로 4칸, 한쪽 가장자리(side -1/+1)에 차 1대 */
    const tryCar = (x: number, y: number, alongX: boolean, side: number): boolean => {
      if (!road(x, y)) return false;
      // 차 방향과 실제 도로 방향이 같아야 한다
      if (alongXAt(x, y) !== alongX) return false;
      const [a, b] = span(x, y, alongX);
      // 교차로·골목 입구 근처 금지: 차 앞뒤 1칸까지 도로 단면 폭이 거의 일정해야 한다(회전 공간 확보)
      // (실제 지도 도로는 사선·곡선이라 단면이 1~2칸 흔들린다 → 차이 3칸 이상(골목 입구·교차로)만 거른다)
      for (let k = -2; k <= 3; k++) {
        const px = alongX ? x + k : x, py = alongX ? y : y + k;
        if (!road(px, py)) return false;
        const [a2, b2] = span(px, py, alongX);
        if (Math.abs((b2 - a2) - (b - a)) > 2 || b2 - a2 + 1 > 12) return false;
      }
      const width = b - a + 1;
      let c0: number;
      // 가장자리 바깥 칸이 인도·풀밭이면 반은 인도에 걸쳐 세운다(도로는 1칸만 차지). 넓은 도로면 도로 위 가장자리에.
      const outside = side < 0 ? a - 1 : b + 1;
      const sideFree = (v: number) => { for (let k = -1; k <= 2; k++) { const xx = alongX ? x + k : v, yy = alongX ? v : y + k; if (!inb(xx, yy) || !SIDE.has(tiles[idx(xx, yy)]) || reserved[idx(xx, yy)]) return false; } return true; };
      if (sideFree(outside)) c0 = side < 0 ? a - 1 : b; // [a-1,a] or [b,b+1]
      else if (width >= C.laneMin + 2) c0 = side < 0 ? a : b - 1;
      else return false;
      const cells: number[] = [];
      for (let k = -1; k <= 2; k++) for (let j = 0; j < 2; j++) {
        const xx = alongX ? x + k : c0 + j, yy = alongX ? c0 + j : y + k;
        if (!inb(xx, yy) || !inBox(xx, yy)) return false;
        const t = tiles[idx(xx, yy)];
        if (!(isRoadLike(t) || SIDE.has(t)) || t === T.WRECK || blockedNear(xx, yy)) return false;
        if (reserved[idx(xx, yy)] && !isRoadLike(t)) return false;
        cells.push(idx(xx, yy));
      }
      // 차선 검사: 차가 놓이는 각 줄에서 남는 연속 도로 폭 ≥ laneMin
      const cellSet = new Set(cells);
      for (let k = -1; k <= 2; k++) {
        const px = alongX ? x + k : x, py = alongX ? y : y + k;
        // 이 줄의 단면
        let v0 = alongX ? py : px, v1 = v0;
        const isR = (v: number) => { const xx = alongX ? px : v, yy = alongX ? v : py; return road(xx, yy); };
        if (!isR(v0)) { // 줄 기준점이 도로가 아니면(교차로 끝 등) 가까운 도로 칸을 찾는다
          let f = -1; for (let d = 1; d <= 3 && f < 0; d++) { if (isR(v0 - d)) f = v0 - d; else if (isR(v0 + d)) f = v0 + d; }
          if (f < 0) return false; v0 = v1 = f;
        }
        for (let n = 0; n < 14 && isR(v0 - 1); n++) v0--;
        for (let n = 0; n < 14 && isR(v1 + 1); n++) v1++;
        let run = 0, best = 0;
        for (let v = v0; v <= v1; v++) { const xx = alongX ? px : v, yy = alongX ? v : py; if (cellSet.has(idx(xx, yy))) { run = 0; continue; } run++; best = Math.max(best, run); }
        if (best < C.laneMin) return false;
      }
      const prev = cells.map(i => tiles[i]);
      for (const i of cells) tiles[i] = T.WRECK;
      const xs = cells.map(i => i % W), ys = cells.map(i => (i / W) | 0);
      const ox = Math.min(...xs), oy = Math.min(...ys);
      placed.push({ cells, prev, obj: { x: ox, y: oy, w: Math.max(...xs) - ox + 1, h: Math.max(...ys) - oy + 1, dir: alongX ? 0 : 1 } });
      return true;
    };
    /** 그룹: 같은 쪽 가장자리에 줄지어(일반) 또는 양쪽 엇갈려(사고 구역) */
    const group = (x: number, y: number, n: number, zigzag: boolean): number => {
      const alongX = alongXAt(x, y);
      let side = rng() < 0.5 ? -1 : 1, made = 0;
      for (let c = 0; c < n; c++) {
        // 지그재그: 차 길이 4 + 빈칸 6 → 차체 3.8타일 승용차가 S자로 빠져나갈 수 있는 간격
        const off = zigzag ? c * 10 : c * 5;
        // 놓을 수 없으면 도로를 따라 조금 밀거나 반대쪽 가장자리를 시도
        let ok = false;
        for (const sh of [0, 2, -2, 4, -4, 6]) {
          const px = alongX ? x + off + sh : x, py = alongX ? y : y + off + sh;
          if (tryCar(px, py, alongX, side) || (!zigzag && tryCar(px, py, alongX, -side))) { ok = true; break; }
        }
        if (ok) made++;
        if (zigzag) side = -side;
      }
      return made;
    };
    const avoidCity = (x: number, y: number) => otherCities.some(o => Math.hypot(x - o.cx, y - o.cy) < o.r * C.neighborCityMul);
    // ---- 외곽 차단선: 통제센터를 둘러싼 고리 위 차량 통행 칸을 차량 행렬로 막고 검문 통로만 연다 ----
    // 고리는 통제센터 기준 반경 RC.radius. 인접 도시(남양주 등) 쪽은 그 도시 중심부(neighborKeep×반경)를 침범하지 않게 안쪽으로 휜다.
    const RC = C.ring;
    {
      const CWh = (s(52) >> 1) + s(6), CHh = (s(44) >> 1) + s(6);
      const minR = Math.hypot(CWh, CHh) + 4;
      const baseR = Math.max(minR, RC.radius);
      stats.ringR = Math.round(baseR);
      const N = 1440;
      const pts: [number, number][] = [];
      for (let k = 0; k < N; k++) {
        const ang = (k / N) * Math.PI * 2, ca = Math.cos(ang), sa = Math.sin(ang);
        let r = baseR;
        while (r > minR && otherCities.some(o => Math.hypot(ctlX + ca * r - o.cx, ctlY + sa * r - o.cy) < o.r * RC.neighborKeep)) r -= 1;
        pts.push([ctlX + ca * r, ctlY + sa * r]);
      }
      const opens = RC.openingsDeg.map(d => (d * Math.PI) / 180);
      const inOpening = (x: number, y: number) => {
        const ang = Math.atan2(y - ctlY, x - ctlX), rr = Math.hypot(x - ctlX, y - ctlY);
        return opens.some(o => Math.abs(Math.atan2(Math.sin(ang - o), Math.cos(ang - o))) * rr < RC.openingHalf);
      };
      if (RC.enabled) {
        const ringSet = new Set<number>();
        const ringList: [number, number, number][] = [];
        stampPolyline([...pts, pts[0]], 1.0, (x, y) => {
          if (!inBox(x, y) || !drv(x, y) || inOpening(x, y)) return;
          const i = idx(x, y);
          if (ringSet.has(i)) return;
          ringSet.add(i); ringList.push([x, y, Math.atan2(y - ctlY, x - ctlX)]);
        });
        ringList.sort((p1, p2) => p1[2] - p2[2]);
        const covered = new Set<number>();
        for (const [x, y] of ringList) {
          if (covered.has(idx(x, y)) || tiles[idx(x, y)] === T.WRECK) continue;
          let hx = 0, hy = 0;
          for (let k = -3; k <= 3; k++) { if (ringSet.has(idx(x + k, y))) hx++; if (ringSet.has(idx(x, y + k))) hy++; }
          const alongX = hx >= hy;
          let bestCells: number[] = [], bestCov = -1;
          for (const o of [0, -1]) for (const o2 of [0, -1, -2]) {
            const cells: number[] = [];
            let cov = 0;
            for (let k = -1; k <= 2; k++) for (let j = 0; j < 2; j++) {
              const xx = alongX ? x + k + o2 + 1 : x + o + j, yy = alongX ? y + o + j : y + k + o2 + 1;
              if (!inb(xx, yy) || !inBox(xx, yy)) continue;
              const t = tiles[idx(xx, yy)];
              if (!TILES[t].drive || blockedNear(xx, yy) || (reserved[idx(xx, yy)] && !isRoadLike(t) && t !== T.CONCRETE)) continue;
              cells.push(idx(xx, yy));
              if (ringSet.has(idx(xx, yy)) && !covered.has(idx(xx, yy))) cov++;
            }
            if (cells.includes(idx(x, y)) && cov > bestCov) { bestCov = cov; bestCells = cells; }
          }
          if (!bestCells.length) continue;
          const prev = bestCells.map(i => tiles[i]);
          for (const i of bestCells) { tiles[i] = T.WRECK; covered.add(i); }
          const xs = bestCells.map(i => i % W), ys = bestCells.map(i => (i / W) | 0);
          const ox = Math.min(...xs), oy = Math.min(...ys);
          ringPlaced.push({ cells: bestCells, prev, obj: { x: ox, y: oy, w: Math.max(...xs) - ox + 1, h: Math.max(...ys) - oy + 1, dir: alongX ? 0 : 1 } });
          stats.ringTiles += bestCells.length;
        }
        stats.ringCars = ringPlaced.length;
      }
      // 검문 통로(고리를 끄면 고리와 만나는 모든 도로): 지그재그 감속 구간
      const done: [number, number][] = [];
      for (const [fx, fy] of pts) {
        const x = Math.round(fx), y = Math.round(fy);
        if (RC.enabled && !inOpening(x, y)) continue;
        if (!road(x, y) || done.some(([px, py]) => Math.hypot(px - x, py - y) < 16)) continue;
        done.push([x, y]);
        stats.checkpointCars += group(x, y, RC.checkpointCars, true);
      }
    }
    // ---- 일반 잔해 ----
    // 후보: 반경 안 도로 칸 (무작위 좌표 추출은 대부분 도로가 아닌 칸에 떨어져 시도가 낭비된다)
    const roadCells: number[] = [];
    for (let y = by0 + 4; y < by0 + bh - 4; y++) for (let x = bx0 + 4; x < bx0 + bw - 4; x++) if (road(x, y) && Math.hypot(x - rg.cx, y - rg.cy) <= R) roadCells.push(idx(x, y));
    for (let a = 0; roadCells.length && a < C.maxAttempts && placed.length + ringPlaced.length < target; a++) {
      const ci = roadCells[Math.floor(rng() * roadCells.length)];
      const x = ci % W, y = (ci / W) | 0;
      const d = Math.hypot(x - rg.cx, y - rg.cy) / R;
      if (avoidCity(x, y)) continue;
      if (rng() > (d < C.coreRadius ? C.coreProb : d < 0.85 ? C.midProb : C.outerProb)) continue;
      const acc = rng() < (d < C.coreRadius ? C.accidentCoreChance : C.accidentChance);
      const n = acc ? rint(rng, C.accidentCars[0], C.accidentCars[1]) : rint(rng, C.carsPerGroup[0], C.carsPerGroup[1]);
      const made = group(x, y, n, acc);
      if (!made) { stats.rejected++; continue; }
      stats.clusters++;
    }
    // ---- 연결성 확인: 처음 닿던 게이트 수가 줄면 나중에 놓은 잔해부터 되돌린다 ----
    let undone = 0;
    while (placed.length && gatesReached() < base) {
      const n = Math.max(1, Math.ceil(placed.length * 0.05));
      for (let i = 0; i < n && placed.length; i++) { const p = placed.pop()!; p.cells.forEach((ci, j) => { tiles[ci] = p.prev[j]; }); undone++; }
    }
    stats.undone = undone;
    if (undone) facLog.push(`서울 잔해: 차량 경로 보장을 위해 ${undone}대 되돌림`);
    for (const p of [...ringPlaced, ...placed]) { wreckObjs.push(p.obj); stats.tiles += p.cells.length; }
    stats.wrecks = placed.length + ringPlaced.length;
    stats.corridors = gatesReached();
    return stats;
  }

  /** 바깥(outer 도달 칸)과 안쪽 바닥을 잇는 벽 칸 하나를 출입문으로 바꾼다. 원래 문에서 가까운 곳 우선 */
  function addDoor(b: Building, outer: (x: number, y: number) => boolean): boolean {
    const cands: [number, number, number, number, number][] = [];
    for (let xx = b.x + 1; xx < b.x + b.w - 1; xx++) { cands.push([xx, b.y, 0, -1, 0]); cands.push([xx, b.y + b.h - 1, 0, 1, 0]); }
    for (let yy = b.y + 1; yy < b.y + b.h - 1; yy++) { cands.push([b.x, yy, -1, 0, 0]); cands.push([b.x + b.w - 1, yy, 1, 0, 0]); }
    for (const c of cands) c[4] = Math.hypot(c[0] - b.door[0], c[1] - b.door[1]);
    cands.sort((a, c) => a[4] - c[4]);
    for (const [wx, wy, ox, oy] of cands) {
      if (tiles[idx(wx, wy)] !== T.WALL) continue;
      const inT = tiles[idx(wx - ox, wy - oy)];
      if (inT !== T.FLOOR && inT !== T.CONTROL) continue;
      if (!outer(wx + ox, wy + oy)) continue;
      tiles[idx(wx, wy)] = T.DOOR;
      const r = localReach(tiles, b);
      const cl = (bConts.get(b.id) || []).map(ci => containers[ci]);
      if (cl.some(c => canSearchFrom(tiles, r, c.x, c.y)) || !cl.length) return true;
      tiles[idx(wx, wy)] = T.WALL;
    }
    return false;
  }
  /**
   * 닿지 않는 컨테이너를 같은 건물 안, 건물 바깥에서 걸어 들어와 조사할 수 있는 벽가 바닥으로 옮긴다(ID 유지).
   * 새 상자 가구 때문에 건물 안 다른 바닥·컨테이너가 끊기면 되돌린다.
   */
  function relocateContainer(c: ContainerSpawn): boolean {
    const b = buildings[c.building];
    if (!b) return false;
    const floor = tiles[idx(b.door[0], b.door[1])] === T.DOOR ? (b.type === 'control' ? T.CONTROL : T.FLOOR) : T.FLOOR;
    const reached0 = localReach(tiles, b);
    const others = (bConts.get(b.id) || []).filter(ci => ci !== c.id).map(ci => containers[ci]);
    const okOthers0 = others.filter(o => canSearchFrom(tiles, reached0, o.x, o.y));
    let cnt0 = 0;
    for (let yy = b.y; yy < b.y + b.h; yy++) for (let xx = b.x; xx < b.x + b.w; xx++) if (reached0(xx, yy)) cnt0++;
    for (let yy = b.y + 1; yy < b.y + b.h - 1; yy++) for (let xx = b.x + 1; xx < b.x + b.w - 1; xx++) {
      if (tiles[idx(xx, yy)] !== floor || !reached0(xx, yy)) continue;
      if (Math.abs(xx - b.door[0]) + Math.abs(yy - b.door[1]) <= 2) continue;
      const wallAdj = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => tiles[idx(xx + dx, yy + dy)] === T.WALL);
      if (!wallAdj) continue;
      tiles[idx(xx, yy)] = T.F_CRATE;
      const r1 = localReach(tiles, b);
      let cnt1 = 0;
      for (let y2 = b.y; y2 < b.y + b.h; y2++) for (let x2 = b.x; x2 < b.x + b.w; x2++) if (r1(x2, y2)) cnt1++;
      const ok = cnt1 >= cnt0 - 1 && canSearchFrom(tiles, r1, xx + 0.5, yy + 0.5) && okOthers0.every(o => canSearchFrom(tiles, r1, o.x, o.y));
      if (!ok) { tiles[idx(xx, yy)] = floor; continue; }
      c.x = xx + 0.5; c.y = yy + 0.5; c.furn = T.F_CRATE;
      return true;
    }
    return false;
  }
  function nearRoad(x: number, y: number, r: number) {
    for (let yy = y - r; yy <= y + r; yy += 2) for (let xx = x - r; xx <= x + r; xx += 2) if (inb(xx, yy) && isRoadLike(tiles[idx(xx, yy)])) return true;
    return false;
  }
  function freeNear(x: number, y: number, r: number, ok: (t: number) => boolean): [number, number] | null {
    for (let rr = 1; rr <= r; rr++) for (let yy = y - rr; yy <= y + rr; yy++) for (let xx = x - rr; xx <= x + rr; xx++) {
      if (inb(xx, yy) && ok(tiles[idx(xx, yy)])) return [xx, yy];
    }
    return null;
  }
  function drawRoadTo(x: number, y: number, w: number, tx?: number, ty?: number) {
    let target: [number, number] | null = tx !== undefined ? [tx, ty!] : null;
    if (!target) {
      for (let rr = 2; rr < 60 * S && !target; rr += 1) for (let k = 0; k < 32; k++) {
        const a = (k / 32) * Math.PI * 2;
        const xx = Math.round(x + Math.cos(a) * rr), yy = Math.round(y + Math.sin(a) * rr);
        if (inb(xx, yy) && isRoadLike(tiles[idx(xx, yy)])) { target = [xx, yy]; break; }
      }
    }
    if (!target) return;
    stampPolyline([[x, y], target], (w * S) / 2, (xx, yy) => {
      const i = idx(xx, yy);
      const cur = tiles[i];
      if (reserved[i] && cur !== T.CONCRETE) return;
      if (cur === T.WALL || cur === T.FLOOR || cur === T.DOOR || cur === T.FENCE || cur === T.PIER || cur === T.RUNWAY || cur === T.BARRICADE || cur === T.HIGHWAY || cur === T.BRIDGE || cur === T.TUNNEL) return;
      if (cur === T.WATER || cur === T.DEEP) tiles[i] = T.BRIDGE;
      else if (cur === T.ROCK || cur === T.MOUNTAIN) tiles[i] = T.TUNNEL;
      else tiles[i] = T.ROAD;
    });
  }
  function findCoast(cx: number, cy: number, R: number): [number, number, number, number] | null {
    let best: [number, number, number, number] | null = null, bd = 1e9;
    const dirs: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let y = Math.round(cy - R); y <= cy + R; y += 2) for (let x = Math.round(cx - R); x <= cx + R; x += 2) {
      if (!inb(x, y)) continue;
      const t = tiles[idx(x, y)];
      if (!TILES[t].walk || reserved[idx(x, y)] || t === T.BRIDGE) continue;
      for (const [dx, dy] of dirs) {
        let ok = true;
        for (let k = 1; k <= 14 * S; k++) { const xx = x + dx * k, yy = y + dy * k; if (!inb(xx, yy) || !TILES[tiles[idx(xx, yy)]].boat) { ok = false; break; } }
        if (!ok) continue;
        const d = Math.hypot(x - cx, y - cy);
        if (d < bd) { bd = d; best = [x + dx, y + dy, dx, dy]; }
      }
    }
    return best;
  }
  function genBusanRoads(rg: RegionPlace) {
    const { cx, cy, r } = rg;
    for (let y = cy - r - 8; y <= cy + r + 8; y++) for (let x = cx - r - 8; x <= cx + r + 8; x++) {
      if (!inb(x, y)) continue;
      const i = idx(x, y);
      const lim = r * (0.85 + 0.3 * nz.fbm(x / (15 * S), y / (15 * S), 2));
      if (Math.hypot(x - cx, y - cy) > lim || reserved[i]) continue;
      const cur = tiles[i];
      if (!BUILDABLE.has(cur) && cur !== T.MOUNTAIN && cur !== T.ROCK) continue;
      tiles[i] = nz2.fbm(x / (11 * S), y / (11 * S), 3) > 0.66 ? T.FOREST : T.CONCRETE;
    }
    const roadAt = (x: number, y: number, t: number) => {
      if (!inb(x, y)) return;
      const i = idx(x, y);
      const cur = tiles[i];
      if (reserved[i] || cur === T.DEEP || cur === T.HIGHWAY || cur === T.BRIDGE || cur === T.TUNNEL || cur === T.WATER) return;
      if (t === T.ALLEY && cur === T.ROAD) return;
      tiles[i] = t;
    };
    // 간선 도로 (굽은 길, 4칸 폭)
    for (let k = 0; k < 6; k++) {
      let a = (k / 6) * Math.PI * 2 + rng() * 0.5, x = cx, y = cy;
      for (let st = 0; st < r * 1.3; st++) {
        a += (rng() - 0.5) * 0.35;
        x += Math.cos(a); y += Math.sin(a);
        for (let wy = 0; wy < 2 * S; wy++) for (let wx = 0; wx < 2 * S; wx++) roadAt(Math.round(x) + wx, Math.round(y) + wy, T.ROAD);
      }
    }
    // 골목: 급커브 랜덤 워크 (차 한 대가 겨우 지나가는 폭)
    for (let k = 0; k < 110; k++) {
      const ang = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * r;
      let x = Math.round(cx + Math.cos(ang) * rr), y = Math.round(cy + Math.sin(ang) * rr);
      let d = rint(rng, 0, 3);
      const len = rint(rng, 6, 18);
      outer: for (let st = 0; st < len; st++) {
        if (rng() < 0.3) d = (d + (rng() < 0.5 ? 1 : 3)) % 4;
        for (let j = 0; j < S; j++) {
          x += [1, 0, -1, 0][d]; y += [0, 1, 0, -1][d];
          if (Math.hypot(x - cx, y - cy) > r) break outer;
          for (let wy = 0; wy < S; wy++) for (let wx = 0; wx < S; wx++) roadAt(x + wx, y + wy, T.ALLEY);
        }
      }
    }
    // 급경사 구간
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) {
      if (!inb(x, y)) continue;
      const i = idx(x, y);
      if ((tiles[i] === T.ROAD || tiles[i] === T.ALLEY) && nz.fbm(x / (9 * S) + 40, y / (9 * S) + 40, 2) > 0.55) tiles[i] = T.STEEP;
    }
  }
  function stampPolyline(pts: [number, number][], rad: number, fn: (x: number, y: number) => void) {
    const seen = new Set<number>();
    for (let k0 = 0; k0 + 1 < pts.length; k0++) {
      const [x1, y1] = pts[k0], [x2, y2] = pts[k0 + 1];
      const len = Math.hypot(x2 - x1, y2 - y1);
      const n = Math.max(1, Math.ceil(len / 0.5));
      for (let k = 0; k <= n; k++) {
        const px = x1 + ((x2 - x1) * k) / n, py = y1 + ((y2 - y1) * k) / n;
        for (let yy = Math.floor(py - rad); yy <= Math.ceil(py + rad); yy++) for (let xx = Math.floor(px - rad); xx <= Math.ceil(px + rad); xx++) {
          if (!inb(xx, yy)) continue;
          if ((xx + 0.5 - px) ** 2 + (yy + 0.5 - py) ** 2 > rad * rad + 0.25) continue;
          const i = idx(xx, yy);
          if (seen.has(i)) continue;
          seen.add(i);
          fn(xx, yy);
        }
      }
    }
  }
}

function meander(pts: [number, number][], rng: Rng, seg: number, amp: number): [number, number][] {
  const out: [number, number][] = [pts[0]];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
    const len = Math.hypot(x2 - x1, y2 - y1);
    const n = Math.max(1, Math.round(len / seg));
    const nx = -(y2 - y1) / (len || 1), ny = (x2 - x1) / (len || 1);
    for (let k = 1; k <= n; k++) {
      const f = k / n;
      const off = k === n ? 0 : (rng() - 0.5) * 2 * amp;
      out.push([x1 + (x2 - x1) * f + nx * off, y1 + (y2 - y1) * f + ny * off]);
    }
  }
  return out;
}

function distToPolyline(x: number, y: number, pts: number[][]) {
  let best = 1e9;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
    const d = Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
    if (d < best) best = d;
  }
  return best;
}

/** mask==src 인 타일로부터의 BFS 거리 (최대 255) */
function bfsDist(mask: Uint8Array, src: number): Uint8Array {
  const d = new Uint8Array(W * H).fill(255);
  const q = new Int32Array(W * H);
  let qh = 0, qt = 0;
  for (let i = 0; i < W * H; i++) if (mask[i] === src) { d[i] = 0; q[qt++] = i; }
  while (qh < qt) {
    const i = q[qh++];
    const nd = d[i] + 1;
    if (nd >= 255) continue;
    const x = i % W, y = (i / W) | 0;
    if (x > 0 && d[i - 1] > nd) { d[i - 1] = nd; q[qt++] = i - 1; }
    if (x < W - 1 && d[i + 1] > nd) { d[i + 1] = nd; q[qt++] = i + 1; }
    if (y > 0 && d[i - W] > nd) { d[i - W] = nd; q[qt++] = i - W; }
    if (y < H - 1 && d[i + W] > nd) { d[i + W] = nd; q[qt++] = i + W; }
  }
  return d;
}
