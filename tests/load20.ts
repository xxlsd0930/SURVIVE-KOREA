// 20인 동시 접속 부하 테스트 — ※ 가상 클라이언트(Node 봇) 결과이며 실제 브라우저 20대 결과가 아니다.
// 실행: node build.mjs && node --no-warnings dist/tests/load20.js [이동초=70] [봇수=20]
// 서버를 임시 포트·임시 DB로 직접 띄우고, 측정 후 자기 서버 PID만 종료한다.
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { BotClient, summarize } from './bot';

const ROOT = path.resolve(__dirname, '..', '..');
const PORT = 19000 + Math.floor(Math.random() * 900);
const MOVE_SEC = Number(process.argv[2] || 70);
const N = Number(process.argv[3] || 20);
const CLUSTER = process.argv[4] === 'cluster'; // 전원 같은 지역(대전) 출생 → 스냅샷에 서로가 모두 포함되는 최악 조건
const REGIONS = ['seoul', 'namyangju', 'daejeon', 'busan', 'incheon', 'daegu', 'suwon', 'gwangju', 'jeju', 'gangneung'];
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function procCpuTicks(pid: number): number {
  try { const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return Number(f[11]) + Number(f[12]); } catch { return NaN; }
}

async function main() {
  const dbFile = path.join(os.tmpdir(), `sk-load-${PORT}.db`);
  const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'dist', 'server.js')], {
    cwd: ROOT, env: { ...process.env, PORT: String(PORT), DB_FILE: dbFile, MIN_PLAYERS: '2', COUNTDOWN_SEC: '2' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let srvErr = '';
  srv.stderr.on('data', d => { srvErr += d; });
  const base = `http://127.0.0.1:${PORT}`;
  const url = `ws://127.0.0.1:${PORT}/ws`;
  const bots: BotClient[] = [];
  const ackDelay: number[] = [];
  const disconnects: string[] = [];
  let exitCode = 0;
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* */ } await sleep(200); }

    // 접속·방 참가
    for (let i = 0; i < N; i++) {
      const b = new BotClient(url, `부하봇${i + 1}`);
      b.keepLog = false;
      await b.connect();
      await b.hello();
      const sent = new Map<number, number>();
      const orig = b.input.bind(b);
      b.input = (mx: number, my: number, run = false) => { orig(mx, my, run); sent.set(b.seq, Date.now()); if (sent.size > 400) sent.delete(sent.keys().next().value!); };
      b.ws.on('message', (d: Buffer) => {
        const s = d.toString();
        if (!s.startsWith('{"t":"snap"')) return;
        const m = JSON.parse(s);
        const t = sent.get(m.ack);
        if (t && b.stats.spawned) { ackDelay.push(Date.now() - t); sent.delete(m.ack); }
      });
      b.ws.on('close', () => disconnects.push(b.name));
      bots.push(b);
    }
    const host = bots[0];
    const l: any = await host.createRoom('부하 테스트 20인', 'friends', false);
    if (l.t !== 'lobby') throw new Error('방 생성 실패: ' + JSON.stringify(l));
    for (const b of bots.slice(1)) { const r: any = await b.joinRoom({ code: host.roomCode! }); if (r.t !== 'lobby') throw new Error(`${b.name} 참가 실패: ${r.msg}`); }
    const tGen = Date.now();
    await host.waitFor(m => m.t === 'lobby' && m.room.phase === 'lobby' && m.players.length === N, 90000, 'lobby full');
    console.log(`[load] ${N}명 참가, 지도 생성 대기 ${((Date.now() - tGen) / 1000).toFixed(1)}s`);
    for (const b of bots) b.setReady(true);
    await Promise.all(bots.map(b => b.waitGameStart(20000)));
    console.log('[load] gameStart 전원 수신');
    await Promise.all(bots.map((b, i) => b.spawn(CLUSTER ? 'daejeon' : REGIONS[i % REGIONS.length])));
    for (const b of bots) b.requestChunksAround(2);
    console.log('[load] 전원 출생, 이동 시작');

    // 측정 구간
    for (const b of bots) { b.stats.snapIntervals = []; b.stats.snaps = 0; b.startWander(Math.random() < 0.5); }
    const tick: number[] = [], rss: number[] = [], heap: number[] = [], cpuH: number[] = [];
    let lastH: any = null, net0: any = null;
    const cpu0 = procCpuTicks(srv.pid!), wall0 = Date.now();
    const clk = 100; // USER_HZ
    let healthFail = 0;
    let p3: any = null, maxNpc = 0, maxDis = 0;
    const end = Date.now() + MOVE_SEC * 1000;
    while (Date.now() < end) {
      try {
        const h: any = await (await fetch(`${base}/api/health`)).json();
        tick.push(h.maxTickMs); rss.push(h.rssMB); heap.push(h.heapMB);
        if (typeof h.cpuPct === 'number') cpuH.push(h.cpuPct); // Phase 3.5: process.cpuUsage 기반 (Windows 포함)
        if (!net0) net0 = { ...h.net, t: Date.now() };
        lastH = h;
        const r3 = h.tick?.[0]?.p3; if (r3) { p3 = r3; maxNpc = Math.max(maxNpc, r3.npcs ?? 0); maxDis = Math.max(maxDis, r3.disasters ?? 0); }
      } catch { healthFail++; }
      await sleep(500);
    }
    const cpu1 = procCpuTicks(srv.pid!), wall1 = Date.now();
    const cpuProc = ((cpu1 - cpu0) / clk) / ((wall1 - wall0) / 1000) * 100;
    const cpuPct = Number.isFinite(cpuProc) ? cpuProc : cpuH.slice(1).reduce((a, b) => a + b, 0) / Math.max(1, cpuH.length - 1);
    const room = lastH?.tick?.[0] ?? null; // 최근 60초 분포 (서버 TickStats)
    const netSec = lastH && net0 ? (Date.now() - net0.t) / 1000 : 0;
    for (const b of bots) b.stopWander();

    const intervals = bots.flatMap(b => b.stats.snapIntervals);
    const snapsPer = bots.map(b => b.stats.snaps);
    const expectedSnaps = MOVE_SEC * 10;
    const rtt = bots.flatMap(b => b.stats.rtt);
    const errors = bots.flatMap(b => b.stats.errors);
    const moved = bots.filter(b => b.stats.spawned).length;
    const res = {
      note: '가상 클라이언트(Node 봇) 결과', mode: CLUSTER ? '전원 대전 밀집' : '10개 지역 분산',
      bots: N, moveSec: MOVE_SEC,
      tickMs: summarize(tick), rssMB: summarize(rss), heapMB: summarize(heap), serverCpuPct: Math.round(cpuPct * 10) / 10,
      serverTick60s: room ? { workMs: room.tickMs, gapMs: room.tickGapMs, hz: room.hz, snapGapMs: room.snapGapMs } : null,
      netKBps: netSec ? { out: Math.round((lastH.net.out - net0.out) / 1024 / netSec * 10) / 10, in: Math.round((lastH.net.in - net0.in) / 1024 / netSec * 10) / 10 } : null,
      snapIntervalMs: summarize(intervals),
      snapsPerBot: { min: Math.min(...snapsPer), max: Math.max(...snapsPer), expected: expectedSnaps },
      ackDelayMs: summarize(ackDelay), wsPingRttMs: summarize(rtt),
      disconnects: disconnects.length, errors: errors.length, errorSamples: errors.slice(0, 5), healthFail, spawnedBots: moved, phase3: p3 ? { maxNpc, maxDisasters: maxDis, last: p3 } : null,
    };
    console.log(JSON.stringify(res, null, 2));
    fs.mkdirSync(path.join(ROOT, 'var'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'var', CLUSTER ? 'load20-cluster-result.json' : 'load20-result.json'), JSON.stringify(res, null, 2));
    const pass = disconnects.length === 0 && res.snapIntervalMs.avg < 130 && res.tickMs.p95 < 25 && Math.min(...snapsPer) > expectedSnaps * 0.9;
    console.log(pass ? 'PASS  20인 부하(가상 클라이언트)' : 'FAIL  20인 부하(가상 클라이언트)');
    exitCode = pass ? 0 : 1;
  } catch (e) {
    console.log('FAIL  부하 테스트 예외  ' + (e as Error).message);
    exitCode = 1;
  } finally {
    for (const b of bots) b.close();
    srv.kill('SIGTERM');
    await sleep(300);
    if (srvErr.trim()) console.log('[srv:err]', srvErr.slice(0, 800));
    try { fs.unlinkSync(dbFile); } catch { /* */ }
    process.exit(exitCode);
  }
}
main();
