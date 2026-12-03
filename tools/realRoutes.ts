// 실제 기반 월드(data/processed/world/chunks.bin.gz)에서 주요 도시 간 도로 경로 측정
//   node dist/tools/realRoutes.js [--processed DIR]
// 도로 타일(고속도로·도로·교량·터널·골목·급경사)만 지나는 8방향 최단 경로(다익스트라).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { T, TILES } from '../shared/tiles';
import { WORLD_W as W, WORLD_H as H, CHUNK, CHUNKS_X, lonToX, latToY, KM_PER_TILE } from '../shared/constants';
import { ROOT_DIR, REGIONS } from '../server/data';

const args = process.argv.slice(2);
const pi = args.indexOf('--processed');
const dir = pi >= 0 ? path.resolve(args[pi + 1]) : path.join(ROOT_DIR, 'data/processed');
const buf = zlib.gunzipSync(fs.readFileSync(path.join(dir, 'world/chunks.bin.gz')));
if (buf.toString('latin1', 0, 4) !== 'SKWC') throw new Error('SKWC 형식 아님');
const PER = CHUNK * CHUNK, LAYERS = 5;
const tiles = new Uint8Array(W * H), prov = new Uint8Array(W * H);
const CY = H / CHUNK;
for (let cy = 0; cy < CY; cy++) for (let cx = 0; cx < CHUNKS_X; cx++) {
  const base = 16 + (cy * CHUNKS_X + cx) * PER * LAYERS;
  for (let y = 0; y < CHUNK; y++) {
    const row = (cy * CHUNK + y) * W + cx * CHUNK;
    tiles.set(buf.subarray(base + y * CHUNK, base + y * CHUNK + CHUNK), row);
    prov.set(buf.subarray(base + PER + y * CHUNK, base + PER + y * CHUNK + CHUNK), row);
  }
}
const ROADS = new Set<number>([T.HIGHWAY, T.ROAD, T.BRIDGE, T.TUNNEL, T.ALLEY, T.STEEP, T.LANE]);
const VEH = 7.5; // 타일/초 (고속도로 기준 차량 속도 가정)

function nearestRoad(x: number, y: number, R = 80): number {
  for (let r = 0; r <= R; r++) for (let yy = y - r; yy <= y + r; yy++) for (let xx = x - r; xx <= x + r; xx++) {
    if (Math.max(Math.abs(xx - x), Math.abs(yy - y)) !== r || xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
    if (ROADS.has(tiles[yy * W + xx])) return yy * W + xx;
  }
  return -1;
}

/** 다익스트라: 거리(타일)와 주행 시간(초, 타일별 driveMul 반영) 동시 계산 — 비용은 시간 */
function route(s: number, g: number) {
  const dist = new Float64Array(W * H).fill(Infinity), len = new Float64Array(W * H);
  const heap: number[] = [], hk: number[] = [];
  const push = (i: number, k: number) => { heap.push(i); hk.push(k); let c = heap.length - 1; while (c > 0) { const p = (c - 1) >> 1; if (hk[p] <= hk[c]) break; [heap[p], heap[c]] = [heap[c], heap[p]]; [hk[p], hk[c]] = [hk[c], hk[p]]; c = p; } };
  const pop = () => { const top = heap[0], tk = hk[0]; const li = heap.pop()!, lk = hk.pop()!; if (heap.length) { heap[0] = li; hk[0] = lk; let c = 0; for (;;) { const l = 2 * c + 1, r = l + 1; let m = c; if (l < heap.length && hk[l] < hk[m]) m = l; if (r < heap.length && hk[r] < hk[m]) m = r; if (m === c) break; [heap[m], heap[c]] = [heap[c], heap[m]]; [hk[m], hk[c]] = [hk[c], hk[m]]; c = m; } } return [top, tk]; };
  dist[s] = 0; push(s, 0);
  const D = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  let genTiles = 0;
  while (heap.length) {
    const [i, k] = pop();
    if (k > dist[i]) continue;
    if (i === g) break;
    const x = i % W, y = (i / W) | 0;
    for (const [dx, dy, c] of D) {
      const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const j = ny * W + nx; const t = tiles[j]; if (!ROADS.has(t)) continue;
      const nk = k + c / (VEH * TILES[t].driveMul);
      if (nk < dist[j]) { dist[j] = nk; len[j] = len[i] + c; push(j, nk); }
    }
  }
  if (process.env.DBG) { let n = 0; for (let q = 0; q < W * H; q++) if (Number.isFinite(dist[q])) n++; console.log('reached', n, 'start', s % W, (s / W) | 0, tiles[s], 'goal', g % W, (g / W) | 0, tiles[g]); }
  void genTiles;
  return { ok: Number.isFinite(dist[g]), sec: dist[g], tiles: len[g] };
}

const reg = (id: string) => REGIONS.find(r => r.id === id)!;
const pairs: [string, string, string][] = [
  ['namyangju', 'seoul', '1~2분'], ['daejeon', 'seoul', '2~3분'], ['daegu', 'seoul', '3~4분'], ['busan', 'seoul', '4~6분'],
  ['gwangju', 'seoul', '-'], ['gangneung', 'seoul', '-'], ['mokpo', 'seoul', '-'], ['jeju', 'seoul', '해상 이동 필요'],
];
const rows: any[] = [];
for (const [a, b, goal] of pairs) {
  const A = reg(a), B = reg(b);
  const sa = nearestRoad(Math.round(lonToX(A.lon)), Math.round(latToY(A.lat)));
  const sb = nearestRoad(Math.round(lonToX(B.lon)), Math.round(latToY(B.lat)));
  if (sa < 0 || sb < 0) { rows.push({ from: A.name, to: B.name, connected: false, note: '근처 도로 없음' }); continue; }
  const t0 = Date.now();
  const r = route(sa, sb);
  rows.push({
    from: A.name, to: B.name, connected: r.ok, pathTiles: r.ok ? Math.round(r.tiles) : null, pathKmGame: r.ok ? +(r.tiles * KM_PER_TILE).toFixed(0) : null,
    min_flat7_5: r.ok ? +(r.tiles / VEH / 60).toFixed(1) : null, min_byRoadType: r.ok ? +(r.sec / 60).toFixed(1) : null, goal, calcMs: Date.now() - t0,
  });
}
console.table(rows);
fs.mkdirSync(path.join(ROOT_DIR, 'var'), { recursive: true });
fs.writeFileSync(path.join(dir, 'world/routes.json'), JSON.stringify({ _note: '실제 OSM 도로 래스터 기반 경로(게임 도시 격자 적용 전). min_flat7_5 = 경로 길이/7.5타일/초, min_byRoadType = 도로 종류별 driveMul 반영', vehicleTilesPerSec: VEH, rows }, null, 1));
