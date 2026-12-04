// 가상 클라이언트 (Node). 실제 브라우저 클라이언트와 같은 프로토콜을 사용한다.
// QA 부하 테스트·스모크 테스트에서 사용. 결과는 "가상 클라이언트" 결과로 구분해 기록할 것.
import WebSocket from 'ws';
import type { C2S, S2C, Profile, EntSnap, MapPlayer, Action, SelfState, BoxView, ProfessionId, MeSnap, SocialState, JusticeState } from '../shared/protocol';

export interface BotStats {
  snaps: number; lastSnapAt: number; snapIntervals: number[]; // ms
  inputsSent: number; lastAck: number; rtt: number[];
  x: number; y: number; spawned: boolean; chunksReceived: number; errors: string[];
  snapBytes: number[]; bytesIn: number;
}

type Pred = (m: S2C) => boolean;

export class BotClient {
  ws!: WebSocket;
  profile: Profile | null = null;
  playerId = 0;
  roomId: string | null = null;
  roomCode: string | null = null;
  phase: string | null = null;
  seq = 0;
  others = new Map<number, EntSnap>();
  mapPlayers: MapPlayer[] = [];
  log: S2C[] = [];
  /** Phase 5: 최종 목표 상태·결과·받은 뉴스 문구 */
  final: Extract<S2C, { t: 'final' }>['s'] | null = null;
  outcome: Extract<S2C, { t: 'outcome' }>['r'] | null = null;
  outcomes: Extract<S2C, { t: 'outcome' }>['r'][] = [];
  news: string[] = [];
  keepLog = true;
  // ---- Phase 2 ----
  self: SelfState | null = null;
  box: BoxView | null = null;
  me: MeSnap | null = null;
  ents: EntSnap[] = [];
  fx: Extract<S2C, { t: 'fx' }>[] = [];
  deaths: Extract<S2C, { t: 'death' }>[] = [];
  toasts: string[] = [];
  // ---- Phase 4 ----
  social: SocialState | null = null;
  justice: JusticeState | null = null;
  alerts: string[] = [];
  /** 원본 문자열 (지도·스냅샷 정확 좌표 유출 검사용, 최근 것만) */
  rawMaps: string[] = [];
  rawSnaps: string[] = [];
  keepRaw = false;
  private rid = 0;
  private actWaiters = new Map<number, (r: { ok: boolean; msg?: string }) => void>();
  private driveTimer: NodeJS.Timeout | null = null;
  stats: BotStats = { snaps: 0, lastSnapAt: 0, snapIntervals: [], inputsSent: 0, lastAck: 0, rtt: [], x: 0, y: 0, spawned: false, chunksReceived: 0, errors: [], snapBytes: [], bytesIn: 0 };
  private waiters: { pred: Pred; resolve: (m: S2C) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }[] = [];
  private moveTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private dir = Math.random() * Math.PI * 2;

  constructor(public url: string, public name: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.on('open', () => resolve());
      this.ws.on('error', reject);
      this.ws.on('message', (d: Buffer) => {
        this.stats.bytesIn += d.length;
        const raw = d.toString();
        const m = JSON.parse(raw) as S2C;
        if (this.keepRaw) {
          if (m.t === 'map') { this.rawMaps.push(raw); if (this.rawMaps.length > 200) this.rawMaps.splice(0, 100); }
          if (m.t === 'snap' || m.t === 'fx') { this.rawSnaps.push(raw); if (this.rawSnaps.length > 400) this.rawSnaps.splice(0, 200); }
        }
        if (m.t === 'snap') { this.stats.snapBytes.push(d.length); if (this.stats.snapBytes.length > 2000) this.stats.snapBytes.splice(0, 1000); }
        this.onMsg(m);
      });
      this.ws.on('close', () => { this.stopWander(); if (this.pingTimer) clearInterval(this.pingTimer); });
    });
  }

  send(m: C2S) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m)); }

  private onMsg(m: S2C) {
    if (this.keepLog) { this.log.push(m); if (this.log.length > 500) this.log.splice(0, 250); }
    switch (m.t) {
      case 'welcome': this.profile = m.profile; break;
      case 'lobby': this.playerId = m.you; this.roomId = m.room.id; this.roomCode = m.room.code ?? null; this.phase = m.room.phase; break;
      case 'snap': {
        const now = Date.now();
        if (this.stats.lastSnapAt) this.stats.snapIntervals.push(now - this.stats.lastSnapAt);
        if (this.stats.snapIntervals.length > 2000) this.stats.snapIntervals.splice(0, 1000);
        this.stats.lastSnapAt = now; this.stats.snaps++;
        this.stats.lastAck = m.ack; this.stats.x = m.me.x; this.stats.y = m.me.y; this.stats.spawned = m.me.spawned;
        this.others.clear(); for (const e of m.ents) if (e.k === 'p') this.others.set(e.i, e);
        this.ents = m.ents; this.me = m.me;
        break;
      }
      case 'self': this.self = m.s; break;
      case 'box': this.box = m.v; break;
      case 'boxClosed': this.box = null; break;
      case 'fx': this.fx.push(m); if (this.fx.length > 200) this.fx.splice(0, 100); break;
      case 'death': this.deaths.push(m); break;
      case 'actResult': { const w = this.actWaiters.get(m.rid); if (w) { this.actWaiters.delete(m.rid); w({ ok: m.ok, msg: m.msg }); } break; }
      case 'map': this.mapPlayers = m.players; break;
      case 'chunk': this.stats.chunksReceived++; break;
      case 'pong': this.stats.rtt.push(Date.now() - m.c); if (this.stats.rtt.length > 500) this.stats.rtt.splice(0, 250); break;
      case 'error': this.stats.errors.push(m.msg); break;
      case 'msg': if (m.kind === 'toast' || m.kind === 'system') this.toasts.push(m.text); if (m.kind === 'alert') this.alerts.push(m.text); if (this.toasts.length > 200) this.toasts.splice(0, 100); break;
      case 'social': this.social = m.s; break;
      case 'justice': this.justice = m.s; break;
      // ---- Phase 5 ----
      case 'final': this.final = m.s; break;
      case 'outcome': this.outcome = m.r; this.outcomes.push(m.r); break;
      case 'disasters': for (const n of m.news) if (!this.news.includes(n.text)) this.news.push(n.text); break;
    }
    for (const w of [...this.waiters]) if (w.pred(m)) { clearTimeout(w.timer); this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(m); }
  }

  waitFor<T extends S2C = S2C>(pred: Pred, timeoutMs = 15000, label = 'message'): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters = this.waiters.filter(w => w.timer !== timer); reject(new Error(`[${this.name}] timeout waiting for ${label}`)); }, timeoutMs);
      this.waiters.push({ pred, resolve: resolve as (m: S2C) => void, reject, timer });
    });
  }

  async hello(guest?: { guestId: string; guestKey: string }, recover = false) {
    this.send({ t: 'hello', name: this.name, guestId: guest?.guestId, guestKey: guest?.guestKey, ...(recover ? { recover: true } : {}) });
    const w = await this.waitFor<Extract<S2C, { t: 'welcome' }>>(m => m.t === 'welcome', 5000, 'welcome');
    this.pingTimer = setInterval(() => this.send({ t: 'ping', c: Date.now() }), 1000);
    return w;
  }
  quickMatch() { this.send({ t: 'quickMatch' }); return this.waitFor(m => m.t === 'lobby' || m.t === 'error', 8000, 'lobby'); }
  createRoom(name: string, mode: 'multi' | 'friends' | 'practice' = 'multi', isPublic = true) { this.send({ t: 'createRoom', name, mode, isPublic }); return this.waitFor(m => m.t === 'lobby' || m.t === 'error', 8000, 'lobby'); }
  joinRoom(opts: { roomId?: string; code?: string }) { this.send({ t: 'joinRoom', ...opts }); return this.waitFor(m => m.t === 'lobby' || m.t === 'error', 8000, 'lobby'); }
  setReady(ready = true) { this.send({ t: 'setReady', ready }); }
  startGame() { this.send({ t: 'startGame' }); }
  waitGameStart(timeoutMs = 60000) { return this.waitFor<Extract<S2C, { t: 'gameStart' }>>(m => m.t === 'gameStart', timeoutMs, 'gameStart'); }
  async spawn(region: string, profession: ProfessionId = 'unemployed') {
    this.send({ t: 'spawn', region, profession });
    return this.waitFor<Extract<S2C, { t: 'snap' }>>(m => m.t === 'snap' && m.me.spawned, 5000, 'spawned snap');
  }
  /** 행동 전송 → actResult 대기 */
  act(a: Action, timeoutMs = 4000): Promise<{ ok: boolean; msg?: string }> {
    const rid = ++this.rid;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { this.actWaiters.delete(rid); resolve({ ok: false, msg: 'timeout' }); }, timeoutMs);
      this.actWaiters.set(rid, (r) => { clearTimeout(timer); resolve(r); });
      this.send({ t: 'act', rid, a });
    });
  }
  /** 같은 rid 로 다시 보내기(중복 무시 검증용) */
  sendRawAct(rid: number, a: Action) { this.send({ t: 'act', rid, a }); }
  /** 테스트 전용 debug (서버 SK_TEST_HOOKS=1). 응답은 system 메시지 "[debug] {...}" */
  async debug(op: string, args: Record<string, unknown> = {}): Promise<any> {
    if (this.ws.readyState !== WebSocket.OPEN) return null;
    const p = this.waitFor(m => m.t === 'msg' && m.kind === 'system' && m.text.startsWith('[debug] '), 3000, `debug ${op}`);
    this.ws.send(JSON.stringify({ t: 'debug', op, ...args }));
    const m = await p as Extract<S2C, { t: 'msg' }>;
    return JSON.parse(m.text.slice(8));
  }
  // ---- Phase 4 ----
  /** 파티·거래·현상금 요청 → socialResult 대기 */
  async social4(m: Extract<C2S, { t: 'party' } | { t: 'trade' }>, timeoutMs = 4000): Promise<{ ok: boolean; msg?: string }> {
    const p = this.waitFor<Extract<S2C, { t: 'socialResult' }>>(x => x.t === 'socialResult' && x.op === m.t, timeoutMs, `socialResult ${m.t}`);
    this.send(m);
    const r = await p;
    return { ok: r.ok, msg: r.msg };
  }
  party(op: 'invite' | 'accept' | 'decline' | 'leave' | 'kick', id?: number) { return this.social4({ t: 'party', op, ...(id !== undefined ? { id } : {}) }); }
  trade(op: 'request' | 'accept' | 'decline' | 'offer' | 'confirm' | 'cancel', extra: { id?: number; items?: { uid: number; q: number }[]; ver?: number } = {}) { return this.social4({ t: 'trade', op, ...extra }); }
  async justiceView(timeoutMs = 4000) { const p = this.waitFor<Extract<S2C, { t: 'justice' }>>(m => m.t === 'justice', timeoutMs, 'justice'); this.send({ t: 'justice', op: 'view' }); return (await p).s; }
  async acceptContract(contract: number) {
    const r = this.waitFor<Extract<S2C, { t: 'socialResult' }>>(m => m.t === 'socialResult' && m.op === 'justice', 4000, 'justice accept');
    this.send({ t: 'justice', op: 'accept', contract });
    const x = await r; return { ok: x.ok, msg: x.msg };
  }
  waitSocial(pred: (s: SocialState) => boolean, timeoutMs = 5000, label = 'social') {
    if (this.social && pred(this.social)) return Promise.resolve(this.social);
    return this.waitFor<Extract<S2C, { t: 'social' }>>(m => m.t === 'social' && pred(m.s), timeoutMs, label).then(m => m.s);
  }

  waitSelf(pred: (s: SelfState) => boolean, timeoutMs = 5000, label = 'self') {
    if (this.self && pred(this.self)) return Promise.resolve(this.self);
    return this.waitFor<Extract<S2C, { t: 'self' }>>(m => m.t === 'self' && pred(m.s), timeoutMs, label).then(m => m.s);
  }
  /** ents 중 종류 k 의 가장 가까운 것 */
  nearest(k: EntSnap['k'], filter: (e: EntSnap) => boolean = () => true): EntSnap | null {
    let best: EntSnap | null = null, bd = 1e9;
    for (const e of this.ents) { if (e.k !== k || !filter(e)) continue; const d = Math.hypot(e.x - this.stats.x, e.y - this.stats.y); if (d < bd) { bd = d; best = e; } }
    return best;
  }
  invCount(id: string): number {
    if (!this.self) return 0;
    let n = 0;
    for (const it of this.self.inv) if (it && it.id === id) n += it.q;
    for (const it of Object.values(this.self.equip)) if (it && it.id === id) n += it.q;
    return n;
  }
  /** 운전 입력 (20Hz 반복). stopDrive 로 정지 */
  startDrive(thr: number, steer = 0, brake = false) {
    this.stopDrive();
    this.driveTimer = setInterval(() => this.driveInput(thr, steer, brake), 50);
  }
  driveInput(thr: number, steer = 0, brake = false) {
    this.send({ t: 'input', seq: ++this.seq, mx: 0, my: 0, run: false, aim: 0, thr, steer, brake });
    this.stats.inputsSent++;
  }
  stopDrive() { if (this.driveTimer) clearInterval(this.driveTimer); this.driveTimer = null; }
  input(mx: number, my: number, run = false) {
    this.send({ t: 'input', seq: ++this.seq, mx, my, run, aim: Math.atan2(my, mx) });
    this.stats.inputsSent++;
  }
  /** 출생 위치 주변 청크 요청 (실제 클라이언트처럼) */
  requestChunksAround(radius = 2) {
    const cx = Math.floor(this.stats.x / 32), cy = Math.floor(this.stats.y / 32);
    const keys: number[] = [];
    for (let y = cy - radius; y <= cy + radius; y++) for (let x = cx - radius; x <= cx + radius; x++) if (x >= 0 && y >= 0 && x < 60 && y < 104) keys.push(x + y * 60);
    this.send({ t: 'chunks', keys });
  }
  /** 20Hz 무작위 이동 */
  startWander(run = false) {
    this.stopWander();
    this.moveTimer = setInterval(() => {
      if (Math.random() < 0.03) this.dir += (Math.random() - 0.5) * 2;
      this.input(Math.cos(this.dir), Math.sin(this.dir), run);
    }, 50);
  }
  stopWander() { if (this.moveTimer) clearInterval(this.moveTimer); this.moveTimer = null; }
  close() { this.stopWander(); this.stopDrive(); if (this.pingTimer) clearInterval(this.pingTimer); try { this.ws.close(); } catch { /* */ } }
  terminate() { this.stopWander(); this.stopDrive(); if (this.pingTimer) clearInterval(this.pingTimer); this.ws.terminate(); }
}

export function summarize(arr: number[]) {
  if (!arr.length) return { n: 0, avg: 0, p50: 0, p95: 0, max: 0 };
  const s = [...arr].sort((a, b) => a - b);
  const q = (f: number) => s[Math.min(s.length - 1, Math.floor(f * s.length))];
  return { n: s.length, avg: Math.round((s.reduce((a, b) => a + b, 0) / s.length) * 10) / 10, p50: q(0.5), p95: q(0.95), max: s[s.length - 1] };
}
