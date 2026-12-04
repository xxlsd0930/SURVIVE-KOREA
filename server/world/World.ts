// WorldManager / ChunkManager / RegionManager (Phase 1)
// 지도는 방 생성 시 worker_threads 에서 시드 기반으로 생성한다 (메인 루프를 막지 않음).
import path from 'node:path';
import fs from 'node:fs';
import { Worker } from 'node:worker_threads';
import { T } from '../../shared/tiles';
import { WORLD_W as W, WORLD_H as H, CHUNK, CHUNKS_X, CHUNKS_Y, OVERVIEW_SCALE, MAP_SCALE } from '../../shared/constants';
import { generateMap, MapGen } from './gen';

const BUILDING_TYPES = ['house', 'apartment', 'convenience', 'mart', 'market', 'hospital', 'police', 'gas', 'factory', 'warehouse', 'farmhouse', 'school', 'lab', 'military', 'terminal', 'port_wh', 'control'];

export class World {
  readonly seed: number;
  readonly tiles: Uint8Array;
  readonly gen: MapGen;
  private versions = new Uint32Array(CHUNKS_X * CHUNKS_Y);
  private dirty = new Set<number>();
  private overviewCache: { w: number; h: number; data: string } | null = null;

  private constructor(gen: MapGen) {
    this.gen = gen;
    this.seed = gen.seed;
    this.tiles = gen.tiles;
  }

  /** 워커 스레드에서 지도 생성. tsx 등으로 .ts 를 직접 실행 중이면 동기 생성으로 폴백. */
  static create(seed: number, onProgress?: (msg: string) => void): Promise<World> {
    // dist/worker.js 를 실행 파일 위치에서 위로 올라가며 찾는다 (dist/tests, dist/tools 번들 대응)
    let workerPath = path.join(__dirname, 'worker.js');
    for (let d = __dirname, i = 0; i < 3 && !fs.existsSync(workerPath); i++) { d = path.dirname(d); workerPath = path.join(d, 'worker.js'); }
    const canWorker = !__filename.endsWith('.ts') && fs.existsSync(workerPath);
    if (!canWorker) {
      return new Promise((resolve, reject) => {
        setImmediate(() => {
          try { resolve(new World(generateMap(seed, onProgress))); } catch (e) { reject(e); }
        });
      });
    }
    return new Promise((resolve, reject) => {
      const w = new Worker(workerPath, { workerData: { seed } });
      let done = false;
      w.on('message', (m: any) => {
        if (m.type === 'progress') onProgress?.(m.msg);
        else if (m.type === 'done') {
          done = true;
          const gen = m.gen as MapGen;
          gen.tiles = new Uint8Array(m.tiles);
          gen.coastDist = new Uint8Array(m.coast);
          if (m.elev) gen.elev = new Uint8Array(m.elev);
          resolve(new World(gen));
          w.terminate();
        } else if (m.type === 'error') { done = true; reject(new Error(m.msg)); w.terminate(); }
      });
      w.on('error', e => { if (!done) { done = true; reject(e); } });
      w.on('exit', code => { if (!done) reject(new Error(`map worker exited ${code}`)); });
    });
  }

  get(x: number, y: number): number {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return T.DEEP;
    return this.tiles[y * W + x];
  }

  set(x: number, y: number, t: number): void {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = y * W + x;
    if (this.tiles[i] === t) return;
    this.tiles[i] = t;
    const key = Math.floor(x / CHUNK) + Math.floor(y / CHUNK) * CHUNKS_X;
    this.versions[key]++;
    this.dirty.add(key);
    this.overviewCache = null;
  }

  chunkVersion(key: number): number { return this.versions[key] ?? 0; }

  /** 청크 32x32 바이트(행 우선) → base64 */
  encodeChunk(key: number): string {
    if (!(key >= 0 && key < CHUNKS_X * CHUNKS_Y)) return '';
    const cx = key % CHUNKS_X, cy = Math.floor(key / CHUNKS_X);
    const buf = Buffer.allocUnsafe(CHUNK * CHUNK);
    for (let y = 0; y < CHUNK; y++) {
      const row = (cy * CHUNK + y) * W + cx * CHUNK;
      buf.set(this.tiles.subarray(row, row + CHUNK), y * CHUNK);
    }
    return buf.toString('base64');
  }

  takeDirtyChunks(): number[] {
    const out = [...this.dirty];
    this.dirty.clear();
    return out;
  }

  /**
   * 개요 지도 (OVERVIEW_SCALE x OVERVIEW_SCALE 블록 → 타일 ID 1개).
   * 대표 타일 선택 규칙 (위에서부터 우선):
   *  1) 고속도로·교량·터널이 1칸이라도 있으면 그 타일 (얇은 선형 시설이 사라지지 않게)
   *  2) 강/얕은 물이 블록의 1/8 이상이면 WATER (하천 표시)
   *  3) 건물(벽·바닥·문·통제시설·가구)이 1/4 이상이면 WALL
   *  4) 일반 도로·골목·급경사로·버려진 차량이 1/8 이상이면 ROAD
   *  5) 콘크리트(시가지 바닥)는 블록의 1/2 이상일 때만 대표가 된다 — 실제 지도의 흩어진 도시 토지이용이
   *     점묘처럼 보이던 문제 완화 (Phase 2)
   *  6) 그 외에는 최다 빈도 자연 타일
   * 마지막으로 자연·토지이용 블록(1~6 중 5·6번으로 정해진 것)에 3x3 다수결 필터를 한 번 적용해 소금·후추 잡음을 줄인다.
   */
  overview(): { w: number; h: number; data: string } {
    if (this.overviewCache) return this.overviewCache;
    const S = OVERVIEW_SCALE, ow = Math.floor(W / S), oh = Math.floor(H / S);
    const out = Buffer.alloc(ow * oh);
    const natural = new Uint8Array(ow * oh); // 5·6번 규칙으로 정해진 블록
    const counts = new Uint16Array(64);
    const N = S * S;
    for (let oy = 0; oy < oh; oy++) for (let ox = 0; ox < ow; ox++) {
      counts.fill(0);
      let hw = -1;
      for (let y = 0; y < S; y++) {
        const row = (oy * S + y) * W + ox * S;
        for (let x = 0; x < S; x++) {
          const t = this.tiles[row + x];
          counts[t]++;
          if (t === T.HIGHWAY || t === T.BRIDGE || t === T.TUNNEL) hw = t;
        }
      }
      let furn = 0;
      for (let t = T.F_SHELF; t <= T.F_DESK; t++) furn += counts[t];
      let pick: number;
      if (hw >= 0) pick = counts[T.BRIDGE] ? T.BRIDGE : counts[T.TUNNEL] && !counts[T.HIGHWAY] ? T.TUNNEL : T.HIGHWAY;
      else if (counts[T.WATER] >= N / 8) pick = T.WATER;
      else if (counts[T.WALL] + counts[T.FLOOR] + counts[T.DOOR] + counts[T.CONTROL] + furn >= N / 4) pick = T.WALL;
      else if (counts[T.ROAD] + counts[T.ALLEY] + counts[T.STEEP] + counts[T.WRECK] >= N / 8) pick = T.ROAD;
      else if (counts[T.CONCRETE] >= N / 2) { pick = T.CONCRETE; natural[oy * ow + ox] = 1; }
      else {
        pick = 0; let best = -1;
        for (let t = 0; t < 64; t++) { if (t === T.CONCRETE) continue; if (counts[t] > best) { best = counts[t]; pick = t; } }
        natural[oy * ow + ox] = 1;
      }
      out[oy * ow + ox] = pick;
    }
    // 3x3 다수결 필터 (자연·토지이용 블록만, 원본 out 기준으로 한 번)
    const src = Buffer.from(out);
    const c9 = new Uint16Array(64);
    for (let oy = 1; oy < oh - 1; oy++) for (let ox = 1; ox < ow - 1; ox++) {
      const i = oy * ow + ox;
      if (!natural[i]) continue;
      c9.fill(0);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const j = i + dy * ow + dx; if (natural[j]) c9[src[j]]++; }
      let best = c9[src[i]], pick = src[i];
      for (let t = 0; t < 64; t++) if (c9[t] > best + 1) { best = c9[t]; pick = t; } // 확실한 다수일 때만 교체
      out[i] = pick;
    }
    this.overviewCache = { w: ow, h: oh, data: out.toString('base64') };
    return this.overviewCache;
  }

  /** protocol gameStart 형식: [x, y, w, h, typeIndex, doorX, doorY] 평탄화 */
  buildingsPacked(): { buildings: number[]; types: string[] } {
    const types = [...BUILDING_TYPES];
    const arr: number[] = [];
    for (const b of this.gen.buildings) {
      let ti = types.indexOf(b.type);
      if (ti < 0) { types.push(b.type); ti = types.length - 1; }
      arr.push(b.x, b.y, b.w, b.h, ti, b.door[0], b.door[1]);
    }
    return { buildings: arr, types };
  }

  /** 건물별 소속 지역 (buildingsPacked 와 같은 순서) */
  buildingRegionsPacked(): { regions: number[]; ids: string[] } {
    const ids: string[] = [];
    const regions = this.gen.buildings.map(b => {
      if (!b.region) return -1;
      let i = ids.indexOf(b.region);
      if (i < 0) { ids.push(b.region); i = ids.length - 1; }
      return i;
    });
    return { regions, ids };
  }

  /** 잔해 오브젝트 [x, y, w, h, dir] 평탄화 */
  wrecksPacked(): number[] {
    const out: number[] = [];
    for (const w of this.gen.wrecks ?? []) out.push(w.x, w.y, w.w, w.h, w.dir);
    return out;
  }

  regionIdAt(x: number, y: number): string | null {
    let best: string | null = null, bd = 1e9;
    for (const r of this.gen.regions) {
      const d = Math.hypot(x - r.cx, y - r.cy) / r.r;
      if (d < 1.15 && d < bd) { bd = d; best = r.def.id; }
    }
    return best;
  }

  /** "서울", "원주", "서울 외곽", "교외" 등 */
  placeName(x: number, y: number): string {
    const rid = this.regionIdAt(x, y);
    if (rid) return this.gen.regions.find(r => r.def.id === rid)!.def.name;
    let town: string | null = null, td = 12 * MAP_SCALE;
    for (const t of this.gen.towns) { const d = Math.hypot(x - t.x, y - t.y); if (d < td) { td = d; town = t.name; } }
    if (town) return town;
    let near: string | null = null, nd = 1e9;
    for (const r of this.gen.regions) {
      const d = Math.hypot(x - r.cx, y - r.cy) / r.r;
      if (d < 1.8 && d < nd) { nd = d; near = r.def.name; }
    }
    if (near) return `${near} 외곽`;
    const t = this.get(x, y);
    if (t === T.DEEP || t === T.WATER) return '해상';
    return '교외';
  }

  spawnPoint(regionId: string, avoid: { x: number; y: number }[], rng: () => number = Math.random, blocked?: (x: number, y: number) => boolean): { x: number; y: number } | null {
    const rg = this.gen.regions.find(r => r.def.id === regionId);
    if (!rg || !rg.spawnPts.length) return null;
    // 주차 차량 위 출생 방지: 차체와 겹치는 출생점은 뺀다 (모두 겹치면 원래 목록 사용)
    const free = blocked ? rg.spawnPts.filter(([x, y]) => !blocked(x, y)) : rg.spawnPts;
    const base = free.length ? free : rg.spawnPts;
    const ok = base.filter(([x, y]) => avoid.every(a => Math.hypot(a.x - x, a.y - y) >= 25));
    const pool = ok.length ? ok : base;
    const [x, y] = pool[Math.floor(rng() * pool.length)];
    return { x, y };
  }
}
