// SK_REAL_MAP=1 (실제 지리 데이터 기반 월드) 게임 서버 스모크 테스트
//   node dist/tools/realSmoke.js
// 임시 포트·임시 DB로 서버를 띄우고, 봇 2명이 친구 방에서 시작 → 출생 → 이동 → 서로의 위치 수신을 확인한다.
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { BotClient } from '../tests/bot';
import { ROOT_DIR } from '../server/data';
import { T, TILES } from '../shared/tiles';

const PORT = 18000 + Math.floor(Math.random() * 1000);
const results: { name: string; ok: boolean; detail: string }[] = [];
const check = (name: string, ok: boolean, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? '통과' : '실패'} | ${name} | ${detail}`); };

(async () => {
  const db = path.join(os.tmpdir(), `sk_real_${PORT}.db`);
  const srv = spawn(process.execPath, ['--no-warnings', path.join(ROOT_DIR, 'dist/server.js')], {
    env: { ...process.env, PORT: String(PORT), SK_REAL_MAP: '1', DB_FILE: db, MIN_PLAYERS: '2', COUNTDOWN_SEC: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  srv.stdout.on('data', d => { out += d; }); srv.stderr.on('data', d => { out += d; });
  try {
    await new Promise(r => setTimeout(r, 1500));
    const url = `ws://127.0.0.1:${PORT}/ws`;
    const A = new BotClient(url, '실제지도A'), B = new BotClient(url, '실제지도B');
    await A.connect(); await B.connect(); await A.hello(); await B.hello();
    const t0 = Date.now();
    await A.createRoom('real-map', 'friends', false);
    await B.joinRoom({ code: A.roomCode! });
    // 지도 생성 끝(lobby 단계)까지 대기
    await A.waitFor(m => m.t === 'lobby' && m.room.phase === 'lobby', 120000, 'lobby phase');
    const genSec = (Date.now() - t0) / 1000;
    A.setReady(); B.setReady();
    const gs = await A.waitGameStart(60000); await B.waitGameStart(60000).catch(() => null);
    check('실제 기반 월드 생성 후 게임 시작', true, `방 생성~로비 ${genSec.toFixed(1)}초, 건물 ${gs.buildings.length / 7}개, 개요 ${gs.ow}x${gs.oh}`);
    // 개요 지도에 실제 해안 형태가 반영됐는지: 물 타일 비율
    const ov = Buffer.from(gs.overview, 'base64');
    let water = 0; for (const v of ov) if (TILES[v]?.boat) water++;
    check('개요 지도 바다/육지 구분', water > ov.length * 0.3 && water < ov.length * 0.8, `물 ${(100 * water / ov.length).toFixed(1)}%`);
    const sa = await A.spawn('busan'), sb = await B.spawn('busan');
    check('부산 출생 (A,B)', sa.me.spawned && sb.me.spawned, `A(${sa.me.x.toFixed(1)},${sa.me.y.toFixed(1)}) B(${sb.me.x.toFixed(1)},${sb.me.y.toFixed(1)}) 지명 ${sa.me.region}`);
    A.requestChunksAround(2); B.requestChunksAround(2);
    const x0 = A.stats.x, y0 = A.stats.y;
    A.startWander(true); B.startWander(false);
    await new Promise(r => setTimeout(r, 6000));
    A.stopWander(); B.stopWander();
    await new Promise(r => setTimeout(r, 400));
    const moved = Math.hypot(A.stats.x - x0, A.stats.y - y0);
    check('A 이동(서버 권한)', moved > 1, `이동 ${moved.toFixed(1)}타일, ack ${A.stats.lastAck}/${A.seq}`);
    await B.waitFor(m => m.t === 'map', 5000, 'map');
    const seen = B.mapPlayers.find(p => p.id === A.playerId);
    check('B가 A의 위치 수신(map)', !!seen && Math.hypot((seen.x ?? 1e9) - A.stats.x, (seen.y ?? 1e9) - A.stats.y) < 3, seen ? `오차 ${Math.hypot((seen.x ?? 1e9) - A.stats.x, (seen.y ?? 1e9) - A.stats.y).toFixed(2)}타일` : '없음');
    check('청크 수신', A.stats.chunksReceived > 0, `${A.stats.chunksReceived}개`);
    // 같은 시드로 생성기를 직접 호출해 실제 기반(source='real')인지, 건물 수가 서버가 보낸 것과 같은지 확인
    process.env.SK_REAL_MAP = '1';
    const { generateMap } = await import('../server/world/gen');
    const g = generateMap(gs.seed);
    check('생성기 결과가 실제 기반(source=real)', g.source === 'real' && g.buildings.length === gs.buildings.length / 7, `source=${g.source}, 건물 ${g.buildings.length}`);
    const h = await (await fetch(`http://127.0.0.1:${PORT}/api/health`)).json() as any;
    check('서버 상태', h.ok, `rss ${h.rssMB}MB, 틱 최대 ${h.maxTickMs}ms`);
    A.close(); B.close();
  } catch (e: any) {
    check('예외 없음', false, String(e?.message || e));
    console.log(out.slice(-2000));
  } finally {
    srv.kill('SIGTERM');
    try { fs.rmSync(db, { force: true }); } catch { /* */ }
    const fail = results.filter(r => !r.ok).length;
    console.log(`총 ${results.length}개 중 ${results.length - fail}개 통과`);
    fs.mkdirSync(path.join(ROOT_DIR, 'var'), { recursive: true });
    fs.writeFileSync(path.join(ROOT_DIR, 'var/real_smoke.json'), JSON.stringify(results, null, 1));
    setTimeout(() => process.exit(fail ? 1 : 0), 300);
  }
})();
void T;
