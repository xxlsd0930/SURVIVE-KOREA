// 서버 진입점: HTTP 정적 파일 + /data 화이트리스트 + /api/health + /ws WebSocket
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { ROOT_DIR, DATA_DIR, validateData } from './data';
import { MatchManager } from './match/MatchManager';
import { NetworkManager } from './net/NetworkManager';
import { PersistenceManager } from './persistence/PersistenceManager';
import { p4Summary } from './social/config';
import { MAX_MSG_BYTES } from './net/validate';
import { netBytes } from './match/TickStats';
let lastCpu: { u: NodeJS.CpuUsage; t: number } | null = null;

const PORT = Number(process.env.PORT ?? 8080);
// 기본은 이 PC 에서만 접속(127.0.0.1). 같은 공유기(LAN) 친구와 하려면 HOST=0.0.0.0 으로 따로 실행한다(START_GAME_LAN.bat).
// 포트포워딩·방화벽 변경은 자동으로 하지 않는다.
const HOST = process.env.HOST || '127.0.0.1';
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DB_FILE = process.env.DB_FILE || path.join(ROOT_DIR, 'var', 'survive.db');
const DATA_WHITELIST = new Set(['regions.json', 'geo.json', 'items.json', 'professions.json', 'npcs.json', 'story.json']); // balance.json·phase5.json 은 비공개
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8',
};

const dataErrors = validateData();
if (dataErrors.length) console.warn('[data] 설정 데이터 경고:', dataErrors);

const db = new PersistenceManager(DB_FILE);
// Phase 4: 이전 실행의 방은 사라졌으므로 진행 중 수배·열린 계약을 닫는다 (영구 악명·범죄 기록·지급은 유지)
{ const st = db.closeStale('server_restart', Date.now()); console.log(`[db] ${DB_FILE.replace(/^.*[\\/]/, '')} 스키마 v${db.schemaVersion()}${db.applied.length ? ` (이번 실행 적용: ${db.applied.join(',')})` : ''}, 이전 수배 정리 ${st.wanted}건·계약 ${st.contracts}건`); }
console.log(`[phase4] ${p4Summary()}`);
const match = new MatchManager(db);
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
    // CPU: process.cpuUsage() 직전 요청 이후 증분 (Windows 포함 모든 OS 동작). 100% = 코어 1개
    const cpu = process.cpuUsage(), nowT = performance.now();
    const cpuPct = lastCpu ? Math.round(((cpu.user - lastCpu.u.user + cpu.system - lastCpu.u.system) / 1000) / Math.max(1, nowT - lastCpu.t) * 1000) / 10 : null;
    lastCpu = { u: cpu, t: nowT };
    const body = JSON.stringify({ ok: true, pid: process.pid, game: 'survive-korea', uptimeSec: Math.round((Date.now() - startedAt) / 1000), ...match.stats(), connections: net.conns.size, rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576), heapTotalMB: Math.round(mem.heapTotal / 1048576), cpuPct, cpuUserMs: Math.round(cpu.user / 1000), cpuSysMs: Math.round(cpu.system / 1000), net: netBytes, profiles: db.profileCount() });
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
  console.log(`[server] SURVIVE KOREA 서버 실행: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${port}  (WS: /ws, 최소 시작 인원 ${process.env.MIN_PLAYERS || 2})`);
  if (HOST === '0.0.0.0') console.log('[server] LAN 모드: 같은 공유기의 다른 PC 에서 이 PC 의 내부 IP 로 접속할 수 있습니다. (포트포워딩·방화벽은 자동으로 바꾸지 않습니다)');
  // START_GAME.bat 가 지정한 PID 파일 — STOP_GAME.bat 가 이 게임 서버만 골라 종료하는 데 쓴다
  if (PID_FILE) { try { fs.mkdirSync(path.dirname(PID_FILE), { recursive: true }); fs.writeFileSync(PID_FILE, String(process.pid)); } catch (e) { console.warn('[server] PID 파일 기록 실패', e); } }
});
const PID_FILE = process.env.SK_PID_FILE || '';
process.on('exit', () => { if (PID_FILE) try { if (fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(PID_FILE); } catch { /* 이미 없음 */ } });

function shutdown() {
  console.log('[server] 종료 중...');
  net.shutdown(); match.shutdown(); db.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
