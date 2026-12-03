// VehicleSystem — 차량 생성·운전·연료·내구도·다인 탑승·트렁크·수리·주유.
// 물리는 shared/vehicle.ts stepVehicle (결정적, 클라이언트 예측과 공용).
import { stepVehicle, poseBlocked, VehiclePhysDef, VehicleTuning, bodyCircles } from '../../shared/vehicle';
import { blockedAt } from '../../shared/physics';
import { T, TILES } from '../../shared/tiles';
import { MAP_SCALE } from '../../shared/constants';
import type { VehicleSelf } from '../../shared/protocol';
import { VEHICLES, ITEMS } from '../data';
import { mulberry32 } from '../util';
import { BAL } from './config';
import { SimCore, Character, VehicleEnt, ID_VEHICLE, clamp, r1 } from './core';
import { addXp, driveXp, lvBonus } from './ProgressionSystem';
import { applyDamage } from './DamageSystem';
import { countItem, consumeItem, findInv } from './InventorySystem';
import { addBleed } from './SurvivalSystem';

const V = BAL.vehicle;
const E = BAL.progression.effects;
export const TUNING: VehicleTuning = {
  speedScale: V.speedScale, reverseMax: V.reverseMax, drag: V.drag, brakeMul: V.brakeMul, turnMinSpeed: V.turnMinSpeed,
  offroadFloor: V.offroadFloor, steepSpeedMul: V.steepSpeedMul, steepTurnMul: V.steepTurnMul,
};

export const physDef = (v: VehicleEnt): VehiclePhysDef => v.def as unknown as VehiclePhysDef;

export function initVehicles(core: SimCore): { created: number; skipped: number } {
  const rng = mulberry32((core.seed * 31 + 7) >>> 0);
  let created = 0, skipped = 0;
  core.world.gen.vehicles.forEach((sp, i) => {
    const def = VEHICLES[sp.type];
    if (!def) { skipped++; return; }
    // 스폰 자세가 막혀 있으면 방향을 돌려 본다. 어느 방향도 안 되면 생성하지 않는다(움직일 수 없는 차 방지).
    let a = sp.angle;
    const pd = def as unknown as VehiclePhysDef;
    if (poseBlocked(core.get, pd, sp.x, sp.y, a)) {
      let ok = false;
      for (let k = 1; k < 8 && !ok; k++) { const aa = sp.angle + (k * Math.PI) / 4; if (!poseBlocked(core.get, pd, sp.x, sp.y, aa)) { a = aa; ok = true; } }
      if (!ok) { skipped++; rng(); rng(); return; }
    }
    const boat = def.mode === 'boat';
    const [f0, f1] = boat ? V.boatInitialFuel : V.initialFuel;
    const [h0, h1] = boat ? [0.8, 1] : V.initialHp;
    const fuel = Math.round(def.fuelMax * (f0 + rng() * (f1 - f0)));
    const hp = Math.round(def.hp * (h0 + rng() * (h1 - h0)));
    const trunk = [];
    for (const id of def.loot ?? []) if (ITEMS[id] && rng() < 0.6) trunk.push({ uid: core.uid(), id, q: id.startsWith('ammo') ? 6 : 1 });
    if (rng() < 0.25) trunk.push({ uid: core.uid(), id: rng() < 0.5 ? 'water' : 'snack', q: 1 });
    if (rng() < 0.12) trunk.push({ uid: core.uid(), id: 'fuel_can', q: 1 });
    core.vehicles.set(ID_VEHICLE + i, {
      id: ID_VEHICLE + i, def, st: { x: sp.x, y: sp.y, a, v: 0 }, fuel, hp, hpMax: def.hp,
      seats: new Array(def.seats).fill(null), trunk, ver: 0, hornAt: -99,
    });
    created++;
  });
  return { created, skipped };
}

function driverOf(core: SimCore, v: VehicleEnt): Character | null {
  const pid = v.seats[0];
  if (pid === null) return null;
  const c = core.chars.get(pid);
  return c && c.alive && c.connected ? c : null;
}

export function vehicleSpeedMul(core: SimCore, v: VehicleEnt, d: Character | null): number {
  let m = v.hp / v.hpMax < 0.25 ? V.lowHpSpeedMul : 1;
  if (d) m *= (d.prof.bonus.vehicleSpeedMul ?? 1) * (1 + lvBonus(d, 'driving') * E.drivingSpeedPerLv);
  // Phase 3: 폭설 등 재난 구역 차량 속도 (선박은 태풍 접지력만 받음)
  const z = core.env.zone(v.st.x, v.st.y);
  if (z.vehicleSpeed !== 1 && v.def.mode !== 'boat') m *= z.vehicleSpeed;
  return m;
}

export function tickVehicles(core: SimCore, dt: number) {
  for (const v of core.vehicles.values()) {
    const d = driverOf(core, v);
    if (!d && v.st.v === 0) continue; // 정지한 빈 차는 계산 생략
    const ctl = d ? d.ctl : { thr: 0, steer: 0, brake: true };
    const res = stepVehicle(v.st, ctl, dt, core.get, physDef(v), {
      speedMul: vehicleSpeedMul(core, v, d), grip: core.env.gripAt(v.st.x, v.st.y), hasFuel: v.fuel > 0 && v.hp > 0,
    }, TUNING);
    if (res.moved > 0) {
      const fuelMul = d ? (d.prof.bonus.fuelMul ?? 1) * Math.max(0.6, 1 - lvBonus(d, 'driving') * E.drivingFuelPerLv) : 1;
      v.fuel = Math.max(0, v.fuel - (res.moved / MAP_SCALE) * v.def.fuelUse * fuelMul);
      if (d) driveXp(core, d, res.moved);
    }
    if (res.hit && res.impact > V.crashMinSpeed) crash(core, v, res.impact, d);
    // Phase 3 소음: 엔진 소리 (속도 비례) — 운전자가 있거나 굴러가는 차
    if (Math.abs(v.st.v) > 0.5) core.noise.emit(core.now(), v.st.x, v.st.y, BAL.noise.vehicleBase + Math.abs(v.st.v) * BAL.noise.vehiclePerSpeed, 'vehicle', 0.8, `veh:${v.id}`);
    // 탑승자 위치 동기화
    for (const pid of v.seats) if (pid !== null) { const c = core.chars.get(pid); if (c) { c.x = v.st.x; c.y = v.st.y; c.a = v.st.a; } }
  }
}

function crash(core: SimCore, v: VehicleEnt, impact: number, d: Character | null) {
  const reduce = d ? Math.max(0.4, 1 - lvBonus(d, 'driving') * E.drivingCrashPerLv) : 1;
  const dmg = (impact - V.crashMinSpeed) * V.crashVehicleDmgPerSpeed * reduce;
  v.hp = Math.max(0, v.hp - dmg);
  v.ver++;
  core.fx(v.st.x, v.st.y, 'crash', { id: v.id, amount: Math.round(dmg) });
  core.noise.emit(core.now(), v.st.x, v.st.y, BAL.noise.crash, 'crash', 3);
  if (v.hp <= 0) core.fx(v.st.x, v.st.y, 'crash', { id: v.id, text: '차량 파손' });
  if (impact > V.crashOccupantMinSpeed) {
    const od = (impact - V.crashOccupantMinSpeed) * V.crashOccupantDmgPerSpeed * reduce;
    for (const pid of [...v.seats]) {
      if (pid === null) continue;
      const c = core.chars.get(pid);
      if (!c) continue;
      if (impact > V.crashBleedSpeed) addBleed(c, 0.25);
      applyDamage(core, c, od, 'vehicle_crash');
    }
  }
}

// ---------------- 탑승 ----------------
export function enterVehicle(core: SimCore, c: Character, vid: number, seat?: number): { ok: boolean; msg?: string } {
  if (!c.alive) return { ok: false, msg: '사망 상태' };
  if (c.vehicle !== null) return { ok: false, msg: '이미 탑승 중' };
  if (c.job) return { ok: false, msg: '작업 중입니다' };
  const v = core.vehicles.get(vid);
  if (!v) return { ok: false, msg: '차량이 없습니다' };
  const reach = V.enterReach + v.def.len * MAP_SCALE * 0.5;
  if (Math.hypot(v.st.x - c.x, v.st.y - c.y) > reach) return { ok: false, msg: '차량에서 너무 멉니다' };
  if (v.hp <= 0) return { ok: false, msg: '파손된 차량입니다 — 차량 부품으로 수리해야 탈 수 있습니다' };
  if (Math.abs(v.st.v) > V.maxExitSpeed) return { ok: false, msg: '움직이는 차량에는 탈 수 없습니다' };
  let s = seat ?? -1;
  if (s >= 0) {
    if (!Number.isInteger(s) || s >= v.seats.length) return { ok: false, msg: '없는 좌석' };
    if (v.seats[s] !== null) return { ok: false, msg: '이미 사람이 앉은 좌석' };
  } else {
    s = v.seats.findIndex(x => x === null);
    if (s < 0) return { ok: false, msg: '빈 좌석이 없습니다' };
  }
  v.seats[s] = c.pid;
  c.vehicle = v.id; c.seat = s;
  c.x = v.st.x; c.y = v.st.y;
  c.ctl = { thr: 0, steer: 0, brake: true };
  if (c.openBox && c.openBox.t !== 'v') { c.openBox = null; c.boxClosedPending = true; }
  core.markDirty(c);
  core.fx(v.st.x, v.st.y, 'enter', { id: c.pid, text: v.def.name });
  return { ok: true };
}

/** 하차 지점 탐색: 차체 좌우 → 앞뒤 → 주변. 보트는 걸을 수 있는 땅이 4타일 안에 있어야 한다 */
export function findExitSpot(core: SimCore, v: VehicleEnt): { x: number; y: number } | null {
  const { x, y, a } = v.st;
  const half = (v.def.wid * MAP_SCALE) / 2 + 0.7, lenH = (v.def.len * MAP_SCALE) / 2 + 0.7;
  const cands: [number, number][] = [];
  const nx = -Math.sin(a), ny = Math.cos(a), fx = Math.cos(a), fy = Math.sin(a);
  for (const sgn of [1, -1]) cands.push([x + nx * half * sgn, y + ny * half * sgn]);
  for (const sgn of [-1, 1]) cands.push([x + fx * lenH * sgn, y + fy * lenH * sgn]);
  const maxR = v.def.mode === 'boat' ? 4 * MAP_SCALE : 3 * MAP_SCALE;
  for (let r = 1; r <= maxR; r++) for (let k = 0; k < 12; k++) {
    const ang = (k / 12) * Math.PI * 2;
    cands.push([x + Math.cos(ang) * (half + r * 0.5), y + Math.sin(ang) * (half + r * 0.5)]);
  }
  const body = bodyCircles(physDef(v), x, y, a);
  for (const [cx, cy] of cands) {
    if (blockedAt(core.get, cx, cy, 0.33, 'walk')) continue;
    if (body.some(b => Math.hypot(b.x - cx, b.y - cy) < b.r + 0.33)) continue;
    const t = core.get(Math.floor(cx), Math.floor(cy));
    if (!TILES[t]?.walk) continue;
    return { x: cx, y: cy };
  }
  return null;
}

export function exitVehicle(core: SimCore, c: Character): { ok: boolean; msg?: string } {
  if (c.vehicle === null) return { ok: false, msg: '탑승 중이 아닙니다' };
  const v = core.vehicles.get(c.vehicle);
  if (!v) { c.vehicle = null; return { ok: true }; }
  if (Math.abs(v.st.v) > V.maxExitSpeed) return { ok: false, msg: '차를 먼저 세우세요 (Space)' };
  const spot = findExitSpot(core, v);
  if (!spot) return { ok: false, msg: v.def.mode === 'boat' ? '육지·부두 가까이에서 내릴 수 있습니다' : '안전한 하차 지점이 없습니다' };
  leaveSeat(core, c, false, spot);
  return { ok: true };
}

/** 좌석에서 빠지기 (사망·끊김 포함). force=true 이면 하차 지점이 없어도 차량 위치에 내려놓는다 */
export function leaveSeat(core: SimCore, c: Character, force: boolean, spot?: { x: number; y: number }) {
  const v = c.vehicle !== null ? core.vehicles.get(c.vehicle) : undefined;
  if (v) {
    const i = v.seats.indexOf(c.pid);
    if (i >= 0) v.seats[i] = null;
    const p = spot ?? findExitSpot(core, v);
    if (p) { c.x = p.x; c.y = p.y; } else if (force) { c.x = v.st.x; c.y = v.st.y; }
    core.fx(c.x, c.y, 'exit', { id: c.pid });
  }
  if (c.openBox?.t === 'v') { c.openBox = null; c.boxClosedPending = true; }
  c.vehicle = null; c.seat = -1;
  c.ctl = { thr: 0, steer: 0, brake: true };
  core.markDirty(c);
}

export function switchSeat(core: SimCore, c: Character, seat: number): { ok: boolean; msg?: string } {
  if (c.vehicle === null) return { ok: false, msg: '탑승 중이 아닙니다' };
  const v = core.vehicles.get(c.vehicle)!;
  if (!Number.isInteger(seat) || seat < 0 || seat >= v.seats.length) return { ok: false, msg: '없는 좌석' };
  if (v.seats[seat] !== null) return { ok: false, msg: '이미 사람이 앉은 좌석' };
  if (Math.abs(v.st.v) > V.maxExitSpeed) return { ok: false, msg: '정차 중에만 자리를 바꿀 수 있습니다' };
  v.seats[c.seat] = null; v.seats[seat] = c.pid; c.seat = seat;
  c.ctl = { thr: 0, steer: 0, brake: true };
  core.markDirty(c);
  return { ok: true };
}

// ---------------- 주유·수리·경적 ----------------
function nearVehicle(core: SimCore, c: Character, vid: number): VehicleEnt | string {
  const v = core.vehicles.get(vid);
  if (!v) return '차량이 없습니다';
  if (c.vehicle === vid) return v;
  if (c.vehicle !== null) return '다른 차량에 탑승 중';
  const reach = BAL.inventory.trunkReach + v.def.len * MAP_SCALE * 0.5;
  if (Math.hypot(v.st.x - c.x, v.st.y - c.y) > reach) return '차량에서 너무 멉니다';
  return v;
}

/** 근처 주유기 타일 찾기 (재고는 주유기 묶음별) */
function findPump(core: SimCore, v: VehicleEnt): number | null {
  const R = V.pumpReach + v.def.len * MAP_SCALE * 0.5;
  const x0 = Math.floor(v.st.x - R), x1 = Math.floor(v.st.x + R), y0 = Math.floor(v.st.y - R), y1 = Math.floor(v.st.y + R);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (core.get(x, y) === T.F_PUMP) return Math.floor(x / 8) * 100000 + Math.floor(y / 8);
  // 주유기 가구가 없는 지도(World 갱신 전): 주유소 건물 문 근처면 허용
  for (const b of core.world.gen.buildings) if (b.type === 'gas' && Math.hypot(b.door[0] - v.st.x, b.door[1] - v.st.y) < R + 3) return -1 - b.id;
  return null;
}

export function refuel(core: SimCore, c: Character, vid: number): { ok: boolean; msg?: string } {
  if (!c.alive) return { ok: false, msg: '사망 상태' };
  if (c.job) return { ok: false, msg: '다른 작업 중입니다' };
  const v = nearVehicle(core, c, vid);
  if (typeof v === 'string') return { ok: false, msg: v };
  if (v.fuel >= v.def.fuelMax - 0.5) return { ok: false, msg: '연료가 가득 찼습니다' };
  const hasCan = countItem(c, 'fuel_can') > 0;
  const pump = hasCan ? null : findPump(core, v);
  if (!hasCan && pump === null) return { ok: false, msg: '연료통이 없고 근처에 주유기도 없습니다' };
  if (!hasCan && !core.env.pumpsWork()) return { ok: false, msg: '정전으로 주유기가 작동하지 않습니다' };
  if (!hasCan && (core.pumpStock.get(pump!) ?? V.pumpStock) <= 0) return { ok: false, msg: '이 주유소의 연료가 바닥났습니다' };
  const t = V.refuelTime * (c.prof.bonus.repairTimeMul ?? 1);
  c.job = {
    kind: 'refuel', label: hasCan ? '연료통 주유' : '주유기 주유', left: t, total: t, sx: c.x, sy: c.y,
    done: () => {
      const vv = core.vehicles.get(vid);
      if (!vv) return;
      let add = 0;
      if (hasCan) {
        if (!consumeItem(core, c, 'fuel_can', 1)) { core.toast(c.pid, '연료통이 없습니다'); return; }
        add = Math.min(V.fuelCanLiters, vv.def.fuelMax - vv.fuel);
      } else {
        const stock = core.pumpStock.get(pump!) ?? V.pumpStock;
        add = Math.min(stock, vv.def.fuelMax - vv.fuel);
        core.pumpStock.set(pump!, stock - add);
      }
      vv.fuel += add; vv.ver++;
      addXp(core, c, 'mechanics', BAL.progression.xp.refuel, `refuel:${vid}`);
      core.fx(vv.st.x, vv.st.y, 'refuel', { id: vv.id, amount: Math.round(add) });
      core.markDirty(c);
    },
  };
  core.markDirty(c);
  return { ok: true };
}

export function repairVehicle(core: SimCore, c: Character, vid: number): { ok: boolean; msg?: string } {
  if (!c.alive) return { ok: false, msg: '사망 상태' };
  if (c.job) return { ok: false, msg: '다른 작업 중입니다' };
  const v = nearVehicle(core, c, vid);
  if (typeof v === 'string') return { ok: false, msg: v };
  if (c.vehicle !== null) return { ok: false, msg: '내려서 수리하세요' };
  if (v.hp >= v.hpMax) return { ok: false, msg: '수리할 곳이 없습니다' };
  const usePart = countItem(c, 'car_part') > 0;
  const tk = c.inv.find(s => s?.id === 'toolkit');
  if (!usePart && !tk) return { ok: false, msg: '차량 부품이나 수리도구가 필요합니다' };
  const t = V.repairTime * (c.prof.bonus.repairTimeMul ?? 1) * Math.max(0.5, 1 - lvBonus(c, 'mechanics') * 0.1);
  c.job = {
    kind: 'repair', label: usePart ? '차량 부품 교체' : '수리도구로 정비', left: t, total: t, sx: c.x, sy: c.y,
    done: () => {
      const vv = core.vehicles.get(vid);
      if (!vv) return;
      if (usePart) { if (!consumeItem(core, c, 'car_part', 1)) { core.toast(c.pid, '차량 부품이 없습니다'); return; } }
      else {
        const i = findInv(c, tk!.uid);
        if (i < 0) { core.toast(c.pid, '수리도구가 없습니다'); return; }
        const s = c.inv[i]!;
        s.d = (s.d ?? 100) - V.toolkitWear;
        if (s.d <= 0) { c.inv[i] = null; core.toast(c.pid, '수리도구를 다 썼습니다.'); }
      }
      const frac = (usePart ? V.carPartRepair : V.toolkitRepair) * (c.prof.bonus.repairMul ?? 1) * (1 + lvBonus(c, 'mechanics') * E.mechanicsRepairPerLv);
      const before = vv.hp;
      vv.hp = Math.min(vv.hpMax, vv.hp + vv.hpMax * frac);
      vv.ver++;
      addXp(core, c, 'mechanics', BAL.progression.xp.repair, `repair:${vid}`);
      core.fx(vv.st.x, vv.st.y, 'repair', { id: vv.id, amount: Math.round(vv.hp - before) });
      core.markDirty(c);
    },
  };
  core.markDirty(c);
  return { ok: true };
}

export function horn(core: SimCore, c: Character): { ok: boolean; msg?: string } {
  if (c.vehicle === null || c.seat !== 0) return { ok: false, msg: '운전석에서만 경적을 울릴 수 있습니다' };
  const v = core.vehicles.get(c.vehicle)!;
  const now = core.now();
  if (now - v.hornAt < V.hornCooldown) return { ok: true };
  v.hornAt = now;
  core.fx(v.st.x, v.st.y, 'horn', { id: v.id });
  // Phase 3: 경적 소음 → 주변 좀비가 몰려온다 (NPC 청각 판정)
  core.noise.emit(now, v.st.x, v.st.y, BAL.noise.horn, 'horn', 3, `horn:${v.id}`);
  return { ok: true };
}

export function vehicleSelf(core: SimCore, c: Character): VehicleSelf | null {
  if (c.vehicle === null) return null;
  const v = core.vehicles.get(c.vehicle);
  if (!v) return null;
  return {
    id: v.id, type: v.def.id, seat: c.seat, speed: r1(Math.abs(v.st.v)), fuel: r1(v.fuel), fuelMax: v.def.fuelMax, hp: Math.round(v.hp), hpMax: v.hpMax,
    occupants: v.seats.map((pid, seat) => ({ pid, seat })).filter(o => o.pid !== null).map(o => { const oc = core.chars.get(o.pid!); return { id: o.pid!, name: oc?.name ?? '?', seat: o.seat, hp: Math.round(oc?.hp ?? 0) }; }),
    seats: v.seats.length,
  };
}

export const vehicleFlags = (core: SimCore, v: VehicleEnt) => (v.seats[0] !== null ? 1 : 0) | (v.hp <= 0 ? 2 : 0) | (core.now() - v.hornAt < 0.6 ? 4 : 0);
export { clamp };
