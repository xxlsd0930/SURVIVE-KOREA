// LootSystem — 컨테이너·드롭(떨어진 물건)·상자 접근 검증.
// 컨테이너 내용물은 "최초 조사 시" 시드(seed ^ id)로 생성하고, 이후 방 전체가 같은 상태를 공유한다.
import type { BoxRef, BoxView, ItemStack } from '../../shared/protocol';
import { T, TILES, isFurniture } from '../../shared/tiles';
import { lineClear } from '../../shared/physics';
import { MAP_SCALE } from '../../shared/constants';
import { BUILDINGS, ITEMS, REGIONS } from '../data';
import { mulberry32 } from '../util';
import { BAL } from './config';
import { SimCore, Character, ContainerEnt, DropEnt, ID_CONTAINER, ID_DROP, ID_VEHICLE } from './core';
import { hasDurability, boxAdd, boxWeight } from './InventorySystem';
import { lvBonus } from './ProgressionSystem';

const INV = BAL.inventory;

export const FURN_KIND: Record<number, [string, string]> = {
  [T.F_SHELF]: ['shelf', '진열대'], [T.F_FRIDGE]: ['fridge', '냉장고'], [T.F_COUNTER]: ['counter', '계산대'], [T.F_BED]: ['bed', '침대'],
  [T.F_SOFA]: ['sofa', '소파'], [T.F_TABLE]: ['table', '식탁'], [T.F_CABINET]: ['cabinet', '약품 보관함'], [T.F_LOCKER]: ['locker', '보관함'],
  [T.F_WORKBENCH]: ['workbench', '공구함'], [T.F_STALL]: ['stall', '판매대'], [T.F_PUMP]: ['pump', '주유기'], [T.F_CRATE]: ['crate', '장비 상자'], [T.F_DESK]: ['desk', '책상'],
};
/** 가구 정보가 없을 때(World 갱신 전) 건물 종류로 추정 */
const BTYPE_KIND: Record<string, [string, string]> = {
  convenience: ['shelf', '진열대'], mart: ['shelf', '진열대'], market: ['stall', '판매대'], hospital: ['cabinet', '약품 보관함'], police: ['locker', '보관함'],
  gas: ['workbench', '공구함'], factory: ['workbench', '공구함'], warehouse: ['crate', '상자'], house: ['fridge', '냉장고'], apartment: ['fridge', '냉장고'],
  farmhouse: ['crate', '창고 상자'], school: ['desk', '사물함'], lab: ['cabinet', '보관함'], military: ['crate', '장비 상자'], terminal: ['locker', '보관함'],
  port_wh: ['crate', '상자'], control: ['crate', '장비 상자'],
};

export function initContainers(core: SimCore) {
  const list = core.world.gen.containers as (typeof core.world.gen.containers[number] & { id?: number; furn?: number })[];
  core.containers = list.map((cs, i) => {
    const idx = cs.id ?? i;
    const furn = cs.furn ?? (isFurniture(core.get(Math.floor(cs.x), Math.floor(cs.y))) ? core.get(Math.floor(cs.x), Math.floor(cs.y)) : null);
    const [kind, fname] = (furn !== null && FURN_KIND[furn]) || BTYPE_KIND[cs.btype] || ['crate', '상자'];
    const label = BUILDINGS[cs.btype]?.label ?? '';
    return { id: ID_CONTAINER + idx, idx, x: cs.x, y: cs.y, btype: cs.btype, region: cs.region, furn, kind, name: cs.specialty ? `${label} 특산품 ${fname}`.trim() : `${label} ${fname}`.trim(), items: null, searched: false, ver: 0, specialty: !!cs.specialty };
  });
  core.containerGrid.clear();
  core.containers.forEach((c, i) => {
    const k = cellKey(c.x, c.y);
    let a = core.containerGrid.get(k);
    if (!a) core.containerGrid.set(k, (a = []));
    a.push(i);
  });
}
const CELL = 32;
export const cellKey = (x: number, y: number) => Math.floor(x / CELL) * 100000 + Math.floor(y / CELL);

export function containersNear(core: SimCore, x: number, y: number, r: number): ContainerEnt[] {
  const out: ContainerEnt[] = [];
  const c0x = Math.floor((x - r) / CELL), c1x = Math.floor((x + r) / CELL), c0y = Math.floor((y - r) / CELL), c1y = Math.floor((y + r) / CELL);
  for (let cx = c0x; cx <= c1x; cx++) for (let cy = c0y; cy <= c1y; cy++) {
    const a = core.containerGrid.get(cx * 100000 + cy);
    if (!a) continue;
    for (const i of a) { const c = core.containers[i]; if (Math.abs(c.x - x) <= r && Math.abs(c.y - y) <= r) out.push(c); }
  }
  return out;
}

/** 시드 기반 내용물 생성 */
export function rollLoot(core: SimCore, cont: ContainerEnt, searcher?: Character): ItemStack[] {
  const def = BUILDINGS[cont.btype];
  if (!def) return [];
  const rng = mulberry32((core.seed ^ Math.imul(cont.idx + 1, 2654435761)) >>> 0);
  const region = cont.region ? REGIONS.find(r => r.id === cont.region) : undefined;
  const res = region?.resource ?? 2;
  const seoul = cont.region === 'seoul';
  const gradeMul: Record<string, number> = {
    common: 1, advanced: 0.8 + 0.1 * res, rare: (0.6 + 0.15 * res) * (seoul ? 1.4 : 1), legendary: (0.4 + 0.2 * res) * (seoul ? 1.6 : 1),
  };
  const table: { id: string; w: number; a: number; b: number }[] = [];
  for (const [id0, w, a, b] of def.loot) {
    let id = id0;
    if (id === '@SPECIALTY') { if (!region?.specialty) continue; id = region.specialty; }
    const it = ITEMS[id];
    if (!it) continue;
    let ww = w * (gradeMul[it.grade] ?? 1) * core.env.lootMul(cont.x, cont.y, id);
    if (searcher?.prof.bonus.foodLootBonus && (it.cat === 'food' || it.cat === 'special') && (cont.btype === 'farmhouse' || cont.btype === 'market')) ww *= 1 + searcher.prof.bonus.foodLootBonus;
    table.push({ id, w: ww, a, b });
  }
  const sum = table.reduce((s, e) => s + e.w, 0);
  const items: ItemStack[] = [];
  if (!sum) return items;
  let rolls = def.rolls[0] + Math.floor(rng() * (def.rolls[1] - def.rolls[0] + 1));
  // 빈 컨테이너도 일정 확률로 존재 (현실감) — 생존 숙련도가 높으면 추가 뽑기
  if (rng() < 0.12 && !cont.specialty) rolls = 0;
  if (searcher && rng() < lvBonus(searcher, 'survival') * BAL.progression.effects.survivalExtraRollPerLv) rolls++;
  // Phase 3: 붕괴·화재로 손상된 건물은 내용물 절반 (특산품 보장 컨테이너는 아래에서 보장 유지)
  if (cont.damaged) rolls = Math.floor(rolls / 2);
  for (let k = 0; k < rolls; k++) {
    let x = rng() * sum, e = table[0];
    for (const t of table) { x -= t.w; if (x <= 0) { e = t; break; } }
    const q = e.a + Math.floor(rng() * (e.b - e.a + 1));
    if (hasDurability(e.id)) for (let j = 0; j < q; j++) items.push({ uid: core.uid(), id: e.id, q: 1, d: 35 + Math.floor(rng() * 66) });
    else boxAdd(items, { uid: core.uid(), id: e.id, q });
  }
  // 특산품 보장 컨테이너: 특산품이 뽑히지 않았으면 1~2개 넣는다 (컨테이너당 한 번만 생성되므로 무한 파밍 불가)
  if (cont.specialty && region?.specialty && ITEMS[region.specialty] && !items.some(s => s.id === region.specialty)) {
    boxAdd(items, { uid: core.uid(), id: region.specialty, q: 1 + Math.floor(rng() * 2) });
  }
  return items;
}

// ---------------- 드롭 ----------------
export function createDrop(core: SimCore, x: number, y: number, name: string, items: ItemStack[]): DropEnt | null {
  if (!items.length) return null;
  // 가까운 같은 이름 드롭에 합친다
  for (const d of core.drops.values()) if (d.name === name && Math.hypot(d.x - x, d.y - y) < 1.2) { for (const s of items) boxAdd(d.items, s); d.ver++; d.expireAt = core.now() + INV.dropExpireSec; return d; }
  const d: DropEnt = { id: ID_DROP + ++core.dropSeq, x, y, name, items: [], ver: 0, expireAt: core.now() + INV.dropExpireSec };
  for (const s of items) boxAdd(d.items, s);
  core.drops.set(d.id, d);
  return d;
}

// ---------------- 상자 접근 ----------------
export interface BoxAccess { items: ItemStack[]; name: string; maxWeight: number | null; bump(): void; ver(): number; ent: 'c' | 'v' | 'd'; cont?: ContainerEnt }

export function resolveBox(core: SimCore, ref: BoxRef): BoxAccess | null {
  if (ref.t === 'c') {
    const c = core.containers[ref.id - ID_CONTAINER];
    if (!c || c.id !== ref.id) return null;
    return { items: c.items ?? [], name: c.name, maxWeight: null, bump: () => { c.ver++; }, ver: () => c.ver, ent: 'c', cont: c };
  }
  if (ref.t === 'd') {
    const d = core.drops.get(ref.id);
    if (!d) return null;
    return { items: d.items, name: d.name, maxWeight: null, bump: () => { d.ver++; }, ver: () => d.ver, ent: 'd' };
  }
  const v = core.vehicles.get(ref.id);
  if (!v || ref.id < ID_VEHICLE) return null;
  return { items: v.trunk, name: `${v.def.name} 트렁크`, maxWeight: v.def.trunk, bump: () => { v.ver++; }, ver: () => v.ver, ent: 'v' };
}

/** 거리·시야·상태 검증. 통과하면 null, 실패하면 사유 */
export function checkReach(core: SimCore, c: Character, ref: BoxRef): string | null {
  if (!c.alive) return '사망 상태입니다';
  if (ref.t === 'v') {
    const v = core.vehicles.get(ref.id);
    if (!v) return '차량이 없습니다';
    if (c.vehicle === v.id) return null;
    if (c.vehicle !== null) return '차량에서 내려야 합니다';
    const reach = INV.trunkReach + v.def.len * MAP_SCALE * 0.5;
    if (Math.hypot(v.st.x - c.x, v.st.y - c.y) > reach) return '차량에서 너무 멉니다';
    return null;
  }
  if (c.vehicle !== null) return '차량에서 내려야 합니다';
  let x: number, y: number;
  if (ref.t === 'c') { const k = core.containers[ref.id - ID_CONTAINER]; if (!k) return '대상이 없습니다'; x = k.x; y = k.y; }
  else { const d = core.drops.get(ref.id); if (!d) return '대상이 없습니다'; x = d.x; y = d.y; }
  if (Math.hypot(x - c.x, y - c.y) > INV.reach) return '너무 멉니다';
  if (!lineClear(core.get, c.x, c.y, x, y)) return '벽 너머에 있습니다';
  return null;
}

export function boxView(core: SimCore, ref: BoxRef): BoxView | null {
  const b = resolveBox(core, ref);
  if (!b) return null;
  return { box: ref, name: b.name, items: b.items.map(s => ({ ...s })), weight: boxWeight(b.items), maxWeight: b.maxWeight };
}

export const isWalkTile = (core: SimCore, x: number, y: number) => TILES[core.get(Math.floor(x), Math.floor(y))]?.walk ?? false;
