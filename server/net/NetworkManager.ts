// NetworkManager — WebSocket 연결 수명주기, 메시지 검증·라우팅, 지연 측정.
import { netBytes } from '../match/TickStats';
import type { WebSocket } from 'ws';
import type { C2S } from '../../shared/protocol';
import { Conn } from './Conn';
import { parseC2S, parseDebug } from './validate';
import type { MatchManager } from '../match/MatchManager';
import { PersistenceManager, validName } from '../persistence/PersistenceManager';

const MSG_PER_SEC = 60;
const TEST_HOOKS = process.env.SK_TEST_HOOKS === '1';
if (TEST_HOOKS) console.warn('[net] 경고: SK_TEST_HOOKS=1 — 테스트 전용 debug 메시지가 활성화되었습니다 (운영 금지)');
const PING_MS = 3000;

export class NetworkManager {
  conns = new Set<Conn>();
  private byGuest = new Map<string, Conn>();
  private pingTimer: NodeJS.Timeout;

  constructor(private match: MatchManager, private db: PersistenceManager) {
    this.pingTimer = setInterval(() => this.pingAll(), PING_MS);
  }

  accept(ws: WebSocket, ip: string) {
    const conn = new Conn(ws, ip);
    this.conns.add(conn);
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) return;
      conn.bytesIn += data.length; netBytes.in += data.length; netBytes.msgsIn++;
      if (!conn.allowMessage(MSG_PER_SEC)) { if (conn.dropped > 300) conn.close(4008, 'rate limit'); return; }
      const raw = data.toString();
      if (TEST_HOOKS && raw.startsWith('{"t":"debug"')) { // 테스트 전용 (SK_TEST_HOOKS=1), 운영 경로와 분리
        try { const d = parseDebug(raw); if (d && conn.room) conn.room.debug(conn, d); } catch (e) { console.error('[net] debug error', e); }
        return;
      }
      const msg = parseC2S(raw);
      if (!msg) return; // 형식 오류 메시지는 조용히 무시
      try { this.handle(conn, msg); } catch (e) { console.error('[net] handler error', e); }
    });
    ws.on('pong', () => { if (conn.pingSentAt) conn.rtt = Date.now() - conn.pingSentAt; conn.alive = true; });
    ws.on('close', () => this.onClose(conn));
    ws.on('error', () => { /* close 이벤트에서 정리 */ });
  }

  private onClose(conn: Conn) {
    this.conns.delete(conn);
    if (conn.profile && this.byGuest.get(conn.profile.guestId) === conn) this.byGuest.delete(conn.profile.guestId);
    this.match.disconnect(conn);
  }

  private handle(conn: Conn, msg: C2S) {
    if (msg.t === 'ping') {
      // F3 모니터용 실측값: 서버 틱(방), 이 연결의 누적 송수신 바이트
      const tk = conn.room?.tickStats.summary();
      return conn.send({ t: 'pong', c: msg.c, s: Date.now(), ...(tk ? { tk: { hz: tk.hz, avg: tk.tickMs.avg, p95: tk.tickMs.p95, p99: tk.tickMs.p99, max: tk.tickMs.max, snap: tk.snapGapMs.avg } } : {}), bo: conn.bytesOut, bi: conn.bytesIn, ...(conn.room?.sim && conn.room.phase === 'playing' ? { p3: conn.room.sim.phase3Stats() } : {}) });
    }
    if (msg.t === 'hello') return this.hello(conn, msg);
    if (!conn.profile) return conn.send({ t: 'error', msg: '먼저 hello 를 보내야 합니다.', code: 'no_hello' });
    const room = conn.room;
    switch (msg.t) {
      case 'setName': {
        const n = validName(msg.name);
        if (!n) return conn.send({ t: 'error', msg: '닉네임은 2~12자의 한글/영문/숫자/_ 만 가능합니다.', code: 'bad_name' });
        conn.profile.name = n;
        this.db.setName(conn.profile.guestId, n);
        room?.rename(conn, n);
        return conn.send({ t: 'welcome', profile: conn.profile, resumeRoom: this.match.findResumeRoom(conn.profile.guestId) });
      }
      case 'listRooms': return conn.send({ t: 'rooms', rooms: this.match.list() });
      case 'quickMatch': return this.err(conn, this.match.quickMatch(conn));
      case 'createRoom': return this.err(conn, this.match.create(conn, msg.name, msg.mode, msg.isPublic));
      case 'joinRoom':
        return this.err(conn, msg.code ? this.match.joinByCode(conn, msg.code) : this.match.joinById(conn, msg.roomId!));
      case 'leaveRoom': this.match.leave(conn); return conn.send({ t: 'rooms', rooms: this.match.list() });
      case 'setReady': return room?.setReady(conn, msg.ready);
      case 'startGame': return room?.forceStart(conn);
      case 'spawn': return room?.spawn(conn, msg.region, msg.profession);
      case 'act': {
        const ok = conn.allowAct(msg.rid);
        if (ok === 'dup') return; // 같은 rid 재전송은 무시 (첫 결과만 유효)
        if (ok === 'rate') return conn.send({ t: 'actResult', rid: msg.rid, ok: false, msg: '행동 요청이 너무 많습니다.' });
        if (!room) return conn.send({ t: 'actResult', rid: msg.rid, ok: false, msg: '게임 중이 아닙니다.' });
        return room.act(conn, msg.rid, msg.a);
      }
      case 'input': return room?.input(conn, msg);
      case 'chunks': return room?.chunks(conn, msg.keys);
      case 'chat': return room?.chat(conn, msg.ch, msg.text);
      // Phase 4
      case 'party': return room ? room.party(conn, msg.op, msg.id) : conn.send({ t: 'socialResult', op: 'party', ok: false, msg: '방에 있지 않습니다' });
      case 'trade': return room ? room.trade(conn, msg.op, msg) : conn.send({ t: 'socialResult', op: 'trade', ok: false, msg: '방에 있지 않습니다' });
      case 'justice': return room?.justiceMsg(conn, msg.op, msg.contract);
    }
  }

  private hello(conn: Conn, msg: Extract<C2S, { t: 'hello' }>) {
    if (conn.profile) return; // 연결당 1회
    const name = validName(msg.name);
    if (!name) return conn.send({ t: 'error', msg: '닉네임은 2~12자의 한글/영문/숫자/_ 만 가능합니다.', code: 'bad_name' });
    // Phase 4 계정 복구: recover=true 면 guestId·guestKey 가 맞을 때만 그 계정으로, 틀리면 새 계정을 만들지 않고 거절
    const profile = this.db.hello(name, msg.guestId, msg.guestKey, !!msg.recover);
    if (!profile) return conn.send({ t: 'error', msg: '복구 코드가 올바르지 않습니다. (새 계정을 만들면 이전 계정의 기록과 자동으로 연결되지 않습니다)', code: 'bad_recovery' });
    // 같은 계정의 이전 연결은 종료 (재접속 시 캐릭터 인계를 위해)
    const old = this.byGuest.get(profile.guestId);
    if (old && old !== conn) {
      old.send({ t: 'error', msg: '다른 곳에서 같은 계정으로 접속했습니다.', code: 'replaced' });
      this.match.disconnect(old);
      old.close(4000, 'replaced');
    }
    conn.profile = profile;
    this.byGuest.set(profile.guestId, conn);
    conn.send({ t: 'welcome', profile, resumeRoom: this.match.findResumeRoom(profile.guestId) });
  }

  private err(conn: Conn, e: string | null) { if (e) conn.send({ t: 'error', msg: e }); }

  private pingAll() {
    for (const c of this.conns) {
      if (!c.alive) { c.ws.terminate(); continue; } // 이전 ping 에 응답 없음 → 끊김 처리
      c.alive = false;
      c.pingSentAt = Date.now();
      try { c.ws.ping(); } catch { /* ignore */ }
    }
  }

  shutdown() { clearInterval(this.pingTimer); for (const c of this.conns) c.close(1001, 'server shutdown'); }
}
