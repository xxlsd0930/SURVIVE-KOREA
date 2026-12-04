// Phase 5 서버 스모크 (실제 서버 + WebSocket 가상 클라이언트, 실제 지도 통제센터).
// 실행: node build.mjs && node --no-warnings dist/tests/smoke5.js
// 서버를 임시 포트·임시 DB·127.0.0.1 로 직접 띄우고, 끝나면 자신이 띄운 프로세스만 종료한다. SK_BOSS_MODE=small (2인 테스트 서버 난이도).
// 시간 단축·위치 맞추기는 Phase 5 개발자 훅(p5Activate·p5Tp·p5BossHp·p5Kill·p5Time, 모두 forced)을 쓴다 → 결과는 "개발 테스트"로 저장돼야 한다(검사 항목).
// 검사: 시작 정보(sessionId·통제센터 좌표)·오프닝 뉴스·story.json 공개/phase5.json 비공개, 출생 위치, 개방 전 잠김, 개방 경보·뉴스,
//       두 사람 제어 장치 → 방어막 약화, 실제 공격 피해, 휴전 차단, 처치 → 정상화 버튼 → 승리 1회(두 사람 모두 승리 대상), 종료 후 행동 거부,
//       재접속 시 같은 결과 재전송, 엔딩 뒤 sessionEnd, DB 저장(개발 테스트), 시간 초과 패배, 버튼 유지 중 제한시간 도달 = 패배.
import { spawn, ChildProcess } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { BotClient } from './bot';

const ROOT = path.resolve(__dirname, '..', '..');
const P5 = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'phase5.json'), 'utf8'));
const STORY = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'story.json'), 'utf8'));
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); };
const note = (s: string) => console.log(`NOTE  ${s}`);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
/** 조건이 참이 될 때까지 (뉴스는 재난 상태 메시지로 1초마다 전달) */
async function until(cond: () => boolean, ms = 3000) { const t = Date.now(); while (!cond() && Date.now() - t < ms) await sleep(100); return cond(); }
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

function startServer(port: number, dbFile: string): ChildProcess {
  const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'dist', 'server.js')], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_FILE: dbFile, MIN_PLAYERS: '2', COUNTDOWN_SEC: '1', SK_TEST_HOOKS: '1', SK_SEED: '12345', SK_DIRECTOR: '0', SK_AMBIENT: '0', SK_BOSS_MODE: 'small', JOIN_CUTOFF_SEC: '600' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout!.on('data', d => { const t = String(d); if (/error|통제센터|저장 실패/i.test(t)) process.stdout.write(`[srv:${port}] ${t}`); });
  srv.stderr!.on('data', d => process.stdout.write(`[srv:${port}:err] ${d}`));
  return srv;
}
async function waitHealth(port: number) {
  for (let i = 0; i < 100; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return await r.json(); } catch { /* */ } await sleep(200); }
  throw new Error('server not up');
}
const stop = (p: ChildProcess) => new Promise<void>(res => { if (p.exitCode !== null) return res(); p.once('exit', () => res()); p.kill(); setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* */ } res(); }, 4000); });
async function mkBot(url: string, name: string, guest?: { guestId: string; guestKey: string }) { const b = new BotClient(url, name); b.keepLog = true; await b.connect(); await b.hello(guest); return b; }

/** 두 명 방 시작 → 서울 출생 → 출생 보호 종료 */
async function twoPlayerRoom(url: string, tag: string) {
  const A = await mkBot(url, `${tag}A`), B = await mkBot(url, `${tag}B`);
  await A.createRoom(`P5 ${tag}`, 'friends', false);
  await A.waitFor(m => m.t === 'lobby' && m.room.phase === 'lobby', 120000, 'map generated');
  const r: any = await B.joinRoom({ code: A.roomCode! });
  if (r.t !== 'lobby') throw new Error(`join: ${r.msg}`);
  A.startGame();
  const [gA, gB] = await Promise.all([A.waitGameStart(30000), B.waitGameStart(30000)]);
  await A.spawn('seoul'); await B.spawn('seoul');
  await A.debug('qaProtect', { sec: 0 }); await B.debug('qaProtect', { sec: 0 });
  return { A, B, gA: gA as any, gB: gB as any };
}

async function main() {
  const PORT = 24000 + Math.floor(Math.random() * 800);
  const dbFile = path.join(os.tmpdir(), `sk-smoke5-${PORT}.db`);
  fs.rmSync(dbFile, { force: true });
  const srv = startServer(PORT, dbFile);
  const url = `ws://127.0.0.1:${PORT}/ws`;
  const bots: BotClient[] = [];
  try {
    const h0 = await waitHealth(PORT);
    check('서버 기동 (127.0.0.1, 임시 DB, SK_BOSS_MODE=small)', h0.ok === true, `port=${PORT}`);
    const story = await fetch(`http://127.0.0.1:${PORT}/data/story.json`);
    const bal = await fetch(`http://127.0.0.1:${PORT}/data/phase5.json`);
    const sj: any = story.ok ? await story.json() : null;
    check('story.json 공개 / phase5.json(밸런스) 비공개', story.ok && sj?.opening?.headline === '아포칼립스 출몰' && bal.status === 404, `story ${story.status} phase5 ${bal.status}`);

    // ---------------------------------------------------------------- 1. 승리 경로
    const { A, B, gA, gB } = await twoPlayerRoom(url, 'v');
    bots.push(A, B);
    const fi = gA.final;
    check('gameStart: sessionId·통제센터 정보(보스 시각·장치·버튼·구역)', !!gA.sessionId && gA.sessionId === gB.sessionId && !!fi && fi.bossAt === P5.timeline.bossAt && fi.devices.length === 2 && fi.mode === 'small',
      `session=${String(gA.sessionId).slice(0, 8)} bossAt=${fi?.bossAt} mode=${fi?.mode} 중심=(${fi?.cx},${fi?.cy})`);
    await until(() => A.news.includes(STORY.opening.newsLine) && B.news.includes(STORY.opening.newsLine));
    check('오프닝 뉴스 "아포칼립스 출몰" (세션 시작 사건, 뉴스 로그)', A.news.some(t => t === STORY.opening.newsLine) && B.news.some(t => t === STORY.opening.newsLine), A.news.slice(0, 2).join(' / '));
    const inBlock = (x: number, y: number) => x >= fi.zone[0] - P5.arena.spawnBlockMargin && x < fi.zone[2] + P5.arena.spawnBlockMargin && y >= fi.zone[1] - P5.arena.spawnBlockMargin && y < fi.zone[3] + P5.arena.spawnBlockMargin;
    check('서울 출생: 최종 구역(+여유) 밖', !inBlock(A.stats.x, A.stats.y) && !inBlock(B.stats.x, B.stats.y), `A (${A.stats.x.toFixed(0)},${A.stats.y.toFixed(0)}) B (${B.stats.x.toFixed(0)},${B.stats.y.toFixed(0)})`);
    await A.debug('p5Tp', { at: 'A' });
    const locked = await A.act({ k: 'device', id: 'A' });
    check('개방 전: 제어 장치 잠김', !locked.ok && /잠겨/.test(locked.msg ?? ''), locked.msg);
    const info0 = await A.debug('p5Info');
    check('개방 전 테스트 훅 사용 → 이 세션은 개발 테스트로 표시', info0.taint.includes('p5Tp') && info0.taint.includes('qaProtect'), `taint=${info0.taint}`);

    const act = await A.debug('p5Activate');
    note(`[forced] p5Activate → 경과 ${act.elapsed?.toFixed?.(0)}초`);
    const fa: any = await A.waitFor(m => m.t === 'final' && m.s.stage === 'FINAL_ACTIVE', 3000, 'final active').catch(() => null);
    await sleep(600);
    check('개방: final 상태 FINAL_ACTIVE·휴전·보스 체력(소규모)', !!fa && fa.s.truce && fa.s.boss?.max >= P5.modes.small.hp, `boss ${fa?.s.boss?.hp}/${fa?.s.boss?.max} phase ${fa?.s.boss?.phase}`);
    await until(() => A.news.includes(STORY.alerts.newsBossActive) && A.news.includes(STORY.alerts.newsWithdraw) && B.alerts.includes(STORY.alerts.bossActive));
    check('개방 경보·뉴스 (두 사람 모두)', A.alerts.includes(STORY.alerts.bossActive) && B.alerts.includes(STORY.alerts.bossActive) && A.news.includes(STORY.alerts.newsBossActive), '');
    const bossEnt = A.ents.find(e => e.k === 'n' && (e as any).d === 'zero') ?? A.ents.find(e => e.k === 'n' && (e as any).i === fa?.s.boss?.id);
    check('스냅샷에 보스 엔티티', !!bossEnt, bossEnt ? JSON.stringify(bossEnt).slice(0, 120) : `ents ${A.ents.length}`);

    {
      const ni = await A.debug('npcInfo', { r: 60 }), pi = await A.debug('p5Info');
      const armedIn = ni.list.filter((n: any) => (n.t === 'armed' || n.t === 'raider') && n.x >= fi.zone[0] && n.x < fi.zone[2] && n.y >= fi.zone[1] && n.y < fi.zone[3]);
      check('개방: 통제센터 점거 무장 세력 철수 (구역 안 무장·약탈자 0) + 뉴스', armedIn.length === 0 && (pi.withdrawn === 0 || A.news.includes(STORY.alerts.newsWithdraw)), `철수 ${pi.withdrawn}명, 주변 NPC ${ni.list.map((n: any) => n.t).join(',')}`);
    }
    // 휴전: 같은 구역 안 PvP 차단
    const tpB = await B.debug('qaTpTo', { target: A.playerId, dist: 1.0 });
    await sleep(400);
    const hpB0 = (await B.debug('qaMe'))?.hp ?? -1;
    const aim = Math.atan2(B.stats.y - A.stats.y, B.stats.x - A.stats.x);
    const pv = await A.act({ k: 'attack', aim });
    await sleep(400);
    const hpB1 = (await B.debug('qaMe'))?.hp ?? -2;
    check('휴전: 구역 안 생존자 공격 차단, 피해 없음', /^차단: .*휴전/.test(pv.msg ?? '') && hpB1 >= hpB0 && hpB0 > 0, `"${pv.msg}" hp ${hpB0}→${hpB1} (tp ${tpB?.ok})`);

    // 두 사람 제어 장치
    await A.debug('p5Tp', { at: 'A' }); await B.debug('p5Tp', { at: 'B' });
    await sleep(300);
    const [dA, dB] = await Promise.all([A.act({ k: 'device', id: 'A' }), B.act({ k: 'device', id: 'B' })]);
    const weak: any = await A.waitFor(m => m.t === 'final' && m.s.boss?.shield === 'weak', (P5.modes.small.holdSec + 3) * 1000, 'shield weak').catch(() => null);
    check('두 사람이 A·B 조작 → 방어막 약화 (서버 판정)', dA.ok && dB.ok && !!weak, `${dA.msg ?? 'ok'}/${dB.msg ?? 'ok'} weakLeft=${weak?.s.boss?.weakLeft}`);

    // 실제 공격으로 보스 피해 (약화 중)
    await A.debug('p5Tp', { at: 'bossNow', off: 1.6 });
    await sleep(300);
    const before = A.final?.boss?.hp ?? 0;
    let hits = 0;
    for (let i = 0; i < 6; i++) {
      const bx = A.final?.boss?.x ?? 0, by = A.final?.boss?.y ?? 0;
      const r = await A.act({ k: 'attack', aim: Math.atan2(by - A.stats.y, bx - A.stats.x) });
      if (r.ok) hits++;
      await sleep(700);
    }
    await sleep(400);
    const after = A.final?.boss?.hp ?? 0;
    note(`공격 결과: ${JSON.stringify(A.toasts.slice(-4))} 보스 (${A.final?.boss?.x},${A.final?.boss?.y}) 나 (${A.stats.x.toFixed(1)},${A.stats.y.toFixed(1)}) shield=${A.final?.boss?.shield}`);
    check('약화 중 실제 근접 공격 → 보스 체력 감소', after < before, `hp ${before}→${after} (적중 ${hits}/6)`);

    // 처치 → 정상화 버튼
    note(`처치 전 A ${JSON.stringify(await A.debug('qaMe'))} B ${JSON.stringify(await B.debug('qaMe'))}`);
    const k = await A.debug('p5Kill');
    note(`[forced] p5Kill → ${k.stage}`);
    const ready: any = await A.waitFor(m => m.t === 'final' && m.s.stage === 'NORMALIZATION_READY', 6000, 'normalization ready').catch(() => null);
    await until(() => A.alerts.includes(STORY.alerts.bossDefeated), 1000);
    if (A.outcomes.length) note(`이미 확정된 결과: ${A.outcomes.map(o => `${o.outcome} "${o.reason}"`).join(' / ')}`);
    if (A.outcomes.length) note(`확정 시 플레이어: ${JSON.stringify(A.outcomes[0].players.map(p => ({ id: p.id, alive: p.alive, w: p.winner, deaths: p.contrib.deaths })))} B=${JSON.stringify(await B.debug('qaMe'))} B죽음=${JSON.stringify(B.deaths)} A죽음=${JSON.stringify(A.deaths)}`);
    check('처치 경보·뉴스 → 정상화 준비', !!ready && A.alerts.includes(STORY.alerts.bossDefeated) && ready.s.button.state === 'READY', `button=${ready?.s.button.state}`);
    // 보스 처치 후 재출생 불가: B 를 죽여 확인할 수는 없으니(승리 대상이 줄어듦) 메시지 경로만 — 이미 출생한 사람의 spawn 은 '이미 출생' 이므로 생략
    await B.debug('p5Tp', { at: 'button' });
    await sleep(300);
    const bt = await B.act({ k: 'button' });
    const ocA: any = await A.waitFor(m => m.t === 'outcome', (P5.button.holdSec + 3) * 1000, 'outcome A').catch(() => null);
    const ocB: any = ocA ? (B.outcome ? { r: B.outcome } : await B.waitFor(m => m.t === 'outcome', 2000, 'outcome B').catch(() => null)) : null;
    const r = ocA?.r;
    const winners = r ? r.players.filter((p: any) => p.winner).length : 0;
    check('버튼 3초 유지 → 공동 승리 (두 사람 모두 승리 대상)', bt.ok && r?.outcome === 'victory' && winners === 2 && r.buttonBy === B.name && !!ocB, `outcome=${r?.outcome} winners=${winners} 버튼=${r?.buttonBy}`);
    check('결과: 개발 테스트 표시 + 저장 성공', r?.test === true && r?.saved === 'ok', `test=${r?.test} saved=${r?.saved} ${r?.saveMsg ?? ''} ${r?.saveMs}ms`);
    check('결과: 시상(영웅=버튼)·기여 항목', r?.awards?.some((a: any) => a.id === 'hero' && a.name === B.name) && r.players.every((p: any) => typeof p.contrib.survivalSec === 'number'), r?.awards?.map((a: any) => `${a.title}=${a.name}`).join(', '));
    check('승리 경보', A.alerts.includes(STORY.alerts.victory), '');
    const late = await A.act({ k: 'device', id: 'A' });
    check('확정 후 행동 거부 (월드 정지)', !late.ok && /끝났/.test(late.msg ?? ''), late.msg);
    // 재접속 → 같은 결과
    const cred = { guestId: B.profile!.guestId, guestKey: B.profile!.guestKey };
    B.terminate();
    await sleep(500);
    const B2 = await mkBot(url, B.name, cred); bots.push(B2);
    const rj: any = await B2.joinRoom({ code: A.roomCode! });
    const oc2: any = await B2.waitFor(m => m.t === 'outcome', 4000, 'outcome again').catch(() => null);
    check('재접속: 같은 세션 결과 재전송 (변하지 않음)', !!oc2 && oc2.r.sessionId === r?.sessionId && oc2.r.outcome === 'victory' && oc2.r.players.filter((p: any) => p.winner).length === 2, `join=${rj.t} ${rj.msg ?? ''}`);
    const t0 = Date.now();
    const se: any = await A.waitFor(m => m.t === 'sessionEnd', (P5.timeline.endingSec + 4) * 1000, 'sessionEnd').catch(() => null);
    check(`엔딩(${P5.timeline.endingSec}초) 뒤 방 종료`, !!se && se.results === true, `${((Date.now() - t0) / 1000).toFixed(1)}s 뒤 "${se?.reason}"`);
    A.close(); B2.close();

    // ---------------------------------------------------------------- 2. 시간 초과 패배
    const T2 = await twoPlayerRoom(url, 't');
    bots.push(T2.A, T2.B);
    await T2.A.debug('p5Activate');
    await T2.A.debug('p5Time', { left: 2 });
    const d1: any = await T2.A.waitFor(m => m.t === 'outcome', 6000, 'timeout outcome').catch(() => null);
    check('시간 초과 → 패배 (보스 미처치, 승리 대상 없음)', d1?.r.outcome === 'defeat' && d1.r.players.every((p: any) => !p.winner) && !d1.r.bossDefeated, d1?.r.reason);
    check('패배 경보', T2.A.alerts.includes(STORY.alerts.defeat), '');
    T2.A.close(); T2.B.close();

    // ---------------------------------------------------------------- 3. 버튼 유지 중 제한시간 도달 → 패배
    const T3 = await twoPlayerRoom(url, 'b');
    bots.push(T3.A, T3.B);
    await T3.A.debug('p5Activate'); await T3.A.debug('p5Kill');
    await T3.A.waitFor(m => m.t === 'final' && m.s.stage === 'NORMALIZATION_READY', 6000, 'ready');
    await T3.A.debug('p5Tp', { at: 'button' });
    await sleep(300);
    const bt3 = await T3.A.act({ k: 'button' });
    await T3.A.debug('p5Time', { left: 1 });
    const d3: any = await T3.A.waitFor(m => m.t === 'outcome', 6000, 'tie outcome').catch(() => null);
    check('버튼 유지 완료 전 제한시간 도달 → 패배 (완료 시각 기준)', bt3.ok && d3?.r.outcome === 'defeat' && d3.r.bossDefeated && d3.r.buttonBy === null, `${d3?.r.outcome} "${d3?.r.reason}"`);
    T3.A.close(); T3.B.close();

    // ---------------------------------------------------------------- DB
    await sleep(500);
    const db = new DatabaseSync(dbFile, { readOnly: true } as any);
    const rows = db.prepare('SELECT outcome, test, practice, survivors FROM match_results ORDER BY ended_at').all() as any[];
    const stats = db.prepare('SELECT SUM(wins) AS w, SUM(games) AS g, SUM(test_games) AS t FROM account_stats').get() as any;
    const ach = (db.prepare('SELECT COUNT(*) AS c FROM achievements').get() as any).c;
    const v = (db.prepare('PRAGMA user_version').get() as any).user_version;
    db.close();
    check('DB: 세션 3건 저장(개발 테스트), 일반 전적·업적 0, test_games 증가, 스키마 v3', rows.length === 3 && rows.every(x => x.test === 1) && rows[0].outcome === 'victory' && stats.w === 0 && stats.g === 0 && stats.t === 6 && ach === 0 && v === 3,
      `${rows.map(x => x.outcome).join(',')} wins=${stats.w} games=${stats.g} test=${stats.t} ach=${ach} v${v}`);
  } catch (e) {
    check('예외 없이 완료', false, String((e as Error)?.stack ?? e).slice(0, 400));
  } finally {
    for (const b of bots) { try { b.close(); } catch { /* */ } }
    await stop(srv);
    fs.rmSync(dbFile, { force: true }); fs.rmSync(dbFile + '-wal', { force: true }); fs.rmSync(dbFile + '-shm', { force: true });
  }
  const fail = results.filter(r => !r.ok).length;
  console.log(`\nPhase 5 스모크: ${results.length - fail}/${results.length} 통과`);
  process.exit(fail ? 1 : 0);
}
main();
