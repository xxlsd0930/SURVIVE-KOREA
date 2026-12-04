// Party — Phase 4 파티 (방 단위, 최대 4인). 서버가 초대 만료·인원·중복 가입·전투 중 가입을 판단한다.
// 멤버십 규칙:
//  - 방 단위로만 존재 (DB 저장 없음). 방 종료 시 해산.
//  - 재접속: 멤버십 유지 (같은 방의 같은 계정 = 같은 플레이어 번호).
//  - 사망: 멤버십 유지. 지도에는 사망 표시만, 좌표 없음.
//  - 끊김: 멤버십 유지, 지도 좌표는 접속 중·생존인 파티원에게만 공개.
//  - 전투 중(최근 PvP 공격·피격 combatLockSec 이내)에는 가입(수락) 불가. 이탈·추방은 가능하지만 이탈자와 남은 파티원 사이에 유예 시간 동안 피해 차단.
//  - 이번 판에 한 번이라도 같은 파티였던 계정 쌍은 서로의 현상금 계약을 수락·청구할 수 없다.
import { P4CFG } from './config';

export interface PartyHost {
  now(): number;
  exists(pid: number): boolean;
  connected(pid: number): boolean;
  accountOf(pid: number): string | null;
  nameOf(pid: number): string;
  combatLeft(pid: number): number;
  partyLeft(pid: number, others: number[]): void;
  changed(pids: number[]): void;
}

export interface PartyState { id: number; leader: number; members: number[] }

export class Parties {
  readonly parties = new Map<number, PartyState>();
  private of = new Map<number, number>();
  /** 받은 초대: 초대받은 pid → (초대한 pid → 만료 시각) */
  readonly invites = new Map<number, Map<number, number>>();
  /** 같은 판에 같은 파티였던 계정 쌍 */
  private ever = new Set<string>();
  private seq = 0;

  constructor(private host: PartyHost) {}

  partyOf(pid: number): PartyState | null { const id = this.of.get(pid); return id === undefined ? null : this.parties.get(id) ?? null; }
  sameParty(a: number, b: number) { const x = this.of.get(a); return x !== undefined && x === this.of.get(b); }
  everParty(a: string, b: string) { return this.ever.has(a < b ? `${a}|${b}` : `${b}|${a}`); }
  private markEver(members: number[]) {
    for (const a of members) for (const b of members) {
      if (a >= b) continue;
      const x = this.host.accountOf(a), y = this.host.accountOf(b);
      if (x && y) this.ever.add(x < y ? `${x}|${y}` : `${y}|${x}`);
    }
  }

  invite(from: number, to: number): { ok: boolean; msg?: string } {
    if (from === to) return { ok: false, msg: '자기 자신은 초대할 수 없습니다' };
    if (!this.host.exists(to)) return { ok: false, msg: '같은 방에 없는 플레이어입니다' };
    if (!this.host.connected(to)) return { ok: false, msg: '접속 중이 아닌 플레이어입니다' };
    if (this.partyOf(to)) return { ok: false, msg: '이미 다른 파티에 속한 플레이어입니다' };
    const p = this.partyOf(from);
    if (p && p.leader !== from) return { ok: false, msg: '파티장만 초대할 수 있습니다' };
    if (p && p.members.length >= P4CFG.party.max) return { ok: false, msg: `파티는 최대 ${P4CFG.party.max}명입니다` };
    let m = this.invites.get(to);
    if (!m) this.invites.set(to, (m = new Map()));
    m.set(from, this.host.now() + P4CFG.party.inviteSec);
    this.host.changed([from, to]);
    return { ok: true, msg: `${this.host.nameOf(to)} 님을 초대했습니다 (${P4CFG.party.inviteSec}초)` };
  }

  accept(to: number, from: number): { ok: boolean; msg?: string } {
    const m = this.invites.get(to);
    const until = m?.get(from);
    if (until === undefined) return { ok: false, msg: '받은 초대가 없습니다' };
    if (this.host.now() >= until) { m!.delete(from); this.host.changed([to]); return { ok: false, msg: '초대가 만료되었습니다' }; }
    if (this.partyOf(to)) return { ok: false, msg: '이미 파티에 속해 있습니다' };
    if (!this.host.exists(from)) { m!.delete(from); return { ok: false, msg: '초대한 플레이어가 없습니다' }; }
    const cl = Math.max(this.host.combatLeft(to), this.host.combatLeft(from));
    if (cl > 0) return { ok: false, msg: `전투 중에는 파티에 가입할 수 없습니다 (${Math.ceil(cl)}초)` };
    let p = this.partyOf(from);
    if (p && p.leader !== from) { m!.delete(from); return { ok: false, msg: '초대한 플레이어가 더 이상 파티장이 아닙니다' }; }
    if (p && p.members.length >= P4CFG.party.max) return { ok: false, msg: `파티가 가득 찼습니다 (최대 ${P4CFG.party.max}명)` };
    if (!p) { p = { id: ++this.seq, leader: from, members: [from] }; this.parties.set(p.id, p); this.of.set(from, p.id); }
    p.members.push(to);
    this.of.set(to, p.id);
    this.invites.delete(to); // 가입하면 받은 다른 초대는 모두 무효
    this.markEver(p.members);
    this.host.changed([...p.members]);
    return { ok: true, msg: '파티에 가입했습니다' };
  }

  decline(to: number, from: number): { ok: boolean; msg?: string } {
    const m = this.invites.get(to);
    if (!m?.delete(from)) return { ok: false, msg: '받은 초대가 없습니다' };
    this.host.changed([to, from]);
    return { ok: true };
  }

  leave(pid: number, why: 'leave' | 'kick' = 'leave'): { ok: boolean; msg?: string } {
    const p = this.partyOf(pid);
    if (!p) return { ok: false, msg: '파티에 속해 있지 않습니다' };
    p.members = p.members.filter(x => x !== pid);
    this.of.delete(pid);
    this.host.partyLeft(pid, p.members);
    const affected = [pid, ...p.members];
    if (p.members.length <= 1) { for (const x of p.members) this.of.delete(x); this.parties.delete(p.id); }
    else if (p.leader === pid) p.leader = p.members[0];
    this.host.changed(affected);
    return { ok: true, msg: why === 'kick' ? '파티에서 추방되었습니다' : '파티를 떠났습니다' };
  }

  kick(leader: number, target: number): { ok: boolean; msg?: string } {
    const p = this.partyOf(leader);
    if (!p || p.leader !== leader) return { ok: false, msg: '파티장만 추방할 수 있습니다' };
    if (leader === target || !p.members.includes(target)) return { ok: false, msg: '파티원이 아닙니다' };
    return this.leave(target, 'kick');
  }

  /** 만료 초대 정리 (Room 이 1초마다) */
  tick() {
    const now = this.host.now();
    for (const [to, m] of this.invites) {
      let ch = false;
      for (const [from, until] of m) if (now >= until || !this.host.exists(from)) { m.delete(from); ch = true; }
      if (!m.size) this.invites.delete(to);
      if (ch) this.host.changed([to]);
    }
  }

  invitesView(pid: number) {
    const now = this.host.now();
    return [...(this.invites.get(pid) ?? new Map<number, number>())].filter(([, u]) => u > now).map(([from, u]) => ({ from, name: this.host.nameOf(from), left: Math.round((u - now) * 10) / 10 }));
  }
}
