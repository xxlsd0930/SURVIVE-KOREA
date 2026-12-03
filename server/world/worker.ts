// 지도 생성 워커 진입점 (dist/worker.js 로 빌드됨)
import { parentPort, workerData } from 'node:worker_threads';
import { generateMap } from './gen';

try {
  const gen = generateMap(workerData.seed, msg => parentPort!.postMessage({ type: 'progress', msg }));
  const tiles = gen.tiles, coast = gen.coastDist;
  const meta = { ...gen, tiles: null, coastDist: null };
  parentPort!.postMessage({ type: 'done', gen: meta, tiles: tiles.buffer, coast: coast.buffer }, [tiles.buffer as ArrayBuffer, coast.buffer as ArrayBuffer]);
} catch (e: any) {
  parentPort!.postMessage({ type: 'error', msg: String(e?.stack || e) });
}
