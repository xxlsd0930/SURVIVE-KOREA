// 20인 동시 접속 부하 테스트 — ※ 가상 클라이언트(Node 봇) 결과이며 실제 브라우저 20대 결과가 아니다.
// 실행: node build.mjs && node --no-warnings dist/tests/load20.js [이동초=70] [봇수=20] [cluster]
// Phase 4: LOAD_MIX=1 이면 이동과 함께 파티(4인 묶음)·도보 PvP 공격·거래 요청/수락/취소·C 화면 조회·사망 후 재출생을 섞는다(QA 훅 없음).
//          1분마다 서버 틱 분포(최근 60초 p95/p99/max)를 기록해 장시간 실행의 최악 구간을 남긴다.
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
const MIX = process.env.LOAD_MIX === '1';
// Phase 5: LOAD_P5=1 이면 전원 서울 출생 → 보스 등장(SK_BOSS_AT=LOAD_P5_AT, 기본 60초) 후 전원 통제센터 집결[hook p5Tp]·보스 공격·
//          장치 동시 요청(4명이 2개 장치 경쟁)·끝나기 30초 전 처치[hook p5Kill]·전원 동시 버튼 요청 → 승패 1회 확정·결과 저장 시간 기록.
//          훅을 쓰므로 SK_TEST_HOOKS=1 이며, 이 세션 결과는 서버가 "개발 테스트"로 저장한다(전적·업적 미반영).
const P5 = process.env.LOAD_P5 === '1';
const P5_AT = Number(process.env.LOAD_P5_AT || 60);

function procCpuTicks(pid: number): number {
  try { const f = fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' '); return Number(f[11]) + Number(f[12]); } catch { return NaN; }
}

async function main() {
  const dbFile = path.join(os.tmpdir(), `sk-load-${PORT}.db`);
  const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'dist', 'server.js')], {
    cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', DB_FILE: dbFile, MIN_PLAYERS: String(Math.min(2, N)), COUNTDOWN_SEC: '2', SK_TEST_HOOKS: P5 ? '1' : '', ...(P5 ? { SK_BOSS_AT: String(P5_AT) } : {}) }, stdio: ['ignore', 'pipe', 'pipe'],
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
    await Promise.all(bots.map((b, i) => b.spawn(P5 ? 'seoul' : CLUSTER ? 'daejeon' : REGIONS[i % REGIONS.length])));
    for (const b of bots) b.requestChunksAround(2);
    console.log('[load] 전원 출생, 이동 시작');

    // ---- Phase 4 혼합 부하 ----
    const mix = { parties: 0, attacks: 0, tradeReq: 0, tradeOk: 0, tradeCancel: 0, justiceViews: 0, deaths: 0, respawns: 0, socialFail: 0 };
    const mixTimers: NodeJS.Timeout[] = [];
    if (MIX) {
      const byId = new Map(bots.map(b => [b.playerId, b] as const));
      // 파티: 20명이면 앞 12명이 4인 파티 3개, 2~4명이면 앞 2명이 2인 파티 (나머지는 혼자 → PvP 상대)
      const gs = N >= 8 ? 4 : 2, upto = N >= 8 ? Math.min(12, N) : Math.min(2, N);
      for (let g = 0; g + gs - 1 < upto; g += gs) {
        const lead = bots[g];
        let ok = true;
        for (let k = 1; k < gs; k++) {
          const m = bots[g + k];
          const r1 = await lead.party('invite', m.playerId).catch(() => ({ ok: false }));
          const r2 = await m.party('accept', lead.playerId).catch(() => ({ ok: false }));
          ok = ok && r1.ok && r2.ok;
        }
        if (ok) mix.parties++;
      }
      for (const [i, b] of bots.entries()) {
        let lastDeaths = 0;
        b.ws.on('message', (d: Buffer) => {
          const s = d.toString();
          if (s.startsWith('{"t":"social"')) {
            const m = JSON.parse(s);
            for (const r of m.s.tradeReqs ?? []) { b.send({ t: 'trade', op: 'accept', id: r.from }); mix.tradeOk++; }
          }
        });
        const t = setInterval(() => {
          if (b.ws.readyState !== 1) return;
          if (b.deaths.length > lastDeaths) {
            lastDeaths = b.deaths.length; mix.deaths++;
            setTimeout(() => { b.spawn(CLUSTER ? 'daejeon' : REGIONS[i % REGIONS.length]).then(() => { mix.respawns++; b.requestChunksAround(2); }, () => { /* */ }); }, 21000);
            return;
          }
          const me = b.ents.find(e => e.k === 'p' && e.i === b.playerId) ?? (b.stats.spawned ? { x: b.stats.x, y: b.stats.y } : null);
          const others = b.ents.filter(e => e.k === 'p' && e.i !== b.playerId && me);
          const near = others.filter(e => Math.hypot(e.x - me!.x, e.y - me!.y) < 3);
          // 짝수 봇은 보이는 가장 가까운 생존자에게 다가간다 (PvP·거래가 실제로 일어나게) — 걷기 입력 방향만 바꾼다
          if (i % 2 === 0 && others.length && me) {
            const t = others.reduce((a, e) => (Math.hypot(e.x - me.x, e.y - me.y) < Math.hypot(a.x - me.x, a.y - me.y) ? e : a));
            if (Math.hypot(t.x - me.x, t.y - me.y) > 1.2) (b as any).dir = Math.atan2(t.y - me.y, t.x - me.x);
          }
          const r = Math.random();
          if (r < 0.35) {
            const tgt = near[0];
            const aim = tgt && me ? Math.atan2(tgt.y - me.y, tgt.x - me.x) : Math.random() * Math.PI * 2;
            b.send({ t: 'act', rid: 900000 + Math.floor(Math.random() * 1e6), a: { k: 'attack', aim } }); mix.attacks++;
          } else if (r < 0.45 && near.length && !b.social?.trade) {
            b.send({ t: 'trade', op: 'request', id: near[0].i }); mix.tradeReq++;
            setTimeout(() => { if (b.social?.trade) { b.send({ t: 'trade', op: 'cancel' }); mix.tradeCancel++; } }, 1500);
          } else if (r < 0.55) {
            b.send({ t: 'justice', op: 'view' }); mix.justiceViews++;
          }
          void byId;
        }, 1200 + Math.floor(Math.random() * 600));
        mixTimers.push(t);
      }
      console.log(`[load] Phase 4 혼합 시작: 파티 ${mix.parties}개`);
    }

    // ---- Phase 5 최종 전투 부하 ----
    const p5 = { activatedAtSec: null as number | null, devReq: 0, devOk: 0, atkSent: 0, atkOk: 0, btnReq: 0, btnOk: 0, killAtSec: null as number | null, decidedAtSec: null as number | null, outcome: null as string | null, outcomesPerBot: [] as number[], sameSession: false, saved: null as string | null, saveMs: null as number | null, maxBossMs: 0, maxHazards: 0, maxSummons: 0, maxInZone: 0, maxPhase: 0, bossAttacks: 0, deaths: 0, rejoin: 0, aliveAtKill: 0, reason: null as string | null, err: null as string | null };
    const t0Measure = Date.now();
    let decidedAt = 0;
    const p5Task = !P5 ? Promise.resolve() : (async () => {
      const okRid = new Set<number>();
      for (const b of bots) b.ws.on('message', (d: Buffer) => { const s = d.toString(); if (!s.startsWith('{"t":"actResult"')) return; const m = JSON.parse(s); if (m.ok && okRid.has(m.rid)) { okRid.delete(m.rid); const k = Math.floor(m.rid / 1e7); if (k === 1) p5.devOk++; else if (k === 2) p5.atkOk++; else if (k === 3) p5.btnOk++; } });
      let rc = 0; const act = (b: BotClient, kind: number, a: any) => { const rid = kind * 1e7 + (++rc); okRid.add(rid); b.send({ t: 'act', rid, a } as any); };
      const host = bots[0];
      const tEnd = t0Measure + MOVE_SEC * 1000;
      while (host.final?.stage !== 'FINAL_ACTIVE' && Date.now() < tEnd) await sleep(250);
      if (host.final?.stage !== 'FINAL_ACTIVE') { p5.err = '보스가 측정 시간 안에 나타나지 않음'; return; }
      p5.activatedAtSec = Math.round((Date.now() - t0Measure) / 100) / 10;
      for (const [i, b] of bots.entries()) {
        b.stopWander();
        const at = i < 4 ? (i % 2 ? 'B' : 'A') : 'boss';
        await b.debug('p5Tp', at === 'boss' ? { at, off: 4 + (i % 3) * 1.5, ang: (i / N) * Math.PI * 2 } : { at, off: 1.1 + Math.floor(i / 2) * 0.5, ang: Math.PI / 2 }).catch(() => null);
      }
      await sleep(600);
      // 장치 4명 동시 요청 (같은 장치에 2명씩 경쟁 → 한 장치 한 명만 성공해야 함)
      for (const [i, b] of bots.slice(0, Math.min(4, N)).entries()) { act(b, 1, { k: 'device', id: i % 2 ? 'B' : 'A' }); p5.devReq++; }
      // 보스전 중 사망한 봇은 20초 뒤 서울에서 재출생해 다시 합류 (보스 처치 전까지만 가능 — 서버 규칙). 혼합 모드는 자체 재출생 처리
      const seenDeaths = new Map<BotClient, number>(), respawning = new Set<BotClient>();
      for (const b of bots) seenDeaths.set(b, b.deaths.length);
      const atk = setInterval(() => {
        if (!MIX) for (const b of bots) {
          if (b.deaths.length > seenDeaths.get(b)! && !respawning.has(b)) {
            seenDeaths.set(b, b.deaths.length); respawning.add(b); p5.deaths++;
            setTimeout(() => { b.spawn('seoul').then(() => b.debug('p5Tp', { at: 'boss', off: 5, ang: Math.random() * 6.28 })).then(() => { p5.rejoin++; }, () => { /* */ }).finally(() => respawning.delete(b)); }, 21000);
          }
        }
        for (const b of bots.slice(Math.min(4, N))) {
          if (b.ws.readyState !== 1) continue;
          const z = b.nearest('n', e => e.s === 'zero');
          const me = b.stats.spawned ? { x: b.stats.x, y: b.stats.y } : null; // 자기 자신은 ents 에 없다 (me 스냅샷)
          if (!z || !me) continue;
          act(b, 2, { k: 'attack', aim: Math.atan2(z.y - me.y, z.x - me.x) }); p5.atkSent++;
        }
      }, 700);
      const killAt = Math.max(Date.now() + 5000, tEnd - 30000);
      // 장치 재조작(15초마다 4명 동시 요청) + 전투 구간 1/3·2/3 지점에서 2·3단계로 [hook p5BossHp] → 소환·감염·화염 지대 부하까지 포함
      const devT = setInterval(() => { for (const [i, b] of bots.slice(0, Math.min(4, N)).entries()) { act(b, 1, { k: 'device', id: i % 2 ? 'B' : 'A' }); p5.devReq++; } }, 15000);
      const span = killAt - Date.now(), t2 = Date.now() + span / 3, t3 = Date.now() + span * 2 / 3;
      let ph = 1;
      while (Date.now() < killAt) {
        if (ph === 1 && Date.now() >= t2) { ph = 2; await host.debug('p5BossHp', { pct: 0.6 }).catch(() => null); }
        if (ph === 2 && Date.now() >= t3) { ph = 3; await host.debug('p5BossHp', { pct: 0.25 }).catch(() => null); }
        await sleep(250);
      }
      clearInterval(atk); clearInterval(devT);
      p5.aliveAtKill = bots.filter(b => b.self?.alive && b.stats.spawned).length;
      await host.debug('p5Kill').catch(() => null);
      p5.killAtSec = Math.round((Date.now() - t0Measure) / 100) / 10;
      for (let k = 0; k < 40 && (host.final?.stage as string) !== 'NORMALIZATION_READY'; k++) await sleep(250);
      await Promise.all(bots.map((b, i) => b.debug('p5Tp', { at: 'button', off: 1.0 + (i % 4) * 0.3, ang: (i / N) * Math.PI * 2 }).catch(() => null)));
      await sleep(400);
      for (const b of bots) { act(b, 3, { k: 'button' }); p5.btnReq++; } // 전원 동시 요청 → 여럿이 함께 유지해도 승패는 1회만 확정
      for (let k = 0; k < 60 && !host.outcome; k++) await sleep(250);
      decidedAt = Date.now();
      p5.decidedAtSec = Math.round((decidedAt - t0Measure) / 100) / 10;
      await sleep(2500); // 저장 결과 갱신 대기
      p5.outcome = host.outcome?.outcome ?? null; p5.reason = host.outcome?.reason ?? null;
      p5.outcomesPerBot = bots.map(b => new Set(b.outcomes.map(o => `${o.sessionId}:${o.outcome}:${o.reason}:${o.durationSec}`)).size);
      p5.sameSession = bots.every(b => b.outcome?.sessionId === host.outcome?.sessionId);
      const last = host.outcomes[host.outcomes.length - 1];
      p5.saved = last?.saved ?? null; p5.saveMs = last?.saveMs ?? null;
    })().catch(e => { p5.err = String(e?.message ?? e); });

    // 측정 구간
    for (const b of bots) { b.stats.snapIntervals = []; b.stats.snaps = 0; b.startWander(Math.random() < 0.5); }
    const tick: number[] = [], rss: number[] = [], heap: number[] = [], cpuH: number[] = [];
    let lastH: any = null, net0: any = null;
    const cpu0 = procCpuTicks(srv.pid!), wall0 = Date.now();
    const clk = 100; // USER_HZ
    let healthFail = 0;
    let p3: any = null, maxNpc = 0, maxDis = 0;
    const perMin: any[] = [];
    let nextMin = Date.now() + 60000;
    const end = Date.now() + MOVE_SEC * 1000;
    while (Date.now() < end) {
      if (decidedAt && Date.now() > decidedAt + 1000) break; // Phase 5: 승패 확정 → 월드 정지·방 종료 (그 전까지만 측정)
      try {
        const h: any = await (await fetch(`${base}/api/health`)).json();
        tick.push(h.maxTickMs); rss.push(h.rssMB); heap.push(h.heapMB);
        if (typeof h.cpuPct === 'number') cpuH.push(h.cpuPct); // Phase 3.5: process.cpuUsage 기반 (Windows 포함)
        if (!net0) net0 = { ...h.net, t: Date.now() };
        lastH = h;
        if (Date.now() >= nextMin && h.tick?.[0]) {
          nextMin += 60000;
          const t0 = h.tick[0];
          perMin.push({ min: perMin.length + 1, p95: t0.tickMs.p95, p99: t0.tickMs.p99, max: t0.tickMs.max, hz: t0.hz, snapGapP95: t0.snapGapMs.p95, rssMB: h.rssMB, cpuPct: h.cpuPct, players: t0.players });
          if (MOVE_SEC >= 300) console.log(`[load] ${perMin.length}분 p95 ${t0.tickMs.p95}ms p99 ${t0.tickMs.p99}ms max ${t0.tickMs.max}ms ${t0.hz}Hz rss ${h.rssMB}MB`);
        }
        const r3 = h.tick?.[0]?.p3; if (r3?.p5BossMs != null) { p5.maxBossMs = Math.max(p5.maxBossMs, r3.p5BossMs); p5.maxHazards = Math.max(p5.maxHazards, r3.p5Hazards); p5.maxSummons = Math.max(p5.maxSummons, r3.p5Summons); p5.maxInZone = Math.max(p5.maxInZone, r3.p5InZone); p5.maxPhase = Math.max(p5.maxPhase, r3.p5Phase ?? 0); p5.bossAttacks = Math.max(p5.bossAttacks, r3.p5Attacks ?? 0); }
        if (r3) { p3 = r3; maxNpc = Math.max(maxNpc, r3.npcs ?? 0); maxDis = Math.max(maxDis, r3.disasters ?? 0); }
      } catch { healthFail++; }
      await sleep(500);
    }
    const cpu1 = procCpuTicks(srv.pid!), wall1 = Date.now();
    const cpuProc = ((cpu1 - cpu0) / clk) / ((wall1 - wall0) / 1000) * 100;
    const cpuPct = Number.isFinite(cpuProc) ? cpuProc : cpuH.slice(1).reduce((a, b) => a + b, 0) / Math.max(1, cpuH.length - 1);
    const room = lastH?.tick?.[0] ?? null; // 최근 60초 분포 (서버 TickStats)
    const netSec = lastH && net0 ? (Date.now() - net0.t) / 1000 : 0;
    const measuredSec = (Date.now() - t0Measure) / 1000;
    await p5Task;
    for (const b of bots) b.stopWander();
    for (const t of mixTimers) clearInterval(t);

    const intervals = bots.flatMap(b => b.stats.snapIntervals);
    const snapsPer = bots.map(b => b.stats.snaps);
    const expectedSnaps = Math.round(Math.min(MOVE_SEC, measuredSec) * 10);
    const rtt = bots.flatMap(b => b.stats.rtt);
    const errors = bots.flatMap(b => b.stats.errors);
    const moved = bots.filter(b => b.stats.spawned).length;
    const res = {
      note: '가상 클라이언트(Node 봇) 결과', mode: P5 ? '전원 서울 출생 → 통제센터 집결 (Phase 5)' : CLUSTER ? '전원 대전 밀집' : '10개 지역 분산',
      bots: N, moveSec: MOVE_SEC,
      tickMs: summarize(tick), rssMB: summarize(rss), heapMB: summarize(heap), serverCpuPct: Math.round(cpuPct * 10) / 10,
      serverTick60s: room ? { workMs: room.tickMs, gapMs: room.tickGapMs, hz: room.hz, snapGapMs: room.snapGapMs } : null,
      netKBps: netSec ? { out: Math.round((lastH.net.out - net0.out) / 1024 / netSec * 10) / 10, in: Math.round((lastH.net.in - net0.in) / 1024 / netSec * 10) / 10 } : null,
      snapIntervalMs: summarize(intervals),
      snapsPerBot: { min: Math.min(...snapsPer), max: Math.max(...snapsPer), expected: expectedSnaps },
      ackDelayMs: summarize(ackDelay), wsPingRttMs: summarize(rtt),
      phase4Mix: MIX ? mix : null, phase5: P5 ? p5 : null, perMinute: perMin.length ? { minutes: perMin.length, worstP95: Math.max(...perMin.map(m => m.p95)), worstP99: Math.max(...perMin.map(m => m.p99)), worstMax: Math.max(...perMin.map(m => m.max)), minHz: Math.min(...perMin.map(m => m.hz)), maxRssMB: Math.max(...perMin.map(m => m.rssMB)), rows: perMin } : null,
      disconnects: disconnects.length, errors: errors.length, errorSamples: errors.slice(0, 5), healthFail, spawnedBots: moved, phase3: p3 ? { maxNpc, maxDisasters: maxDis, last: p3 } : null,
    };
    console.log(JSON.stringify(res, null, 2));
    fs.mkdirSync(path.join(ROOT, 'var'), { recursive: true });
    const outName = process.env.LOAD_OUT || (CLUSTER ? 'load20-cluster-result.json' : 'load20-result.json');
    fs.writeFileSync(path.join(ROOT, 'var', outName), JSON.stringify(res, null, 2));
    // Phase 5: 승패 정확히 1회(모든 봇) · 같은 세션 · 승리 · 저장 완료 · 장치는 장치당 1명만
    const p5ok = !P5 || (!p5.err && (p5.outcome === 'victory' || (p5.outcome === 'defeat' && p5.aliveAtKill === 0)) && p5.outcomesPerBot.every(n => n === 1) && p5.sameSession && (p5.saved === 'ok') && p5.devOk >= 1 && p5.devOk <= 2 * Math.ceil(p5.devReq / Math.min(4, N)) && (p5.outcome === 'defeat' || p5.btnOk >= 1));
    if (P5 && !p5ok) console.log('FAIL  Phase 5 최종 전투 판정  ' + JSON.stringify(p5));
    const pass = p5ok && disconnects.length === 0 && res.snapIntervalMs.avg < 130 && res.tickMs.p95 < 25 && Math.min(...snapsPer) > expectedSnaps * 0.9;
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
