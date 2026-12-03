// InventorySystem — 슬롯·무게·스택·uid 기반 조작. 모든 변경은 검증 후 한 번에 적용한다(복제 방지).
import type { ItemStack } from '../../shared/protocol';
import { ITEMS, ItemDef } from '../data';
import { BAL } from './config';
import { SimCore, Character, clamp } from './core';
import { lvBonus } from './ProgressionSystem';

const INV = BAL.inventory;

export const itemDef = (id: string): ItemDef | undefined => ITEMS[id];
/** 내구도가 있는 아이템(무기·방어구·일부 도구)은 겹치지 않는다 */
export const hasDurability = (id: string) => { const d = ITEMS[id]; return !!(d && (d.weapon && !d.weapon.throw || d.armor || id === 'toolkit')); };
export const stackMax = (id: string) => (hasDurability(id) ? 1 : Math.max(1, ITEMS[id]?.stack ?? 1));
export const itemWeight = (s: ItemStack) => (ITEMS[s.id]?.w ?? 0) * s.q;

export function slotCount(c: Character): number {
  const bag = c.equip.bag ? INV.bagSlots : 0;
  return Math.min(INV.maxSlots, INV.slots + bag);
}

export function maxWeight(c: Character): number {
  const bag = c.equip.bag ? (ITEMS[c.equip.bag.id]?.passive?.carry ?? 0) : 0;
  return Math.min(INV.maxWeightCap, INV.maxWeight + bag + lvBonus(c, 'endurance') * INV.enduranceCarryPerLv);
}

export function totalWeight(c: Character): number {
  let w = 0;
  for (const s of c.inv) if (s) w += itemWeight(s);
  for (const s of Object.values(c.equip)) if (s) w += itemWeight(s);
  return Math.round(w * 100) / 100;
}

/** 슬롯 배열 길이를 현재 슬롯 수에 맞춘다 (가방 해제 시 뒤쪽 칸은 반드시 비어 있어야 함 — unequip 에서 검사) */
export function fitSlots(c: Character) {
  const n = slotCount(c);
  while (c.inv.length < n) c.inv.push(null);
  while (c.inv.length > n && c.inv[c.inv.length - 1] === null) c.inv.pop();
}

export function findInv(c: Character, uid: number): number { return c.inv.findIndex(s => s?.uid === uid); }
export function countItem(c: Character, id: string): number { let n = 0; for (const s of c.inv) if (s && s.id === id) n += s.q; return n; }

/** id 아이템을 몇 개까지 더 넣을 수 있는가 (슬롯·스택·무게 모두 고려) */
export function capacityFor(c: Character, id: string, ignoreWeight = false): number {
  const def = ITEMS[id];
  if (!def) return 0;
  const sm = stackMax(id);
  let bySlots = 0;
  for (const s of c.inv) {
    if (!s) bySlots += sm;
    else if (s.id === id && !hasDurability(id)) bySlots += Math.max(0, sm - s.q);
  }
  if (ignoreWeight || def.w <= 0) return bySlots;
  const byWeight = Math.floor((maxWeight(c) - totalWeight(c)) / def.w + 1e-9);
  return Math.max(0, Math.min(bySlots, byWeight));
}

/**
 * 스택을 인벤토리에 넣는다. 반환: 넣지 못한 수량.
 * keepUid=true 이고 통째로 빈 칸에 들어가면 uid 유지.
 */
export function addStack(core: SimCore, c: Character, st: ItemStack, preferSlot?: number): number {
  let q = st.q;
  const sm = stackMax(st.id);
  if (!hasDurability(st.id)) {
    for (const s of c.inv) {
      if (q <= 0) break;
      if (s && s.id === st.id && s.q < sm) { const k = Math.min(q, sm - s.q); s.q += k; q -= k; }
    }
  }
  const order: number[] = [];
  if (preferSlot !== undefined && preferSlot >= 0 && preferSlot < c.inv.length) order.push(preferSlot);
  for (let i = 0; i < c.inv.length; i++) if (i !== preferSlot) order.push(i);
  let first = true;
  for (const i of order) {
    if (q <= 0) break;
    if (c.inv[i]) continue;
    const k = Math.min(q, sm);
    c.inv[i] = { uid: first && k === st.q ? st.uid : core.uid(), id: st.id, q: k, ...(st.d !== undefined ? { d: st.d } : {}) };
    first = false;
    q -= k;
  }
  core.markDirty(c);
  return q;
}

export function giveItem(core: SimCore, c: Character, id: string, q: number, d?: number): number {
  if (!ITEMS[id] || q <= 0) return q;
  let left = q;
  if (hasDurability(id)) {
    while (left > 0) {
      const r = addStack(core, c, { uid: core.uid(), id, q: 1, d: d ?? 100 });
      if (r > 0) break;
      left--;
    }
    return left;
  }
  return addStack(core, c, { uid: core.uid(), id, q });
}

/** uid 스택에서 q개를 떼어 낸다(인벤토리 또는 장비). 반환: 떼어 낸 스택 */
export function takeFromInv(core: SimCore, c: Character, uid: number, q?: number): ItemStack | null {
  const i = findInv(c, uid);
  if (i >= 0) {
    const s = c.inv[i]!;
    const n = clamp(Math.floor(q ?? s.q), 1, s.q);
    if (n === s.q) { c.inv[i] = null; core.markDirty(c); return s; }
    s.q -= n; core.markDirty(c);
    return { uid: core.uid(), id: s.id, q: n, ...(s.d !== undefined ? { d: s.d } : {}) };
  }
  return null;
}

export function consumeItem(core: SimCore, c: Character, id: string, q: number): boolean {
  if (countItem(c, id) < q) return false;
  let left = q;
  for (let i = 0; i < c.inv.length && left > 0; i++) {
    const s = c.inv[i];
    if (!s || s.id !== id) continue;
    const k = Math.min(left, s.q);
    s.q -= k; left -= k;
    if (s.q <= 0) c.inv[i] = null;
  }
  core.markDirty(c);
  return true;
}

/** 상자 목록(컨테이너·트렁크·드롭)에 스택 합치기 */
export function boxAdd(box: ItemStack[], st: ItemStack) {
  if (!hasDurability(st.id)) {
    const ex = box.find(s => s.id === st.id && s.q < stackMax(st.id));
    if (ex) {
      const k = Math.min(st.q, stackMax(st.id) - ex.q);
      ex.q += k;
      if (st.q - k > 0) box.push({ ...st, q: st.q - k });
      return;
    }
  }
  box.push(st);
}
export const boxWeight = (box: ItemStack[]) => Math.round(box.reduce((a, s) => a + itemWeight(s), 0) * 100) / 100;

/** 인벤토리 내 이동·합치기·교환 */
export function moveSlot(core: SimCore, c: Character, uid: number, slot: number): { ok: boolean; msg?: string } {
  if (slot < 0 || slot >= c.inv.length) return { ok: false, msg: '잘못된 슬롯' };
  const i = findInv(c, uid);
  if (i < 0) return { ok: false, msg: '아이템이 없습니다' };
  if (i === slot) return { ok: true };
  const a = c.inv[i]!, b = c.inv[slot];
  if (!b) { c.inv[slot] = a; c.inv[i] = null; }
  else if (b.id === a.id && !hasDurability(a.id)) {
    const k = Math.min(a.q, stackMax(a.id) - b.q);
    if (k <= 0) { c.inv[slot] = a; c.inv[i] = b; }
    else { b.q += k; a.q -= k; if (a.q <= 0) c.inv[i] = null; }
  } else { c.inv[slot] = a; c.inv[i] = b; }
  core.markDirty(c);
  return { ok: true };
}

export function splitStack(core: SimCore, c: Character, uid: number, q: number): { ok: boolean; msg?: string } {
  const i = findInv(c, uid);
  if (i < 0) return { ok: false, msg: '아이템이 없습니다' };
  const s = c.inv[i]!;
  q = Math.floor(q);
  if (q < 1 || q >= s.q) return { ok: false, msg: '나눌 수량이 올바르지 않습니다' };
  const empty = c.inv.findIndex(x => x === null);
  if (empty < 0) return { ok: false, msg: '빈 슬롯이 없습니다' };
  s.q -= q;
  c.inv[empty] = { uid: core.uid(), id: s.id, q };
  core.markDirty(c);
  return { ok: true };
}
