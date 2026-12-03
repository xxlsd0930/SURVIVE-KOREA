// 대한민국 게임용 지도 절차 생성기 (WorldManager 의 지형 생성 단계).
// 실제 측량 데이터가 아니라 data/geo.json 의 손수 입력한 윤곽선·강·고속도로 꼭짓점을 바탕으로
// 노이즈를 섞어 타일맵을 만든다. 같은 시드 → 같은 지도 (재현 가능한 시드 기반 생성).
// 모든 길이는 기준 해상도(960x1664) 단위로 적고 S(=MAP_SCALE)를 곱해 쓴다.
import { T, TILES, isRoadLike } from '../../shared/tiles';
import { WORLD_W as W, WORLD_H as H, MAP_SCALE as S, lonToX, latToY } from '../../shared/constants';
import { REGIONS, GEO, BUILDINGS, CITY_MIX, REQUIRED_BUILDINGS, RegionDef, VEHICLES } from '../data';

const VEHICLE_LEN: Record<string, number> = Object.fromEntries(Object.values(VEHICLES).map(v => [v.id, v.len]));
import { mulberry32, Noise, rint, weighted, Rng } from '../util';
import { ROOT_DIR } from '../data';
import { RealBase, PROV, realMapDir, loadRealBase } from './realBase';
import { furnishBuilding, placePumps } from './furnish';

export interface Building { id: number; type: string; x: number; y: number; w: number; h: number; region: string | null; door: [number, number] }
/** 파밍 컨테이너 스폰. id = 배열 인덱스(시드 고정), furn = 놓인 가구 타일 ID (Phase 2 계약 P2-3) */
export interface ContainerSpawn { id: number; x: number; y: number; btype: string; region: string | null; building: number; furn: number }
export interface VehicleSpawn { x: number; y: number; type: string; angle: number }
export interface NpcSpawn { x: number; y: number; npc: string; region: string | null }
export interface RegionPlace { def: RegionDef; cx: number; cy: number; r: number; spawnPts: [number, number][] }
export interface MapGen {
  seed: number; tiles: Uint8Array; buildings: Building[]; containers: ContainerSpawn[]; vehicles: VehicleSpawn[]; npcs: NpcSpawn[];
  regions: RegionPlace[]; towns: { name: string; x: number; y: number }[]; control: { x: number; y: number }; ports: { x: number; y: number; region: string }[];
  coastDist: Uint8Array; genMs: number;
  /** 실제 지리 데이터 사용 시 타일별 출처 비트 (realBase.PROV). 절차 생성만 쓰면 undefined */
  provenance?: Uint8Array;
  source: 'procedural' | 'real';
  /** 생성 통계 (검증·문서용) */
  stats?: { seoulWrecks: { clusters: number; wrecks: number; rejected: number; baseOk: boolean; corridors?: number; ringTiles?: number; ringR?: number } };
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
  const rng = mulberry32(seed);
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
    for (const it of items) if (it.box) containers.push({ id: containers.length, x: it.x + 0.5, y: it.y + 0.5, btype: type, region, building: id, furn: it.furn });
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
        if (isRoadLike(t)) { score = 10 - k; break; }
        if (t === T.CONCRETE) score = Math.max(score, 2);
      }
      // 카메라(남·동쪽)를 향한 문 선호 → 아이소메트릭에서 입구가 잘 보인다
      if (oy === 1 || ox === 1) score += 0.5;
      if (score > 0 || !needRoad) cands.push([dx0, dy0, score + rng()]);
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

  // ---------- 13.5 서울 도심 버려진 차량 (WRECK) ----------
  // 외곽 → 통제센터로 갈수록 밀도가 높다. 도보는 항상 통과 가능(WRECK 은 느리게 걸을 수 있음),
  // 차량은 외곽에서 통제센터 게이트 앞까지 최소 한 경로가 남도록 덩어리마다 BFS 로 확인한다.
  const seoulRg = regionById.get('seoul')!;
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
  const pushVehicle = (x: number, y: number, type: string, ang?: number) => {
    // 서울 도심(0.55r) 안에는 어느 지역 스폰이든 운전 가능한 차량을 두지 않는다
    if (Math.hypot(x - seoulRg.cx, y - seoulRg.cy) < seoulRg.r * 0.55) return false;
    const a = ang ?? roadAngle(x, y);
    const len = (VEHICLE_LEN[type] ?? 2) * S;
    if (!carFits(x + 0.5, y + 0.5, a, len)) return false;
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
      if ((t === T.ROAD || t === T.CONCRETE || t === T.ALLEY || t === T.STEEP) && !reserved[idx(x, y)]) rg.spawnPts.push([x + 0.5, y + 0.5]);
    }
  }

  let provenance: Uint8Array | undefined;
  if (real) {
    provenance = Uint8Array.from(real.prov);
    for (let i = 0; i < W * H; i++) if (tiles[i] !== real.tiles[i]) provenance[i] |= PROV.GENERATED;
  }
  return { seed, tiles, buildings, containers, vehicles, npcs, regions, towns, control: { x: ctlX + 0.5, y: ctlY + 0.5 }, ports, coastDist: waterDist, genMs: Date.now() - t0, provenance, source: real ? 'real' : 'procedural', stats: { seoulWrecks: wreckStats } };

  // ================= helpers =================
  function placeSeoulWrecks(rg: RegionPlace) {
    const R = Math.round(rg.r * 1.35);
    const bx0 = Math.max(1, rg.cx - R), by0 = Math.max(1, rg.cy - R), bw = Math.min(W - 2, rg.cx + R) - bx0, bh = Math.min(H - 2, rg.cy + R) - by0;
    // 차량 목표: 통제센터 네 게이트 바로 바깥
    const CW = s(52), CH = s(44);
    const gates: [number, number][] = [[ctlX, ctlY + (CH >> 1) + s(3)], [ctlX, ctlY - (CH >> 1) - s(3)], [ctlX - (CW >> 1) - s(3), ctlY], [ctlX + (CW >> 1) + s(3), ctlY]];
    const isTarget = (x: number, y: number) => gates.some(([gx, gy]) => Math.abs(x - gx) <= s(3) && Math.abs(y - gy) <= s(3));
    const lid = (x: number, y: number) => (y - by0) * bw + (x - bx0);
    const seen = new Uint8Array(bw * bh);
    const q = new Int32Array(bw * bh);
    /** 외곽 경계(반경 R 근처)의 도로에서 출발해 게이트 앞에 차량으로 도달 가능한가 */
    const driveOk = (): boolean => {
      seen.fill(0);
      let qh = 0, qt = 0;
      for (let y = by0; y < by0 + bh; y++) for (let x = bx0; x < bx0 + bw; x++) {
        const d = Math.hypot(x - rg.cx, y - rg.cy);
        if (d < R - 3 || d > R) continue;
        const t = tiles[idx(x, y)];
        if (t !== T.ROAD && t !== T.HIGHWAY && t !== T.BRIDGE) continue;
        seen[lid(x, y)] = 1; q[qt++] = lid(x, y);
      }
      while (qh < qt) {
        const c = q[qh++];
        const x = (c % bw) + bx0, y = ((c / bw) | 0) + by0;
        if (isTarget(x, y)) return true;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < bx0 || ny < by0 || nx >= bx0 + bw || ny >= by0 + bh) continue;
          const k = lid(nx, ny);
          if (seen[k]) continue;
          // 차체 폭(2타일)을 고려: 옆 칸 중 하나도 통행 가능해야 지나갈 수 있다
          // 차체 폭(약 2타일)+여유: 상하좌우 4칸이 모두 통행 가능해야 지나갈 수 있다고 본다
          if (!TILES[tiles[idx(nx, ny)]].drive) continue;
          if (!TILES[tiles[idx(nx + 1, ny)]].drive || !TILES[tiles[idx(nx - 1, ny)]].drive || !TILES[tiles[idx(nx, ny + 1)]].drive || !TILES[tiles[idx(nx, ny - 1)]].drive) continue;
          seen[k] = 1; q[qt++] = k;
        }
      }
      return false;
    };
    const baseOk = driveOk();
    let clusters = 0, wrecks = 0, rejected = 0;
    if (!baseOk) return { clusters, wrecks, rejected, baseOk, corridors: 0, ringTiles: 0, ringR: 0 };
    // ---- 서울 외곽 차단선: 버려진 차량이 둥글게 쌓인 띠. 차량은 검문 통로(남남동·서·북북서) 세 곳으로만 진입 ----
    // 도보는 WRECK 위를 느리게 지나갈 수 있으므로 걸어서는 어디로든 들어갈 수 있다.
    // 통제센터 울타리 전체를 감싸는 반경으로 잡는다 (게이트로 가는 지름길 방지)
    const CWh = (s(52) >> 1) + s(6), CHh = (s(44) >> 1) + s(6);
    let ringR = 0;
    for (const [dx, dy] of [[-CWh, -CHh], [CWh, -CHh], [-CWh, CHh], [CWh, CHh]]) ringR = Math.max(ringR, Math.hypot(ctlX + dx - rg.cx, ctlY + dy - rg.cy));
    ringR = Math.max(ringR + s(2), R * 0.72);
    const openings = [85, 200, 285].map(d => (d * Math.PI) / 180); // 화면 기준: 0°=동, 90°=남
    const openHalf = s(5) / ringR; // 통로 반폭(라디안)
    let ringTiles = 0;
    for (let y = Math.floor(rg.cy - ringR - 3); y <= rg.cy + ringR + 3; y++) for (let x = Math.floor(rg.cx - ringR - 3); x <= rg.cx + ringR + 3; x++) {
      if (!inb(x, y)) continue;
      const d = Math.hypot(x - rg.cx, y - rg.cy);
      if (Math.abs(d - ringR) > 1.6) continue;
      const ang = Math.atan2(y - rg.cy, x - rg.cx);
      if (openings.some(o => Math.abs(Math.atan2(Math.sin(ang - o), Math.cos(ang - o))) < openHalf)) continue;
      const t = tiles[idx(x, y)];
      if (!TILES[t].drive) continue;
      tiles[idx(x, y)] = t === T.BRIDGE ? T.RUBBLE : T.WRECK;
      ringTiles++;
    }
    // ---- 진입 회랑: 동·남·서·북 외곽 도로마다 게이트까지 차량 경로 1개를 남긴다 ----
    // 회랑은 일부러 구불구불하게(잔해 사이를 누비는 우회로) 골라 서울 도심 운전이 느리고 어렵게 만든다.
    // 회랑 밖 도심 도로는 잔해로 촘촘히 막아 지름길을 없앤다 → "서울은 도보가 유리"(지시서 12·13절)
    const protect = new Uint8Array(bw * bh);
    const fat = (x: number, y: number) => TILES[tiles[idx(x, y)]].drive && TILES[tiles[idx(x + 1, y)]].drive && TILES[tiles[idx(x - 1, y)]].drive && TILES[tiles[idx(x, y + 1)]].drive && TILES[tiles[idx(x, y - 1)]].drive;
    /** 회랑용: 반경 2타일 안이 전부 차량 통행 가능 (차체가 교차로에서 돌 수 있는 폭) */
    const wide = (x: number, y: number) => { for (let yy = y - 2; yy <= y + 2; yy++) for (let xx = x - 2; xx <= x + 2; xx++) if (!TILES[tiles[idx(xx, yy)]].drive) return false; return true; };
    const sectors: number[][] = [[], [], [], []];
    for (let y = by0; y < by0 + bh; y++) for (let x = bx0; x < bx0 + bw; x++) {
      const d = Math.hypot(x - rg.cx, y - rg.cy);
      if (d < R - 3 || d > R) continue;
      const t = tiles[idx(x, y)];
      if (t !== T.ROAD && t !== T.HIGHWAY && t !== T.BRIDGE) continue;
      if (!wide(x, y)) continue;
      const ang = Math.atan2(y - rg.cy, x - rg.cx);
      const sec = ((Math.round(ang / (Math.PI / 2)) % 4) + 4) % 4; // 0 동, 1 남, 2 서, 3 북
      sectors[sec].push(lid(x, y));
    }
    const dist = new Float64Array(bw * bh), prevA = new Int32Array(bw * bh); // Float32 는 힙 비교 시 반올림으로 노드를 건너뛴다
    /** 시작 셀들 → isGoal 까지 최소 비용 경로(셀 배열). 도심은 노이즈 비용으로 구불구불 */
    const route = (starts: number[], isGoal: (x: number, y: number) => boolean): number[] | null => {
      dist.fill(Infinity); prevA.fill(-1);
      const heap: [number, number][] = [];
      const push = (k: number, dv: number) => { heap.push([dv, k]); let i = heap.length - 1; while (i > 0) { const pi = (i - 1) >> 1; if (heap[pi][0] <= heap[i][0]) break; [heap[pi], heap[i]] = [heap[i], heap[pi]]; i = pi; } };
      const pop = () => { const top = heap[0]; const last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r2 = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r2 < heap.length && heap[r2][0] < heap[m][0]) m = r2; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
      for (const k of starts) { dist[k] = 0; push(k, 0); }
      while (heap.length) {
        const [dv, c] = pop();
        if (dv > dist[c]) continue;
        const x = (c % bw) + bx0, y = ((c / bw) | 0) + by0;
        if (isGoal(x, y)) { const out: number[] = []; for (let k = c; k >= 0; k = prevA[k]) out.push(k); return out.reverse(); }
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy;
          if (nx < bx0 + 2 || ny < by0 + 2 || nx >= bx0 + bw - 2 || ny >= by0 + bh - 2) continue;
          if (!fat(nx, ny)) continue;
          const k = lid(nx, ny);
          const dd = Math.hypot(nx - rg.cx, ny - rg.cy) / R;
          // 넓은 칸(5x5 통행 가능)을 선호 — 교량(폭 4)처럼 좁은 곳은 필요할 때만
          const cost = (dd < 0.75 ? 1 + nz2.noise(nx / 9 + 300, ny / 9 + 300) * 5 : 1) * (wide(nx, ny) ? 1 : 3);
          const nd = dv + cost;
          if (nd < dist[k]) { dist[k] = nd; prevA[k] = c; push(k, nd); }
        }
      }
      return null;
    };
    let corridors = 0;
    const PW = S + 1; // 회랑 보호 반폭 → 폭 7타일 (차체 길이 4타일이 교차로에서 회전 가능)
    for (let sec = 0; sec < 4; sec++) {
      const seeds = sectors[sec];
      if (!seeds.length) continue;
      // 진입 → 도심 순환 경유점(붕괴 도로를 피해 도는 우회) → 게이트.
      // 동쪽(남양주·춘천·강릉 방면) 진입은 한강 교량 붕괴 설정으로 북쪽을 크게 돌아가게 경유점을 2개 둔다.
      const entryAng = sec * (Math.PI / 2);
      const turn = sec === 0 ? -1 : (rng() < 0.5 ? 1 : -1);
      const wps = ([] as number[]).map(d => {
        const wa = entryAng + turn * d;
        return [rg.cx + Math.cos(wa) * R * 0.62, rg.cy + Math.sin(wa) * R * 0.62] as [number, number];
      });
      const legs: number[][] = [];
      let from = seeds, ok = true;
      for (const [wx, wy] of wps) {
        const leg = route(from, (x, y) => Math.hypot(x - wx, y - wy) <= s(6));
        if (process.env.WRECK_DEBUG) console.log('sector', sec, 'wp leg', leg?.length ?? null);
        if (!leg) { ok = false; break; }
        legs.push(leg); from = [leg[leg.length - 1]];
      }
      if (!ok) continue;
      const last = route(from, isTarget);
      if (!last) continue;
      legs.push(last);
      const leg1 = legs.flat(), leg2: number[] = [];
      corridors++;
      for (const c of [...leg1, ...leg2]) {
        const x = (c % bw) + bx0, y = ((c / bw) | 0) + by0;
        for (let yy = y - PW; yy <= y + PW; yy++) for (let xx = x - PW; xx <= x + PW; xx++) if (xx >= bx0 && yy >= by0 && xx < bx0 + bw && yy < by0 + bh) protect[lid(xx, yy)] = 1;
      }
    }
    // 네 게이트 모두 회랑망에 연결 (어느 방향 게이트로 가도 차량 접근 가능)
    for (const [gx, gy] of gates) {
      const starts: number[] = [];
      for (let k = 0; k < bw * bh; k++) if (protect[k]) { const x = (k % bw) + bx0, y = ((k / bw) | 0) + by0; if (Math.hypot(x - ctlX, y - ctlY) < s(50) && wide(x, y)) starts.push(k); } // 게이트끼리는 통제센터 주변에서만 연결(지름길 방지)
      if (!starts.length) break;
      const path = route(starts, (x, y) => Math.abs(x - gx) <= s(3) && Math.abs(y - gy) <= s(3));
      if (!path) continue;
      for (const c of path) {
        const x = (c % bw) + bx0, y = ((c / bw) | 0) + by0;
        for (let yy = y - PW; yy <= y + PW; yy++) for (let xx = x - PW; xx <= x + PW; xx++) if (xx >= bx0 && yy >= by0 && xx < bx0 + bw && yy < by0 + bh) protect[lid(xx, yy)] = 1;
      }
    }
    // 잔해 배치: 회랑은 건드리지 않는다 (회랑이 연결을 보장하므로 덩어리마다 BFS 불필요)
    const otherCities = regions.filter(o => o !== rg && Math.hypot(o.cx - rg.cx, o.cy - rg.cy) < R + o.r);
    const target = 2600;
    for (let a = 0; a < 120000 && clusters < target; a++) {
      const x = rint(rng, bx0 + 4, bx0 + bw - 5), y = rint(rng, by0 + 4, by0 + bh - 5);
      const d = Math.hypot(x - rg.cx, y - rg.cy) / R;
      if (d > 1) continue;
      const t0 = tiles[idx(x, y)];
      if (t0 !== T.ROAD && t0 !== T.HIGHWAY && t0 !== T.BRIDGE && !(t0 === T.CONCRETE && d < 0.8)) continue;
      if (reserved[idx(x, y)] || protect[lid(x, y)]) continue;
      if (otherCities.some(o => Math.hypot(x - o.cx, y - o.cy) < o.r * 0.6)) continue; // 인접 도시(남양주·성남 등)는 서울 잔해 구역에서 제외
      if (rng() > (d < 0.75 ? 0.97 : Math.pow(1 - d, 1.2) * 0.7 + 0.05)) continue; // 중심일수록 높은 확률
      const along = (() => { let hx = 0, hy = 0; for (let k = -5; k <= 5; k++) { if (TILES[tiles[idx(x + k, y)]].drive) hx++; if (TILES[tiles[idx(x, y + k)]].drive) hy++; } return hx >= hy; })();
      const n = rint(rng, 1, 3);
      let placedAny = false;
      for (let c = 0; c < n; c++) {
        // 도로를 가로질러 막도록(도로 방향의 수직) 배치
        const ox = x + (along ? rint(rng, -1, 1) : c * (2 * S + 1)), oy = y + (along ? c * (2 * S + 1) : rint(rng, -1, 1));
        const lw = along ? S : 2 * S, lh = along ? 2 * S : S;
        for (let yy = oy; yy < oy + lh; yy++) for (let xx = ox; xx < ox + lw; xx++) {
          if (!inb(xx, yy) || xx < bx0 || yy < by0 || xx >= bx0 + bw || yy >= by0 + bh) continue;
          const t = tiles[idx(xx, yy)];
          if ((t !== T.ROAD && t !== T.HIGHWAY && t !== T.BRIDGE && t !== T.CONCRETE) || protect[lid(xx, yy)] || reserved[idx(xx, yy)]) continue;
          tiles[idx(xx, yy)] = t === T.BRIDGE ? T.RUBBLE : T.WRECK; // 다리 위는 붕괴 잔해(도보 느림)
          placedAny = true;
        }
        if (placedAny) wrecks++;
      }
      if (!placedAny) { rejected++; continue; }
      clusters++;
    }
    const finalOk = driveOk();
    return { clusters, wrecks, rejected, baseOk: baseOk && finalOk, corridors, ringTiles, ringR: Math.round(ringR) };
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
