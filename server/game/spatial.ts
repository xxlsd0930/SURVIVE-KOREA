// Phase 3 공간 분할 — NPC·소음 등 움직이는 대상의 근거리 검색용 해시 격자.
// 셀 키는 정수 (cx * 65536 + cy). 대상은 자신이 속한 셀 키(_cell)를 들고 있어서 이동 시 O(1) 로 갱신된다.

export interface Spatial { x: number; y: number; _cell?: number }

export class SpatialHash<T extends Spatial> {
  readonly cell: number;
  private cells = new Map<number, T[]>();
  size = 0;
  constructor(cell: number) { this.cell = cell; }

  key(x: number, y: number) { return Math.floor(x / this.cell) * 65536 + Math.floor(y / this.cell); }

  insert(o: T) {
    const k = this.key(o.x, o.y);
    o._cell = k;
    let a = this.cells.get(k);
    if (!a) this.cells.set(k, (a = []));
    a.push(o);
    this.size++;
  }

  remove(o: T) {
    if (o._cell === undefined) return;
    const a = this.cells.get(o._cell);
    if (a) {
      const i = a.indexOf(o);
      if (i >= 0) { a[i] = a[a.length - 1]; a.pop(); this.size--; }
      if (!a.length) this.cells.delete(o._cell);
    }
    o._cell = undefined;
  }

  /** 좌표가 바뀐 뒤 호출 — 셀이 바뀐 경우에만 옮긴다 */
  update(o: T) {
    const k = this.key(o.x, o.y);
    if (k === o._cell) return;
    this.remove(o);
    this.insert(o);
  }

  /** 반경 r 안의 대상 (원형 판정). out 배열을 재사용할 수 있다 */
  query(x: number, y: number, r: number, out: T[] = []): T[] {
    out.length = 0;
    const c = this.cell, r2 = r * r;
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c), y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c);
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
      const a = this.cells.get(cx * 65536 + cy);
      if (!a) continue;
      for (const o of a) { const dx = o.x - x, dy = o.y - y; if (dx * dx + dy * dy <= r2) out.push(o); }
    }
    return out;
  }

  /** 반경 안에 하나라도 있는지 (조기 종료) */
  any(x: number, y: number, r: number, pred?: (o: T) => boolean): boolean {
    const c = this.cell, r2 = r * r;
    const x0 = Math.floor((x - r) / c), x1 = Math.floor((x + r) / c), y0 = Math.floor((y - r) / c), y1 = Math.floor((y + r) / c);
    for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) {
      const a = this.cells.get(cx * 65536 + cy);
      if (!a) continue;
      for (const o of a) { const dx = o.x - x, dy = o.y - y; if (dx * dx + dy * dy <= r2 && (!pred || pred(o))) return true; }
    }
    return false;
  }

  clear() { this.cells.clear(); this.size = 0; }
  cellCount() { return this.cells.size; }
}
