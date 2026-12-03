// 서버 진입점: HTTP 정적 파일 + /data 화이트리스트 + /api/health + /ws WebSocket
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { ROOT_DIR, DATA_DIR, validateData } from './data';
import { MatchManager } from './match/MatchManager';
import { NetworkManager } from './net/NetworkManager';
import { PersistenceManager } from './persistence/PersistenceManager';
import { MAX_MSG_BYTES } from './net/validate';

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DB_FILE = process.env.DB_FILE || path.join(ROOT_DIR, 'var', 'survive.db');
const DATA_WHITELIST = new Set(['regions.json', 'geo.json', 'items.json', 'professions.json']); // balance.json 은 비공개
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8',
};

const dataErrors = validateData();
if (dataErrors.length) console.warn('[data] 설정 데이터 경고:', dataErrors);

const db = new PersistenceManager(DB_FILE);
const match = new MatchManager();
const net = new NetworkManager(match, db);
const startedAt = Date.now();

function sendFile(res: http.ServerResponse, file: string, cache: string) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); res.end('404 Not Found'); return; }
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': cache, 'x-content-type-options': 'nosniff' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  let url: URL;
  try { url = new URL(req.url || '/', 'http://localhost'); } catch { res.writeHead(400); res.end(); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let p: string;
  try { p = decodeURIComponent(url.pathname); } catch { res.writeHead(400); res.end(); return; }

  if (p === '/api/health') {
    const mem = process.memoryUsage();
    const body = JSON.stringify({ ok: true, uptimeSec: Math.round((Date.now() - startedAt) / 1000), ...match.stats(), connections: net.conns.size, rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576), profiles: db.profileCount() });
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(body);
    return;
  }
  if (p.startsWith('/data/')) {
    const name = p.slice('/data/'.length);
    if (!DATA_WHITELIST.has(name)) { res.writeHead(404); res.end(); return; }
    return sendFile(res, path.join(DATA_DIR, name), 'no-cache');
  }
  // 정적 파일 (경로 탐색 차단)
  if (p.includes('\0')) { res.writeHead(400); res.end(); return; }
  const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
  const file = path.resolve(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); res.end(); return; }
  sendFile(res, file, rel === 'index.html' ? 'no-cache' : 'no-cache');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MSG_BYTES });
server.on('upgrade', (req, socket, head) => {
  const pathname = (req.url || '').split('?')[0];
  if (pathname !== '/ws') { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws: import('ws').WebSocket) => net.accept(ws, req.socket.remoteAddress || '?'));
});

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : PORT;
  console.log(`[server] SURVIVE KOREA 서버 실행: http://localhost:${port}  (WS: /ws, 최소 시작 인원 ${process.env.MIN_PLAYERS || 2})`);
});

function shutdown() {
  console.log('[server] 종료 중...');
  net.shutdown(); match.shutdown(); db.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
