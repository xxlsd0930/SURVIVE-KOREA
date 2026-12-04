// 탐색적 점검 (QA): 출생 막다른 곳, 건물 출입, 벽·물·암벽 통과 불가, 서버 위치가 항상 보행 가능 타일인지,
// 30분 세션 종료(단축), 연습 모드 자동 시작, 잘못된 메시지·스팸 퍼징.
// 실행: node build.mjs && node --no-warnings dist/tests/explore.js
// ※ 서버 관련 항목은 가상 클라이언트(Node 봇) 결과.
import { spawn, ChildProcess } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import WebSocket from 'ws';
import { BotClient } from './bot';
import { World } from '../server/world/World';
import { T, TILES } from '../shared/tiles';
import { moveCircle } from '../shared/physics';
import { WORLD_W, PLAYER_RADIUS } from '../shared/constants';

const ROOT = path.resolve(__dirname, '..', '..');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); };

function startServer(port: number, extraEnv: Record<string, string> = {}): ChildProcess {
  const db = path.join(os.tmpdir(), `sk-explore-${port}.db`);
  return spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'dist', 'server.js')], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), DB_FILE: db, MIN_PLAYERS: '2', COUNTDOWN_SEC: '2', ...extraEnv }, stdio: ['ignore', 'ignore', 'pipe'],
  });
}
async function waitHealth(port: number) {
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return true; } catch { /* */ } await sleep(200); }
  return false;
}

/** 출생점에서 도보로 도달 가능한 타일 수 (반경 제한 BFS) */
function reachable(w: World, sx: number, sy: number, R: number) {
  const seen = new Set<number>();
  const q: [number, number][] = [[Math.floor(sx), Math.floor(sy)]];
  seen.add(q[0][1] * WORLD_W + q[0][0]);
  while (q.length) {
    const [x, y] = q.pop()!;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy, k = ny * WORLD_W + nx;
      if (seen.has(k) || Math.abs(nx - sx) > R || Math.abs(ny - sy) > R) continue;
      if (!TILES[w.get(nx, ny)].walk) continue;
      seen.add(k); q.push([nx, ny]);
    }
  }
  return seen.size;
}

async function worldChecks(seed: number) {
  const w = await World.create(seed);
  const get = (x: number, y: number) => w.get(x, y);
  // 1) 출생 막다른 곳: 반경 20 안 도달 가능 타일 수, 그리고 출생 직후 한 방향 이동 가능 거리
  for (const id of ['seoul', 'namyangju', 'daejeon', 'busan']) {
    const rg = w.gen.regions.find(r => r.def.id === id)!;
    let small = 0, minReach = 1e9, shortDirs = 0, total = 0;
    for (const [x, y] of rg.spawnPts) {
      const n = reachable(w, x, y, 20);
      minReach = Math.min(minReach, n);
      if (n < 200) small++;
      // 8방향 각각 3초 직진(달리기) 시 최대 이동거리
      let best = 0;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        let px = x, py = y;
        for (let t = 0; t < 60; t++) { const r = moveCircle(get, px, py, Math.cos(a) * 4.4 / 20, Math.sin(a) * 4.4 / 20, PLAYER_RADIUS, 'walk'); px = r.x; py = r.y; }
        best = Math.max(best, Math.hypot(px - x, py - y));
      }
      total++;
      if (best < 8) shortDirs++;
    }
    check(`${rg.def.name} 출생점 막다른 곳(반경20 도달 타일<200)`, small === 0, `${small}/${total}개, 최소 도달 ${minReach}타일`);
    check(`${rg.def.name} 출생 직후 3초 직진 최대거리<8타일인 출생점`, shortDirs === 0, `${shortDirs}/${total}개`);
  }
  // 2) 건물 출입: 문 바깥 → 안쪽으로 걸어 들어가 실내 바닥에 도착하는지 (서버와 같은 moveCircle)
  const daejeon = w.gen.regions.find(r => r.def.id === 'daejeon')!;
  const busanR = w.gen.regions.find(r => r.def.id === 'busan')!;
  const blds = w.gen.buildings; // 전국 모든 건물
  let enter = 0, tried = 0;
  const fails: string[] = [];
  for (const b of blds) {
    const [dx, dy] = b.door;
    // 문이 어느 변에 있는지 → 바깥 방향
    const ox = dx === b.x ? -1 : dx === b.x + b.w - 1 ? 1 : 0;
    const oy = dy === b.y ? -1 : dy === b.y + b.h - 1 ? 1 : 0;
    const sx = dx + 0.5 + ox * 2, sy = dy + 0.5 + oy * 2;
    if (!TILES[get(Math.floor(sx), Math.floor(sy))].walk) continue;
    tried++;
    let px = sx, py = sy;
    for (let t = 0; t < 40; t++) { const r = moveCircle(get, px, py, -ox * 2.6 / 20, -oy * 2.6 / 20, PLAYER_RADIUS, 'walk'); px = r.x; py = r.y; }
    const tile = get(Math.floor(px), Math.floor(py));
    if (TILES[tile].indoor && (tile === T.FLOOR || tile === T.CONTROL || tile === T.DOOR) && Math.hypot(px - sx, py - sy) > 2.5) enter++;
    else fails.push(`${b.type}@${b.x},${b.y}`);
  }
  check('건물 출입(문으로 걸어 들어가 실내 도착)', tried > 0 && enter === tried, `${enter}/${tried}${fails.length ? ' 실패:' + fails.slice(0, 4).join(',') : ''}`);
  // 3) 벽·물·암벽 통과 불가: 해당 타일 정중앙으로 직진
  const findTile = (t: number, cx: number, cy: number) => {
    for (let r = 1; r < 400; r++) for (let k = 0; k < 128; k++) {
      const x = Math.round(cx + Math.cos(k / 128 * Math.PI * 2) * r), y = Math.round(cy + Math.sin(k / 128 * Math.PI * 2) * r);
      if (get(x, y) !== t) continue;
      for (const [ax, ay] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (TILES[get(x + ax * 2, y + ay * 2)].walk && TILES[get(x + ax, y + ay)].walk) return { x, y, ax, ay };
    }
    return null;
  };
  for (const [t, name] of [[T.WALL, '벽'], [T.WATER, '강물'], [T.ROCK, '암벽'], [T.DEEP, '바다'], [T.FENCE, '철조망']] as [number, string][]) {
    const f = findTile(t, t === T.DEEP ? busanR.cx : daejeon.cx, t === T.DEEP ? busanR.cy : daejeon.cy);
    if (!f) { check(`${name} 통과 불가`, false, '테스트용 타일을 찾지 못함 — 미확인'); continue; }
    let px = f.x + 0.5 + f.ax * 2, py = f.y + 0.5 + f.ay * 2;
    for (let k = 0; k < 80; k++) { const r = moveCircle(get, px, py, -f.ax * 4.4 / 20, -f.ay * 4.4 / 20, PLAYER_RADIUS, 'walk'); px = r.x; py = r.y; }
    const blocked = get(Math.floor(px), Math.floor(py)) !== t && Math.abs((px - (f.x + 0.5)) * f.ax + (py - (f.y + 0.5)) * f.ay) >= 0.5 + PLAYER_RADIUS - 0.01;
    check(`${name} 통과 불가`, blocked, `대상(${f.x},${f.y}) 최종(${px.toFixed(2)},${py.toFixed(2)})`);
  }
  return w;
}

async function serverPositionsWalkable(port: number) {
  const url = `ws://127.0.0.1:${port}/ws`;
  const bots: BotClient[] = [];
  for (let i = 0; i < 6; i++) { const b = new BotClient(url, `탐색봇${i}`); b.keepLog = false; await b.connect(); await b.hello(); bots.push(b); }
  await bots[0].createRoom('탐색', 'friends', false);
  for (const b of bots.slice(1)) await b.joinRoom({ code: bots[0].roomCode! });
  await bots[0].waitFor(m => m.t === 'lobby' && m.room.phase === 'lobby' && m.players.length === 6, 60000, 'lobby');
  bots.forEach(b => b.setReady(true));
  const gs = await bots[0].waitGameStart(20000);
  await Promise.all(bots.slice(1).map(b => b.waitGameStart(5000).catch(() => null)));
  const regions = ['seoul', 'busan', 'namyangju', 'daejeon', 'busan', 'seoul'];
  await Promise.all(bots.map((b, i) => b.spawn(regions[i])));
  // 같은 시드 지도를 별도 프로세스에서 생성 (이 프로세스가 8초간 멈추면 서버가 ping 무응답으로 연결을 끊는다)
  const bin = path.join(os.tmpdir(), `sk-tiles-${gs.seed}.bin`);
  await new Promise<void>((res, rej) => { const c = spawn(process.execPath, [path.join(__dirname, 'gentiles.js'), String(gs.seed), bin], { stdio: 'ignore' }); c.on('exit', code => code === 0 ? res() : rej(new Error('gentiles ' + code))); });
  const tiles = new Uint8Array(fs.readFileSync(bin)); fs.unlinkSync(bin);
  const w = { get: (x: number, y: number) => (x < 0 || y < 0 || x >= WORLD_W ? T.DEEP : tiles[y * WORLD_W + x] ?? T.DEEP) };
  let samples = 0, bad = 0;
  const badPts: string[] = [];
  for (const b of bots) b.ws.on('message', (d: Buffer) => {
    const s = d.toString(); if (!s.startsWith('{"t":"snap"')) return;
    const m = JSON.parse(s); if (!m.me.spawned) return;
    samples++;
    const t = w.get(Math.floor(m.me.x), Math.floor(m.me.y));
    if (!TILES[t].walk) { bad++; if (badPts.length < 3) badPts.push(`${b.name}(${m.me.x.toFixed(1)},${m.me.y.toFixed(1)})=${TILES[t].name}`); }
  });
  const closes: string[] = [];
  bots.forEach(b => b.ws.on('close', (c: number, r: Buffer) => closes.push(`${b.name}:${c}:${r}`)));
  bots.forEach(b => b.startWander(true));
  await sleep(25000);
  console.log('  [debug] snaps/bot', bots.map(b => b.stats.snaps).join(','), 'closes', closes.join(' '), 'errors', bots.flatMap(b => b.stats.errors).slice(0, 3).join(' / '));
  bots.forEach(b => b.close());
  check('서버 위치가 항상 보행 가능 타일(6봇 25초 달리기, 서울/부산 포함)', samples > 1000 && bad === 0, `샘플 ${samples}, 위반 ${bad} ${badPts.join(' ')}`);
}

async function sessionEndAndPractice(port: number) {
  const url = `ws://127.0.0.1:${port}/ws`;
  const p = new BotClient(url, '연습봇');
  await p.connect(); await p.hello();
  const t0 = Date.now();
  const l: any = await p.createRoom('연습', 'practice', false);
  check('연습 모드 방 생성', l.t === 'lobby' && l.room.mode === 'practice', `max=${l.room?.max}`);
  const gs = await p.waitGameStart(60000);
  const tStart = Date.now();
  check('연습 모드: 사용자 조작 없이 자동 시작', !!gs, `생성~시작 ${((tStart - t0) / 1000).toFixed(1)}s (사용자가 '시작'을 누를 여지 없음 — Design 문의사항)`);
  await p.spawn('busan');
  // Phase 5: 제한시간(20초)에 패배가 확정되고(outcome), 엔딩 연출(phase5.json endingSec) 뒤 방이 끝난다(sessionEnd). SK_PHASE5=0 이면 바로 sessionEnd
  const p5 = process.env.SK_PHASE5 !== '0';
  const endingSec = p5 ? JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'data', 'phase5.json'), 'utf8')).timeline.endingSec : 0;
  if (p5) {
    const oc: any = await p.waitFor(m => m.t === 'outcome', 40000, 'outcome').catch(e => ({ err: e.message }));
    const elo = (Date.now() - tStart) / 1000;
    check('세션 시간 종료(SESSION_SEC=20으로 단축) → 패배 확정', oc.t === 'outcome' && oc.r?.outcome === 'defeat' && elo > 17 && elo < 25, `${elo.toFixed(1)}s 후 outcome=${oc.r?.outcome} ${oc.r?.reason || oc.err}`);
  }
  const end: any = await p.waitFor(m => m.t === 'sessionEnd', 40000, 'sessionEnd').catch(e => ({ err: e.message }));
  const el = (Date.now() - tStart) / 1000;
  check('세션 시간 종료(SESSION_SEC=20으로 단축)' + (p5 ? ` + 엔딩 ${endingSec}초 뒤 방 종료` : ''), end.t === 'sessionEnd' && el > 17 + endingSec && el < 25 + endingSec, `${el.toFixed(1)}s 후 sessionEnd: ${end.reason || end.err}`);
  // 종료 후 입력이 무시되고 서버가 살아 있는지
  p.input(1, 0);
  await sleep(300);
  const h: any = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
  check('세션 종료 후 서버 정상', h.ok === true, JSON.stringify({ rooms: h.rooms, players: h.players }));
  p.close();
}

async function fuzz(port: number) {
  const url = `ws://127.0.0.1:${port}/ws`;
  const raw = async (msgs: (string | Buffer)[], delay = 0) => {
    const ws = new WebSocket(url);
    await new Promise<void>((res, rej) => { ws.on('open', () => res()); ws.on('error', rej); });
    let closed = false; ws.on('close', () => { closed = true; });
    ws.on('error', () => { /* */ });
    for (const m of msgs) { if (ws.readyState !== WebSocket.OPEN) break; ws.send(m); if (delay) await sleep(delay); }
    await sleep(500);
    const c = closed; try { ws.terminate(); } catch { /* */ }
    return c;
  };
  const junk: string[] = [
    'not json', '{', '[]', 'null', '123', '{"t":"nope"}', '{"t":"hello"}', '{"t":"hello","name":123}', '{"t":"hello","name":"' + 'ㄱ'.repeat(5000) + '"}',
    '{"t":"input","seq":"x","mx":"NaN","my":1e309,"run":"yes","aim":null}', '{"t":"chunks","keys":"all"}', '{"t":"spawn","region":{"$ne":1}}',
    '{"t":"createRoom","name":"<script>alert(1)</script>","mode":"god","isPublic":1}', '{"t":"joinRoom","code":"../../etc"}', '{"__proto__":{"admin":true},"t":"listRooms"}',
  ];
  await raw(junk);
  // hello 이후 잘못된 값
  const after = ['{"t":"hello","name":"퍼저"}', '{"t":"input","seq":1,"mx":1e9,"my":-1e9,"run":true,"aim":1}', '{"t":"chunks","keys":[-1,1e12,"a",null]}', '{"t":"chat","ch":"all","text":"' + 'x'.repeat(10000) + '"}',
    '{"t":"spawn","region":"nowhere"}', '{"t":"setReady","ready":"maybe"}', '{"t":"startGame"}'];
  await raw(after);
  await raw([Buffer.alloc(64 * 1024, 65)]); // 64KB 메시지
  const spamClosed = await raw(['{"t":"hello","name":"스팸봇"}', ...Array.from({ length: 1500 }, (_, i) => `{"t":"ping","c":${i}}`)]);
  check('메시지 스팸(1500개 즉시) 시 해당 연결만 차단', spamClosed, spamClosed ? '연결 종료됨' : '종료 안 됨');
  const h: any = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json().catch(() => null);
  const b = new BotClient(url, '퍼징후봇');
  let ok = false;
  try { await b.connect(); const w = await b.hello(); ok = !!w.profile; b.close(); } catch { /* */ }
  check('퍼징·과대 메시지·스팸 후 서버 생존 + 신규 접속 가능', !!h?.ok && ok, h ? `rss=${h.rssMB}MB` : 'health 실패');
}

async function main() {
  const procs: ChildProcess[] = [];
  let code = 0;
  try {
    console.log('▶ World/물리 점검 (seed 12345)');
    await worldChecks(12345);
    const p1 = 21000 + Math.floor(Math.random() * 400), p2 = p1 + 500;
    const s1 = startServer(p1); procs.push(s1);
    const s2 = startServer(p2, { SESSION_SEC: '20' }); procs.push(s2);
    await waitHealth(p1); await waitHealth(p2);
    console.log('▶ 서버 위치 불변식 (가상 클라이언트)');
    await serverPositionsWalkable(p1);
    console.log('▶ 세션 종료/연습 모드 (가상 클라이언트)');
    await sessionEndAndPractice(p2);
    console.log('▶ 퍼징 (가상 클라이언트)');
    await fuzz(p1);
    check('퍼징 중 서버 프로세스 생존', s1.exitCode === null, `exitCode=${s1.exitCode}`);
  } catch (e) {
    check('탐색 점검 예외', false, (e as Error).stack?.split('\n').slice(0, 3).join(' | ') || String(e));
  } finally {
    for (const p of procs) p.kill('SIGTERM');
    await sleep(300);
  }
  fs.mkdirSync(path.join(ROOT, 'var'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'var', 'explore-result.json'), JSON.stringify(results, null, 2));
  const failed = results.filter(r => !r.ok);
  console.log(`\n탐색 점검: ${results.length - failed.length}/${results.length} 통과`);
  code = failed.length ? 1 : 0;
  process.exit(code);
}
main();
