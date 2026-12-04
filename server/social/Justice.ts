// Justice — Phase 4 서버 권한 PvP 판정·정당방위·범죄 기록·수배·현상금 (방 단위).
// GameSim 의 core.pvp 훅(PvpHooks)을 구현한다. 시간은 모두 방 서버 시간(core.now, 초) 하나만 쓴다 — 공격자·피해자·HUD 가 같은 시계.
// 영구 기록(악명·범죄 원장·수배·계약·지급)은 PersistenceManager(SQLite). 방 안 상태(정당방위 권리·파티 이탈 유예·접촉 합치기)는 메모리.
//
// 규칙 요약 (docs/PHASE4_REPORT.md 규칙 표):
//  - 차단(피해·범죄·현상금 없음): 같은 파티, 파티 이탈 직후 유예, 공격자 출생 보호, 피해자 출생 보호  (이 순서로 판정, 계약보다 우선)
//  - 합법: 정당방위(피해자가 가해자에게, 그 생명끼리, 만료 전) · 수락한 활성 현상금 계약(헌터 → 대상)
//  - 그 외 유효 피해 = 불법 유효타(범죄 기록 + 피해자에게 그 가해자 한정 45초 정당방위). 같은 가해자의 추가 불법 유효타만 만료를 연장
//  - 불법 살해 = 범죄 기록 + 계정 영구 악명(빨간 닉네임) + 방 안 수배 + 서버 발행 현상금 계약
import crypto from 'node:crypto';
import type { DamageCause } from '../../shared/protocol';
import type { SimCore, Character, PvpHooks, KillRef } from '../game/core';
import type { PersistenceManager, CrimeKind } from '../persistence/PersistenceManager';
import { P4, P4CFG } from './config';

export interface JusticeHost {
  roomId: string;
  db: PersistenceManager | null;
  accountOf(pid: number): string | null;
  nameOf(pid: number): string;
  pidOfAccount(acc: string): number | null;
  /** 같은 파티면 true */
  sameParty(a: number, b: number): boolean;
  /** 이번 판에 한 번이라도 같은 파티였던 계정 쌍 */
  everParty(accA: string, accB: string): boolean;
  placeOf(x: number, y: number): string | null;
  comms(): boolean;
  toast(pid: number, text: string): void;
  alert(text: string): void;
  cancelTradesOf(pid: number, reason: string): void;
  /** 권리·수배 등 플레이어별 표시 상태가 바뀜 */
  dirty(pid: number | 'all'): void;
  /** Phase 5: 최종 구역 휴전 — 차단 사유 또는 null (보스 등장 이후, 공격자·피해자 실제 위치 기준) */
  truce?(att: Character, vic: Character): string | null;
}

export interface Right { defLife: number; aggLife: number; until: number }
export interface WantedState { account: string; wantedId: number; contractId: number; since: number; until: number; reward: number; zone: { x: number; y: number; r: number; at: number } | null; place: string | null }
export interface IncidentLog { id: string; kind: 'illegal_hit' | 'illegal_kill' | 'legal_hit' | 'legal_kill' | 'bounty_paid' | 'npc_collision' | 'blocked'; att: number; vic: number | null; attLife: number; vicLife: number | null; basis: string; cause: string; at: number; detail?: string }

const DAY_MS = 24 * 3600 * 1000;

export class Justice implements PvpHooks {
  /** 정당방위 권리: `${방어자 pid}>${가해자 pid}` */
  readonly rights = new Map<string, Right>();
  /** 파티 이탈·추방 직후 피해 차단: `${작은 pid}:${큰 pid}` → 서버 시각 */
  readonly exParty = new Map<string, number>();
  /** 방 안 진행 중 수배 (계정 → 상태) */
  readonly wanted = new Map<string, WantedState>();
  /** 계약 수락 헌터 (계약 id → 계정) */
  readonly accepted = new Map<number, Set<string>>();
  /** 영구 악명 계정 캐시 (DB 가 원본) */
  readonly notorious = new Set<string>();
  /** 우호 NPC 접촉 합치기: `${차량}:${npc}` → 마지막 접촉 시각 */
  private contacts = new Map<string, number>();
  /** 최근 사건 (QA·디버그 확인용, 최대 300) */
  readonly log: IncidentLog[] = [];
  private lastZoneAt = -1e9;
  stats = { illegalHits: 0, illegalKills: 0, legalHits: 0, legalKills: 0, blocked: 0, bountyPaid: 0, bountyRejected: 0, npcCollisions: 0, contactsMerged: 0 };

  constructor(private core: SimCore, private host: JusticeHost) {}

  private now() { return this.core.now(); }
  private newIncident() { return crypto.randomUUID(); }
  private push(e: IncidentLog) { this.log.push(e); if (this.log.length > 300) this.log.shift(); }

  // ------------------------------------------------------------------ 판정
  check(att: Character, vic: Character): { ok: true; legal: boolean; basis: string } | { ok: false; reason: string } {
    const now = this.now();
    const block = (reason: string, basis: string) => { this.stats.blocked++; this.push({ id: '', kind: 'blocked', att: att.pid, vic: vic.pid, attLife: att.life, vicLife: vic.life, basis, cause: 'player', at: now }); return { ok: false as const, reason }; };
    // Phase 5 휴전: 정당방위·현상금 계약보다 우선 (휴전 우회 불가). 차단된 공격은 피해·범죄·정당방위·현상금 모두 없음 — 기존 기록·계약은 그대로 둔다
    const truce = this.host.truce?.(att, vic);
    if (truce) return block(truce, 'truce');
    if (this.host.sameParty(att.pid, vic.pid)) return block('같은 파티원은 공격할 수 없습니다', 'party');
    const ex = this.exParty.get(pairKey(att.pid, vic.pid));
    if (ex !== undefined && ex > now) return block(`파티를 떠난 직후라 ${Math.ceil(ex - now)}초 동안 서로 공격할 수 없습니다`, 'party_grace');
    if (now < att.protectUntil) return block(`출생 보호 중에는 다른 생존자를 공격할 수 없습니다 (${Math.ceil(att.protectUntil - now)}초)`, 'attacker_protected');
    if (now < vic.protectUntil) return block(`상대가 출생 보호 중입니다 (${Math.ceil(vic.protectUntil - now)}초)`, 'victim_protected');
    if (this.hasRight(att, vic, now)) return { ok: true, legal: true, basis: 'self_defense' };
    if (this.contractLegal(att, vic, now)) return { ok: true, legal: true, basis: 'bounty_contract' };
    return { ok: true, legal: false, basis: 'no_right' };
  }

  /** att(방어자)가 vic(가해자)에게 정당방위 권리가 있는가 — 같은 생명끼리, 만료 전(서버 시각 < until) */
  hasRight(def: Character, agg: Character, now = this.now()): boolean {
    const r = this.rights.get(`${def.pid}>${agg.pid}`);
    return !!r && r.defLife === def.life && r.aggLife === agg.life && now < r.until;
  }

  private contractLegal(att: Character, vic: Character, now: number): boolean {
    if (!P4.justice) return false;
    const aa = this.host.accountOf(att.pid), av = this.host.accountOf(vic.pid);
    if (!aa || !av || aa === av) return false;
    const w = this.wanted.get(av);
    if (!w || now >= w.until) return false;
    if (!this.accepted.get(w.contractId)?.has(aa)) return false;
    if (this.host.everParty(aa, av)) return false; // 같은 판의 이전 파티원 — 계약 권한 없음
    return true;
  }

  onHit(att: Character, vic: Character, dmg: number, legal: boolean, basis: string, kind: 'melee' | 'gun'): void {
    const now = this.now();
    att.pvpAt = now; vic.pvpAt = now;
    this.host.cancelTradesOf(att.pid, '전투가 시작되어 거래가 취소되었습니다');
    this.host.cancelTradesOf(vic.pid, '전투가 시작되어 거래가 취소되었습니다');
    if (legal) {
      this.stats.legalHits++;
      this.push({ id: '', kind: 'legal_hit', att: att.pid, vic: vic.pid, attLife: att.life, vicLife: vic.life, basis, cause: kind, at: now });
      return; // 합법 반격·계약 공격은 상대에게 권리를 주지 않는다
    }
    this.stats.illegalHits++;
    const key = `${vic.pid}>${att.pid}`;
    const r = this.rights.get(key);
    const fresh = !(r && r.defLife === vic.life && r.aggLife === att.life && now < r.until);
    const until = now + P4CFG.pvp.selfDefenseSec;
    if (fresh) this.rights.set(key, { defLife: vic.life, aggLife: att.life, until });
    else r!.until = Math.max(r!.until, until);
    const id = this.newIncident();
    this.push({ id, kind: 'illegal_hit', att: att.pid, vic: vic.pid, attLife: att.life, vicLife: vic.life, basis, cause: kind, at: now, detail: `dmg=${dmg.toFixed(1)}` });
    this.record('illegal_hit', id, att, vic, kind, basis, dmg);
    if (fresh) {
      this.host.toast(vic.pid, `${att.name} 님에게 공격받았습니다 — ${P4CFG.pvp.selfDefenseSec}초 동안 이 사람에게만 정당방위로 반격할 수 있습니다`);
      this.host.toast(att.pid, `불법 공격: ${vic.name} 님에게 피해를 주었습니다 (범죄 기록)`);
    }
    this.host.dirty(att.pid); this.host.dirty(vic.pid);
  }

  onDeath(vic: Character, cause: DamageCause, killer: KillRef | null): void {
    const now = this.now();
    this.host.cancelTradesOf(vic.pid, '사망으로 거래가 취소되었습니다');
    const accV = this.host.accountOf(vic.pid);
    const w = accV ? this.wanted.get(accV) : undefined;
    let paid = false;
    if (killer) {
      const k = this.core.chars.get(killer.pid);
      const accK = this.host.accountOf(killer.pid);
      if (k && accK && accV) {
        const id = this.newIncident();
        if (!killer.legal) {
          this.stats.illegalKills++;
          this.push({ id, kind: 'illegal_kill', att: k.pid, vic: vic.pid, attLife: killer.life, vicLife: vic.life, basis: killer.basis, cause: `${cause}/${killer.kind}`, at: now });
          this.onIllegalKill(id, k, vic, cause, killer);
        } else {
          this.stats.legalKills++;
          this.push({ id, kind: 'legal_kill', att: k.pid, vic: vic.pid, attLife: killer.life, vicLife: vic.life, basis: killer.basis, cause: `${cause}/${killer.kind}`, at: now });
          if (killer.basis === 'bounty_contract' && w && P4.justice) paid = this.payBounty(id, k, accK, vic, accV, w);
        }
      }
    }
    // 대상이 수배 중이었다면 사망으로 수배 종료 (지급되었으면 claimBounty 가 이미 닫음)
    if (w && accV) {
      this.wanted.delete(accV);
      if (!paid) this.host.db?.endWanted(this.host.roomId, accV, 'death', Date.now(), 'cancelled');
      this.host.dirty('all');
    }
    // 이 생명에 걸린 권리는 life 불일치로 자연 소멸. 표시만 갱신
    this.host.dirty(vic.pid);
  }

  private onIllegalKill(id: string, k: Character, vic: Character, cause: DamageCause, killer: KillRef) {
    if (!P4.justice) return;
    const accK = this.host.accountOf(k.pid)!;
    const r = this.record('illegal_kill', id, k, vic, `${cause}/${killer.kind}`, killer.basis, null);
    if (r?.firstNotorious || !this.notorious.has(accK)) {
      this.notorious.add(accK);
      this.host.toast(k.pid, '불법 살해로 계정에 영구 악명이 기록되었습니다 — 닉네임이 빨간색으로 표시됩니다');
    }
    const db = this.host.db;
    const now = this.now();
    const W = P4CFG.wanted, B = P4CFG.bounty;
    const ow = db ? db.openWanted(this.host.roomId, accK, id, Date.now(), W.durationSec * 1000, B.reward, B.contractSec * 1000) : { wantedId: -1, contractId: -1, extended: false };
    const cur = this.wanted.get(accK);
    const place = this.host.placeOf(k.x, k.y);
    if (cur && ow.extended) { cur.until = Math.max(cur.until, now + W.durationSec); cur.reward += B.reward; }
    else this.wanted.set(accK, { account: accK, wantedId: ow.wantedId, contractId: ow.contractId, since: now, until: now + W.durationSec, reward: B.reward, zone: this.zoneOf(k, now), place });
    const st = this.wanted.get(accK)!;
    // 전국 범죄 알림: 통신망 마비 중에는 위치를 싣지 않는다
    this.host.alert(this.host.comms()
      ? `[수배] ${k.name} — 불법 살해. 현상금 ${st.reward} (통신망 마비: 위치 미공개)`
      : `[수배] ${k.name} — ${place ?? '어딘가'}에서 불법 살해. 현상금 ${st.reward} (C: 현상금 계약)`);
    this.host.dirty('all');
  }

  private payBounty(id: string, k: Character, accK: string, vic: Character, accV: string, w: WantedState): boolean {
    const db = this.host.db;
    // 방 단 재확인: 현재 파티원·같은 판 이전 파티원·자기 계정
    if (!db || accK === accV || this.host.sameParty(k.pid, vic.pid) || this.host.everParty(accK, accV)) { this.stats.bountyRejected++; return false; }
    const r = db.claimBounty({ contractId: w.contractId, hunter: accK, target: accV, incidentId: id, now: Date.now(), pairWindowMs: DAY_MS, pairMax: P4CFG.bounty.pairPayoutsPer24h });
    if (!r.ok) { this.stats.bountyRejected++; this.push({ id, kind: 'bounty_paid', att: k.pid, vic: vic.pid, attLife: k.life, vicLife: vic.life, basis: 'rejected', cause: r.msg ?? '', at: this.now() }); return false; }
    this.stats.bountyPaid++;
    this.push({ id, kind: 'bounty_paid', att: k.pid, vic: vic.pid, attLife: k.life, vicLife: vic.life, basis: 'bounty_contract', cause: String(r.amount), at: this.now() });
    this.host.toast(k.pid, `현상금 ${r.amount} 지급 — ${vic.name} 처치 (계약 #${w.contractId})`);
    this.host.alert(`[현상금] ${k.name} 님이 수배자 ${vic.name}을(를) 처치했습니다`);
    return true;
  }

  onNpcCollision(driver: Character, npcId: number, vehicleId: number): void {
    const now = this.now();
    const key = `${vehicleId}:${npcId}`;
    const last = this.contacts.get(key);
    this.contacts.set(key, now);
    if (last !== undefined && now - last <= P4CFG.npcCollision.contactGapSec) { this.stats.contactsMerged++; return; } // 같은 접촉
    this.stats.npcCollisions++;
    const id = this.newIncident();
    this.push({ id, kind: 'npc_collision', att: driver.pid, vic: null, attLife: driver.life, vicLife: null, basis: 'friendly_npc_vehicle_contact', cause: `npc:${npcId}/veh:${vehicleId}`, at: now });
    this.record('npc_collision', id, driver, null, 'vehicle', 'friendly_npc_vehicle_contact', null);
    this.host.toast(driver.pid, '우호 NPC 와 충돌했습니다 (범죄 기록: 우호 NPC 충돌)');
  }

  private record(kind: CrimeKind, id: string, off: Character, vic: Character | null, cause: string, basis: string, dmg: number | null) {
    if (!P4.justice || !this.host.db) return null;
    const ao = this.host.accountOf(off.pid);
    if (!ao) return null;
    return this.host.db.recordCrime({
      incidentId: id, roomId: this.host.roomId, kind, offender: ao, victim: vic ? this.host.accountOf(vic.pid) : null,
      offenderLife: off.life, victimLife: vic?.life ?? null, cause, basis, damage: dmg === null ? null : Math.round(dmg * 10) / 10,
      place: this.host.placeOf((vic ?? off).x, (vic ?? off).y), gameTime: Math.round(this.now() * 100) / 100, at: Date.now(),
    });
  }

  // ------------------------------------------------------------------ 파티 연동
  /** 파티 이탈·추방: 이탈자와 남은 파티원 사이 유예 시간 동안 피해 차단 (전투 중 파티 전환으로 즉시 아군 피해 방지). 정당방위 권리는 건드리지 않는다 */
  partyLeft(pid: number, others: number[]) {
    const until = this.now() + P4CFG.pvp.partyLeaveGraceSec;
    for (const o of others) this.exParty.set(pairKey(pid, o), until);
  }
  /** 전투 중(최근 PvP 공격·피격)이면 남은 초, 아니면 0 */
  combatLeft(pid: number): number {
    const c = this.core.chars.get(pid);
    if (!c) return 0;
    return Math.max(0, c.pvpAt + P4CFG.pvp.combatLockSec - this.now());
  }

  // ------------------------------------------------------------------ 현상금 계약
  acceptContract(pid: number, contractId: number): { ok: boolean; msg?: string } {
    if (!P4.justice || !this.host.db) return { ok: false, msg: '현상금 기능이 꺼져 있습니다' };
    const acc = this.host.accountOf(pid);
    if (!acc) return { ok: false, msg: '계정 없음' };
    const w = [...this.wanted.values()].find(x => x.contractId === contractId);
    if (!w) return { ok: false, msg: '이 서버의 진행 중 계약이 아닙니다' };
    if (this.now() >= w.until) return { ok: false, msg: '만료된 계약입니다' };
    if (w.account === acc) return { ok: false, msg: '자기 자신에게 걸린 현상금은 수락할 수 없습니다' };
    const tp = this.host.pidOfAccount(w.account);
    if (tp !== null && this.host.sameParty(pid, tp)) return { ok: false, msg: '현재 파티원에게 걸린 현상금은 수락할 수 없습니다' };
    if (this.host.everParty(acc, w.account)) return { ok: false, msg: '이번 판에 같은 파티였던 대상의 현상금은 수락할 수 없습니다' };
    if (this.host.db.pairPayouts(acc, w.account, Date.now() - DAY_MS) >= P4CFG.bounty.pairPayoutsPer24h) return { ok: false, msg: '같은 대상의 현상금은 24시간에 한 번만 받을 수 있습니다' };
    const r = this.host.db.acceptContract(contractId, acc, Date.now());
    if (!r.ok) return r;
    let s = this.accepted.get(contractId);
    if (!s) this.accepted.set(contractId, (s = new Set()));
    s.add(acc);
    this.host.dirty(pid);
    return { ok: true, msg: `계약 #${contractId} 수락 — 대상에게 합법적으로 공격할 수 있습니다 (출생 보호·파티 차단 우선)` };
  }

  // ------------------------------------------------------------------ 주기 처리 (Room 이 1초마다)
  tick() {
    const now = this.now();
    for (const [acc, w] of this.wanted) {
      if (now >= w.until) {
        this.wanted.delete(acc);
        this.host.db?.endWanted(this.host.roomId, acc, 'expired', Date.now(), 'expired');
        const pid = this.host.pidOfAccount(acc);
        if (pid !== null) this.host.toast(pid, '수배가 만료되었습니다 (악명·범죄 기록은 계정에 남습니다)');
        this.host.dirty('all');
      }
    }
    if (now - this.lastZoneAt >= P4CFG.wanted.zoneUpdateSec) {
      this.lastZoneAt = now;
      for (const w of this.wanted.values()) {
        const pid = this.host.pidOfAccount(w.account);
        const c = pid !== null ? this.core.chars.get(pid) : undefined;
        if (c && c.alive && c.connected) { w.zone = this.zoneOf(c, now); w.place = this.host.placeOf(c.x, c.y); }
      }
    }
    for (const [k, until] of this.exParty) if (until <= now) this.exParty.delete(k);
    for (const [k, t] of this.contacts) if (now - t > 60) this.contacts.delete(k);
    for (const [k, r] of this.rights) {
      const [d, a] = k.split('>').map(Number);
      const dc = this.core.chars.get(d), ac = this.core.chars.get(a);
      if (now >= r.until || !dc || !ac || dc.life !== r.defLife || ac.life !== r.aggLife) { this.rights.delete(k); this.host.dirty(d); this.host.dirty(a); }
    }
  }

  /** 수배 최근 확인 구역: zoneCell 격자 칸 (정확 좌표가 아님) */
  private zoneOf(c: Character, now: number) {
    const s = P4CFG.wanted.zoneCell;
    return { x: (Math.floor(c.x / s) + 0.5) * s, y: (Math.floor(c.y / s) + 0.5) * s, r: s / 2, at: now };
  }

  /** 방 종료: 진행 중 수배·계약 종료 */
  endRoom(reason: string) {
    if (this.host.db) this.host.db.endRoom(this.host.roomId, reason, Date.now());
    this.wanted.clear(); this.rights.clear(); this.exParty.clear();
  }

  // ------------------------------------------------------------------ 표시
  /** pid 의 정당방위 권리(내가 반격할 수 있는 상대)와 나에게 걸린 권리(상대가 나에게 반격할 수 있음) */
  rightsView(pid: number): { mine: { id: number; name: string; left: number }[]; against: { id: number; name: string; left: number }[] } {
    const now = this.now();
    const mine: { id: number; name: string; left: number }[] = [], against: { id: number; name: string; left: number }[] = [];
    for (const [k, r] of this.rights) {
      if (now >= r.until) continue;
      const [d, a] = k.split('>').map(Number);
      const dc = this.core.chars.get(d), ac = this.core.chars.get(a);
      if (!dc || !ac || dc.life !== r.defLife || ac.life !== r.aggLife) continue;
      const left = Math.round((r.until - now) * 10) / 10;
      if (d === pid) mine.push({ id: a, name: this.host.nameOf(a), left });
      if (a === pid) against.push({ id: d, name: this.host.nameOf(d), left });
    }
    return { mine, against };
  }

  isWanted(acc: string | null) { return !!acc && this.wanted.has(acc); }
}

export const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);
