// Phase 2.5-A: 컨테이너 실제 접근성 판정 (지도 생성 검증·보충과 검사 도구가 함께 쓴다).
// 서버의 실제 조건과 같은 기준을 쓴다.
//  - 이동: shared/physics blockedAt/moveCircle, 반경 PLAYER_RADIUS(0.32) 원. 반경 < 0.5 이므로
//    "걸을 수 있는 타일의 4방향 연결"이 곧 원이 지나갈 수 있는 경로다(타일 중심선에서 옆 타일까지 0.5 > r).
//    추가로 후보 위치마다 blockedAt 으로 한 번 더 확인한다.
//  - 조사: LootSystem.checkReach — 컨테이너 중심과의 거리 ≤ inventory.reach(2.2), lineClear(벽 차단).
import fs from 'node:fs';
import path from 'node:path';
import { TILES, T } from '../../shared/tiles';
import { WORLD_W as W, WORLD_H as H, PLAYER_RADIUS } from '../../shared/constants';
import { blockedAt, lineClear } from '../../shared/physics';
import { DATA_DIR } from '../data';
import type { MapGen, ContainerSpawn } from './gen';

export const REACH: number = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'balance.json'), 'utf8')).inventory.reach ?? 2.2; } catch { return 2.2; }
})();

/** 출생 지역마다 있어야 하는 시설 종류 (지시서 3-1) */
export const REQUIRED_KINDS = ['food', 'market', 'medical', 'gear', 'fuel'] as const;
export type FacilityKind = typeof REQUIRED_KINDS[number];
const KIND_OF: Record<string, FacilityKind[]> = {
  convenience: ['food'], mart: ['food', 'market'], market: ['food', 'market'],
  hospital: ['medical'], police: ['gear'], military: ['gear'], factory: ['gear'], warehouse: ['gear'],
  gas: ['fuel'],
};
export const facilityKindsOf = (type: string): FacilityKind[] => KIND_OF[type] ?? [];
/** 시설 종류별 보충용 건물 (첫 번째부터 시도) */
export const FALLBACK_TYPES: Record<FacilityKind, string[]> = {
  food: ['convenience'], market: ['market', 'mart'], medical: ['hospital'], gear: ['police', 'warehouse'], fuel: ['gas'],
};

const walkT = (t: number) => TILES[t]?.walk ?? false;

/** 타일 배열 기준 조사 가능 판정: 걸어서 도달한 타일 집합(reached)에서 이 컨테이너를 조사할 위치가 있는가 */
export function canSearchFrom(tiles: Uint8Array, reached: (x: number, y: number) => boolean, cx: number, cy: number, reach = REACH): boolean {
  const get = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? T.DEEP : tiles[(y | 0) * W + (x | 0)]);
  const tx0 = Math.floor(cx - reach), tx1 = Math.floor(cx + reach), ty0 = Math.floor(cy - reach), ty1 = Math.floor(cy + reach);
  // 가까운 타일부터
  const cand: [number, number, number][] = [];
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
    if (!reached(tx, ty)) continue;
    cand.push([tx, ty, Math.hypot(tx + 0.5 - cx, ty + 0.5 - cy)]);
  }
  cand.sort((a, b) => a[2] - b[2]);
  const OFF = [[0, 0], [0.18, 0], [-0.18, 0], [0, 0.18], [0, -0.18], [0.18, 0.18], [-0.18, -0.18], [0.18, -0.18], [-0.18, 0.18]];
  for (const [tx, ty] of cand) for (const [ox, oy] of OFF) {
    const px = tx + 0.5 + ox, py = ty + 0.5 + oy;
    if (Math.hypot(px - cx, py - cy) > reach) continue;
    if (blockedAt(get, px, py, PLAYER_RADIUS, 'walk')) continue;
    if (lineClear(get, px, py, cx, cy)) return true;
  }
  return false;
}

/**
 * 지역별로 출생점에서 출발한 도보 BFS(타일 4방향)로 도달 가능한 타일을 구하고,
 * 각 컨테이너가 그 타일에서 조사 가능한지 판정한다. 지역 밖(교외·소도시) 컨테이너는 가장 가까운 도로에서 출발한 국소 BFS.
 */
/** 지역 출생점에서의 도보 도달 판정 함수 (지역 미소속이면 null) */
export function regionReach(m: MapGen, rid: string | null): ((x: number, y: number) => boolean) | null {
  const rg = rid ? m.regions.find(r => r.def.id === rid) : undefined;
  if (!rg) return null;
  const R = Math.ceil(rg.r * 2) + 8;
  const x0 = Math.max(0, rg.cx - R), y0 = Math.max(0, rg.cy - R), x1 = Math.min(W - 1, rg.cx + R), y1 = Math.min(H - 1, rg.cy + R);
  return bfsBox(m.tiles, x0, y0, x1, y1, rg.spawnPts.map(([x, y]) => [Math.floor(x), Math.floor(y)]));
}

export function reachableContainers(m: MapGen): { ok: Set<number>; bad: number[] } {
  const ok = new Set<number>();
  const bad: number[] = [];
  const tiles = m.tiles;
  const byRegion = new Map<string | null, ContainerSpawn[]>();
  for (const c of m.containers) { const k = c.region; let a = byRegion.get(k); if (!a) byRegion.set(k, (a = [])); a.push(c); }
  for (const [rid, list] of byRegion) {
    const rg = rid ? m.regions.find(r => r.def.id === rid) : undefined;
    if (rg) {
      // 지역 bbox(반경 2r) 안 BFS
      const R = Math.ceil(rg.r * 2) + 8;
      const x0 = Math.max(0, rg.cx - R), y0 = Math.max(0, rg.cy - R), x1 = Math.min(W - 1, rg.cx + R), y1 = Math.min(H - 1, rg.cy + R);
      const reached = bfsBox(tiles, x0, y0, x1, y1, rg.spawnPts.map(([x, y]) => [Math.floor(x), Math.floor(y)]));
      for (const c of list) (canSearchFrom(tiles, reached, c.x, c.y) ? ok.add(c.id) : bad.push(c.id));
    } else {
      // 지역 미소속(교외·소도시): 건물마다 주변 24타일 박스에서 박스 테두리의 걷기 가능 타일을 출발점으로
      const byB = new Map<number, ContainerSpawn[]>();
      for (const c of list) { let a = byB.get(c.building); if (!a) byB.set(c.building, (a = [])); a.push(c); }
      for (const [bid, cs] of byB) {
        const b = m.buildings[bid];
        const reached = localReach(tiles, b);
        for (const c of cs) (canSearchFrom(tiles, reached, c.x, c.y) ? ok.add(c.id) : bad.push(c.id));
      }
    }
  }
  return { ok, bad };
}

/** 건물 주변 박스(여백 m)에서 박스 테두리의 걷기 가능 타일 → BFS. 건물 단위 검사·보충에 쓴다 */
export function localReach(tiles: Uint8Array, b: { x: number; y: number; w: number; h: number }, m = 12) {
  const x0 = Math.max(0, b.x - m), y0 = Math.max(0, b.y - m), x1 = Math.min(W - 1, b.x + b.w + m), y1 = Math.min(H - 1, b.y + b.h + m);
  const starts: [number, number][] = [];
  for (let x = x0; x <= x1; x++) { starts.push([x, y0], [x, y1]); }
  for (let y = y0; y <= y1; y++) { starts.push([x0, y], [x1, y]); }
  return bfsBox(tiles, x0, y0, x1, y1, starts);
}

export function bfsBox(tiles: Uint8Array, x0: number, y0: number, x1: number, y1: number, starts: [number, number][]) {
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  const seen = new Uint8Array(bw * bh);
  const q = new Int32Array(bw * bh);
  let qh = 0, qt = 0;
  for (const [x, y] of starts) {
    if (x < x0 || y < y0 || x > x1 || y > y1) continue;
    const k = (y - y0) * bw + (x - x0);
    if (seen[k] || !walkT(tiles[y * W + x])) continue;
    seen[k] = 1; q[qt++] = k;
  }
  while (qh < qt) {
    const k = q[qh++];
    const x = (k % bw) + x0, y = ((k / bw) | 0) + y0;
    if (x > x0) push(k - 1, x - 1, y);
    if (x < x1) push(k + 1, x + 1, y);
    if (y > y0) push(k - bw, x, y - 1);
    if (y < y1) push(k + bw, x, y + 1);
  }
  function push(k: number, x: number, y: number) { if (!seen[k] && walkT(tiles[y * W + x])) { seen[k] = 1; q[qt++] = k; } }
  return (x: number, y: number) => x >= x0 && y >= y0 && x <= x1 && y <= y1 && seen[(y - y0) * bw + (x - x0)] === 1;
}
