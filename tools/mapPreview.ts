// 지도 미리보기 도구: node dist/tools/mapPreview.js [seed]
// var/preview/ 에 전체 지도와 Phase 1 필수 지역(서울·남양주·대전·부산) 확대 PNG를 저장한다.
// sharp 가 필요하다 (오프라인 환경에선 NODE_PATH=/opt/npm-tools/node_modules).
import fs from 'node:fs';
import path from 'node:path';
import { World } from '../server/world/World';
import { TILES } from '../shared/tiles';
import { WORLD_W as W, WORLD_H as H } from '../shared/constants';

async function main() {
  const seed = Number(process.argv[2] || 12345);
  const sharp = require('sharp');
  const t0 = Date.now();
  const w = await World.create(seed, m => process.stdout.write(`[${m}] `));
  console.log(`\n생성 ${Date.now() - t0}ms, 건물 ${w.gen.buildings.length}`);
  const out = path.resolve('var/preview');
  fs.mkdirSync(out, { recursive: true });
  const rgb = Buffer.alloc(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const c = TILES[w.tiles[i]].color;
    rgb[i * 3] = parseInt(c.slice(1, 3), 16); rgb[i * 3 + 1] = parseInt(c.slice(3, 5), 16); rgb[i * 3 + 2] = parseInt(c.slice(5, 7), 16);
  }
  const img = () => sharp(rgb, { raw: { width: W, height: H, channels: 3 } });
  await img().resize(W / 2, H / 2).modulate({ brightness: 2.2 }).png().toFile(path.join(out, `korea_${seed}.png`));
  for (const id of ['seoul', 'namyangju', 'daejeon', 'busan']) {
    const rg = w.gen.regions.find(r => r.def.id === id)!;
    const R = Math.round(rg.r * 1.3);
    const left = Math.max(0, rg.cx - R), top = Math.max(0, rg.cy - R);
    await img().extract({ left, top, width: Math.min(2 * R, W - left), height: Math.min(2 * R, H - top) }).resize(720, 720, { kernel: 'nearest' }).modulate({ brightness: 2.2 }).png().toFile(path.join(out, `${id}_${seed}.png`));
  }
  console.log('저장:', out);
}
main().catch(e => { console.error(e); process.exit(1); });
