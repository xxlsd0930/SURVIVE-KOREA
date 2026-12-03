// NPC 경로 탐색: 타일 격자 A* (8방향, 대각선은 양옆이 모두 열려 있을 때만). 노드 상한을 넘으면 실패(null).
// 호출 쪽(NpcManager)이 틱당 요청 수를 제한한다. 결과는 직선으로 보이는 경유점을 건너뛰도록 줄인다.
import { TILES } from '../../shared/tiles';
import type { TileGetter } from '../../shared/physics';

const walk = (get: TileGetter, x: number, y: number) => TILES[get(x, y)]?.walk ?? false;

/** 두 점 사이를 걸어서 직선으로 갈 수 있는지 (0.3타일 간격 표본 + 양옆 반지름). 시야(lineClear)와 달리 물·벽 모두 막힘 */
export function walkLine(get: TileGetter, x0: number, y0: number, x1: number, y1: number, r = 0.3): boolean {
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy);
  const n = Math.max(1, Math.ceil(L / 0.3));
  const px = L ? (-dy / L) * r : 0, py = L ? (dx / L) * r : 0;
  for (let i = 0; i <= n; i++) {
    const x = x0 + (dx * i) / n, y = y0 + (dy * i) / n;
    if (!walk(get, Math.floor(x), Math.floor(y)) || !walk(get, Math.floor(x + px), Math.floor(y + py)) || !walk(get, Math.floor(x - px), Math.floor(y - py))) return false;
  }
  return true;
}

/** 이진 힙 (f 값 기준) */
class Heap {
  k: number[] = []; f: number[] = [];
  push(key: number, f: number) {
    const k = this.k, F = this.f; k.push(key); F.push(f);
    let i = k.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (F[p] <= F[i]) break; [k[p], k[i]] = [k[i], k[p]]; [F[p], F[i]] = [F[i], F[p]]; i = p; }
  }
  pop(): number {
    const k = this.k, F = this.f; const top = k[0];
    const lk = k.pop()!, lf = F.pop()!;
    if (k.length) {
      k[0] = lk; F[0] = lf;
      let i = 0;
      for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < k.length && F[l] < F[m]) m = l; if (r < k.length && F[r] < F[m]) m = r; if (m === i) break; [k[m], k[i]] = [k[i], k[m]]; [F[m], F[i]] = [F[i], F[m]]; i = m; }
    }
    return top;
  }
  get size() { return this.k.length; }
}

export function findPath(get: TileGetter, sx: number, sy: number, gx: number, gy: number, maxNodes = 900): [number, number][] | null {
  if (sx === gx && sy === gy) return [];
  if (!walk(get, gx, gy)) {
    // 목표가 막혀 있으면 주변 1칸에서 걸을 수 있는 곳
    let found = false;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) if (walk(get, gx + dx, gy + dy)) { gx += dx; gy += dy; found = true; break; }
    if (!found) return null;
  }
  const key = (x: number, y: number) => (x + 4096) * 8192 + (y + 4096);
  const g = new Map<number, number>();
  const prev = new Map<number, number>();
  const open = new Heap();
  const h = (x: number, y: number) => { const dx = Math.abs(x - gx), dy = Math.abs(y - gy); return Math.max(dx, dy) + 0.41 * Math.min(dx, dy); };
  const s = key(sx, sy), goal = key(gx, gy);
  g.set(s, 0); open.push(s, h(sx, sy));
  let expanded = 0;
  const closed = new Set<number>();
  while (open.size) {
    const cur = open.pop();
    if (cur === goal) break;
    if (closed.has(cur)) continue;
    closed.add(cur);
    if (++expanded > maxNodes) return null;
    const cx = Math.floor(cur / 8192) - 4096, cy = (cur % 8192) - 4096;
    const gc = g.get(cur)!;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = cx + dx, ny = cy + dy;
      if (!walk(get, nx, ny)) continue;
      if (dx && dy && (!walk(get, cx + dx, cy) || !walk(get, cx, cy + dy))) continue;
      const nk = key(nx, ny);
      if (closed.has(nk)) continue;
      const cost = gc + (dx && dy ? 1.414 : 1) * (1 / Math.max(0.3, TILES[get(nx, ny)]?.walkMul ?? 1));
      if (cost < (g.get(nk) ?? Infinity)) { g.set(nk, cost); prev.set(nk, cur); open.push(nk, cost + h(nx, ny)); }
    }
  }
  if (!prev.has(goal)) return null;
  const out: [number, number][] = [];
  let c = goal;
  while (c !== s) { out.push([Math.floor(c / 8192) - 4096, (c % 8192) - 4096]); c = prev.get(c)!; }
  out.reverse();
  // 경유점 줄이기: 직선으로 보이는 다음 점까지 건너뛴다
  const slim: [number, number][] = [];
  let ax = sx + 0.5, ay = sy + 0.5;
  for (let i = 0; i < out.length; i++) {
    const nxt = out[i + 1];
    if (nxt && walkLine(get, ax, ay, nxt[0] + 0.5, nxt[1] + 0.5, 0.45) && slim.length < 400) continue; // NPC 반지름보다 넉넉히 (모서리 걸림 방지)
    slim.push(out[i]); ax = out[i][0] + 0.5; ay = out[i][1] + 0.5;
  }
  return slim;
}
