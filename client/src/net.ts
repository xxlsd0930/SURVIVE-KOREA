// NetworkManager (클라이언트): WebSocket 연결, 게스트 프로필, 자동 재연결, 메시지 분배
import type { C2S, S2C, Profile } from '../../shared/protocol';
import { setState, getState, pushChat, toast } from './store';

type Handler = (m: any) => void;

const PROFILE_KEY = 'sk.profile';
export function loadProfile(): Partial<Profile> {
  try { return JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}'); } catch { return {}; }
}
function saveProfile(p: Profile) { try { localStorage.setItem(PROFILE_KEY, JSON.stringify(p)); } catch { /* */ } }

class Net {
  ws: WebSocket | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private retry = 0;
  private pingTimer: any = null;
  lastPong = 0;
  name = '';
  /** Phase 4 계정 복구: 다음 연결에서 이 자격 증명으로 hello(recover) */
  private pendingRecover: { guestId: string; guestKey: string } | null = null;
  /** F3 모니터용 실측: 핑 기록, 지터(연속 RTT 차이 평균), 서버 틱, 송수신 바이트(서버가 센 값)와 초당 속도 */
  stats = { rtts: [] as number[], jitter: 0, tk: null as null | { hz: number; avg: number; p95: number; p99: number; max: number; snap: number }, bo: 0, bi: 0, boRate: 0, biRate: 0, at: 0, p3: null as null | Record<string, number> };

  connect(name: string) {
    this.name = name;
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    setState({ conn: 'connecting' });
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      setState({ conn: 'open', error: null });
      const p = loadProfile();
      const rc = this.pendingRecover;
      if (rc) this.send({ t: 'hello', name: p.name || this.name || '생존자', guestId: rc.guestId, guestKey: rc.guestKey, recover: true });
      else this.send({ t: 'hello', name: p.name || this.name, guestId: p.guestId, guestKey: p.guestKey });
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.send({ t: 'ping', c: performance.now() }), 2000);
    };
    ws.onmessage = (ev) => {
      let m: S2C;
      try { m = JSON.parse(ev.data); } catch { return; }
      this.dispatch(m);
    };
    ws.onclose = () => {
      clearInterval(this.pingTimer);
      if (this.ws !== ws) return;
      setState({ conn: 'closed', mapPlayers: [], social: null }); // Phase 4: 끊기면 지도에 남은 위치를 지운다
      const delay = Math.min(8000, 500 * 2 ** this.retry++);
      setTimeout(() => this.connect(this.name), delay);
    };
    ws.onerror = () => { /* onclose 에서 처리 */ };
  }

  /**
   * Phase 4: 복구 코드("guestId.guestKey")로 같은 계정 불러오기. 연결을 새로 맺어 hello(recover) 를 보낸다.
   * 서버가 거절하면(bad_recovery) 원래 계정으로 다시 연결한다 — 새 계정을 만들지 않는다.
   */
  recover(code: string): boolean {
    const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{16,64})$/.exec(code.trim());
    if (!m) return false;
    this.pendingRecover = { guestId: m[1], guestKey: m[2] };
    this.retry = 0;
    try { this.ws?.close(); } catch { /* */ }
    return true;
  }

  send(m: C2S) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  on(t: string, h: Handler) {
    if (!this.handlers.has(t)) this.handlers.set(t, new Set());
    this.handlers.get(t)!.add(h);
    return () => this.handlers.get(t)!.delete(h);
  }

  private dispatch(m: S2C) {
    switch (m.t) {
      case 'welcome': {
        if (this.pendingRecover) { this.pendingRecover = null; toast(`계정을 복구했습니다: ${m.profile.name}`); }
        saveProfile(m.profile);
        const st = getState();
        setState({ profile: m.profile, resumeRoom: m.resumeRoom });
        // 게임/로비 중 재연결이면 자동으로 원래 방에 재참가
        if (m.resumeRoom && (st.screen === 'lobby' || st.screen === 'game' || st.screen === 'region') && st.room?.id === m.resumeRoom) {
          this.send({ t: 'joinRoom', roomId: m.resumeRoom });
        }
        break;
      }
      case 'rooms': setState({ rooms: m.rooms }); break;
      case 'lobby': {
        const st = getState();
        const patch: any = { room: m.room, you: m.you, lobbyPlayers: m.players, countdown: m.countdown, genProgress: m.genProgress, resumeRoom: null };
        if (m.room.phase !== 'playing' && m.room.phase !== 'ended' && st.screen !== 'lobby') patch.screen = 'lobby';
        if (m.room.phase === 'ended' && st.screen !== 'ended') { patch.screen = 'ended'; }
        setState(patch);
        break;
      }
      case 'pong': {
        const now = performance.now();
        const rtt = now - m.c;
        this.lastPong = now;
        const st = this.stats;
        st.rtts.push(rtt); if (st.rtts.length > 30) st.rtts.shift();
        let j = 0; for (let i = 1; i < st.rtts.length; i++) j += Math.abs(st.rtts[i] - st.rtts[i - 1]);
        st.jitter = st.rtts.length > 1 ? j / (st.rtts.length - 1) : 0;
        if (m.tk) st.tk = m.tk;
        st.p3 = m.p3 ?? null;
        if (typeof m.bo === 'number' && typeof m.bi === 'number') {
          if (st.at && now > st.at) { const sec = (now - st.at) / 1000; st.boRate = (m.bo - st.bo) / sec; st.biRate = (m.bi - st.bi) / sec; }
          st.bo = m.bo; st.bi = m.bi; st.at = now;
        }
        if (Math.round(rtt) !== getState().ping) setState({ ping: Math.round(rtt) });
        break;
      }
      case 'msg':
        if (m.kind === 'chat' || m.kind === 'system') pushChat({ kind: m.kind, text: m.text, from: m.from, ch: m.ch });
        else if (m.kind === 'alert') { pushChat({ kind: m.kind, text: m.text }); toast(m.text); }
        break;
      case 'error':
        setState({ error: m.msg });
        toast(m.msg);
        if (m.code === 'bad_recovery') { this.pendingRecover = null; try { this.ws?.close(); } catch { /* 원래 계정으로 재연결 */ } }
        break;
      case 'map':
        setState({ mapPlayers: m.players, regionCounts: m.regionCounts, mapComms: !!m.comms });
        break;
      // ---- Phase 4 ----
      case 'social': {
        const prev = getState().social;
        const patch: any = { social: m.s, socialAt: performance.now() };
        // 파티가 바뀌면 다음 지도 메시지 전까지 남은 다른 사람 좌표를 지운다 (현재 권한으로 다시 계산될 때까지)
        if ((prev?.party?.id ?? null) !== (m.s.party?.id ?? null) || (prev?.party?.members.length ?? 0) !== (m.s.party?.members.length ?? 0)) patch.mapPlayers = getState().mapPlayers.filter(p => p.me);
        setState(patch);
        break;
      }
      case 'justice': setState({ justice: m.s }); break;
      case 'socialResult': if (m.msg) toast(m.msg); break;
      case 'death': setState({ mapPlayers: [] }); break; // 사망: 지도에 남은 위치를 지운다 (서버가 곧 새 권한으로 다시 보냄)
      case 'disasters': {
        const prev = getState().disasters;
        const old = new Map((prev?.list ?? []).map(d => [d.id, d]));
        const list = m.list.map(d => (d.cells || !old.get(d.id)?.cells ? d : { ...d, cells: old.get(d.id)!.cells }));
        const commsOn = m.flags.comms && !prev?.flags.comms;
        setState({ disasters: { time: m.time, recvAt: performance.now(), list, al: m.al, flags: m.flags, news: m.news, risk: m.risk ?? {} }, ...(commsOn ? { mapPlayers: getState().mapPlayers.filter(p => p.me), regionCounts: {} } : {}) });
        break;
      }
      case 'sessionEnd':
        setState({ sessionEndReason: m.reason, screen: 'ended', endingDone: true, intro: null, showBrief: false });
        break;
      // ---- Phase 5 ----
      case 'final': setState({ final: m.s }); break;
      case 'outcome': setState({ outcome: m.r, intro: null, showBrief: false, invOpen: false, craftOpen: false, vehMenu: null, showParty: false, showJustice: false, showMap: false, menuOpen: false }); break;
    }
    const hs = this.handlers.get(m.t);
    if (hs) hs.forEach(h => h(m));
  }
}

export const net = new Net();
