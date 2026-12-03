// 지도 생성 워커 진입점 (dist/worker.js 로 빌드됨)
import { parentPort, workerData } from 'node:worker_threads';
import { generateMap } from './gen';

try {
  const gen = generateMap(workerData.seed, msg => parentPort!.postMessage({ type: 'progress', msg }));
  const tiles = gen.tiles, coast = gen.coastDist, elev = gen.elev!;
  const meta = { ...gen, tiles: null, coastDist: null, elev: null };
  parentPort!.postMessage({ type: 'done', gen: meta, tiles: tiles.buffer, coast: coast.buffer, elev: elev.buffer }, [tiles.buffer as ArrayBuffer, coast.buffer as ArrayBuffer, elev.buffer as ArrayBuffer]);
} catch (e: any) {
  parentPort!.postMessage({ type: 'error', msg: String(e?.stack || e) });
}
