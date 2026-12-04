// Trade — Phase 4 양방향 원자적 거래 (방 단위, 같은 방의 살아 있는 두 플레이어).
// 시작 조건: 둘 다 생존·접속·도보, 거리 range 이하, 벽에 가려지지 않음, 다른 거래 중이 아님.
// 제안: 인벤토리(장착 제외) 스택의 uid·수량. 제안이 바뀌면 버전이 오르고 양쪽 승인이 초기화된다.
// 성사: 같은 버전에 두 사람이 승인 → 그 자리에서 소유권·uid·수량을 다시 확인하고 양쪽 인벤토리에 한 번에 반영.
//       교환 후 슬롯·무게가 한쪽이라도 맞지 않으면 교환 전 상태로 되돌린다(아무것도 바뀌지 않음).
// 취소: 사망·끊김·거리 이탈·벽·만료·방 종료·전투·명시적 취소. 잠긴 uid 는 GameSim.handleAction 이 다른 변경 경로에서 거부한다.
import type { ItemStack } from '../../shared/protocol';
import { lineClear } from '../../shared/physics';
import type { SimCore, Character } from '../game/core';
import { addStack, totalWeight, maxWeight, findInv, fitSlots } from '../game/InventorySystem';
import { updateDerived } from '../game/SurvivalSystem';
import { P4CFG } from './config';

export interface TradeHost {
  core(): SimCore | null;
  now(): number;
  nameOf(pid: number): string;
  changed(pids: number[]): void;
  toast(pid: number, text: string): void;
}

export interface Offer { uid: number; q: number }
interface Session { id: number; a: number; b: number; offers: Map<number, Offer[]>; ver: number; ok: Set<number>; until: number }

export interface TradeView {
  id: number; other: { id: number; name: string }; ver: number; myOk: boolean; theirOk: boolean; left: number;
  mine: ItemStack[]; theirs: ItemStack[];
}

export class Trades {
  /** 받은 거래 요청: 받는 pid → (보낸 pid → 만료) */
  readonly reqs = new Map<number, Map<number, number>>();
  readonly sessions = new Map<number, Session>();
  private byPid = new Map<number, number>();
  private seq = 0;
  stats = { started: 0, done: 0, failed: 0, cancelled: 0 };

  constructor(private host: TradeHost) {}

  private char(pid: number): Character | null { return this.host.core()?.chars.get(pid) ?? null; }
  sessionOf(pid: number): Session | null { const id = this.byPid.get(pid); return id === undefined ? null : this.sessions.get(id) ?? null; }

  /** 시작·유지 조건. 문제 있으면 사유 */
  private why(a: Character | null, b: Character | null, range: number): string | null {
    if (!a || !b) return '상대가 없습니다';
    if (!a.alive || !b.alive) return '사망한 플레이어와는 거래할 수 없습니다';
    if (!a.connected || !b.connected) return '접속 중이 아닌 플레이어입니다';
    if (a.vehicle !== null || b.vehicle !== null) return '차량에서 내려야 거래할 수 있습니다';
    if (Math.hypot(a.x - b.x, a.y - b.y) > range) return `너무 멉니다 (${range}타일 이내)`;
    const core = this.host.core()!;
    if (!lineClear(core.get, a.x, a.y, b.x, b.y)) return '벽에 가려져 있습니다';
    return null;
  }

  request(from: number, to: number): { ok: boolean; msg?: string } {
    if (from === to) return { ok: false, msg: '자기 자신과는 거래할 수 없습니다' };
    if (this.sessionOf(from)) return { ok: false, msg: '이미 거래 중입니다' };
    if (this.sessionOf(to)) return { ok: false, msg: '상대가 다른 거래 중입니다' };
    const w = this.why(this.char(from), this.char(to), P4CFG.trade.range);
    if (w) return { ok: false, msg: w };
    let m = this.reqs.get(to);
    if (!m) this.reqs.set(to, (m = new Map()));
    m.set(from, this.host.now() + P4CFG.trade.requestSec);
    this.host.changed([from, to]);
    return { ok: true, msg: `${this.host.nameOf(to)} 님에게 거래를 요청했습니다` };
  }

  respond(to: number, from: number, accept: boolean): { ok: boolean; msg?: string } {
    const m = this.reqs.get(to);
    const until = m?.get(from);
    if (until === undefined) return { ok: false, msg: '받은 거래 요청이 없습니다' };
    m!.delete(from);
    if (!accept) { this.host.changed([to, from]); this.host.toast(from, `${this.host.nameOf(to)} 님이 거래를 거절했습니다`); return { ok: true }; }
    if (this.host.now() >= until) return { ok: false, msg: '거래 요청이 만료되었습니다' };
    if (this.sessionOf(from) || this.sessionOf(to)) return { ok: false, msg: '이미 거래 중입니다' };
    const w = this.why(this.char(from), this.char(to), P4CFG.trade.range);
    if (w) return { ok: false, msg: w };
    const s: Session = { id: ++this.seq, a: from, b: to, offers: new Map([[from, []], [to, []]]), ver: 1, ok: new Set(), until: this.host.now() + P4CFG.trade.sessionSec };
    this.sessions.set(s.id, s); this.byPid.set(from, s.id); this.byPid.set(to, s.id);
    this.reqs.delete(to); this.reqs.get(from)?.clear();
    this.stats.started++;
    this.host.changed([from, to]);
    return { ok: true, msg: '거래를 시작했습니다' };
  }

  /** 제안 교체 (전체). 검증: 인벤토리 소유·uid 중복 없음·수량 */
  offer(pid: number, items: Offer[]): { ok: boolean; msg?: string } {
    const s = this.sessionOf(pid);
    if (!s) return { ok: false, msg: '거래 중이 아닙니다' };
    const c = this.char(pid);
    if (!c || !c.alive) return { ok: false, msg: '사망 상태' };
    if (items.length > P4CFG.trade.maxOfferStacks) return { ok: false, msg: `한 번에 ${P4CFG.trade.maxOfferStacks}칸까지 올릴 수 있습니다` };
    const seen = new Set<number>();
    for (const it of items) {
      if (seen.has(it.uid)) return { ok: false, msg: '같은 물건을 두 번 올릴 수 없습니다' };
      seen.add(it.uid);
      const i = findInv(c, it.uid);
      if (i < 0) return { ok: false, msg: '인벤토리에 없는 물건입니다 (장착한 장비는 먼저 해제)' };
      if (!Number.isInteger(it.q) || it.q < 1 || it.q > c.inv[i]!.q) return { ok: false, msg: '수량이 올바르지 않습니다' };
    }
    s.offers.set(pid, items.map(x => ({ uid: x.uid, q: x.q })));
    s.ver++; s.ok.clear(); // 제안이 바뀌면 양쪽 승인 초기화
    this.host.changed([s.a, s.b]);
    return { ok: true };
  }

  /** 승인. 같은 버전에 두 사람이 승인하면 즉시 교환 */
  confirm(pid: number, ver: number): { ok: boolean; msg?: string } {
    const s = this.sessionOf(pid);
    if (!s) return { ok: false, msg: '거래 중이 아닙니다' };
    if (ver !== s.ver) return { ok: false, msg: '제안이 바뀌었습니다 — 다시 확인하고 승인하세요' };
    if (s.ok.has(pid)) return { ok: true, msg: '이미 승인했습니다' };
    s.ok.add(pid);
    if (s.ok.size < 2) { this.host.changed([s.a, s.b]); return { ok: true, msg: '승인했습니다 — 상대 승인 대기' }; }
    return this.execute(s);
  }

  cancel(pid: number, reason = '거래가 취소되었습니다'): { ok: boolean; msg?: string } {
    const s = this.sessionOf(pid);
    // 받은/보낸 요청도 정리
    let any = false;
    if (this.reqs.delete(pid)) any = true;
    for (const [to, m] of this.reqs) if (m.delete(pid)) { any = true; this.host.changed([to]); }
    if (!s) { if (any) this.host.changed([pid]); return any ? { ok: true } : { ok: false, msg: '거래 중이 아닙니다' }; }
    this.end(s, reason);
    return { ok: true };
  }

  private end(s: Session, reason: string | null) {
    this.sessions.delete(s.id); this.byPid.delete(s.a); this.byPid.delete(s.b);
    if (reason) { this.stats.cancelled++; this.host.toast(s.a, reason); this.host.toast(s.b, reason); }
    this.host.changed([s.a, s.b]);
  }

  /** 원자적 교환. 실패하면 양쪽 인벤토리를 교환 전 상태로 되돌린다 */
  private execute(s: Session): { ok: boolean; msg?: string } {
    const core = this.host.core()!;
    const A = this.char(s.a), B = this.char(s.b);
    const w = this.why(A, B, P4CFG.trade.breakRange);
    if (w) { this.end(s, `거래 실패: ${w}`); this.stats.failed++; return { ok: false, msg: w }; }
    const a = A!, b = B!;
    const snapA = a.inv.map(x => (x ? { ...x } : null)), snapB = b.inv.map(x => (x ? { ...x } : null));
    const qa = [...a.quick], qb = [...b.quick];
    const restore = () => { a.inv = snapA; b.inv = snapB; a.quick = qa; b.quick = qb; fitSlots(a); fitSlots(b); core.markDirty(a); core.markDirty(b); };
    const fail = (msg: string) => {
      restore();
      s.ok.clear(); s.ver++; // 같은 제안으로 다시 승인하지 않도록
      this.stats.failed++;
      this.host.changed([s.a, s.b]);
      this.host.toast(s.a, `거래 실패: ${msg}`); this.host.toast(s.b, `거래 실패: ${msg}`);
      return { ok: false, msg };
    };
    // 1) 양쪽에서 제안 물건을 떼어 낸다 (uid·수량 재확인)
    const take = (c: Character, offers: Offer[]): ItemStack[] | string => {
      const out: ItemStack[] = [];
      for (const o of offers) {
        const i = findInv(c, o.uid);
        if (i < 0) return `${c.name} 님의 제안 물건이 더 이상 없습니다`;
        const st = c.inv[i]!;
        if (st.q < o.q) return `${c.name} 님의 제안 수량이 부족합니다`;
        if (st.q === o.q) { c.inv[i] = null; out.push(st); for (let k = 0; k < 6; k++) if (c.quick[k] === st.uid) c.quick[k] = null; }
        else { st.q -= o.q; out.push({ uid: core.uid(), id: st.id, q: o.q, ...(st.d !== undefined ? { d: st.d } : {}) }); }
      }
      return out;
    };
    const ga = take(a, s.offers.get(s.a) ?? []);
    if (typeof ga === 'string') return fail(ga);
    const gb = take(b, s.offers.get(s.b) ?? []);
    if (typeof gb === 'string') return fail(gb);
    // 2) 상대에게 넣는다 (슬롯·스택)
    for (const st of ga) if (addStack(core, b, st) > 0) return fail(`${b.name} 님의 가방 칸이 부족합니다`);
    for (const st of gb) if (addStack(core, a, st) > 0) return fail(`${a.name} 님의 가방 칸이 부족합니다`);
    // 3) 무게 재확인 (교환 후 양쪽)
    if (totalWeight(a) > maxWeight(a) + 1e-9) return fail(`${a.name} 님이 들 수 있는 무게를 넘습니다`);
    if (totalWeight(b) > maxWeight(b) + 1e-9) return fail(`${b.name} 님이 들 수 있는 무게를 넘습니다`);
    updateDerived(core, a); updateDerived(core, b);
    core.markDirty(a); core.markDirty(b);
    this.stats.done++;
    core.p5?.onTrade(a, b, ga.length, gb.length);
    this.end(s, null);
    this.host.toast(s.a, '거래가 완료되었습니다'); this.host.toast(s.b, '거래가 완료되었습니다');
    return { ok: true, msg: '거래 완료' };
  }

  /** 주기 검사 (Room 이 0.5초마다): 거리 이탈·벽·사망·끊김·만료 */
  tick() {
    const now = this.host.now();
    for (const s of [...this.sessions.values()]) {
      if (now >= s.until) { this.end(s, '거래 시간이 만료되었습니다'); continue; }
      const w = this.why(this.char(s.a), this.char(s.b), P4CFG.trade.breakRange);
      if (w) this.end(s, `거래 취소: ${w}`);
    }
    for (const [to, m] of this.reqs) {
      let ch = false;
      for (const [from, u] of m) if (now >= u) { m.delete(from); ch = true; }
      if (!m.size) this.reqs.delete(to);
      if (ch) this.host.changed([to]);
    }
  }

  /** 잠긴 uid (거래 중이면 빈 집합이라도 반환 — 공격·제작 차단 판정용) */
  locks(pid: number): Set<number> | null {
    const s = this.sessionOf(pid);
    if (!s) return null;
    return new Set((s.offers.get(pid) ?? []).map(o => o.uid));
  }

  view(pid: number): TradeView | null {
    const s = this.sessionOf(pid);
    if (!s) return null;
    const other = s.a === pid ? s.b : s.a;
    const stacks = (who: number) => {
      const c = this.char(who);
      return (s.offers.get(who) ?? []).map(o => { const st = c?.inv.find(x => x?.uid === o.uid); return { uid: o.uid, id: st?.id ?? '?', q: o.q, ...(st?.d !== undefined ? { d: st.d } : {}) }; });
    };
    return { id: s.id, other: { id: other, name: this.host.nameOf(other) }, ver: s.ver, myOk: s.ok.has(pid), theirOk: s.ok.has(other), left: Math.max(0, Math.round(s.until - this.host.now())), mine: stacks(pid), theirs: stacks(other) };
  }

  reqView(pid: number) {
    const now = this.host.now();
    return [...(this.reqs.get(pid) ?? new Map<number, number>())].filter(([, u]) => u > now).map(([from, u]) => ({ from, name: this.host.nameOf(from), left: Math.round((u - now) * 10) / 10 }));
  }

  /** 방 종료: 모든 거래 취소 */
  endAll(reason: string) { for (const s of [...this.sessions.values()]) this.end(s, reason); this.reqs.clear(); }
}
