// 지리 데이터 전처리 CLI
//   node dist/tools/pipeline.js                 data/raw → data/processed
//   node dist/tools/pipeline.js --fixtures DIR  합성 테스트 원본을 DIR 에 만들고 DIR/processed 로 처리
//   옵션: --raw DIR --out DIR --minor-roads --buildings=none|first|full --no-hash
import path from 'node:path';
import fs from 'node:fs';
import { runPipeline } from './pipeline/build';
import { makeFixtures } from './pipeline/fixtures';
import { ROOT_DIR } from '../server/data';

const args = process.argv.slice(2);
const val = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const root = ROOT_DIR;
(async () => {
  let raw = val('--raw') ? path.resolve(val('--raw')!) : path.join(root, 'data/raw');
  let out = val('--out') ? path.resolve(val('--out')!) : path.join(root, 'data/processed');
  const fx = val('--fixtures');
  if (fx) {
    raw = path.resolve(fx, 'raw'); out = path.resolve(fx, 'processed');
    fs.rmSync(path.resolve(fx), { recursive: true, force: true });
    console.log('합성 원본 생성:', makeFixtures(raw, path.join(root, 'data/geo.json')));
  }
  const b = args.find(a => a.startsWith('--buildings='))?.split('=')[1] as any;
  const r = await runPipeline({ root, rawDir: raw, outDir: out, minorRoads: args.includes('--minor-roads'), buildings: b, hash: !args.includes('--no-hash') });
  console.log(`출력: ${out}`);
  if (r.manifest.warnings.length) console.log('경고:\n  ' + r.manifest.warnings.join('\n  '));
})().catch(e => { console.error(e); process.exit(1); });
