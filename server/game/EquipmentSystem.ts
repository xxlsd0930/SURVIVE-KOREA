// EquipmentSystem — 장비 착용·해제, 퀵슬롯, 아이템 사용(음식·의료품·특산품 버프), 연습용 표적 공격.
import { lineClear } from '../../shared/physics';
import { MAP_SCALE } from '../../shared/constants';
import { ITEMS } from '../data';
import { BAL } from './config';
import { SimCore, Character, TargetEnt, ID_TARGET, clamp } from './core';
import { findInv, fitSlots, slotCount } from './InventorySystem';
import { addXp, lvBonus } from './ProgressionSystem';
import { maxHp, maxStamina, updateDerived } from './SurvivalSystem';
import { isHostile, type Npc } from '../npc/NpcManager';

type Part = 'weapon' | 'body' | 'head' | 'bag';
const E = BAL.progression.effects;

export function partOf(id: string): Part | null {
  const d = ITEMS[id];
  if (!d) return null;
  if (d.weapon) return 'weapon';
  if (d.armor) return d.armor.slot;
  if (d.passive?.carry) return 'bag';
  return null;
}

export function equipFirstWeapon(core: SimCore, c: Character) {
  const s = c.inv.find(x => x && ITEMS[x.id]?.weapon && !ITEMS[x.id]?.weapon?.throw);
  if (s) equip(core, c, s.uid);
}

export function equip(core: SimCore, c: Character, uid: number): { ok: boolean; msg?: string } {
  const i = findInv(c, uid);
  if (i < 0) return { ok: false, msg: '인벤토리에 없는 아이템' };
  const s = c.inv[i]!;
  const part = partOf(s.id);
  if (!part) return { ok: false, msg: '장착할 수 없는 아이템' };
  const prev = c.equip[part];
  c.equip[part] = s;
  c.inv[i] = prev; // 이전 장비는 같은 칸으로 (교환)
  if (part === 'bag') fitSlots(c);
  core.markDirty(c);
  updateDerived(core, c);
  return { ok: true };
}

export function unequip(core: SimCore, c: Character, part: Part): { ok: boolean; msg?: string } {
  const s = c.equip[part];
  if (!s) return { ok: false, msg: '장착한 장비가 없습니다' };
  if (part === 'bag') {
    // 가방 칸에 물건이 있으면 해제 불가 (아이템 소실 방지)
    const base = slotCount(c) - BAL.inventory.bagSlots;
    if (c.inv.slice(base).some(x => x)) return { ok: false, msg: '가방 칸의 물건을 먼저 옮기세요' };
    const empty = c.inv.slice(0, base).findIndex(x => x === null);
    if (empty < 0) return { ok: false, msg: '빈 슬롯이 없습니다' };
    c.equip.bag = null;
    fitSlots(c);
    c.inv[empty] = s;
  } else {
    const empty = c.inv.findIndex(x => x === null);
    if (empty < 0) return { ok: false, msg: '빈 슬롯이 없습니다' };
    c.equip[part] = null;
    c.inv[empty] = s;
  }
  core.markDirty(c);
  updateDerived(core, c);
  return { ok: true };
}

const findAny = (c: Character, uid: number) => c.inv.find(s => s?.uid === uid) ?? Object.values(c.equip).find(s => s?.uid === uid) ?? null;

export function setQuick(core: SimCore, c: Character, q: number, uid: number | null): { ok: boolean; msg?: string } {
  if (!Number.isInteger(q) || q < 0 || q > 5) return { ok: false, msg: '잘못된 퀵슬롯' };
  if (uid !== null && !findAny(c, uid)) return { ok: false, msg: '아이템이 없습니다' };
  for (let k = 0; k < 6; k++) if (c.quick[k] === uid) c.quick[k] = null;
  c.quick[q] = uid;
  core.markDirty(c);
  return { ok: true };
}

/** 퀵슬롯 선택: 무기면 장착까지 한다. 소비 아이템은 클라이언트가 'use' 로 사용 */
export function selectQuick(core: SimCore, c: Character, q: number): { ok: boolean; msg?: string } {
  if (!Number.isInteger(q) || q < 0 || q > 5) return { ok: false, msg: '잘못된 퀵슬롯' };
  c.sel = q;
  core.markDirty(c);
  const uid = c.quick[q];
  if (uid !== null && c.equip.weapon?.uid !== uid) {
    const i = findInv(c, uid);
    if (i >= 0 && partOf(c.inv[i]!.id) === 'weapon') return equip(core, c, uid);
  }
  return { ok: true };
}

/** 아이템 사용 (음식·물·의료품·특산품·장비) */
export function useItem(core: SimCore, c: Character, uid: number): { ok: boolean; msg?: string } {
  const i = findInv(c, uid);
  if (i < 0) return { ok: false, msg: '아이템이 없습니다' };
  const s = c.inv[i]!;
  const def = ITEMS[s.id];
  if (!def) return { ok: false, msg: '알 수 없는 아이템' };
  if (partOf(s.id)) return equip(core, c, uid);
  if (['fuel_can', 'car_part', 'toolkit'].includes(s.id)) return { ok: false, msg: '차량 근처에서 차량 메뉴(E)로 사용하세요' };
  const u = def.use;
  if (!u) return { ok: false, msg: '사용할 수 없는 아이템' };
  const b = c.prof.bonus;
  const foodMul = (def.cat === 'food' || def.cat === 'special') ? (b.foodMul ?? 1) : 1;
  if (u.hunger) c.food = clamp(c.food + (u.hunger > 0 ? u.hunger * foodMul : u.hunger), 0, 100);
  if (u.thirst) c.water = clamp(c.water + (u.thirst > 0 ? u.thirst * foodMul : u.thirst), 0, 100);
  if (u.stamina) c.stamina = clamp(c.stamina + u.stamina, 0, maxStamina(c));
  if (u.fatigue) c.fatigue = clamp(c.fatigue + u.fatigue, 0, 100);
  if (u.temp) c.temp = clamp(c.temp + u.temp, 30, 43);
  if (u.infection) c.infection = clamp(c.infection + (u.infection < 0 ? u.infection * (b.infectionCureMul ?? 1) * (1 + lvBonus(c, 'medicine') * E.medicineHealPerLv) : u.infection), 0, 100);
  let healed = 0;
  if (u.hp) {
    const mul = def.cat === 'med' ? (b.healMul ?? 1) * (1 + lvBonus(c, 'medicine') * E.medicineHealPerLv) : 1;
    const before = c.hp;
    c.hp = Math.min(maxHp(c), c.hp + u.hp * mul);
    healed = c.hp - before;
  }
  let stopped = false;
  if (u.bleedStop && c.bleed > 0) { c.bleed = 0; stopped = true; }
  if (u.buff) addBuff(core, c, u.buff.type, u.buff.sec, u.buff.v, s.id);
  // 의학 경험치: 실제로 회복된 체력/멈춘 출혈만
  if (def.cat === 'med' && (healed > 0 || stopped)) addXp(core, c, 'medicine', (healed + (stopped ? 6 : 0)) / BAL.progression.xp.healHpPerXp, `med:${s.id}`);
  s.q -= 1;
  if (s.q <= 0) { c.inv[i] = null; for (let k = 0; k < 6; k++) if (c.quick[k] === uid) c.quick[k] = null; }
  core.markDirty(c);
  updateDerived(core, c);
  const kind = def.cat === 'special' ? 'special' : def.cat === 'med' ? 'heal' : def.cat === 'drink' ? 'drink' : 'eat';
  core.fx(c.x, c.y, kind, { id: c.pid, item: s.id, ...(def.cat === 'special' ? { text: (def as any).quote ?? def.name } : {}) });
  return { ok: true };
}

export function addBuff(core: SimCore, c: Character, type: string, sec: number, v: number, src: string) {
  const B = BAL.buffs;
  const ex = c.buffs.find(b => b.type === type);
  if (ex) { // 같은 종류: 효과는 큰 값, 시간은 연장하되 상한
    ex.v = Math.max(ex.v, v);
    ex.left = Math.min(sec * B.maxDurationMul, ex.left + sec);
    ex.src = src;
  } else {
    if (c.buffs.length >= B.maxActive) { c.buffs.sort((a, b) => a.left - b.left); c.buffs.shift(); }
    c.buffs.push({ type, left: sec, v, src });
  }
  core.markDirty(c);
}

// ---------------- 연습용 표적 (Phase 2 전투 검증용) ----------------
export function initTargets(core: SimCore) {
  const n = BAL.combat.targetsPerRegion;
  let id = 0;
  for (const rg of core.world.gen.regions) {
    for (let k = 0; k < n && k < rg.spawnPts.length; k++) {
      const [x, y] = rg.spawnPts[(k * 7) % rg.spawnPts.length];
      // 출생점 옆 걸을 수 있는 곳
      let tx = x, ty = y;
      for (const [dx, dy] of [[2, 0], [0, 2], [-2, 0], [0, -2], [2, 2]]) {
        const t = core.get(Math.floor(x + dx), Math.floor(y + dy));
        if (t !== undefined && core.world.get(x + dx, y + dy) !== undefined && isWalk(core, x + dx, y + dy)) { tx = x + dx; ty = y + dy; break; }
      }
      core.targets.push({ id: ID_TARGET + id++, x: tx, y: ty, hp: BAL.combat.targetHp, maxHp: BAL.combat.targetHp, lastHit: -999 });
    }
  }
}
import { TILES } from '../../shared/tiles';
const isWalk = (core: SimCore, x: number, y: number) => TILES[core.get(Math.floor(x), Math.floor(y))]?.walk ?? false;

export function tickTargets(core: SimCore) {
  const now = core.now();
  for (const t of core.targets) if (t.hp < t.maxHp && now - t.lastHit > BAL.combat.targetRegenSec) t.hp = t.maxHp;
}

/** 공격 — Phase 2 에서는 연습용 표적만 맞는다 (플레이어 공격은 Phase 4) */
export function attack(core: SimCore, c: Character, aim: number): { ok: boolean; msg?: string } {
  if (!c.alive) return { ok: false, msg: '사망 상태' };
  if (c.vehicle !== null) return { ok: false, msg: '차량 안에서는 공격할 수 없습니다' };
  if (!Number.isFinite(aim)) return { ok: false, msg: '잘못된 방향' };
  const now = core.now();
  const ws = c.equip.weapon;
  const wd = ws ? ITEMS[ws.id]?.weapon : undefined;
  const W = wd ?? BAL.combat.fist;
  if (wd?.throw) return { ok: false, msg: '투척 무기는 Phase 3~4에서 사용 가능합니다' };
  const cdMul = Math.max(0.7, 1 - lvBonus(c, 'combat') * 0.04) * (c.fatigue > BAL.survival.tiredThreshold ? 1.15 : 1);
  if (now < c.attackReadyAt) return { ok: false, msg: '' };
  c.attackReadyAt = now + W.cd * cdMul;
  c.a = aim;
  // 원거리 무기: 탄약 소모
  const ranged = !!wd?.ammo;
  if (ranged) {
    const ai = c.inv.findIndex(s => s?.id === wd!.ammo);
    if (ai < 0) return { ok: false, msg: '탄약이 없습니다' };
    const am = c.inv[ai]!; am.q--; if (am.q <= 0) c.inv[ai] = null;
    core.markDirty(c);
  }
  const range = ranged ? W.range * BAL.combat.rangedScale : W.range;
  const dmgMul = (1 + lvBonus(c, 'combat') * E.combatDmgPerLv) * (c.prof.bonus.weaponDmgMul ?? 1) * (1 + (c.buffs.find(b => b.type === 'strength')?.v ?? 0));
  const pellets = (wd as any)?.pellets ?? 1;
  core.fx(c.x, c.y, 'swing', { id: c.pid, item: ws?.id ?? 'fist', amount: Math.round(aim * 100) / 100 });
  // Phase 3 소음: 총성은 멀리, 근접 공격은 가까이
  core.noise.emit(now, c.x, c.y, ranged ? BAL.noise.gun : BAL.noise.melee, ranged ? 'gun' : 'melee', ranged ? 3 : 1, `atk:${c.pid}`);
  let total = 0;
  let hitT: TargetEnt | null = null;
  let hitN: Npc | null = null, npcDmg = 0;
  for (let p = 0; p < pellets; p++) {
    const spread = ((wd as any)?.spread ?? 0) * (p === 0 ? 0 : (p % 2 ? 1 : -1) * Math.ceil(p / 2));
    const ang = aim + spread;
    const t = pickTarget(core, c, ang, range + 0.5, ranged);
    if (!t) continue;
    const dmg = W.dmg * dmgMul;
    if (t.kind === 'n') {
      // Phase 3: 적대 NPC (우호 NPC 는 후보에서 빠진다). 피해·사망·전리품은 NpcManager 가 처리
      const got = core.npcs!.damage(t.n, dmg, c, ranged ? 'gun' : 'melee');
      npcDmg += got; hitN = t.n;
      continue;
    }
    t.t.hp = Math.max(0, t.t.hp - dmg); t.t.lastHit = now; total += dmg; hitT = t.t;
  }
  if (hitT) {
    core.fx(hitT.x, hitT.y, 'hit', { id: hitT.id, amount: Math.round(total) });
    addXp(core, c, 'combat', total / BAL.progression.xp.hitDmgPerXp, `hit:${hitT.id}`);
    if (hitT.hp <= 0) hitT.hp = hitT.maxHp; // 표적은 쓰러지면 바로 복구
  }
  if (hitN && npcDmg > 0) addXp(core, c, 'combat', npcDmg / BAL.progression.xp.hitDmgPerXp, `hitnpc:${hitN.def.id}`);
  // 내구도
  if (ws && wd && (hitT || hitN)) {
    ws.d = Math.max(0, (ws.d ?? 100) - (wd.wear ?? 1) * Math.max(0.5, 1 - lvBonus(c, 'combat') * E.combatWearPerLv) * (c.prof.bonus.weaponWearMul ?? 1));
    if (ws.d <= 0) { c.equip.weapon = null; core.toast(c.pid, `${ITEMS[ws.id]?.name ?? '무기'}가 부서졌습니다.`); updateDerived(core, c); }
    core.markDirty(c);
  }
  return { ok: true, msg: hitT || hitN ? undefined : '빗나감' };
}

type Pick = { kind: 't'; t: TargetEnt } | { kind: 'n'; n: Npc };
/** 공격 대상: 연습용 표적 + 적대 NPC (Phase 3). 가장 가까운 하나, 벽 너머 불가. 플레이어는 대상이 아님 (Phase 4) */
function pickTarget(core: SimCore, c: Character, ang: number, range: number, ranged: boolean): Pick | null {
  let best: Pick | null = null, bd = 1e9;
  const arc = (BAL.combat.meleeArcDeg / 2) * Math.PI / 180;
  const ok = (x: number, y: number, rad: number) => {
    const dx = x - c.x, dy = y - c.y;
    const d = Math.hypot(dx, dy);
    if (d > range + rad - 0.5 || d >= bd) return -1;
    if (ranged) {
      // 광선과 대상 원의 최근접 거리
      const along = dx * Math.cos(ang) + dy * Math.sin(ang);
      if (along < 0) return -1;
      const perp = Math.abs(-dx * Math.sin(ang) + dy * Math.cos(ang));
      if (perp > rad) return -1;
    } else {
      let da = Math.atan2(dy, dx) - ang;
      da = Math.atan2(Math.sin(da), Math.cos(da));
      if (Math.abs(da) > arc && d > 0.8) return -1;
    }
    if (!lineClear(core.get, c.x, c.y, x, y)) return -1;
    return d;
  };
  for (const t of core.targets) { const d = ok(t.x, t.y, 0.5 * MAP_SCALE * 0.5 + 0.25); if (d >= 0) { best = { kind: 't', t }; bd = d; } }
  if (core.npcs) {
    const near: Npc[] = [];
    core.npcs.near(c.x, c.y, range + 1, near);
    for (const n of near) {
      if (n.state === 'dead' || !isHostile(n)) continue;
      const d = ok(n.x, n.y, n.r + 0.3);
      if (d >= 0) { best = { kind: 'n', n }; bd = d; }
    }
  }
  return best;
}
