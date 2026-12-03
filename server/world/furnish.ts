// 시설별 실내 가구 배치 (Phase 2-C). 가구는 통과 불가 타일이며 일부 가구 위에 파밍 컨테이너가 놓인다.
// 원칙: 가구가 문과 통로를 막지 않는다 — 가구 하나를 놓을 때마다 문 안쪽에서의 도보 연결성을 검사해,
// 이미 도달 가능했던 바닥 타일이 끊기면 되돌린다.
import { T, TILES } from '../../shared/tiles';
import { WORLD_W as W, WORLD_H as H } from '../../shared/constants';
import { rint, Rng } from '../util';

export interface FurnItem { x: number; y: number; furn: number; box: boolean }

type At = 'wall' | 'free' | 'row';
interface Spec { f: number; n: [number, number]; len?: [number, number]; at: At; box: boolean }

/** 건물 종류별 가구 구성. n은 기준 크기 건물 기준이며 넓이에 비례해 늘린다 */
const SPECS: Record<string, Spec[]> = {
  convenience: [
    { f: T.F_FRIDGE, n: [2, 3], len: [1, 2], at: 'wall', box: true },
    { f: T.F_SHELF, n: [2, 4], len: [2, 4], at: 'row', box: true },
    { f: T.F_COUNTER, n: [1, 1], len: [2, 2], at: 'wall', box: true },
  ],
  mart: [
    { f: T.F_SHELF, n: [5, 9], len: [3, 6], at: 'row', box: true },
    { f: T.F_FRIDGE, n: [3, 5], len: [1, 2], at: 'wall', box: true },
    { f: T.F_COUNTER, n: [2, 3], len: [2, 2], at: 'wall', box: false },
  ],
  market: [
    { f: T.F_STALL, n: [5, 9], len: [2, 3], at: 'row', box: true },
    { f: T.F_CRATE, n: [1, 3], len: [1, 1], at: 'wall', box: true },
  ],
  hospital: [
    { f: T.F_CABINET, n: [3, 5], len: [1, 2], at: 'wall', box: true },
    { f: T.F_BED, n: [3, 6], len: [2, 2], at: 'wall', box: false },
    { f: T.F_DESK, n: [1, 2], len: [1, 2], at: 'free', box: true },
  ],
  police: [
    { f: T.F_LOCKER, n: [3, 4], len: [1, 2], at: 'wall', box: true },
    { f: T.F_CRATE, n: [1, 3], len: [1, 1], at: 'wall', box: true },
    { f: T.F_DESK, n: [2, 3], len: [1, 2], at: 'free', box: false },
  ],
  gas: [
    { f: T.F_WORKBENCH, n: [1, 2], len: [1, 2], at: 'wall', box: true },
    { f: T.F_SHELF, n: [1, 2], len: [1, 2], at: 'wall', box: true },
    { f: T.F_COUNTER, n: [1, 1], len: [2, 2], at: 'wall', box: false },
  ],
  factory: [
    { f: T.F_WORKBENCH, n: [3, 5], len: [2, 3], at: 'wall', box: true },
    { f: T.F_CRATE, n: [3, 6], len: [1, 2], at: 'free', box: true },
  ],
  warehouse: [
    { f: T.F_CRATE, n: [5, 9], len: [2, 4], at: 'row', box: true },
    { f: T.F_SHELF, n: [2, 3], len: [2, 3], at: 'wall', box: true },
  ],
  port_wh: [
    { f: T.F_CRATE, n: [4, 8], len: [2, 3], at: 'row', box: true },
    { f: T.F_WORKBENCH, n: [1, 1], len: [1, 2], at: 'wall', box: true },
  ],
  house: [
    { f: T.F_BED, n: [1, 2], len: [2, 2], at: 'wall', box: false },
    { f: T.F_SOFA, n: [1, 1], len: [2, 2], at: 'wall', box: false },
    { f: T.F_TABLE, n: [1, 1], len: [1, 2], at: 'free', box: false },
    { f: T.F_FRIDGE, n: [1, 1], len: [1, 1], at: 'wall', box: true },
    { f: T.F_SHELF, n: [1, 1], len: [1, 2], at: 'wall', box: true },
  ],
  apartment: [
    { f: T.F_BED, n: [1, 3], len: [2, 2], at: 'wall', box: false },
    { f: T.F_SOFA, n: [1, 2], len: [2, 2], at: 'wall', box: false },
    { f: T.F_TABLE, n: [1, 2], len: [1, 2], at: 'free', box: false },
    { f: T.F_FRIDGE, n: [1, 2], len: [1, 1], at: 'wall', box: true },
    { f: T.F_SHELF, n: [1, 3], len: [1, 2], at: 'wall', box: true },
  ],
  farmhouse: [
    { f: T.F_BED, n: [1, 1], len: [2, 2], at: 'wall', box: false },
    { f: T.F_TABLE, n: [1, 1], len: [1, 2], at: 'free', box: false },
    { f: T.F_FRIDGE, n: [1, 1], len: [1, 1], at: 'wall', box: true },
    { f: T.F_CRATE, n: [1, 2], len: [1, 1], at: 'wall', box: true },
  ],
  school: [
    { f: T.F_DESK, n: [6, 10], len: [1, 2], at: 'row', box: false },
    { f: T.F_LOCKER, n: [2, 3], len: [1, 3], at: 'wall', box: true },
    { f: T.F_SHELF, n: [1, 2], len: [1, 2], at: 'wall', box: true },
  ],
  lab: [
    { f: T.F_DESK, n: [3, 4], len: [1, 2], at: 'free', box: true },
    { f: T.F_CABINET, n: [2, 3], len: [1, 2], at: 'wall', box: true },
    { f: T.F_WORKBENCH, n: [1, 2], len: [1, 2], at: 'wall', box: true },
  ],
  military: [
    { f: T.F_BED, n: [3, 5], len: [2, 2], at: 'wall', box: false },
    { f: T.F_LOCKER, n: [2, 4], len: [1, 2], at: 'wall', box: true },
    { f: T.F_CRATE, n: [2, 3], len: [1, 2], at: 'free', box: true },
  ],
  terminal: [
    { f: T.F_COUNTER, n: [2, 3], len: [2, 3], at: 'wall', box: false },
    { f: T.F_SHELF, n: [2, 4], len: [1, 2], at: 'wall', box: true },
    { f: T.F_SOFA, n: [3, 6], len: [2, 3], at: 'row', box: false },
  ],
  control: [
    { f: T.F_DESK, n: [6, 8], len: [1, 2], at: 'free', box: true },
    { f: T.F_CRATE, n: [3, 4], len: [1, 2], at: 'wall', box: true },
    { f: T.F_LOCKER, n: [2, 3], len: [1, 2], at: 'wall', box: true },
  ],
};

const WALKABLE_IN = (t: number) => t === T.FLOOR || t === T.CONTROL || t === T.DOOR || t === T.CONCRETE;

/**
 * 건물 내부 가구 배치.
 * @param tiles 전역 타일 배열 (직접 수정)
 * @param b 건물 사각형과 문
 * @param floor 바닥 타일 (FLOOR 또는 CONTROL)
 * @param need 필요한 컨테이너 수
 */
export function furnishBuilding(tiles: Uint8Array, rng: Rng, type: string, b: { x: number; y: number; w: number; h: number; door: [number, number] }, floor: number, need: number): FurnItem[] {
  const { x, y, w, h, door } = b;
  const idx = (xx: number, yy: number) => yy * W + xx;
  const inside = (xx: number, yy: number) => xx > x && yy > y && xx < x + w - 1 && yy < y + h - 1;
  // 문 안쪽 시작점
  const inX = door[0] + (door[0] === x ? 1 : door[0] === x + w - 1 ? -1 : 0);
  const inY = door[1] + (door[1] === y ? 1 : door[1] === y + h - 1 ? -1 : 0);
  const keep = (xx: number, yy: number) => Math.abs(xx - inX) + Math.abs(yy - inY) <= 2;

  const reach = (): number => {
    if (!WALKABLE_IN(tiles[idx(inX, inY)])) return 0;
    const seen = new Uint8Array(w * h);
    const q: number[] = [inX - x + (inY - y) * w];
    seen[q[0]] = 1;
    let n = 0;
    while (q.length) {
      const c = q.pop()!;
      n++;
      const cx = (c % w) + x, cy = ((c / w) | 0) + y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < x || ny < y || nx >= x + w || ny >= y + h) continue;
        const k = nx - x + (ny - y) * w;
        if (seen[k] || !WALKABLE_IN(tiles[idx(nx, ny)])) continue;
        seen[k] = 1; q.push(k);
      }
    }
    return n;
  };

  const placed: FurnItem[] = [];
  let reachable = reach();
  /** 길이 len 의 가구를 (sx,sy)에서 dx,dy 방향으로 놓아 본다. 연결이 끊기면 되돌린다 */
  const tryPut = (f: number, sx: number, sy: number, dx: number, dy: number, len: number, box: boolean): boolean => {
    const cells: [number, number][] = [];
    for (let k = 0; k < len; k++) {
      const cx = sx + dx * k, cy = sy + dy * k;
      if (!inside(cx, cy) || tiles[idx(cx, cy)] !== floor || keep(cx, cy)) return false;
      cells.push([cx, cy]);
    }
    for (const [cx, cy] of cells) tiles[idx(cx, cy)] = f;
    const r = reach();
    let fail = r < reachable - cells.length;
    if (!fail) {
      // 이미 놓인 상자 가구와 이번 가구(상자면)가 여전히 조사 가능한지
      const seen = reachSet();
      if (box && !accessible(seen, cells[0][0], cells[0][1])) fail = true;
      for (const p of placed) if (!fail && p.box && !accessible(seen, p.x, p.y)) fail = true;
    }
    if (fail) { for (const [cx, cy] of cells) tiles[idx(cx, cy)] = floor; return false; }
    // 각 가구 칸은 도달 가능한 바닥과 맞닿아야 한다(조사 가능)
    reachable = r;
    cells.forEach(([cx, cy], k) => placed.push({ x: cx, y: cy, furn: f, box: box && k === 0 }));
    return true;
  };
  const nextToWall = (cx: number, cy: number): [number, number] | null => {
    // 벽과 맞닿은 방향 → 가구는 벽을 따라 놓는다(벽에 평행한 방향 반환)
    if (tiles[idx(cx, cy - 1)] === T.WALL || tiles[idx(cx, cy + 1)] === T.WALL) return [1, 0];
    if (tiles[idx(cx - 1, cy)] === T.WALL || tiles[idx(cx + 1, cy)] === T.WALL) return [0, 1];
    return null;
  };

  const area = (w - 2) * (h - 2);
  const scale = Math.max(0.6, Math.min(2.5, area / 90));
  const specs = SPECS[type] || [{ f: T.F_CRATE, n: [1, 2], len: [1, 1], at: 'wall', box: true } as Spec];

  for (const sp of specs) {
    const count = Math.max(sp.n[0], Math.round(rint(rng, sp.n[0], sp.n[1]) * (sp.at === 'row' ? 1 : Math.min(1.6, scale))));
    if (sp.at === 'row') {
      // 진열대·판매대 줄: 벽에서 2칸 띄우고 2칸 통로를 두며 가로 줄 배치
      let made = 0;
      const horiz = w >= h;
      const lines: number[] = [];
      if (horiz) for (let yy = y + 3; yy <= y + h - 4; yy += 3) lines.push(yy);
      else for (let xx = x + 3; xx <= x + w - 4; xx += 3) lines.push(xx);
      for (const ln of lines) {
        if (made >= count) break;
        const from = (horiz ? x : y) + 3, to = (horiz ? x + w : y + h) - 4;
        let p = from;
        while (p <= to && made < count) {
          const len = Math.min(rint(rng, sp.len![0], sp.len![1]), to - p + 1);
          if (len <= 0) break;
          const ok = horiz ? tryPut(sp.f, p, ln, 1, 0, len, sp.box) : tryPut(sp.f, ln, p, 0, 1, len, sp.box);
          if (ok) made++;
          p += len + 2; // 끊어진 통로
        }
      }
      continue;
    }
    let made = 0;
    for (let a = 0; a < count * 25 && made < count; a++) {
      const cx = rint(rng, x + 1, x + w - 2), cy = rint(rng, y + 1, y + h - 2);
      const len = sp.len ? rint(rng, sp.len[0], sp.len[1]) : 1;
      if (sp.at === 'wall') {
        const dir = nextToWall(cx, cy);
        if (!dir) continue;
        if (tryPut(sp.f, cx, cy, dir[0], dir[1], len, sp.box)) made++;
      } else {
        // 가운데: 벽과 1칸 이상 떨어진 곳
        if (nextToWall(cx, cy)) continue;
        const hz = rng() < 0.5;
        if (tryPut(sp.f, cx, cy, hz ? 1 : 0, hz ? 0 : 1, len, sp.box)) made++;
      }
    }
  }

  // 조사 가능 검사: 상자 칸은 문에서 도달 가능한 바닥과 맞닿아야 한다. 아니면 상자 지정을 취소한다.
  function reachSet(): Uint8Array {
    const seen = new Uint8Array(w * h);
    if (!WALKABLE_IN(tiles[idx(inX, inY)])) return seen;
    const q: number[] = [inX - x + (inY - y) * w];
    seen[q[0]] = 1;
    while (q.length) {
      const c = q.pop()!;
      const cx = (c % w) + x, cy = ((c / w) | 0) + y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < x || ny < y || nx >= x + w || ny >= y + h) continue;
        const k = nx - x + (ny - y) * w;
        if (seen[k] || !WALKABLE_IN(tiles[idx(nx, ny)])) continue;
        seen[k] = 1; q.push(k);
      }
    }
    return seen;
  }
  function accessible(seen: Uint8Array, cx: number, cy: number) {
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => {
      const nx = cx + dx, ny = cy + dy;
      return nx >= x && ny >= y && nx < x + w && ny < y + h && seen[nx - x + (ny - y) * w] === 1;
    });
  }
  {
    const seen = reachSet();
    for (const p of placed) if (p.box && !accessible(seen, p.x, p.y)) p.box = false;
  }
  // 컨테이너 수 맞추기: 상자 가능한 가구가 부족하면 벽쪽 장비 상자를 추가
  let boxes = placed.filter(p => p.box).length;
  for (let a = 0; a < 300 && boxes < need; a++) {
    const cx = rint(rng, x + 1, x + w - 2), cy = rint(rng, y + 1, y + h - 2);
    if (!nextToWall(cx, cy)) continue;
    if (tryPut(T.F_CRATE, cx, cy, 1, 0, 1, true)) {
      if (accessible(reachSet(), cx, cy)) boxes++;
      else placed[placed.length - 1].box = false;
    }
  }
  // 상자가 너무 많으면 앞에서부터 need 개만 컨테이너로 쓴다(나머지는 장식 가구)
  let used = 0;
  // 가구 종류가 골고루 섞이도록 섞은 뒤 고른다
  const boxIdx = placed.map((p, i) => (p.box ? i : -1)).filter(i => i >= 0);
  for (let i = boxIdx.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [boxIdx[i], boxIdx[j]] = [boxIdx[j], boxIdx[i]]; }
  const chosen = new Set(boxIdx.slice(0, need));
  placed.forEach((p, i) => { p.box = chosen.has(i); if (p.box) used++; });
  void used;
  void H; void TILES;
  return placed;
}

/** 주유소 옥외 주유기: 문 바깥 콘크리트 위, 차량이 접근할 수 있는 자리에 2~4개 */
export function placePumps(tiles: Uint8Array, reserved: Uint8Array, rng: Rng, b: { x: number; y: number; w: number; h: number; door: [number, number] }, S: number): [number, number][] {
  const idx = (xx: number, yy: number) => yy * W + xx;
  const inb = (xx: number, yy: number) => xx >= 1 && yy >= 1 && xx < W - 1 && yy < H - 1;
  const out: [number, number][] = [];
  const want = rint(rng, 2, 4);
  const R = 6 * S;
  const cands: [number, number, number][] = [];
  for (let yy = b.y - R; yy <= b.y + b.h + R; yy++) for (let xx = b.x - R; xx <= b.x + b.w + R; xx++) {
    if (!inb(xx, yy)) continue;
    if (xx >= b.x - 1 && yy >= b.y - 1 && xx <= b.x + b.w && yy <= b.y + b.h) continue; // 건물·여백 제외
    if (tiles[idx(xx, yy)] !== T.CONCRETE) continue;
    // [Phase 2.5 수정] 다른 건물의 여백(reserved)이나 문 앞에는 놓지 않는다 — 주유기가 이웃 집 문을 막던 버그
    if (reserved[idx(xx, yy)]) continue;
    let nearDoor = false;
    for (let dy = -2; dy <= 2 && !nearDoor; dy++) for (let dx = -2; dx <= 2; dx++) if (tiles[idx(xx + dx, yy + dy)] === T.DOOR) { nearDoor = true; break; }
    if (nearDoor) continue;
    // 주변 3x3 전부 통행 가능 + 근처(3칸)에 도로
    let ok = true;
    for (let dy = -1; dy <= 1 && ok; dy++) for (let dx = -1; dx <= 1; dx++) { const t = tiles[idx(xx + dx, yy + dy)]; if (!TILES[t].drive || t === T.F_PUMP) { ok = false; break; } }
    if (!ok) continue;
    let road = false;
    for (let dy = -3; dy <= 3 && !road; dy++) for (let dx = -3; dx <= 3; dx++) { const t = tiles[idx(xx + dx, yy + dy)]; if (t === T.ROAD || t === T.HIGHWAY || t === T.ALLEY || t === T.STEEP) { road = true; break; } }
    if (!road) continue;
    const d = Math.hypot(xx - b.door[0], yy - b.door[1]);
    cands.push([xx, yy, d + rng() * 2]);
  }
  cands.sort((a, c) => a[2] - c[2]);
  for (const [xx, yy] of cands) {
    if (out.length >= want) break;
    if (out.some(([px, py]) => Math.abs(px - xx) + Math.abs(py - yy) < 3)) continue;
    tiles[idx(xx, yy)] = T.F_PUMP;
    reserved[idx(xx, yy)] = 1;
    out.push([xx, yy]);
  }
  return out;
}
