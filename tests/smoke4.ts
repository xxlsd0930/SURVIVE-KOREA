// Phase 4 서버 스모크 (실제 서버 + WebSocket 가상 클라이언트).
// 실행: node build.mjs && node --no-warnings dist/tests/smoke4.js
// 서버를 임시 포트·임시 DB·127.0.0.1 로 직접 띄우고, 끝나면 자신이 띄운 프로세스만 종료한다.
// 검사: 방 정원 20(21번째 거절, 만석 재접속), 지도 메시지 정확 좌표 유출(실제 WebSocket 원문), 파티·거래·PvP·악명 영속·현상금·계정 복구·통신망 마비 지도,
//       서버 재시작 후 빨간 닉네임 유지, 테스트 훅 없는 서버에서 debug 무시.
// 위치 맞추기는 QA 훅(qaTpTo, forced=순간이동)·출생 보호 종료(qaProtect, forced)를 쓴다 — 결과에 표시.
import { spawn, ChildProcess } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { BotClient } from './bot';
import type { MapPlayer } from '../shared/protocol';
import { SCHEMA_VERSION } from '../server/persistence/PersistenceManager';

const ROOT = path.resolve(__dirname, '..', '..');
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); };
const note = (s: string) => console.log(`NOTE  ${s}`);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function startServer(port: number, dbFile: string, extra: Record<string, string> = {}): ChildProcess {
  const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'dist', 'server.js')], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DB_FILE: dbFile, MIN_PLAYERS: '2', COUNTDOWN_SEC: '1', SK_TEST_HOOKS: '1', SK_SEED: '12345', SK_DIRECTOR: '0', SK_AMBIENT: '0', JOIN_CUTOFF_SEC: '600', ...extra },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout!.on('data', d => { const t = String(d); if (/error|phase4|스키마/i.test(t)) process.stdout.write(`[srv:${port}] ${t}`); });
  srv.stderr!.on('data', d => process.stdout.write(`[srv:${port}:err] ${d}`));
  return srv;
}
async function waitHealth(port: number) {
  for (let i = 0; i < 100; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) return await r.json(); } catch { /* */ } await sleep(200); }
  throw new Error('server not up');
}
const stop = (p: ChildProcess) => new Promise<void>(res => { if (p.exitCode !== null) return res(); p.once('exit', () => res()); p.kill(); setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* */ } res(); }, 4000); });

async function mkBot(url: string, name: string, guest?: { guestId: string; guestKey: string }) { const b = new BotClient(url, name); await b.connect(); await b.hello(guest); return b; }

async function main() {
  const PORT = 23000 + Math.floor(Math.random() * 800);
  const dbFile = path.join(os.tmpdir(), `sk-smoke4-${PORT}.db`);
  fs.rmSync(dbFile, { force: true });
  let srv = startServer(PORT, dbFile);
  const url = `ws://127.0.0.1:${PORT}/ws`;
  const bots: BotClient[] = [];
  try {
    const h0 = await waitHealth(PORT);
    check('서버 기동 (127.0.0.1, 임시 DB)', h0.ok === true, `pid=${h0.pid} port=${PORT}`);

    // ---------------------------------------------------------------- 1. 정원 20
    const host = await mkBot(url, '방장'); bots.push(host);
    await host.createRoom('P4 스모크', 'friends', false);
    const code = host.roomCode!;
    await host.waitFor(m => m.t === 'lobby' && m.room.phase === 'lobby', 120000, 'map generated');
    for (let i = 2; i <= 20; i++) { const b = await mkBot(url, `봇${i}`); bots.push(b); const r: any = await b.joinRoom({ code }); if (r.t !== 'lobby') throw new Error(`join ${i}: ${r.msg}`); }
    const lob: any = host.log.filter(m => m.t === 'lobby').pop();
    check('20번째 입장 허용', lob.players.length === 20, `인원 ${lob.players.length}`);
    const b21 = await mkBot(url, '봇21');
    const r21: any = await b21.joinRoom({ code });
    check('21번째 입장 거절 (로비)', r21.t === 'error', r21.msg ?? r21.t);
    host.startGame();
    await Promise.all(bots.map(b => b.waitGameStart(30000)));
    // 게임 중: 한 명 끊김 → 새 사람은 여전히 거절(재접속 자리 보존), 끊긴 사람 재접속은 허용, 접속 인원 ≤ 20
    const leaver = bots[19];
    const cred = { guestId: leaver.profile!.guestId, guestKey: leaver.profile!.guestKey };
    leaver.terminate();
    await sleep(800);
    const r21b: any = await b21.joinRoom({ code });
    const back = await mkBot(url, '봇20', cred);
    const rb: any = await back.joinRoom({ code });
    bots[19] = back;
    await back.waitGameStart(10000);
    const h1 = await waitHealth(PORT);
    const conn = h1.tick?.[0]?.players ?? h1.players;
    check('만석에서 끊긴 자리 보존: 새 입장 거절, 기존 참가자 재접속 허용, 접속 ≤ 20', r21b.t === 'error' && rb.t === 'lobby' && conn <= 20, `새 입장 "${r21b.msg}", 재접속 ${rb.t}, 접속 ${conn}`);
    b21.close();
    // 나머지 16명은 내보내고 4명(방장·봇2~4)으로 진행 (게임 중 퇴장 = 캐릭터 보존 끊김)
    for (const b of bots.slice(4)) b.close();
    const [A, B, C, D] = bots.slice(0, 4);
    await sleep(500);

    // ---------------------------------------------------------------- 2. 출생·출생 보호·HUD 값
    for (const b of [A, B, C, D]) await b.spawn('daejeon');
    await sleep(400);
    check('출생 보호 HUD 값 = 서버 시간 (120초 근처)', (A.me?.protect ?? 0) >= 115 && (A.me?.protect ?? 0) <= 120, `protect=${A.me?.protect}`);
    // B 를 A 옆에 (forced 순간이동)
    const tp = await B.debug('qaTpTo', { target: A.playerId, dist: 1.0 });
    note(`[tp] B → A 옆 1타일 (forced=${tp.forced})`);
    await sleep(300);
    const aimAB = Math.atan2(A.stats.y - B.stats.y, A.stats.x - B.stats.x);
    const hp0 = A.me?.st?.hp ?? 0;
    const rp = await B.act({ k: 'attack', aim: aimAB });
    await sleep(300);
    check('출생 보호 중 PvP 차단 (피해 없음)', /차단/.test(rp.msg ?? '') && (A.me?.st?.hp ?? 0) === hp0, `${rp.msg} hp ${hp0}→${A.me?.st?.hp}`);

    // ---------------------------------------------------------------- 3. 지도 공개 규칙 (실제 WebSocket 원문)
    for (const b of [A, B, C, D]) { b.keepRaw = true; b.rawMaps = []; }
    await A.waitFor(m => m.t === 'map', 3000, 'map'); await A.waitFor(m => m.t === 'map', 3000, 'map2');
    const lastMap = (b: BotClient) => JSON.parse(b.rawMaps[b.rawMaps.length - 1]) as { players: MapPlayer[] };
    const am = lastMap(A);
    const leakA = am.players.filter(p => !p.me && (p.x !== undefined || p.y !== undefined));
    const coordStr = (b: BotClient) => [`"x":${Math.round(b.stats.x)},"y":${Math.round(b.stats.y)}`];
    const rawLeak = A.rawMaps.some(s => coordStr(B).some(c => s.includes(c)) || coordStr(C).some(c => s.includes(c)));
    check('지도: 파티 아닌 생존자 정확 좌표 없음 (원문 검사)', leakA.length === 0 && !rawLeak, `목록 ${am.players.map(p => `${p.n}:${p.city ?? (p.me ? '나' : '?')}`).join(',')}`);
    // 파티 결성 → A 에게 B 정확 좌표
    const inv = await A.party('invite', B.playerId); const acc = await B.party('accept', A.playerId);
    await A.waitFor(m => m.t === 'map' && m.players.some(p => p.id === B.playerId && p.x !== undefined), 4000, 'party coords').catch(() => null);
    const am2 = lastMap(A);
    const bEntry = am2.players.find(p => p.id === B.playerId);
    check('지도: 파티원 정확 좌표', inv.ok && acc.ok && !!bEntry?.pt && Math.abs((bEntry?.x ?? -99) - B.stats.x) <= 1.5, JSON.stringify(bEntry));
    // 근거리 스냅샷: 파티 표시
    await sleep(300);
    const seenB = A.ents.find(e => e.k === 'p' && e.i === B.playerId);
    check('근거리 스냅샷: 파티원 표시(pt)', seenB?.pt === 1, JSON.stringify(seenB ?? null));
    // 파티원 아군 피해 차단 (보호 종료 후)
    await A.debug('qaProtect', { sec: 0 }); await B.debug('qaProtect', { sec: 0 }); await C.debug('qaProtect', { sec: 0 }); await D.debug('qaProtect', { sec: 0 });
    note('[forced] A·B·C·D 출생 보호 강제 종료 (qaProtect)');
    await sleep(200);
    const hpA = A.me?.st?.hp ?? 0;
    const rf = await B.act({ k: 'attack', aim: Math.atan2(A.stats.y - B.stats.y, A.stats.x - B.stats.x) });
    await sleep(300);
    check('파티원 공격 차단', /파티/.test(rf.msg ?? '') && (A.me?.st?.hp ?? 0) === hpA, `${rf.msg}`);

    // ---------------------------------------------------------------- 4. 거래 (같은 파티 A·B, 가까움)
    await A.debug('qaGive', { id: 'bandage', q: 3 }); await B.debug('qaGive', { id: 'water', q: 2 });
    await sleep(400);
    const band = A.self!.inv.find(s => s?.id === 'bandage')!, wat = B.self!.inv.find(s => s?.id === 'water')!;
    const before = { a: A.invCount('bandage'), aw: A.invCount('water'), b: B.invCount('bandage'), bw: B.invCount('water') };
    const t1 = await A.trade('request', { id: B.playerId }); const t2 = await B.trade('accept', { id: A.playerId });
    const o1 = await A.trade('offer', { items: [{ uid: band.uid, q: 2 }] }); const o2 = await B.trade('offer', { items: [{ uid: wat.uid, q: 1 }] });
    await sleep(300);
    const ver = A.social?.trade?.ver ?? -1;
    // 잠긴 물자 버리기 시도
    const dropLocked = await A.act({ k: 'drop', uid: band.uid });
    const c1 = await A.trade('confirm', { ver }); const c2 = await B.trade('confirm', { ver });
    await sleep(500);
    const after = { a: A.invCount('bandage'), aw: A.invCount('water'), b: B.invCount('bandage'), bw: B.invCount('water') };
    check('거래 성공: 같은 버전 양쪽 승인, 수량 정확', t1.ok && t2.ok && o1.ok && o2.ok && c1.ok && c2.ok && after.a === before.a - 2 && after.b === before.b + 2 && after.aw === before.aw + 1 && after.bw === before.bw - 1, `${JSON.stringify(before)} → ${JSON.stringify(after)} / ${c2.msg}`);
    check('거래 중 잠긴 물자 버리기 거부', !dropLocked.ok, dropLocked.msg ?? '');
    // 거래 취소
    await A.trade('request', { id: B.playerId }); await B.trade('accept', { id: A.playerId });
    const cancel = await B.trade('cancel');
    const lateConfirm = await A.trade('confirm', { ver: 2 });
    check('거래 취소 후 승인 실패', cancel.ok && !lateConfirm.ok, `${lateConfirm.msg}`);

    // ---------------------------------------------------------------- 5. PvP: 불법 유효타 → 정당방위 → 불법 살해 → 빨간 이름·수배
    await C.debug('qaTpTo', { target: D.playerId, dist: 1.0 });
    note('[tp] C → D 옆 1타일');
    await sleep(300);
    const aimCD = () => Math.atan2(D.stats.y - C.stats.y, D.stats.x - C.stats.x);
    const hpD0 = D.me?.st?.hp ?? 0;
    await C.act({ k: 'attack', aim: aimCD() });
    await sleep(400);
    check('불법 유효타 → 피해자 정당방위 권리 (45초)', (D.me?.st?.hp ?? 0) < hpD0 && (D.social?.rights.mine.some(r => r.id === C.playerId && r.left > 40) ?? false), `hp ${hpD0}→${D.me?.st?.hp} rights=${JSON.stringify(D.social?.rights)}`);
    const hpC0 = C.me?.st?.hp ?? 0;
    await D.act({ k: 'attack', aim: Math.atan2(C.stats.y - D.stats.y, C.stats.x - D.stats.x) });
    await sleep(400);
    const jd = await D.justiceView();
    check('정당방위 반격: 피해 O, 반격자 범죄 0', (C.me?.st?.hp ?? 0) < hpC0 && jd.me.illegalHits === 0 && !(C.social?.rights.mine.length), `C hp ${hpC0}→${C.me?.st?.hp}, D 불법타 ${jd.me.illegalHits}`);
    await D.debug('qaHp', { hp: 2 }); note('[forced] D 체력 2로 낮춤 (qaHp)');
    await sleep(150);
    for (let k = 0; k < 6 && (D.self?.alive ?? true); k++) { await C.act({ k: 'attack', aim: aimCD() }); await sleep(500); }
    await sleep(600);
    const jc = await C.justiceView();
    const lobbyC = (A.log.filter(m => m.t === 'lobby').pop() as any)?.players?.find((p: any) => p.id === C.playerId);
    const snapC = A.ents.find(e => e.k === 'p' && e.i === C.playerId);
    check('불법 살해 → 영구 악명·수배·전국 알림', jc.me.notorious && jc.me.wanted && jc.me.illegalKills === 1 && A.alerts.some(t => /\[수배\]/.test(t)), `C 악명=${jc.me.notorious} 수배=${jc.me.wanted} 알림="${A.alerts.slice(-1)[0]}"`);
    void lobbyC; void snapC;
    // 지도: 수배자 C 는 최근 확인 구역만 (정확 좌표 없음)
    await A.waitFor(m => m.t === 'map' && m.players.some(p => p.id === C.playerId && !!p.wz), 4000, 'wanted zone').catch(() => null);
    const cm = lastMap(A).players.find(p => p.id === C.playerId);
    check('지도: 수배자 최근 확인 구역만 (x/y 없음)', !!cm?.wz && cm.x === undefined && cm.red === 1, JSON.stringify(cm));

    // ---------------------------------------------------------------- 6. 현상금: A 수락 → 처치 → 1회 지급
    const ja = await A.justiceView();
    const ct = ja.wanted.find(w => w.id === C.playerId);
    const selfAcc = ct ? await C.acceptContract(ct.contractId) : { ok: true, msg: 'no contract' };
    const accA = ct ? await A.acceptContract(ct.contractId) : { ok: false, msg: 'no contract' };
    const accB = ct ? await B.acceptContract(ct.contractId) : { ok: false, msg: '' };
    check('계약 수락: 헌터 O / 자기 계정 X', accA.ok && !selfAcc.ok, `${accA.msg} / 자기 "${selfAcc.msg}"`);
    note(`B(같은 판 A 의 파티원, 대상과는 파티 아님) 수락: ${accB.ok ? 'O' : 'X'} ${accB.msg}`);
    await A.party('leave'); // 파티 해제 (유예 30초는 A·B 사이만)
    await A.debug('qaTpTo', { target: C.playerId, dist: 1.0 }); note('[tp] A → C 옆');
    await C.debug('qaHp', { hp: 2 }); note('[forced] C 체력 2');
    await sleep(300);
    for (let k = 0; k < 6 && (C.self?.alive ?? true); k++) { await A.act({ k: 'attack', aim: Math.atan2(C.stats.y - A.stats.y, C.stats.x - A.stats.x) }); await sleep(500); }
    await sleep(600);
    const ja2 = await A.justiceView();
    const paid = ja2.contracts.find(c => c.contractId === ct?.contractId);
    check('현상금 처치 → 1회 지급, 헌터 범죄 0', !!paid && paid.status === 'paid' && ja2.me.points > 0 && ja2.me.illegalKills === 0, `계약 ${JSON.stringify(paid)} 포인트 ${ja2.me.points}`);

    // ---------------------------------------------------------------- 7. 빨간 이름: 사망·재출생·이름 변경 후 유지
    await sleep(21000); // 재출생 대기 20초
    await C.spawn('busan');
    C.send({ t: 'setName', name: '개명한C' });
    await sleep(2500);
    const lobC: any = (A.log.filter(m => m.t === 'lobby').pop() as any)?.players?.find((p: any) => p.id === C.playerId);
    check('빨간 닉네임 유지: 사망·재출생·이름 변경 후', lobC?.notoriety === 'red' && lobC?.name === '개명한C', JSON.stringify(lobC));

    // ---------------------------------------------------------------- 8. 통신망 마비 지도
    const dz = await A.debug('disaster', { id: 'comms', warn: 0, dur: 30 });
    note(`[forced] 통신망 마비 강제 발생 ${JSON.stringify(dz)}`);
    await A.waitFor(m => m.t === 'map' && !!m.comms, 15000, 'comms map').catch(() => null);
    await sleep(2200);
    const mc = lastMap(A) as { players: MapPlayer[]; regionCounts?: Record<string, number> };
    const chatAll = A.waitFor(m => m.t === 'error' && m.code === 'comms', 3000, 'comms chat').then(() => true, () => false);
    A.send({ t: 'chat', ch: 'all', text: '전체 채팅 시험' });
    check('통신망 마비: 지도에 본인만, 집계 없음, 전체 채팅 차단', mc.players.length === 1 && !!mc.players[0].me && !Object.keys(mc.regionCounts ?? {}).length && await chatAll, `players=${mc.players.length} counts=${Object.keys(mc.regionCounts ?? {}).length}`);
    await A.debug('endDisaster', {});
    await A.waitFor(m => m.t === 'map' && !m.comms && m.players.length > 1, 15000, 'comms restored').catch(() => null);
    check('통신망 복구 → 현재 권한으로 지도 재계산', lastMap(A).players.length > 1, `players=${lastMap(A).players.length}`);

    // ---------------------------------------------------------------- 9. 계정 복구·자격 증명 비공개
    const credC = { guestId: C.profile!.guestId, guestKey: C.profile!.guestKey };
    const nProf0 = (await waitHealth(PORT)).profiles;
    const bad = new BotClient(url, '가짜'); await bad.connect();
    bad.send({ t: 'hello', name: '가짜', guestId: credC.guestId, guestKey: 'x'.repeat(32), recover: true });
    const be: any = await bad.waitFor(m => m.t === 'error' || m.t === 'welcome', 4000, 'bad recover');
    const nProf1 = (await waitHealth(PORT)).profiles;
    check('복구 코드 불일치 → 거절, 새 계정 만들지 않음', be.t === 'error' && be.code === 'bad_recovery' && nProf1 === nProf0, `${be.msg} profiles ${nProf0}→${nProf1}`);
    bad.close();
    const rec = new BotClient(url, '다른브라우저'); await rec.connect();
    const w = await rec.hello(credC, true);
    check('복구 코드로 같은 계정 (다른 브라우저)', w.profile.guestId === credC.guestId && w.profile.name === '개명한C', `name=${w.profile.name}`);
    rec.close();
    const allRaw = [...A.rawMaps, ...A.rawSnaps].join('\n') + JSON.stringify(A.log.filter(m => m.t === 'lobby' || m.t === 'justice' || m.t === 'social'));
    check('공개 메시지에 다른 계정 자격 증명 없음', !allRaw.includes(credC.guestKey) && !allRaw.includes(credC.guestId), '');
  } catch (e) {
    check('예외 없이 완료', false, String((e as Error)?.stack || e).slice(0, 400));
  } finally {
    for (const b of bots) { try { b.close(); } catch { /* */ } }
    await stop(srv);
  }

  // ---------------------------------------------------------------- 10. 서버 재시작 후 악명 유지 + 테스트 훅 없는 서버
  try {
    srv = startServer(PORT, dbFile, { SK_TEST_HOOKS: '' });
    const h = await waitHealth(PORT);
    const X = await mkBot(url, '재시작확인'); bots.push(X);
    const dbg = X.waitFor(m => m.t === 'msg' && m.kind === 'system' && m.text.startsWith('[debug]'), 1500, 'debug').then(() => true, () => false);
    await X.createRoom('훅 확인', 'practice', false);
    X.send({ t: 'debug', op: 'stats' } as any);
    check('테스트 훅 없는 서버: debug 무시', !(await dbg), `pid=${h.pid}`);
    X.close();
    // DB 직접 확인 (서버가 연 파일을 읽기 전용으로)
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(dbFile, { readOnly: true });
    const red = db.prepare('SELECT COUNT(*) AS c FROM account_justice WHERE notorious = 1').get() as { c: number };
    const open = db.prepare("SELECT COUNT(*) AS c FROM wanted WHERE ended_at IS NULL").get() as { c: number };
    const v = db.prepare('PRAGMA user_version').get() as { user_version: number };
    db.close();
    check(`서버 재시작: 악명 유지, 이전 수배 종료, 스키마 v${SCHEMA_VERSION}`, red.c >= 1 && open.c === 0 && v.user_version === SCHEMA_VERSION, `악명 ${red.c}, 진행 중 수배 ${open.c}, v${v.user_version}`);
  } catch (e) {
    check('재시작 단계 예외 없음', false, String(e).slice(0, 300));
  } finally {
    await stop(srv);
    fs.rmSync(dbFile, { force: true });
  }
  const fail = results.filter(r => !r.ok).length;
  console.log(`\nPhase 4 스모크: ${results.length - fail}/${results.length} 통과`);
  process.exit(fail ? 1 : 0);
}
main();
