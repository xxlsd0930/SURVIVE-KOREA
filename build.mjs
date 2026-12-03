// 빌드 스크립트 (Vite 대신 esbuild — 오프라인 환경 제약, docs/ARCHITECTURE.md 참고)
import { build } from 'esbuild';
import fs from 'node:fs';

const watch = process.argv.includes('--watch');
const common = { bundle: true, sourcemap: true, logLevel: 'info' };
const jobs = [];

// 서버 + 지도 생성 워커
const serverEntries = { server: 'server/index.ts' };
if (fs.existsSync('server/world/worker.ts')) serverEntries.worker = 'server/world/worker.ts';
jobs.push(build({ ...common, entryPoints: serverEntries, outdir: 'dist', platform: 'node', target: 'node22', format: 'cjs', external: ['node:sqlite'] }));

// 클라이언트
if (fs.existsSync('client/src/main.tsx')) {
  jobs.push(build({ ...common, entryPoints: ['client/src/main.tsx'], outfile: 'public/dist/app.js', platform: 'browser', target: 'es2022', format: 'esm', minify: !watch, define: { 'process.env.NODE_ENV': watch ? '"development"' : '"production"' } }));
}

// 테스트/도구 (Node에서 실행)
const testEntries = {};
for (const dir of ['tests', 'tools']) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.ts')) testEntries[`${dir}/${f.replace(/\.ts$/, '')}`] = `${dir}/${f}`;
}
if (Object.keys(testEntries).length) jobs.push(build({ ...common, entryPoints: testEntries, outdir: 'dist', platform: 'node', target: 'node22', format: 'cjs', external: ['node:sqlite', 'playwright', 'sharp'] }));

await Promise.all(jobs);
