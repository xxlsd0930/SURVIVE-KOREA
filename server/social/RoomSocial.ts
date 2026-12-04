// RoomSocial — 방 하나의 Phase 4 묶음: 파티·거래·정당방위/범죄(Justice), 수신자별 지도 공개 규칙, 근거리 시야(벽), 본인 social 상태.
// Room 은 메시지·틱·스냅샷에서 이 객체를 호출만 한다. 기능 스위치(P4)가 꺼져 있으면 Phase 3.5 동작을 그대로 낸다.
import type { EntSnap, MapPlayer, S2C, SocialState, JusticeState } from '../../shared/protocol';
import { VIEW_RADIUS } from '../../shared/constants';
import { lineClear } from '../../shared/physics';
import { ID_VEHICLE, ID_CONTAINER } from '../game/core';
import type { GameSim } from '../game/GameSim';
import type { Player } from '../match/PlayerManager';
import type { World } from '../world/World';
import type { PersistenceManager } from '../persistence/PersistenceManager';
import { REGIONS } from '../data';
import { P4, P4CFG } from './config';
import { Justice } from './Justice';
import { Parties } from './Party';
import { Trades } from './Trade';

export interface SocialRoom {
  readonly id: string;
  readonly db: PersistenceManager | null;
  players: Map<number, Player>;
  sim: GameSim | null;
  world: World | null;
  elapsedSec(): number;
  comms(): boolean;
  alertAll(text: string): void;
}

const REGION_NAME = new Map(REGIONS.map(r => [r.id, r.name]));

export class RoomSocial {
  readonly parties: Parties;
  readonly trades: Trades;
  justice: Justice | null = null;
  private dirtySet = new Set<number>();
  private allDirty = false;
  mapDirty = false;
  private lastSent = new Map<number, number>();
  private losCache = new Map<number, boolean>();
  private lastComms = false;

  constructor(private room: SocialRoom) {
    const now = () => room.elapsedSec();
    this.parties = new Parties({
      now, exists: pid => room.players.has(pid), connected: pid => !!room.players.get(pid)?.connected,
      accountOf: pid => room.players.get(pid)?.guestId ?? null, nameOf: pid => room.players.get(pid)?.name ?? '?',
      combatLeft: pid => this.justice?.combatLeft(pid) ?? 0,
      partyLeft: (pid, others) => this.justice?.partyLeft(pid, others),
      changed: pids => { for (const p of pids) this.dirty(p); this.mapDirty = true; },
    });
    this.trades = new Trades({
      core: () => room.sim?.core ?? null, now, nameOf: pid => room.players.get(pid)?.name ?? '?',
      changed: pids => { for (const p of pids) this.dirty(p); },
      toast: (pid, text) => this.toast(pid, text),
    });
  }

  /** GameSim 이 만들어진 뒤 연결 (Room.start) */
  attachSim(sim: GameSim) {
    const room = this.room;
    if (P4.trade) sim.core.tradeLocks = pid => this.trades.locks(pid);
    if (!P4.pvp) return;
    this.justice = new Justice(sim.core, {
      roomId: room.id, db: P4.justice ? room.db : null,
      accountOf: pid => room.players.get(pid)?.guestId ?? null,
      nameOf: pid => room.players.get(pid)?.name ?? '?',
      pidOfAccount: acc => { for (const p of room.players.values()) if (p.guestId === acc) return p.id; return null; },
      sameParty: (a, b) => this.parties.sameParty(a, b),
      everParty: (a, b) => this.parties.everParty(a, b),
      placeOf: (x, y) => room.world?.placeName(x, y) ?? null,
      comms: () => room.comms(),
      toast: (pid, text) => this.toast(pid, text),
      alert: text => room.alertAll(text),
      cancelTradesOf: (pid, reason) => { if (this.trades.sessionOf(pid)) this.trades.cancel(pid, reason); },
      dirty: pid => { if (pid === 'all') { this.allDirty = true; this.mapDirty = true; } else this.dirty(pid); },
      truce: (att, vic) => sim.final?.truceBlock(att, vic) ?? null,
    });
    sim.core.pvp = this.justice;
  }

  dirty(pid: number) { this.dirtySet.add(pid); }
  toast(pid: number, text: string) { this.room.players.get(pid)?.conn?.send({ t: 'msg', kind: 'toast', text }); }

  /** 계정 영구 악명 캐시를 DB 에서 채운다 (입장·재접속) */
  loadNotoriety(acc: string) {
    if (this.justice && this.room.db && P4.justice && this.room.db.isNotorious(acc)) this.justice.notorious.add(acc);
  }
  isRed(acc: string) { return !!this.justice?.notorious.has(acc); }
  isWanted(acc: string) { return !!this.justice?.wanted.has(acc); }

  // ------------------------------------------------------------------ 연결 수명주기
  onDisconnect(p: Player) {
    if (this.trades.sessionOf(p.id) || this.trades.reqs.size) this.trades.cancel(p.id, `${p.name} 님의 연결이 끊겨 거래가 취소되었습니다`);
    this.mapDirty = true; this.allDirty = true;
  }
  onSpawn(_p: Player) { this.mapDirty = true; this.allDirty = true; }

  // ------------------------------------------------------------------ 메시지
  handleParty(p: Player, op: string, id?: number) {
    if (!P4.party) return this.result(p, 'party', { ok: false, msg: '파티 기능이 꺼져 있습니다' });
    const r = op === 'invite' ? this.parties.invite(p.id, id!)
      : op === 'accept' ? this.parties.accept(p.id, id!)
      : op === 'decline' ? this.parties.decline(p.id, id!)
      : op === 'leave' ? this.parties.leave(p.id)
      : op === 'kick' ? this.parties.kick(p.id, id!) : { ok: false, msg: '알 수 없는 요청' };
    if (r.ok && op === 'invite') this.toast(id!, `${p.name} 님이 파티에 초대했습니다 (P: 파티 메뉴에서 수락)`);
    if (r.ok && op === 'kick') this.toast(id!, '파티에서 추방되었습니다');
    this.result(p, 'party', r);
  }

  handleTrade(p: Player, op: string, m: { id?: number; items?: { uid: number; q: number }[]; ver?: number }) {
    if (!P4.trade) return this.result(p, 'trade', { ok: false, msg: '거래 기능이 꺼져 있습니다' });
    const r = op === 'request' ? this.trades.request(p.id, m.id!)
      : op === 'accept' ? this.trades.respond(p.id, m.id!, true)
      : op === 'decline' ? this.trades.respond(p.id, m.id!, false)
      : op === 'offer' ? this.trades.offer(p.id, m.items ?? [])
      : op === 'confirm' ? this.trades.confirm(p.id, m.ver ?? -1)
      : op === 'cancel' ? this.trades.cancel(p.id, `${p.name} 님이 거래를 취소했습니다`) : { ok: false, msg: '알 수 없는 요청' };
    if (r.ok && op === 'request') this.toast(m.id!, `${p.name} 님이 거래를 요청했습니다 (P: 수락)`);
    this.result(p, 'trade', r);
  }

  handleJustice(p: Player, op: string, contract?: number) {
    if (op === 'accept') { const r = this.justice ? this.justice.acceptContract(p.id, contract!) : { ok: false, msg: '현상금 기능이 꺼져 있습니다' }; this.result(p, 'justice', r); }
    p.conn?.send({ t: 'justice', s: this.justiceFor(p) });
  }

  private result(p: Player, op: string, r: { ok: boolean; msg?: string }) { p.conn?.send({ t: 'socialResult', op, ok: r.ok, msg: r.msg }); this.dirty(p.id); }

  // ------------------------------------------------------------------ 틱
  tick(tickN: number, tickHz: number) {
    this.losCache.clear();
    if (tickN % (tickHz / 2) === 0) this.trades.tick();
    if (tickN % tickHz === 0) { this.parties.tick(); this.justice?.tick(); }
    const comms = this.room.comms();
    if (comms !== this.lastComms) { this.lastComms = comms; this.mapDirty = true; this.allDirty = true; }
    // 본인 social 상태: 바뀌면 즉시(최대 5Hz), 타이머가 있으면 1초마다
    const now = Date.now();
    for (const p of this.room.players.values()) {
      if (!p.conn) continue;
      const due = this.allDirty || this.dirtySet.has(p.id);
      const last = this.lastSent.get(p.id) ?? 0;
      if ((due && now - last >= 200) || now - last >= 1000) { this.dirtySet.delete(p.id); this.lastSent.set(p.id, now); p.conn.send({ t: 'social', s: this.socialFor(p) }); }
    }
    this.allDirty = false;
  }

  endRoom(reason: string) { this.trades.endAll(reason); this.justice?.endRoom(reason); }

  // ------------------------------------------------------------------ 시야
  /** viewer 가 target 플레이어를 근거리 월드에서 볼 수 있는가 (서버 시야: 파티원·같은 차량·아주 가까움·벽 없는 직선) */
  canSee(viewer: Player, target: Player): boolean {
    if (!P4.vision || viewer === target) return true;
    if (this.parties.sameParty(viewer.id, target.id)) return true;
    const sim = this.room.sim, w = this.room.world;
    if (!sim || !w) return true;
    const a = sim.char(viewer.id), b = sim.char(target.id);
    if (!a || !b) return false;
    if (a.vehicle !== null && a.vehicle === b.vehicle) return true;
    return this.los(viewer.id, target.id, a.x, a.y, b.x, b.y);
  }
  private los(ka: number, kb: number, x0: number, y0: number, x1: number, y1: number) {
    const key = ka < kb ? ka * 10_000_000 + kb : kb * 10_000_000 + ka;
    const c = this.losCache.get(key);
    if (c !== undefined) return c;
    const d = Math.hypot(x1 - x0, y1 - y0);
    const v = d < 1.2 || lineClear(this.room.world!.get.bind(this.room.world!), x0, y0, x1, y1);
    this.losCache.set(key, v);
    return v;
  }
  /** 탑승자가 있는 차량: 탑승자가 아니고 벽에 가려지면 숨김 (탑승자 위치 우회 노출 방지) */
  canSeeVehicle(viewer: Player, vid: number, vx: number, vy: number, occupants: number[]): boolean {
    if (!P4.vision || !occupants.length) return true;
    if (occupants.includes(viewer.id)) return true;
    if (occupants.some(o => this.parties.sameParty(viewer.id, o))) return true;
    return this.los(viewer.id, vid, viewer.x, viewer.y, vx, vy);
  }

  /** 스냅샷용 근거리 플레이어 (반경 + 서버 시야) + Phase 4 표시 플래그 */
  visibleEnts(self: Player): EntSnap[] {
    const out: EntSnap[] = [];
    const sim = this.room.sim;
    if (!self.hasChar || !sim) return out;
    const r2 = VIEW_RADIUS * VIEW_RADIUS;
    for (const p of this.room.players.values()) {
      if (p === self || !p.hasChar || !p.connected) continue;
      const dx = p.x - self.x, dy = p.y - self.y;
      if (dx * dx + dy * dy > r2) continue;
      if (!this.canSee(self, p)) continue;
      const v = sim.playerView(p.id);
      if (!v) continue;
      const e = { ...v, n: p.name } as EntSnap;
      if (this.isRed(p.guestId)) e.nt = 1;
      if (this.isWanted(p.guestId)) e.wd = 1;
      if (this.parties.sameParty(self.id, p.id)) e.pt = 1;
      out.push(e);
    }
    return out;
  }

  /** 이벤트(fx) 전달 여부: 플레이어·탑승 차량에 붙은 효과는 그 대상을 볼 수 있는 사람에게만 */
  fxVisible(q: Player, msg: S2C): boolean {
    if (!P4.vision || msg.t !== 'fx' || typeof msg.id !== 'number') return true;
    const id = msg.id;
    if (id < ID_VEHICLE) { const t = this.room.players.get(id); return !t || this.canSee(q, t); }
    if (id < ID_CONTAINER) {
      const v = this.room.sim?.core.vehicles.get(id);
      if (!v) return true;
      const oc = v.seats.filter((s): s is number => s !== null);
      return this.canSeeVehicle(q, id, v.st.x, v.st.y, oc);
    }
    return true;
  }

  // ------------------------------------------------------------------ 지도
  private cityOf(p: Player): string | null {
    const rid = this.room.world?.regionIdAt(p.x, p.y);
    return rid ? REGION_NAME.get(rid) ?? null : null;
  }

  /** 수신자별 지도 메시지. P4.mapRules 가 꺼져 있으면 Phase 3.5 와 같은 내용 */
  mapFor(p: Player, legacyList: MapPlayer[], regionCounts: Record<string, number>): Extract<S2C, { t: 'map' }> {
    const comms = this.room.comms();
    if (!P4.mapRules) {
      return { t: 'map', players: comms ? legacyList.filter(q => q.id === p.id).map(q => ({ ...q, me: true })) : legacyList.map(q => (q.id === p.id ? { ...q, me: true } : q)), regionCounts: comms ? {} : regionCounts };
    }
    const out: MapPlayer[] = [];
    if (p.spawned && p.connected) out.push({ id: p.id, n: p.name, x: Math.round(p.x), y: Math.round(p.y), me: true, ...(this.isRed(p.guestId) ? { red: 1 as const } : {}) });
    if (comms) return { t: 'map', players: out, regionCounts: {}, comms: true };
    for (const q of this.room.players.values()) {
      if (q === p || !q.hasChar) continue;
      const red = this.isRed(q.guestId) ? { red: 1 as const } : {};
      if (this.parties.sameParty(p.id, q.id)) {
        if (!q.alive) out.push({ id: q.id, n: q.name, pt: 1, dead: 1, ...red });
        else if (q.connected) out.push({ id: q.id, n: q.name, pt: 1, x: Math.round(q.x), y: Math.round(q.y), ...red });
        else out.push({ id: q.id, n: q.name, pt: 1, ...red }); // 끊긴 파티원: 좌표 없음
        continue;
      }
      if (!q.spawned || !q.connected) continue;
      const w = this.justice?.wanted.get(q.guestId);
      out.push({ id: q.id, n: q.name, city: this.cityOf(q), ...red, ...(w?.zone ? { wz: { x: Math.round(w.zone.x), y: Math.round(w.zone.y), r: w.zone.r, at: Math.round(w.zone.at) } } : {}) });
    }
    return { t: 'map', players: out, regionCounts };
  }

  // ------------------------------------------------------------------ 본인 상태
  socialFor(p: Player): SocialState {
    const sim = this.room.sim;
    const c = sim?.char(p.id) ?? null;
    const now = this.room.elapsedSec();
    const party = this.parties.partyOf(p.id);
    const near = (q: Player) => {
      if (!c || !c.alive) return false;
      const o = sim?.char(q.id);
      return !!o && o.alive && o.connected && Math.hypot(o.x - c.x, o.y - c.y) <= P4CFG.trade.range + 3 && this.canSee(p, q);
    };
    return {
      party: party ? {
        id: party.id, leader: party.leader,
        members: party.members.map(id => { const q = this.room.players.get(id); return { id, name: q?.name ?? '?', alive: !!q?.alive, connected: !!q?.connected, red: q ? this.isRed(q.guestId) : false }; }),
      } : null,
      invites: this.parties.invitesView(p.id),
      tradeReqs: this.trades.reqView(p.id),
      trade: this.trades.view(p.id),
      rights: this.justice ? this.justice.rightsView(p.id) : { mine: [], against: [] },
      protect: c && c.alive ? Math.max(0, Math.round((c.protectUntil - now) * 10) / 10) : 0,
      roster: [...this.room.players.values()].filter(q => q !== p).map(q => ({ id: q.id, name: q.name, red: this.isRed(q.guestId), party: this.parties.sameParty(p.id, q.id), connected: q.connected, near: near(q) })),
      flags: { pvp: P4.pvp, party: P4.party, trade: P4.trade, justice: P4.justice },
      time: Math.round(now * 100) / 100,
    };
  }

  justiceFor(p: Player): JusticeState {
    const db = this.room.db, J = this.justice;
    const now = this.room.elapsedSec();
    const comms = this.room.comms();
    const enabled = !!(J && db && P4.justice);
    const jv = enabled ? db!.justice(p.guestId) : { notorious: false, illegalKills: 0, illegalHits: 0, npcCollisions: 0, points: 0 };
    const nameOfAcc = (acc: string) => { for (const q of this.room.players.values()) if (q.guestId === acc) return q; return null; };
    const wanted = J ? [...J.wanted.values()].map(w => {
      const q = nameOfAcc(w.account);
      return {
        contractId: w.contractId, id: q?.id ?? null, name: q?.name ?? '?',
        city: comms ? null : (q ? this.cityOf(q) : null), wz: comms ? null : w.zone ? { x: Math.round(w.zone.x), y: Math.round(w.zone.y), r: w.zone.r, at: Math.round(w.zone.at) } : null,
        reward: w.reward, left: Math.max(0, Math.round(w.until - now)), accepted: !!J.accepted.get(w.contractId)?.has(p.guestId), mine: w.account === p.guestId,
      };
    }) : [];
    const mineAccepted = new Set<number>();
    if (J) for (const [cid, s] of J.accepted) if (s.has(p.guestId)) mineAccepted.add(cid);
    const contracts = enabled ? db!.contractsOfRoom(this.room.id).filter(c => mineAccepted.has(c.id) || c.target === p.guestId).map(c => ({
      contractId: c.id, target: nameOfAcc(c.target)?.name ?? '?', status: c.status as 'open' | 'paid' | 'expired' | 'cancelled', reward: c.reward, reason: c.closeReason,
    })) : [];
    return {
      me: {
        notorious: jv.notorious, illegalKills: jv.illegalKills, illegalHits: jv.illegalHits, npcCollisions: jv.npcCollisions, points: jv.points, wanted: this.isWanted(p.guestId),
        crimes: enabled ? db!.crimesOf(p.guestId, 15).map(r => ({ kind: r.kind, victim: r.victimName, place: r.place, at: r.at })) : [],
        payouts: enabled ? db!.payoutsOf(p.guestId, 10).map(r => ({ contractId: r.contractId, target: r.targetName, amount: r.amount, at: r.at })) : [],
      },
      wanted, contracts, comms, enabled, time: Math.round(now * 100) / 100,
    };
  }
}
