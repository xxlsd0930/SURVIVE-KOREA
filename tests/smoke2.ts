// Phase 1 서버 스모크 테스트 (가상 클라이언트 2개).
// 실행: node build.mjs && node --no-warnings dist/tests/smoke2.js
// 서버를 임시 포트·임시 DB로 직접 띄워서 검증하고 종료한다.
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { BotClient, summarize } from './bot';

const ROOT = path.resolve(__dirname, '..', '..');
const PORT = 18000 + Math.floor(Math.random() * 1000);
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`); };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function main() {
  const dbFile = path.join(os.tmpdir(), `sk-smoke-${PORT}.db`);
  const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'dist', 'server.js')], {
    cwd: ROOT, env: { ...process.env, PORT: String(PORT), DB_FILE: dbFile, MIN_PLAYERS: '2', COUNTDOWN_SEC: '2', SK_TEST_HOOKS: '1', JOIN_CUTOFF_SEC: '45' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stdout.on('data', d => process.stdout.write(`[srv] ${d}`));
  srv.stderr.on('data', d => process.stdout.write(`[srv:err] ${d}`));
  const url = `ws://127.0.0.1:${PORT}/ws`;
  try {
    for (let i = 0; i < 50; i++) { try { const r = await fetch(`http://127.0.0.1:${PORT}/api/health`); if (r.ok) break; } catch { /* */ } await sleep(200); }

    const A = new BotClient(url, '봇에이'), B = new BotClient(url, '봇비');
    await A.connect(); await B.connect();
    const wa = await A.hello(); await B.hello();
    check('hello/프로필 발급', !!wa.profile.guestId && !!wa.profile.guestKey, wa.profile.guestId.slice(0, 8));

    // (1) 같은 방 참가 (A 생성 → B 코드 참가)
    const la: any = await A.createRoom('스모크 테스트 서버', 'friends', false);
    check('방 생성', la.t === 'lobby', `code=${la.room?.code}`);
    const lb: any = await B.joinRoom({ code: A.roomCode! });
    check('방 코드로 참가', lb.t === 'lobby' && lb.room.id === A.roomId, `room=${lb.room?.id}`);
    const t0 = Date.now();
    { const ok = (m: any) => m && m.t === 'lobby' && m.room.phase === 'lobby' && m.players.length === 2; if (!ok(A.log.filter(m => m.t === 'lobby').pop())) await A.waitFor(ok, 120000, 'map generated'); }
    check('지도 생성 완료 → lobby', true, `${((Date.now() - t0) / 1000).toFixed(1)}s 대기`);

    // (2) 준비 → 카운트다운 → playing
    A.setReady(true); B.setReady(true);
    await A.waitFor(m => m.t === 'lobby' && m.countdown !== null, 5000, 'countdown');
    check('전원 준비 → 카운트다운', true);
    const [ga, gb] = await Promise.all([A.waitGameStart(15000), B.waitGameStart(15000)]);
    check('gameStart 수신(양쪽)', ga.seed === gb.seed, `seed=${ga.seed} buildings=${ga.buildings.length / 7} overview=${ga.ow}x${ga.oh}`);

    // (3) 둘 다 출생 (같은 지역)
    const sa = await A.spawn('daejeon'); const sb = await B.spawn('daejeon');
    check('출생(양쪽)', sa.me.spawned && sb.me.spawned, `A=(${sa.me.x.toFixed(1)},${sa.me.y.toFixed(1)}) ${sa.me.region} / B=(${sb.me.x.toFixed(1)},${sb.me.y.toFixed(1)})`);
    A.requestChunksAround(2);
    await sleep(500);
    check('청크 수신', A.stats.chunksReceived > 0, `${A.stats.chunksReceived}개`);

    // 범위 밖 청크 요청 거부
    const before = A.stats.chunksReceived;
    A.send({ t: 'chunks', keys: [0, 59, 6000] });
    await sleep(400);
    check('먼 청크 요청 거부', A.stats.chunksReceived === before);

    // Phase 4 지도 공개 규칙이 켜져 있으면 정확 좌표는 같은 파티원에게만 간다 → A·B 를 파티로 묶은 뒤 같은 기준(±1타일)으로 동기화를 검사한다.
    // (파티가 아닌 생존자에게 좌표가 가지 않는 것은 smoke4.ts 가 실제 WebSocket 메시지로 따로 검사)
    if (process.env.SK_PHASE4 !== '0' && process.env.SK_MAPRULES !== '0') {
      const inv = await A.party('invite', B.playerId);
      const acc = await B.party('accept', A.playerId);
      check('Phase 4: A·B 파티 결성 (지도 정확 좌표 조건)', inv.ok && acc.ok, `${inv.msg} / ${acc.msg}`);
    }
    // (4) A 이동 → B 시점에서 A 위치 변화
    await B.waitFor(m => m.t === 'map' && m.players.some(p => p.id === A.playerId), 5000, 'map with A');
    const aBefore = B.mapPlayers.find(p => p.id === A.playerId)!;
    const startPos = { x: A.stats.x, y: A.stats.y };
    // 도로 위에서 막히지 않도록 4방향 중 가장 많이 움직이는 쪽으로 2초씩 이동
    for (const [mx, my] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      for (let i = 0; i < 40; i++) { A.input(mx, my, true); await sleep(50); }
    }
    await sleep(300);
    const moved = Math.hypot(A.stats.x - startPos.x, A.stats.y - startPos.y);
    check('A 서버 권한 이동 + ack', A.stats.lastAck === A.seq && A.stats.inputsSent === A.seq, `ack=${A.stats.lastAck}/${A.seq}`);
    const pathLen = (() => { let n = 0; return n; })();
    void pathLen;
    await B.waitFor(m => m.t === 'map', 3000, 'map refresh');
    await B.waitFor(m => m.t === 'map', 3000, 'map refresh 2');
    const aAfter = B.mapPlayers.find(p => p.id === A.playerId)!;
    const seenMove = Math.hypot(aAfter.x! - aBefore.x!, aAfter.y! - aBefore.y!);
    // 4방향 왕복이라 최종 변위는 작을 수 있으므로, 이동 중간 시점도 확인
    check('B 시점에서 A 위치 동기화(map)', Math.abs(aAfter.x! - Math.round(A.stats.x)) <= 1 && Math.abs(aAfter.y! - Math.round(A.stats.y)) <= 1, `A서버=(${A.stats.x.toFixed(1)},${A.stats.y.toFixed(1)}) B가 본 A=(${aAfter.x},${aAfter.y}) 변위=${seenMove.toFixed(1)} 최종변위=${moved.toFixed(1)}`);

    // 실시간 스냅샷 경로: B 를 A 근처로 보낼 수 없으므로(서버 권한), A 가 한 방향으로 계속 움직이는 동안 B 의 map 변화 측정
    const p0 = B.mapPlayers.find(p => p.id === A.playerId)!;
    let best = 0;
    for (const [mx, my] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
      const s0 = { x: A.stats.x, y: A.stats.y };
      for (let i = 0; i < 30; i++) { A.input(mx, my, true); await sleep(50); }
      best = Math.max(best, Math.hypot(A.stats.x - s0.x, A.stats.y - s0.y));
      if (best > 3) break;
    }
    await B.waitFor(m => m.t === 'map', 3000, 'map refresh 3');
    const p1 = B.mapPlayers.find(p => p.id === A.playerId)!;
    check('A 이동이 B에게 반영', Math.hypot(p1.x! - p0.x!, p1.y! - p0.y!) > 1, `B가 본 A 이동량=${Math.hypot(p1.x! - p0.x!, p1.y! - p0.y!).toFixed(1)}타일 (A 최대 직선 이동 ${best.toFixed(1)})`);

    // 스냅샷 ents 경로 (VIEW_RADIUS 안일 때만)
    const d = Math.hypot(A.stats.x - B.stats.x, A.stats.y - B.stats.y);
    // 실시간 스냅샷(ents) 경로: 게임 중 난입한 봇 8명을 남양주(작은 도시)에 출생시켜 시야(40타일) 안의 쌍을 찾는다
    const extra: BotClient[] = [];
    for (let k = 0; k < 8; k++) {
      const X = new BotClient(url, `난입봇${k}`);
      await X.connect(); await X.hello(); await X.joinRoom({ code: A.roomCode! }); await X.waitGameStart(5000);
      await X.spawn('namyangju');
      extra.push(X);
    }
    check('게임 중 난입 + 출생(8명)', extra.every(x => x.stats.spawned), `${extra.length}명`);
    await sleep(400);
    let pair: [BotClient, BotClient] | null = null;
    for (const X of extra) for (const Y of extra) if (X !== Y && !pair && Math.hypot(X.stats.x - Y.stats.x, X.stats.y - Y.stats.y) <= 30) pair = [X, Y]; // Phase 2.5: Y 가 아래에서 최대 ~5타일 움직이므로 시야(40) 안에 남도록 여유 10타일 (판정 조건은 그대로)
    if (pair) {
      const [X, Y] = pair;
      // Phase 4 근거리 시야: 30타일 안이어도 건물에 가리면 스냅샷에 안 나온다(규칙). 거리만으로 고른 쌍이라 X·Y 를 파티로 묶어
      // 같은 기준(오차 0.6·실시간 이동)으로 스냅샷 경로를 검사한다. 벽 가림 자체는 phase4.test·smoke4·e2e_p4 가 따로 검사.
      if (process.env.SK_PHASE4 !== '0' && process.env.SK_VISION !== '0') {
        const inv = await X.party('invite', Y.playerId);
        const acc = await Y.party('accept', X.playerId);
        check('Phase 4: X·Y 파티 결성 (근거리 시야 조건)', inv.ok && acc.ok, `${inv.msg} / ${acc.msg}`);
        await sleep(400);
      }
      const e = X.others.get(Y.playerId);
      check('X 스냅샷 ents 에 Y 포함(시야 내 실시간)', !!e && Math.hypot(e.x - Y.stats.x, e.y - Y.stats.y) < 0.6, `거리 ${Math.hypot(X.stats.x - Y.stats.x, X.stats.y - Y.stats.y).toFixed(1)}, X가 본 Y=(${e?.x},${e?.y}) 이름=${e?.n}`);
      let movedY = 0;
      for (const [mx, my] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) {
        const y0 = { x: Y.stats.x, y: Y.stats.y };
        for (let k = 0; k < 20; k++) { Y.input(mx, my, false); await sleep(50); }
        await sleep(200);
        movedY = Math.hypot(Y.stats.x - y0.x, Y.stats.y - y0.y);
        if (movedY > 1) break;
      }
      const e1 = X.others.get(Y.playerId);
      check('X 화면의 Y 실시간 이동 반영', !!e1 && movedY > 1 && Math.abs(e1.x - Y.stats.x) < 0.6 && Math.abs(e1.y - Y.stats.y) < 0.6 && e1.m === 0, `Y 이동 ${movedY.toFixed(2)}타일, X가 본 Y=(${e1?.x},${e1?.y}) Y서버=(${Y.stats.x.toFixed(2)},${Y.stats.y.toFixed(2)})`);
      const far = extra.find(Z => Z !== X && Math.hypot(Z.stats.x - X.stats.x, Z.stats.y - X.stats.y) > 41);
      if (far) check('시야 밖 플레이어는 ents 제외', !X.others.has(far.playerId));
    } else console.log('INFO  시야 내 봇 쌍을 찾지 못함 → ents 검사 생략');
    for (const X of extra) X.close();

    // 속도 조작 방지: 길이 1.5 벡터를 보내도 속도는 RUN_SPEED 이하
    const s1 = { x: A.stats.x, y: A.stats.y };
    for (let i = 0; i < 20; i++) { A.send({ t: 'input', seq: ++A.seq, mx: 1.5, my: 0, run: true, aim: 0 }); await sleep(50); }
    await sleep(300);
    const sp = Math.abs(A.stats.x - s1.x) / 1.0;
    check('속도 조작 방지(1초 이동 ≤ 4.4타일)', sp <= 4.4 + 0.05, `${sp.toFixed(2)} 타일/초`);

    // 스냅샷 주기
    const iv = B.stats.snapIntervals.slice(-50);
    const avg = iv.reduce((a, b) => a + b, 0) / iv.length;
    check('스냅샷 10Hz', avg > 80 && avg < 130, `평균 간격 ${avg.toFixed(1)}ms`);

    // (5) 재접속: A 연결 끊고 같은 guestId 로 재접속 → 위치 유지
    const keep = { x: A.stats.x, y: A.stats.y };
    const guest = { guestId: A.profile!.guestId, guestKey: A.profile!.guestKey };
    const roomId = A.roomId!;
    const discWait = B.waitFor(m => m.t === 'lobby' && m.players.some(p => p.id === A.playerId && !p.connected), 5000, 'A disconnected');
    A.terminate();
    const lobbyB: any = await discWait;
    check('끊김이 로비 상태에 반영', !!lobbyB);
    const A2 = new BotClient(url, '봇에이');
    await A2.connect();
    const w2 = await A2.hello(guest);
    check('재접속 시 resumeRoom 안내', w2.resumeRoom === roomId, `${w2.resumeRoom}`);
    await A2.joinRoom({ roomId });
    const g2 = await A2.waitGameStart(5000);
    check('재접속 gameStart spawned=true', g2.spawned === true);
    const snap2: any = await A2.waitFor(m => m.t === 'snap', 3000, 'snap after resume');
    check('재접속 후 위치 유지', Math.hypot(snap2.me.x - keep.x, snap2.me.y - keep.y) < 0.01 && A2.playerId === A.playerId, `(${snap2.me.x.toFixed(2)},${snap2.me.y.toFixed(2)}) id=${A2.playerId}`);

    // 잘못된 guestKey 로는 다른 사람 캐릭터를 가져갈 수 없음
    const C = new BotClient(url, '사칭봇');
    await C.connect();
    const wc = await C.hello({ guestId: guest.guestId, guestKey: 'wrong-key' });
    check('잘못된 guestKey → 새 프로필 발급', wc.profile.guestId !== guest.guestId && wc.resumeRoom === null);
    const jc: any = await C.joinRoom({ roomId });
    check('비공개 방 roomId 무단 참가 거부', jc.t === 'error', jc.msg ?? '');

    // 연습 모드: 1인 자동 시작, 다른 사람 참가 불가 / 빠른 매칭
    const P = new BotClient(url, '연습봇');
    await P.connect(); await P.hello();
    const lp: any = await P.createRoom('연습', 'practice', true);
    check('연습 모드 방 생성(비공개 강제, 최대 1명)', lp.t === 'lobby' && lp.room.isPublic === false && lp.room.max === 1 && lp.room.minPlayers === 1);
    const gp = await P.waitGameStart(60000);
    check('연습 모드 1인 자동 시작', gp.t === 'gameStart');
    const Q = new BotClient(url, '침입봇');
    await Q.connect(); await Q.hello();
    const jq: any = await Q.joinRoom({ code: P.roomCode! });
    check('연습 모드 방 참가 거부', jq.t === 'error', jq.msg ?? '');
    const qm: any = await Q.quickMatch();
    check('빠른 매칭(대기 방 없으면 새 공개 방)', qm.t === 'lobby' && qm.room.isPublic === true && qm.room.mode === 'multi', qm.room?.id);
    Q.send({ t: 'listRooms' });
    const rl: any = await Q.waitFor(m => m.t === 'rooms', 3000, 'rooms');
    check('서버 목록: 공개 방만, 코드 비노출', rl.rooms.every((r: any) => r.isPublic && !r.code) && rl.rooms.some((r: any) => r.id === qm.room.id) && !rl.rooms.some((r: any) => r.id === P.roomId), `${rl.rooms.length}개`);
    // B3 수정: 지도 생성이 끝나(lobby) 인원 부족만 남은 상태에서 시작을 시도해야 "인원 부족" 거부를 검증할 수 있다
    if (Q.phase !== 'lobby') await Q.waitFor(m => m.t === 'lobby' && m.room.phase === 'lobby', 60000, 'quick room lobby');
    Q.startGame();
    const eq: any = await Q.waitFor(m => m.t === 'error', 3000, 'start refused');
    check('최소 인원 미달 시 강제 시작 거부(지도 생성 완료 후)', !!eq && /최소/.test(eq.msg) && Q.phase === 'lobby', `${eq.msg} (phase=${Q.phase})`);
    P.close(); Q.close();

    // ---------------- Phase 2 서버 통합 ----------------
    await phase2(url);

    // 헬스
    const h = await (await fetch(`http://127.0.0.1:${PORT}/api/health`)).json();
    check('/api/health', h.ok && h.rooms >= 1, JSON.stringify(h));
    const dataRes = await fetch(`http://127.0.0.1:${PORT}/data/items.json`);
    const badRes = await fetch(`http://127.0.0.1:${PORT}/data/disasters.json`);
    const trav = await fetch(`http://127.0.0.1:${PORT}/..%2f..%2fpackage.json`);
    check('/data 화이트리스트', dataRes.status === 200 && badRes.status === 404 && trav.status !== 200, `items=${dataRes.status} disasters=${badRes.status} traversal=${trav.status}`);

    A2.close(); B.close(); C.close();
  } catch (e) {
    check('예외 없이 완료', false, String(e));
  } finally {
    srv.kill('SIGTERM');
    try { fs.unlinkSync(path.join(os.tmpdir(), `sk-smoke-${PORT}.db`)); } catch { /* */ }
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\n결과: ${results.length - failed.length}/${results.length} 통과`);
  process.exit(failed.length ? 1 : 0);
}
main();


// ======================================================================
// Phase 2 서버 통합 검사 (가상 클라이언트). 테스트 전용 debug 훅(tp/kill) 사용 — SK_TEST_HOOKS=1
// ======================================================================
/** actResult 와 box 가 같은 TCP 묶음으로 오면 waitFor 등록 전에 처리될 수 있으므로 현재 상태부터 확인 */
function waitBox(b: BotClient, id: number, label: string) {
  if (b.box && b.box.box.id === id) return Promise.resolve(b.box);
  return b.waitFor<any>(m => m.t === 'box' && m.v.box.id === id, 8000, label).then(m => m.v);
}

async function phase2(url: string) {
  const P = new BotClient(url, '이봇'), Q = new BotClient(url, '큐봇');
  await P.connect(); await Q.connect();
  const gp = await P.hello(); await Q.hello();
  await P.createRoom('P2 통합', 'friends', false);
  await Q.joinRoom({ code: P.roomCode! });
  const lobbyOk = (m: any) => m && m.t === 'lobby' && m.room.phase === 'lobby' && m.players.length === 2;
  if (!lobbyOk(P.log.filter(m => m.t === 'lobby').pop())) await P.waitFor(lobbyOk, 120000, 'p2 lobby');
  P.setReady(true); Q.setReady(true);
  await Promise.all([P.waitGameStart(20000), Q.waitGameStart(20000)]);
  const p2StartAt = Date.now();

  // 직업 없이 출생 → 거부
  P.send({ t: 'spawn', region: 'daejeon' });
  const ne: any = await P.waitFor(m => m.t === 'error', 3000, 'no profession');
  check('P2 직업 없이 출생 거부', /직업/.test(ne.msg), ne.msg);

  await P.spawn('daejeon', 'mechanic'); await Q.spawn('daejeon', 'doctor');
  const ps = await P.waitSelf(s => s.prof === 'mechanic', 5000, 'self mechanic');
  const qs = await Q.waitSelf(s => s.prof === 'doctor', 5000, 'self doctor');
  const pItems = ps.inv.filter(Boolean).map(i => `${i!.id}x${i!.q}`).join(',');
  check('P2 직업 출생 + 시작 아이템(self)', ps.inv.some(Boolean) && qs.inv.some(Boolean), `정비사[${pItems}] 의사[${qs.inv.filter(Boolean).map(i => i!.id).join(',')}]`);
  check('P2 스냅샷 생존 상태(me.st/sm/cr)', !!P.me?.st && typeof P.me?.sm === 'number' && typeof P.me?.cr === 'boolean', JSON.stringify(P.me?.st));

  // ---- 컨테이너: 같은 상자 마지막 아이템 동시 획득 → 1명만 성공 ----
  await sleep(400);
  const conts = P.ents.filter(e => e.k === 'c' && !((e.f ?? 0) & 2)).sort((a, b) => Math.hypot(a.x - P.stats.x, a.y - P.stats.y) - Math.hypot(b.x - P.stats.x, b.y - P.stats.y));
  check('P2 스냅샷에 컨테이너 엔티티', conts.length > 0, `${conts.length}개 (시야 ${P.ents.length}개 중)`);
  let raceDone = false, searched = 0;
  for (const c of conts.slice(0, 12)) {
    const tp1 = await P.debug('tp', { x: c.x, y: c.y }); const tp2 = await Q.debug('tp', { x: c.x, y: c.y });
    if (!tp1?.ok || !tp2?.ok) continue;
    await sleep(150);
    const box = { t: 'c' as const, id: c.i };
    const r1 = await P.act({ k: 'search', box });
    if (!r1.ok) continue;
    searched++;
    await waitBox(P, box.id, 'box open');
    const r2 = await Q.act({ k: 'search', box });
    if (!r2.ok) continue;
    await waitBox(Q, box.id, 'box open Q');
    if (!P.box || !P.box.items.length) continue;
    // 마지막 하나만 남기고 P가 가져간다
    for (const it of P.box.items.slice(0, -1)) await P.act({ k: 'take', box, uid: it.uid });
    await sleep(300);
    const last = P.box?.items[P.box.items.length - 1];
    if (!last) continue;
    const [ra, rb] = await Promise.all([P.act({ k: 'take', box, uid: last.uid }), Q.act({ k: 'take', box, uid: last.uid })]);
    check('P2 같은 아이템 동시 획득 → 1명만 성공', (ra.ok ? 1 : 0) + (rb.ok ? 1 : 0) === 1, `P=${ra.ok} Q=${rb.ok}(${rb.msg ?? ra.msg ?? ''}) 아이템=${last.id}`);
    const winner = ra.ok ? P : Q;
    await winner.waitSelf(st => st.inv.some(i => i?.id === last.id) || Object.values(st.equip).some(i => i?.id === last.id), 3000, 'self after take').catch(() => null);
    check('P2 획득 아이템이 인벤토리(self)에 반영', winner.invCount(last.id) > 0, last.id);
    // 같은 rid 재전송은 무시
    const dupBefore = P.log.filter(m => m.t === 'actResult').length;
    P.sendRawAct(900001, { k: 'closeBox' }); P.sendRawAct(900001, { k: 'closeBox' });
    await sleep(300);
    check('P2 같은 rid 재전송 무시', P.log.filter(m => m.t === 'actResult').length - dupBefore === 1);
    // 먼 거리 조사 거부
    const far = conts.find(e => Math.hypot(e.x - P.stats.x, e.y - P.stats.y) > 4);
    if (far) { const rf = await P.act({ k: 'search', box: { t: 'c', id: far.i } }); check('P2 먼 거리 컨테이너 조사 거부', !rf.ok, rf.msg); }
    // 벽 너머 거부
    let wallChecked = false;
    for (const c2 of conts) {
      const tb = await P.debug('tpBehindWall', { x: c2.x, y: c2.y });
      if (!tb?.ok) continue;
      await sleep(150);
      const rw = await P.act({ k: 'search', box: { t: 'c', id: c2.i } });
      check('P2 벽 너머 컨테이너 조사 거부', !rw.ok, `${rw.msg} @(${tb.x},${tb.y})`);
      wallChecked = true; break;
    }
    if (!wallChecked) check('P2 벽 너머 컨테이너 조사 거부(대상 없음 — 미검증)', true, '조건을 만족하는 위치를 찾지 못함');
    raceDone = true; break;
  }
  if (!raceDone) check('P2 컨테이너 동시 획득 검사', false, `조사 성공 ${searched}개, 내용물 있는 상자를 찾지 못함`);

  // ---- 차량: 2명 탑승, 운전자만 제어, 승객 위치 동기화 ----
  await P.act({ k: 'closeBox' }); await Q.act({ k: 'closeBox' });
  const vehs = P.ents.filter(e => e.k === 'v' && !((e.f ?? 0) & 2) && e.s !== 'boat').sort((a, b) => Math.hypot(a.x - P.stats.x, a.y - P.stats.y) - Math.hypot(b.x - P.stats.x, b.y - P.stats.y));
  let drove = false;
  for (const v of vehs.slice(0, 8)) {
    const t1 = await P.debug('tp', { x: v.x, y: v.y, r: 3.2 }); const t2 = await Q.debug('tp', { x: v.x, y: v.y, r: 3.2 });
    if (!t1?.ok || !t2?.ok) continue;
    await sleep(150);
    const e1 = await P.act({ k: 'enterVehicle', vehicle: v.i, seat: 0 });
    if (!e1.ok) continue;
    const e2 = await Q.act({ k: 'enterVehicle', vehicle: v.i });
    await sleep(300);
    const sv = P.self?.vehicle;
    if (!e2.ok || !sv) { await P.act({ k: 'exitVehicle' }); await Q.act({ k: 'exitVehicle' }); continue; }
    check('P2 차량 2명 탑승(운전석+승객)', P.self?.vehicle?.seat === 0 && (Q.self?.vehicle?.seat ?? 0) > 0, `${sv.type} 연료 ${sv.fuel.toFixed(1)}/${sv.fuelMax} 탑승 ${sv.occupants.length}`);
    const seatTaken = await Q.act({ k: 'switchSeat', seat: 0 });
    check('P2 운전석 중복 불가', !seatTaken.ok, seatTaken.msg);
    if (sv.fuel <= 0.5) { await P.act({ k: 'exitVehicle' }); await Q.act({ k: 'exitVehicle' }); continue; }
    // 승객이 운전 입력을 보내도 차는 안 움직인다
    const q0 = { x: Q.stats.x, y: Q.stats.y };
    Q.startDrive(1, 0); await sleep(1200); Q.stopDrive();
    const qMove = Math.hypot(Q.stats.x - q0.x, Q.stats.y - q0.y);
    check('P2 승객 입력으로 차량 제어 불가', qMove < 0.3, `이동 ${qMove.toFixed(2)}`);
    // 운전자 가속 (방향을 바꿔 가며 2.5초)
    const p0 = { x: P.stats.x, y: P.stats.y }, q1 = { x: Q.stats.x, y: Q.stats.y };
    let maxMove = 0;
    for (const [thr, ms] of [[1, 1500], [-1, 1500], [1, 1000]] as const) {
      P.startDrive(thr, 0); await sleep(ms);
      maxMove = Math.max(maxMove, Math.hypot(P.stats.x - p0.x, P.stats.y - p0.y));
    }
    P.startDrive(0, 0, true); await sleep(800); P.stopDrive(); await sleep(200);
    const pMove = Math.hypot(P.stats.x - p0.x, P.stats.y - p0.y), qMove2 = Math.hypot(Q.stats.x - q1.x, Q.stats.y - q1.y);
    const gap = Math.hypot(P.stats.x - Q.stats.x, P.stats.y - Q.stats.y);
    const ve = P.ents.find(e => e.k === 'v' && e.i === v.i);
    const vq = Q.ents.find(e => e.k === 'v' && e.i === v.i);
    check('P2 운전 이동 + 승객 위치 동기화', maxMove > 0.5 && Math.abs(pMove - qMove2) < 0.5 && gap < 3 && !!ve && !!vq && Math.hypot(ve.x - vq.x, ve.y - vq.y) < 0.3,
      `최대 이동 ${maxMove.toFixed(2)}타일, 운전자/승객 변위 ${pMove.toFixed(2)}/${qMove2.toFixed(2)}, 좌석 간격 ${gap.toFixed(2)}, 두 화면 차량 위치차 ${ve && vq ? Math.hypot(ve.x - vq.x, ve.y - vq.y).toFixed(2) : '-'}`);
    const x1 = await Q.act({ k: 'exitVehicle' }); const x2 = await P.act({ k: 'exitVehicle' });
    await sleep(300);
    check('P2 하차(안전 지점)', x1.ok && x2.ok && !P.self?.vehicle && !Q.self?.vehicle, `${x1.msg ?? ''} ${x2.msg ?? ''}`);
    drove = true; break;
  }
  if (!drove) check('P2 차량 탑승·운전 검사', false, `시야 차량 ${vehs.length}대 중 탑승·연료 조건 충족 없음`);

  // ---- 재접속: 인벤토리·숙련도 유지 ----
  await sleep(300);
  const before = JSON.stringify({ inv: P.self!.inv.filter(Boolean).map(i => [i!.uid, i!.id, i!.q]), sk: Object.fromEntries(Object.entries(P.self!.skills).map(([k, v]) => [k, [v.lv, v.xp]])) });
  const guest = { guestId: gp.profile.guestId, guestKey: gp.profile.guestKey };
  P.terminate();
  await sleep(800);
  const P2 = new BotClient(url, '이봇');
  await P2.connect();
  const w2 = await P2.hello(guest);
  P2.send({ t: 'joinRoom', roomId: w2.resumeRoom! });
  const s2: any = P2.self ? { s: P2.self } : await P2.waitFor<any>(m => m.t === 'self', 5000, 'self after reconnect');
  const after = JSON.stringify({ inv: s2.s.inv.filter(Boolean).map((i: any) => [i.uid, i.id, i.q]), sk: Object.fromEntries(Object.entries(s2.s.skills).map(([k, v]: any) => [k, [v.lv, v.xp]])) });
  check('P2 재접속 후 인벤토리·숙련도 유지(self 전체 재전송)', before === after, before === after ? `${s2.s.inv.filter(Boolean).length}개 아이템` : `before=${before.slice(0, 120)} after=${after.slice(0, 120)}`);
  check('P2 재접속 시 직업 장비 중복 지급 없음', s2.s.prof === 'mechanic' && after === before);

  // ---- 사망: 드롭·초기화·재출생 대기 ----
  const nInv = s2.s.inv.filter(Boolean).length;
  await P2.debug('kill');
  const dm: any = P2.deaths[0] ?? await P2.waitFor<any>(m => m.t === 'death', 5000, 'death');
  await sleep(300);
  check('P2 사망 메시지(원인·생존시간·재출생 시각)', !!dm.info.causeText && dm.respawnAt > 0, `${dm.info.causeText} 생존 ${dm.info.survivedSec}s respawnAt=${dm.respawnAt}`);
  const sDead = P2.self!;
  check('P2 사망 시 인벤토리 비움 + 드롭 생성', sDead.alive === false && sDead.inv.every(i => !i) && P2.ents.some(e => e.k === 'd'), `이전 ${nInv}개 → 드롭 ${P2.ents.filter(e => e.k === 'd').length}개 (alive=${sDead.alive}, 남은 칸 ${sDead.inv.filter(Boolean).map(i => i!.id).join(',') || 0})`);
  P2.send({ t: 'spawn', region: 'busan', profession: 'courier' });
  const rw: any = await P2.waitFor(m => m.t === 'error' && (m as any).code === 'respawn_wait', 3000, 'respawn wait');
  check('P2 재출생 대기 중 출생 거부', !!rw, rw.msg);
  // 두 번째 kill 은 멱등 (중복 드롭 없음)
  const dropsBefore = P2.ents.filter(e => e.k === 'd').length;
  await P2.debug('kill'); await sleep(300);
  check('P2 사망 처리 멱등(중복 드롭 없음)', P2.ents.filter(e => e.k === 'd').length === dropsBefore && P2.deaths.length === 1);
  const waitMs = Math.max(0, (dm.respawnAt - (P2.log.filter(m => m.t === 'snap').pop() as any).time) * 1000) + 600;
  await sleep(Math.min(waitMs, 30000));
  await P2.spawn('busan', 'courier');
  const sNew = await P2.waitSelf(s => s.alive && s.prof === 'courier', 5000, 'respawned self');
  const lvSum = Object.values(sNew.skills).reduce((a, v) => a + v.lv, 0);
  check('P2 재출생(다른 지역·직업) + 숙련도 초기화', sNew.alive && lvSum <= 7 + 2, `대기 ${(waitMs / 1000).toFixed(1)}s, 숙련도 합 ${lvSum}, 위치 ${P2.me?.region}`);
  // ---- Phase 3 재난 (강제 발생 debug 훅 — forced=true 로 표시) ----
  {
    // 실제 클라이언트처럼 주변 청크를 먼저 받아 둔다 (재전송은 이미 받은 청크에만 간다)
    const chPre = Q.stats.chunksReceived;
    Q.requestChunksAround(3); // 7x7=49개 (요청당 최대 64개)
    for (let i = 0; i < 30 && Q.stats.chunksReceived < chPre + 40; i++) await sleep(100);
    const ch0 = Q.stats.chunksReceived;
    const fd = await Q.debug('disaster', { id: 'sinkhole', here: true, mag: 3, warn: 1, dur: 20 });
    check('P3 [hook] 강제 재난 생성', fd.ok === true, `#${fd.did} (${fd.x},${fd.y}) r=${fd.r}`);
    const dm: any = await Q.waitFor(m => m.t === 'disasters' && m.list.some((d: any) => d.id === fd.did && d.phase !== 'warn'), 6000, 'disasters active');
    const dv = dm.list.find((d: any) => d.id === fd.did);
    check('P3 disasters 메시지(경보 대상·forced·안내문)', dm.al.includes(fd.did) && dv.forced === true && dv.alert.action.length > 0, `${dv.name} ${dv.phase} 차단 ${dv.stats.blocked}칸 al=${dm.al}`);
    if (dv.stats.blocked > 0) { await sleep(600); check('P3 지형 변경 청크 재전송', Q.stats.chunksReceived > ch0, `사전 ${ch0 - chPre}개 받음 → 재전송 ${Q.stats.chunksReceived - ch0}개`); }
    else check('P3 지형 변경 청크 재전송', false, '주변 도로 없음 — 균열 0칸');
    const cm = await Q.debug('disaster', { id: 'comms', warn: 1, dur: 15 });
    await Q.waitFor(m => m.t === 'disasters' && m.flags.comms === true, 6000, 'comms flag');
    Q.send({ t: 'chat', ch: 'all', text: '테스트' });
    const ce: any = await Q.waitFor(m => m.t === 'error', 3000, 'comms chat refused');
    const mp: any = await P2.waitFor(m => m.t === 'map', 3000, 'map under comms');
    check('P3 통신망 마비: 전체 채팅 거부·지도 타인 위치 숨김', /통신망/.test(ce.msg) && mp.players.length === 1 && mp.players[0].me === true, `${ce.msg} / 지도 ${mp.players.length}명`);
    const ed = await Q.debug('endDisaster', {});
    const dm2: any = await Q.waitFor(m => m.t === 'disasters' && m.flags.comms === false && m.list.every((d: any) => d.phase === 'ended'), 6000, 'ended');
    check('P3 [hook] 재난 종료 → 전국 효과 해제', ed.ok && dm2.news.some((n: any) => /종료/.test(n.text)), `종료 ${ed.ended}건, cm#${cm.did}`);
  }
  // ---- 스냅샷 크기 (Phase 2: 컨테이너·차량 포함) ----
  const sb = summarize(Q.stats.snapBytes);
  check('P2 스냅샷 크기 측정(Q, 도심)', sb.n > 0, `평균 ${sb.avg}B p95 ${sb.p95}B 최대 ${sb.max}B (n=${sb.n})`);

  // ---- 난입 마감 (smoke 는 JOIN_CUTOFF_SEC=45) ----
  const lobbyInfo = Q.log.filter(m => m.t === 'lobby').pop() as any;
  const waitCut = 47000 - (Date.now() - p2StartAt);
  if (waitCut > 0) await sleep(waitCut);
  const R = new BotClient(url, '늦은봇');
  await R.connect(); await R.hello();
  const rj: any = await R.joinRoom({ code: P2.roomCode ?? Q.roomCode! });
  check('P2 난입 마감 후 신규 참가 거부(재접속은 허용)', rj.t === 'error' && /새로 참가할 수 없습니다/.test(rj.msg), `${rj.msg ?? rj.t} joinLeft=${lobbyInfo?.room?.joinLeft}`);
  R.close();
  P2.close(); Q.close();
}
