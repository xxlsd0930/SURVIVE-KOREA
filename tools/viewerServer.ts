// 개발자용 Map Viewer 미니 서버 (게임 서버와 독립)
//   node dist/tools/viewerServer.js [--port 8090] [--processed DIR]
// 브라우저는 data/processed 의 전처리 결과만 읽는다 (원본 data/raw 는 제공하지 않음).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT_DIR } from '../server/data';

const args = process.argv.slice(2);
const val = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const port = Number(val('--port') || 8090);
const processed = path.resolve(val('--processed') || path.join(ROOT_DIR, 'data/processed'));
const viewerDir = path.join(ROOT_DIR, 'tools/viewer');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.json': 'application/json; charset=utf-8', '.gz': 'application/octet-stream', '.js': 'text/javascript' };

http.createServer((req, res) => {
  const url = decodeURIComponent((req.url || '/').split('?')[0]);
  let file: string | null = null;
  if (url === '/' || url === '/index.html') file = path.join(viewerDir, 'index.html');
  else if (url.startsWith('/processed/')) {
    const p = path.resolve(processed, '.' + url.slice('/processed'.length));
    if (p.startsWith(processed + path.sep)) file = p; // 경로 탈출 방지
  } else if (url === '/data/regions.json') file = path.join(ROOT_DIR, 'data/regions.json');
  if (!file || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  fs.createReadStream(file).pipe(res);
}).listen(port, () => console.log(`Map Viewer: http://localhost:${port}/  (processed: ${processed})`));
