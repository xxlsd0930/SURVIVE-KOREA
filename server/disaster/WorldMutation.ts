// Phase 3 월드 변경 레이어 — 원본 지도와 재난 상태를 분리한다.
//
//  - base  : 처음 바뀌기 전의 원본 타일 (지도 생성 결과)
//  - perm  : 영구 손상 (건물 붕괴 잔해, 불탄 땅). 재난이 끝나도 유지된다
//  - road  : 도로 손상 (균열·산사태 토사·사고 차량·바리케이드). repairAt 이 지나면 응급 복구되어 원래 도로로 돌아간다
//            → 재난이 서울 진입로를 영구히 끊지 못하게 하는 장치
//  - temp  : 일시 레이어 (침수·화재). 출처(재난 id)별로 붙고 재난이 끝나면 떼어 낸다
//
// 실제 타일 = 가장 높은 우선순위의 temp → road → perm → base.
//   우선순위: 화재(4) > 깊은 침수(3) > 얕은 침수(2). road/perm 은 temp 아래.
//   단, 통행 불가 도로 손상(균열 등) 위에는 침수·화재를 올리지 않는다 (placeTemp 가 거부).
// 하나의 재난이 끝나 temp 를 떼어도 다른 재난의 temp·영구 손상은 그대로 남는다.
// 타일이 바뀌면 World.set 이 청크 버전을 올리고 dirty 로 표시 → Room 이 그 청크를 가진 클라이언트에게만 재전송한다.
import { T, TILES } from '../../shared/tiles';
import { WORLD_W, WORLD_H } from '../../shared/constants';

export interface MutableWorld { get(x: number, y: number): number; set(x: number, y: number, t: number): void }

export type TempLayer = 'fire' | 'flood' | 'shallow';
const PRIO: Record<TempLayer, number> = { fire: 4, flood: 3, shallow: 2 };
const LAYER_TILE: Record<TempLayer, number> = { fire: T.FIRE, flood: T.FLOOD, shallow: T.SHALLOW };

interface TempEntry { src: number; layer: TempLayer }
interface RoadDamage { tile: number; src: number; repairAt: number }

export class WorldMutation {
  readonly base = new Map<number, number>();
  readonly perm = new Map<number, number>();
  readonly road = new Map<number, RoadDamage>();
  readonly temp = new Map<number, TempEntry[]>();
  /** 통계 (F3·테스트) */
  changes = 0;
  private repairQueue: { idx: number; at: number }[] = [];
  /** Phase 5: 보호 구역 (최종 구역 개방 이후 통제센터 단지). true 인 칸은 새 재난 변경을 받지 않는다 (기존 변경의 해제·복구는 그대로) */
  protect: ((x: number, y: number) => boolean) | null = null;
  /** 보호 구역 때문에 거부한 변경 수 */
  protectedSkips = 0;

  constructor(private world: MutableWorld) {}

  static idx(x: number, y: number) { return Math.floor(y) * WORLD_W + Math.floor(x); }
  static xy(i: number): [number, number] { return [i % WORLD_W, Math.floor(i / WORLD_W)]; }
  private inb(x: number, y: number) { return x >= 0 && y >= 0 && x < WORLD_W && y < WORLD_H; }

  /** 재난 전 원본 타일 */
  baseAt(x: number, y: number): number {
    const i = WorldMutation.idx(x, y);
    const b = this.base.get(i);
    return b !== undefined ? b : this.world.get(x, y);
  }
  /** 영구·도로 손상까지 반영한 "지형" 타일 (일시 레이어 제외) */
  groundAt(x: number, y: number): number {
    const i = WorldMutation.idx(x, y);
    const r = this.road.get(i); if (r) return r.tile;
    const p = this.perm.get(i); if (p !== undefined) return p;
    return this.baseAt(x, y);
  }
  hasTemp(x: number, y: number, layer?: TempLayer): boolean {
    const a = this.temp.get(WorldMutation.idx(x, y));
    return !!a && (layer ? a.some(e => e.layer === layer) : a.length > 0);
  }
  roadDamaged(x: number, y: number) { return this.road.has(WorldMutation.idx(x, y)); }

  private remember(i: number, x: number, y: number) { if (!this.base.has(i)) this.base.set(i, this.world.get(x, y)); }

  private apply(i: number) {
    const x = i % WORLD_W, y = Math.floor(i / WORLD_W);
    let t: number;
    const a = this.temp.get(i);
    if (a && a.length) {
      let best = a[0];
      for (const e of a) if (PRIO[e.layer] > PRIO[best.layer]) best = e;
      t = LAYER_TILE[best.layer];
    } else {
      const r = this.road.get(i);
      const p = this.perm.get(i);
      t = r ? r.tile : p !== undefined ? p : this.base.get(i) ?? this.world.get(x, y);
    }
    if (this.world.get(x, y) !== t) { this.world.set(x, y, t); this.changes++; }
  }

  /** 일시 레이어 올리기. 통행 불가 도로 손상 위·불 붙지 않는 곳(화재)은 거부. 침수는 같은 칸의 화재를 끈다 */
  placeTemp(x: number, y: number, src: number, layer: TempLayer): boolean {
    if (!this.inb(x, y)) return false;
    if (this.protect?.(x, y)) { this.protectedSkips++; return false; }
    const i = WorldMutation.idx(x, y);
    this.remember(i, x, y);
    const g = this.groundAt(x, y);
    if (this.road.has(i) && !TILES[g]?.walk) return false;
    let a = this.temp.get(i);
    if (layer === 'fire' && a?.some(e => e.layer === 'flood' || e.layer === 'shallow')) return false;
    if (!a) this.temp.set(i, (a = []));
    if (a.some(e => e.src === src && e.layer === layer)) return false;
    if (layer !== 'fire') { const n = a.length; for (let k = a.length - 1; k >= 0; k--) if (a[k].layer === 'fire') a.splice(k, 1); void n; }
    a.push({ src, layer });
    this.apply(i);
    return true;
  }

  /** 일시 레이어 떼기 (해당 출처·레이어만) */
  clearTemp(x: number, y: number, src: number, layer?: TempLayer) {
    const i = WorldMutation.idx(x, y);
    const a = this.temp.get(i);
    if (!a) return;
    const before = a.length;
    for (let k = a.length - 1; k >= 0; k--) if (a[k].src === src && (!layer || a[k].layer === layer)) a.splice(k, 1);
    if (!a.length) this.temp.delete(i);
    if (a.length !== before) this.apply(i);
  }

  /** 출처 하나의 일시 레이어 전부 제거 (재난 종료) — idxs 는 그 재난이 올린 칸 목록 */
  clearAllFrom(src: number, idxs: Iterable<number>) {
    for (const i of idxs) { const [x, y] = WorldMutation.xy(i); this.clearTemp(x, y, src); }
  }

  /** 영구 손상 (불탄 땅·붕괴 잔해) */
  setPerm(x: number, y: number, tile: number) {
    if (!this.inb(x, y)) return;
    if (this.protect?.(x, y)) { this.protectedSkips++; return; }
    const i = WorldMutation.idx(x, y);
    this.remember(i, x, y);
    this.perm.set(i, tile);
    this.apply(i);
  }

  /** 도로 손상 — repairAt(초) 이후 응급 복구 */
  setRoad(x: number, y: number, tile: number, src: number, repairAt: number): boolean {
    if (!this.inb(x, y)) return false;
    if (this.protect?.(x, y)) { this.protectedSkips++; return false; }
    const i = WorldMutation.idx(x, y);
    this.remember(i, x, y);
    const ex = this.road.get(i);
    if (ex) { ex.repairAt = Math.max(ex.repairAt, repairAt); return false; }
    this.road.set(i, { tile, src, repairAt });
    this.repairQueue.push({ idx: i, at: repairAt });
    this.apply(i);
    return true;
  }

  /** 복구 시각이 지난 도로 손상 정리. 반환: 복구된 칸 수 */
  tick(now: number): number {
    if (!this.repairQueue.length) return 0;
    let n = 0;
    const keep: { idx: number; at: number }[] = [];
    for (const q of this.repairQueue) {
      const r = this.road.get(q.idx);
      if (!r) continue;
      if (r.repairAt > now) { keep.push({ idx: q.idx, at: r.repairAt }); continue; }
      this.road.delete(q.idx);
      this.apply(q.idx);
      n++;
    }
    this.repairQueue = keep;
    return n;
  }

  counts() {
    let fire = 0, flood = 0, shallow = 0;
    for (const a of this.temp.values()) for (const e of a) { if (e.layer === 'fire') fire++; else if (e.layer === 'flood') flood++; else shallow++; }
    return { fire, flood, shallow, road: this.road.size, perm: this.perm.size };
  }
}
