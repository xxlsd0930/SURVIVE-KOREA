// Phase 3 재난 효과 — disasters.json 의 effects[].type 하나당 구현 하나.
// 모든 지형 변경은 WorldMutation 을 거친다(원본·영구·도로·일시 레이어 분리). 피해는 DamageSystem.applyDamage 단일 경로.
// 확산형(침수·화재)은 매 틱이 아니라 spreadEvery 주기로 한 단계씩 진행한다.
import { T, TILES, isRoadLike } from '../../shared/tiles';
import { WORLD_W, WORLD_H, MAP_SCALE } from '../../shared/constants';
import type { Disaster } from './DisasterManager';
import type { DisasterManager } from './DisasterManager';
import { WorldMutation } from './WorldMutation';
import { DCFG } from './config';
import { applyDamage } from '../game/DamageSystem';
import { addBleed } from '../game/SurvivalSystem';
import type { Character, VehicleEnt } from '../game/core';
import { bodyCircles, VehiclePhysDef } from '../../shared/vehicle';

const L = DCFG.limits, DM = DCFG.damage;
const idxOf = WorldMutation.idx;
const xyOf = WorldMutation.xy;

/** 침수 가능한 바깥 지면 (건물 안·벽·산·암벽은 막힘 → 물이 돌아서 퍼진다) */
const FLOODABLE = new Set<number>([T.GRASS, T.FARM, T.SAND, T.ROAD, T.HIGHWAY, T.LANE, T.ALLEY, T.CONCRETE, T.BURNT, T.PIER, T.RUNWAY, T.FOREST, T.TUNNEL, T.RUBBLE, T.STEEP]);
const NATURAL_FUEL = new Set<number>([T.GRASS, T.FARM, T.FOREST, T.MOUNTAIN]);
const SLOPE = new Set<number>([T.MOUNTAIN, T.ROCK, T.STEEP, T.FOREST]);

export interface FloodState {
  mode: string; reach: number; deepUntil: number; elevMax: number; band: number; dmg: number;
  dist: Map<number, number>; frontier: number[]; layers: number[][]; done: boolean; recede: boolean; perStep: number;
}
export interface FireState { burning: Map<number, number>; burned: Set<number>; spread: number; urban: boolean; total: number; cap: number }

// ---------------------------------------------------------------- 공용 헬퍼
function inCircle(d: Disaster, x: number, y: number, mul = 1) { return (x - d.x) ** 2 + (y - d.y) ** 2 <= (d.r * mul) ** 2; }

/** 캐릭터·차량이 있는 칸 근처인지 (통행 불가 타일을 사람·차 위에 만들지 않는다) */
function occupied(m: DisasterManager, x: number, y: number, pad: number): boolean {
  for (const c of m.core.chars.values()) if (c.alive && Math.abs(c.x - (x + 0.5)) < pad + 0.5 && Math.abs(c.y - (y + 0.5)) < pad + 0.5) return true;
  for (const v of m.vehiclesNear(x + 0.5, y + 0.5, 6)) {
    for (const b of bodyCircles(v.def as unknown as VehiclePhysDef, v.st.x, v.st.y, v.st.a)) if (Math.hypot(b.x - (x + 0.5), b.y - (y + 0.5)) < b.r + pad + 0.75) return true;
  }
  return false;
}

/** 원 안의 무작위 점 (시드 난수) */
function randIn(m: DisasterManager, d: Disaster, mul = 1): [number, number] {
  const a = m.rng() * Math.PI * 2, r = Math.sqrt(m.rng()) * d.r * mul;
  return [Math.floor(d.x + Math.cos(a) * r), Math.floor(d.y + Math.sin(a) * r)];
}

/** (x,y) 근처 조건을 만족하는 타일 (나선 탐색) */
function findNear(m: DisasterManager, x: number, y: number, rad: number, ok: (t: number, x: number, y: number) => boolean): [number, number] | null {
  for (let r = 0; r <= rad; r++) for (let k = 0; k < Math.max(1, r * 6); k++) {
    const a = (k / Math.max(1, r * 6)) * Math.PI * 2;
    const tx = Math.floor(x + Math.cos(a) * r), ty = Math.floor(y + Math.sin(a) * r);
    if (tx < 0 || ty < 0 || tx >= WORLD_W || ty >= WORLD_H) continue;
    if (ok(m.mut.groundAt(tx, ty), tx, ty)) return [tx, ty];
  }
  return null;
}

/** 도로 손상 1칸 (전체·지역 장애물 상한 적용). 반환: 실제로 놓였는지 */
function roadDamage(m: DisasterManager, d: Disaster, x: number, y: number, tile: number, repairAt: number): boolean {
  if (m.mut.road.size >= L.roadObstacleCap) return false;
  if ((m.regionObstacles.get(d.region ?? '') ?? 0) >= L.regionObstacleCap) return false;
  if (occupied(m, x, y, 0.4)) return false;
  if (!m.mut.setRoad(x, y, tile, d.id, repairAt)) return false;
  m.regionObstacles.set(d.region ?? '', (m.regionObstacles.get(d.region ?? '') ?? 0) + 1);
  d.blockIdx.add(idxOf(x, y));
  d.stats.blocked++;
  d.cellsDirty = true;
  return true;
}

function repairTime(m: DisasterManager, d: Disaster, minEnd = 0) {
  const [a, b] = L.repairSec;
  return Math.max(minEnd, m.now() + a + m.rng() * (b - a));
}

function hurt(m: DisasterManager, c: Character, amount: number, cause: 'disaster' | 'drowning' | 'environment' = 'disaster') {
  if (!c.alive || amount <= 0) return;
  applyDamage(m.core, c, amount, cause);
}
function hurtVehicle(m: DisasterManager, v: VehicleEnt, amount: number) {
  if (amount <= 0 || v.hp <= 0) return;
  v.hp = Math.max(0, v.hp - amount); v.ver++;
  if (v.hp <= 0) m.core.fx(v.st.x, v.st.y, 'crash', { id: v.id, text: '차량 파손' });
}

// ---------------------------------------------------------------- 시작 시 1회 효과
export function startEffects(m: DisasterManager, d: Disaster) {
  for (const e of d.def.effects) {
    if (e.minTime && m.now() < e.minTime) continue;
    switch (e.type) {
      case 'collapse': collapse(m, d, e); break;
      case 'crack': crack(m, d, e); break;
      case 'cutBridges': if (m.rng() < e.chance * d.f) cutLinear(m, d, T.BRIDGE, T.CRACK); break;
      case 'cutTunnels': if (m.rng() < e.chance * d.f) cutLinear(m, d, T.TUNNEL, T.RUBBLE); break;
      case 'landslide': landslide(m, d, e); break;
      case 'roadblock': roadblock(m, d, e); break;
      case 'flood': initFlood(m, d, e, null); break;
      case 'wave': break; // flood(coastal) 와 함께 처리 (wave 값은 아래 initFlood 에서 읽음)
      case 'fire': initFire(m, d, e); break;
      case 'shake': quake(m, d); break;
      case 'spawn': m.npcSpawn?.(d, e); break;
      default: break; // zone / global / lightning / restrict 는 지속 효과
    }
  }
}

/** 지진 흔들림: 범위 안 차량 내구도 감소 (움직이는 차는 더 크게) */
function quake(m: DisasterManager, d: Disaster) {
  for (const v of m.vehiclesNear(d.x, d.y, d.r)) hurtVehicle(m, v, DM.quakeVehicle * d.f * (Math.abs(v.st.v) > 2 ? 2 : 1));
  m.core.noise.emit(m.now(), d.x, d.y, Math.min(120, d.r), 'quake', 4, `quake:${d.id}`);
}

/** 건물 붕괴: 벽 일부·바닥 일부를 잔해(영구)로. 내부 생존자는 큰 피해, 건물 3칸 안 바깥은 작은 피해, 개활지는 피해 없음 */
function collapse(m: DisasterManager, d: Disaster, e: any) {
  const gen = m.core.world.gen;
  const cands = gen.buildings.filter(b => b.type !== 'control' && (!e.buildingType || b.type === e.buildingType) && inCircle(d, b.x + b.w / 2, b.y + b.h / 2));
  const coastal = (b: { door: [number, number] }) => !gen.coastDist || gen.coastDist[idxOf(b.door[0], b.door[1])] <= 14 * MAP_SCALE;
  let n = 0;
  const cap = Math.round(L.collapseCap * d.f);
  // 가까운 건물부터 (같은 재난에서 같은 결과가 나오도록 거리순)
  cands.sort((a, b) => Math.hypot(a.x - d.x, a.y - d.y) - Math.hypot(b.x - d.x, b.y - d.y));
  for (const b of cands) {
    if (n >= cap) break;
    if (e.coastalOnly && !coastal(b)) continue;
    if (m.rng() >= e.chance * d.f) continue;
    n++;
    for (let y = b.y; y < b.y + b.h; y++) for (let x = b.x; x < b.x + b.w; x++) {
      const t = m.mut.groundAt(x, y);
      if (t === T.WALL && m.rng() < 0.45) m.mut.setPerm(x, y, T.RUBBLE);
      else if (t === T.FLOOR && m.rng() < 0.18 && !occupied(m, x, y, 0.2)) m.mut.setPerm(x, y, T.RUBBLE);
      else continue;
      d.damageIdx.add(idxOf(x, y));
    }
    m.damageContainers(b.x, b.y, b.w, b.h);
    d.stats.collapsed++;
    d.cellsDirty = true;
    m.core.fx(b.x + b.w / 2, b.y + b.h / 2, 'crash', { text: '건물 붕괴' });
    for (const c of m.core.chars.values()) {
      if (!c.alive) continue;
      const inside = c.x >= b.x && c.x < b.x + b.w && c.y >= b.y && c.y < b.y + b.h;
      const near = !inside && c.x >= b.x - 3 && c.x < b.x + b.w + 3 && c.y >= b.y - 3 && c.y < b.y + b.h + 3;
      if (inside && c.vehicle === null) { hurt(m, c, e.dmg * d.f); addBleed(c, 0.2); m.core.toast(c.pid, '건물이 무너졌습니다! 출혈에 주의하세요.'); }
      else if (near && c.vehicle === null) hurt(m, c, e.dmg * d.f * DM.collapseOutsideMul);
    }
    for (const v of m.vehiclesNear(b.x + b.w / 2, b.y + b.h / 2, Math.max(b.w, b.h) / 2 + 3)) hurtVehicle(m, v, DM.collapseVehicle * d.f);
  }
}

/** 도로 균열·싱크홀: 통행 불가(CRACK) — 응급 복구 시간 후 원래 도로로 */
function crack(m: DisasterManager, d: Disaster, e: any) {
  const count = Math.round((e.count ?? 4) * d.f);
  const size = e.big ? 2 : 1;
  for (let k = 0; k < count; k++) {
    const [px, py] = randIn(m, d, 0.8);
    const p = findNear(m, px, py, 12, (t) => isRoadLike(t) && t !== T.BRIDGE);
    if (!p) continue;
    const at = repairTime(m, d);
    for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) if (isRoadLike(m.mut.groundAt(p[0] + dx, p[1] + dy))) roadDamage(m, d, p[0] + dx, p[1] + dy, T.CRACK, at);
  }
}

/** 교량·터널 끊김: 연결된 구조물 하나의 가운데를 2칸 폭으로 끊는다 (응급 복구 대상) */
function cutLinear(m: DisasterManager, d: Disaster, kind: number, tile: number) {
  const cells: number[] = [];
  const step = 2;
  for (let y = Math.floor(d.y - d.r); y <= d.y + d.r; y += step) for (let x = Math.floor(d.x - d.r); x <= d.x + d.r; x += step) {
    if (!inCircle(d, x, y)) continue;
    if (m.mut.groundAt(x, y) === kind) cells.push(idxOf(x, y));
  }
  if (!cells.length) return;
  const pick = cells[Math.floor(m.rng() * cells.length)];
  const [cx, cy] = xyOf(pick);
  const at = repairTime(m, d, d.endAt);
  let n = 0;
  for (let y = cy - 2; y <= cy + 2; y++) for (let x = cx - 2; x <= cx + 2; x++) if (m.mut.groundAt(x, y) === kind && Math.hypot(x - cx, y - cy) <= 2.2) { if (roadDamage(m, d, x, y, tile, at)) n++; }
  if (n) m.core.fx(cx, cy, 'crash', { text: kind === T.BRIDGE ? '교량 붕괴' : '터널 붕괴' });
}

/** 산사태: 산지 인접 도로에 토사(통행 불가, 응급 복구), 도로 밖은 영구 잔해. 주변 생존자·차량 피해 */
function landslide(m: DisasterManager, d: Disaster, e: any) {
  const count = Math.round((e.count ?? 8) * d.f);
  const sites: [number, number][] = [];
  for (let tries = 0; tries < count * 12 && sites.length < count; tries++) {
    const [px, py] = randIn(m, d, 0.95);
    const p = findNear(m, px, py, 10, (t, x, y) => {
      if (!isRoadLike(t) || t === T.BRIDGE) return false;
      for (let yy = y - 2; yy <= y + 2; yy++) for (let xx = x - 2; xx <= x + 2; xx++) if (SLOPE.has(m.mut.groundAt(xx, yy))) return true;
      return false;
    });
    if (!p || sites.some(s => Math.hypot(s[0] - p[0], s[1] - p[1]) < 10)) continue;
    sites.push(p);
  }
  for (const [sx, sy] of sites) {
    const rad = 1.6 + m.rng();
    const at = repairTime(m, d);
    for (let y = Math.floor(sy - rad); y <= sy + rad; y++) for (let x = Math.floor(sx - rad); x <= sx + rad; x++) {
      if (Math.hypot(x - sx, y - sy) > rad) continue;
      const t = m.mut.groundAt(x, y);
      if (isRoadLike(t) && t !== T.BRIDGE) roadDamage(m, d, x, y, T.RUBBLE, at);
      else if ((NATURAL_FUEL.has(t) || t === T.SAND) && !occupied(m, x, y, 0.2)) { m.mut.setPerm(x, y, T.RUBBLE); d.damageIdx.add(idxOf(x, y)); }
    }
    m.core.fx(sx, sy, 'crash', { text: '산사태' });
    for (const c of m.core.chars.values()) if (c.alive && c.vehicle === null && Math.hypot(c.x - sx, c.y - sy) < rad + 2) hurt(m, c, DM.landslideDmg * d.f);
    for (const v of m.vehiclesNear(sx, sy, rad + 2.5)) hurtVehicle(m, v, DM.landslideVehicle * d.f);
  }
  d.cellsDirty = true;
}

/** 도로 차단: 바리케이드(가상 무장 세력) 또는 사고 차량(교통망 마비). 재난 종료 또는 복구 시간 중 늦은 쪽에 해제 */
function roadblock(m: DisasterManager, d: Disaster, e: any) {
  const count = Math.round((e.count ?? 6) * d.f);
  const tile = d.def.id === 'coup' ? T.BARRICADE : T.CARWRECK;
  const ring = d.def.id === 'coup';
  let placed = 0;
  for (let tries = 0; tries < count * 10 && placed < count; tries++) {
    let px: number, py: number;
    if (ring) { const a = m.rng() * Math.PI * 2; px = Math.floor(d.x + Math.cos(a) * d.r * 0.85); py = Math.floor(d.y + Math.sin(a) * d.r * 0.85); }
    else [px, py] = randIn(m, d, 0.9);
    const p = findNear(m, px, py, 10, (t) => t === T.HIGHWAY || t === T.ROAD || t === T.LANE);
    if (!p) continue;
    const at = repairTime(m, d, d.endAt + 30);
    let n = 0;
    for (let y = p[1] - 1; y <= p[1] + 1; y++) for (let x = p[0] - 1; x <= p[0] + 1; x++) {
      const t = m.mut.groundAt(x, y);
      if ((t === T.HIGHWAY || t === T.ROAD || t === T.LANE) && (tile === T.BARRICADE || m.rng() < 0.75)) if (roadDamage(m, d, x, y, tile, at)) n++;
    }
    if (n) placed++;
  }
}

// ---------------------------------------------------------------- 침수 (홍수·쓰나미·태풍 공용)
/**
 * 물이 실제 경로를 따라 퍼진다: 물(바다/하천) 타일에서 시작해 이웃한 침수 가능 지면으로만 한 칸씩 (BFS).
 * 산지·암벽·건물 벽은 막혀서 물이 돌아가며, 고도(게임용 상대 고도)가 한계보다 높은 곳은 잠기지 않는다 → 고지대 대피 가능.
 * mode: coastal(바다 → 해안), river(내륙 하천 → 둔치·저지대), low(저지대 물웅덩이)
 */
export function initFlood(m: DisasterManager, d: Disaster, e: any, _x: null) {
  const gen = m.core.world.gen;
  const coast = gen.coastDist as Uint8Array | undefined;
  const elev = gen.elev as Uint8Array | undefined;
  const mode: string = e.mode ?? 'river';
  const wave = d.def.effects.find(x => x.type === 'wave');
  const reach = Math.max(2, Math.round((e.depth ?? 5) * MAP_SCALE * d.f));
  const elevMax = mode === 'coastal' ? 36 + 8 * d.mag : mode === 'river' ? 30 + 6 * d.mag : 26 + 5 * d.mag;
  const st: FloodState = {
    mode, reach, deepUntil: Math.max(1, Math.round(reach * (mode === 'low' ? 0.3 : 0.55))), elevMax, band: wave ? wave.band ?? 10 : 0, dmg: wave ? wave.dmg ?? 0 : 0,
    dist: new Map(), frontier: [], layers: [], done: false, recede: e.recede !== false, perStep: mode === 'coastal' && wave ? 2 : 1,
  };
  const R = Math.ceil(d.r);
  if (mode === 'low') {
    // 저지대: 원 안에서 고도가 낮은 지면 몇 곳을 고른다 (고도 데이터가 없으면 무작위)
    const pts: [number, number, number][] = [];
    for (let k = 0; k < 120; k++) {
      const [x, y] = randIn(m, d, 0.75);
      if (!FLOODABLE.has(m.mut.groundAt(x, y))) continue;
      pts.push([x, y, elev ? elev[idxOf(x, y)] : m.rng() * 100]);
    }
    pts.sort((a, b) => a[2] - b[2]);
    for (const [x, y] of pts.slice(0, Math.round(10 * d.f))) { const i = idxOf(x, y); st.dist.set(i, 0); st.frontier.push(i); placeFlood(m, d, st, i, 0); }
  } else {
    for (let y = Math.max(1, Math.floor(d.y - R)); y <= Math.min(WORLD_H - 2, d.y + R); y++) for (let x = Math.max(1, Math.floor(d.x - R)); x <= Math.min(WORLD_W - 2, d.x + R); x++) {
      if (!inCircle(d, x, y)) continue;
      const t = m.mut.groundAt(x, y);
      if (t !== T.WATER && t !== T.DEEP) continue;
      const i = idxOf(x, y);
      if (coast) { const cd = coast[i]; if (mode === 'coastal' ? cd !== 0 : cd === 0) continue; }
      // 육지와 맞닿은 물만 시작점
      if (!(FLOODABLE.has(m.mut.groundAt(x + 1, y)) || FLOODABLE.has(m.mut.groundAt(x - 1, y)) || FLOODABLE.has(m.mut.groundAt(x, y + 1)) || FLOODABLE.has(m.mut.groundAt(x, y - 1)))) continue;
      st.dist.set(i, 0); st.frontier.push(i);
    }
  }
  d.floods.push(st);
}

function placeFlood(m: DisasterManager, d: Disaster, st: FloodState, i: number, dist: number) {
  const [x, y] = xyOf(i);
  const layer = dist <= st.deepUntil ? 'flood' : 'shallow';
  if (m.mut.placeTemp(x, y, d.id, layer)) { d.tempIdx.add(i); d.floodIdx.add(i); d.stats.flood++; d.cellsDirty = true; }
  // 쓰나미 파도: 발생 후 band 초 안에 새로 잠긴 칸 위의 생존자·차량은 한 번 큰 피해
  if (st.band > 0 && m.now() - d.startAt <= st.band) {
    for (const c of m.core.chars.values()) {
      if (!c.alive || d.hits.has(c.pid) || Math.abs(c.x - x - 0.5) > 1.2 || Math.abs(c.y - y - 0.5) > 1.2) continue;
      d.hits.add(c.pid);
      if (c.vehicle === null) { hurt(m, c, st.dmg * d.f, 'drowning'); m.core.toast(c.pid, '쓰나미에 휩쓸렸습니다! 고지대로 이동하세요.'); }
      else { hurt(m, c, st.dmg * d.f * DM.waveOccupantMul, 'drowning'); }
    }
    for (const v of m.vehiclesNear(x + 0.5, y + 0.5, 1.5)) if (!d.hits.has(v.id)) { d.hits.add(v.id); hurtVehicle(m, v, st.dmg * d.f * DM.waveVehicleMul); }
  }
}

function stepFlood(m: DisasterManager, d: Disaster, st: FloodState) {
  const gen = m.core.world.gen;
  const elev = gen.elev as Uint8Array | undefined;
  for (let s = 0; s < st.perStep && !st.done; s++) {
    const next: number[] = [];
    let budget = 3000;
    for (const i of st.frontier) {
      const di = st.dist.get(i)!;
      if (di >= st.reach) continue;
      const x = i % WORLD_W, y = (i - x) / WORLD_W;
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
        if (nx < 0 || ny < 0 || nx >= WORLD_W || ny >= WORLD_H) continue;
        const n = ny * WORLD_W + nx;
        if (st.dist.has(n)) continue;
        if (!inCircle(d, nx, ny, 1.1)) continue;
        const t = m.mut.groundAt(nx, ny);
        if (!FLOODABLE.has(t)) continue;
        if (elev && elev[n] > st.elevMax) continue;
        if (d.floodIdx.size >= L.floodTilesCap) { st.done = true; break; }
        st.dist.set(n, di + 1);
        next.push(n);
        placeFlood(m, d, st, n, di + 1);
        if (--budget <= 0) break;
      }
      if (budget <= 0 || st.done) break;
    }
    if (next.length) st.layers.push(next);
    st.frontier = next;
    if (!next.length) st.done = true;
  }
}

/** 물 빠짐: 가장 바깥 층부터 (약화 단계에서 점진적으로) */
function recedeFlood(m: DisasterManager, d: Disaster, st: FloodState, layers: number) {
  for (let k = 0; k < layers && st.layers.length; k++) {
    const layer = st.layers.pop()!;
    for (const i of layer) { const [x, y] = xyOf(i); m.mut.clearTemp(x, y, d.id); d.floodIdx.delete(i); d.tempIdx.delete(i); }
    d.cellsDirty = true;
  }
  st.done = true;
}

// ---------------------------------------------------------------- 화재 (산불·도심 화재·낙뢰 화재)
export function initFire(m: DisasterManager, d: Disaster, e: any) {
  const st: FireState = d.fire ?? { burning: new Map(), burned: new Set(), spread: e.spread ?? 0.05, urban: !!e.urban, total: 0, cap: Math.round(L.fireTotalCap * d.f) };
  d.fire = st;
  st.spread = Math.max(st.spread, e.spread ?? 0.05);
  st.urban = st.urban || !!e.urban;
  const count = Math.round((e.count ?? 6) * d.f);
  if (st.urban) {
    const bs = m.core.world.gen.buildings.filter(b => b.type !== 'control' && inCircle(d, b.x + b.w / 2, b.y + b.h / 2) && (d.def.id !== 'industrial' || b.type === 'factory' || b.type === 'warehouse'));
    for (let k = 0; k < count && bs.length; k++) {
      const b = bs.splice(Math.floor(m.rng() * bs.length), 1)[0];
      for (let j = 0; j < 4; j++) {
        const x = b.x + 1 + Math.floor(m.rng() * Math.max(1, b.w - 2)), y = b.y + 1 + Math.floor(m.rng() * Math.max(1, b.h - 2));
        if (m.mut.groundAt(x, y) === T.FLOOR) ignite(m, d, st, x, y);
      }
    }
  } else {
    for (let k = 0; k < count * 6 && st.burning.size < count; k++) {
      const [px, py] = randIn(m, d, 0.7);
      const p = findNear(m, px, py, 8, t => NATURAL_FUEL.has(t));
      if (p) ignite(m, d, st, p[0], p[1]);
    }
  }
}

export function ignite(m: DisasterManager, d: Disaster, st: FireState, x: number, y: number): boolean {
  const i = idxOf(x, y);
  if (st.burning.has(i) || st.burned.has(i) || st.total >= st.cap || st.burning.size >= L.fireBurningCap) return false;
  if (!m.mut.placeTemp(x, y, d.id, 'fire')) return false;
  st.burning.set(i, m.now() + 10 + m.rng() * 12);
  st.total++;
  d.tempIdx.add(i); d.stats.fire++; d.cellsDirty = true;
  return true;
}

function burnOut(m: DisasterManager, d: Disaster, st: FireState, i: number) {
  const [x, y] = xyOf(i);
  st.burning.delete(i); st.burned.add(i);
  m.mut.clearTemp(x, y, d.id, 'fire');
  d.tempIdx.delete(i);
  const g = m.mut.groundAt(x, y);
  if (NATURAL_FUEL.has(g)) { m.mut.setPerm(x, y, T.BURNT); d.damageIdx.add(i); }
  else if (g === T.FLOOR) m.damageContainers(x - 2, y - 2, 5, 5);
  d.cellsDirty = true;
}

function stepFire(m: DisasterManager, d: Disaster, st: FireState, canSpread: boolean) {
  const now = m.now();
  const add: [number, number][] = [];
  for (const [i, until] of st.burning) {
    if (until <= now) { burnOut(m, d, st, i); continue; }
    if (!canSpread) continue;
    const x = i % WORLD_W, y = (i - x) / WORLD_W;
    for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
      const g = m.mut.groundAt(nx, ny);
      const fuel = NATURAL_FUEL.has(g) || (st.urban && g === T.FLOOR);
      if (!fuel || !inCircle(d, nx, ny, 1.15)) continue;
      if (m.rng() < st.spread * d.f) add.push([nx, ny]);
    }
  }
  for (const [x, y] of add) ignite(m, d, st, x, y);
}

// ---------------------------------------------------------------- 주기 효과 (spreadEvery)
export function periodicEffects(m: DisasterManager, d: Disaster, intensity: number) {
  const ph = m.phaseOf(d);
  for (const st of d.floods) {
    if (ph === 'weaken' && st.recede) {
      // 약화 구간 동안 층을 고르게 걷어 낸다
      const left = Math.max(1, (d.endAt - m.now()) / (d.floods[0] && d.def.id === 'tsunami' ? L.tsunamiSpreadEvery : L.spreadEvery));
      recedeFlood(m, d, st, Math.max(1, Math.ceil(st.layers.length / left)));
    } else if (!st.done) stepFlood(m, d, st);
  }
  if (d.fire) stepFire(m, d, d.fire, ph === 'active' || ph === 'spread');
  for (const e of d.def.effects) if (e.type === 'lightning') lightning(m, d, e, intensity);
}

function lightning(m: DisasterManager, d: Disaster, e: any, intensity: number) {
  const exp = (e.rate ?? 0.5) * d.f * intensity;
  let n = Math.floor(exp) + (m.rng() < exp - Math.floor(exp) ? 1 : 0);
  while (n-- > 0) {
    let [x, y] = randIn(m, d, 0.95);
    // 40%: 범위 안 바깥에 있는 생존자 근처(2~6칸 떨어진 곳) — 특정 플레이어를 노리지 않도록 무작위 대상·오프셋
    if (m.rng() < 0.4) {
      const outs = [...m.core.chars.values()].filter(c => c.alive && c.connected && !c.indoor && c.vehicle === null && inCircle(d, c.x, c.y));
      if (outs.length) { const c = outs[Math.floor(m.rng() * outs.length)]; const a = m.rng() * Math.PI * 2, r = 2 + m.rng() * 4; x = Math.floor(c.x + Math.cos(a) * r); y = Math.floor(c.y + Math.sin(a) * r); }
    }
    m.core.fx(x + 0.5, y + 0.5, 'lightning', { text: '낙뢰' });
    m.core.noise.emit(m.now(), x, y, 40, 'thunder', 2);
    for (const c of m.core.chars.values()) if (c.alive && !c.indoor && c.vehicle === null && Math.hypot(c.x - x - 0.5, c.y - y - 0.5) < 1.8) { hurt(m, c, DM.lightningDmg); m.core.toast(c.pid, '낙뢰에 맞았습니다!'); }
    if (NATURAL_FUEL.has(m.mut.groundAt(x, y)) && m.rng() < 0.5) {
      if (!d.fire) d.fire = { burning: new Map(), burned: new Set(), spread: 0.03, urban: false, total: 0, cap: 60 };
      ignite(m, d, d.fire, x, y);
    }
  }
}

/** 재난 종료: 일시 레이어(침수·불) 정리. 영구 손상·도로 손상(복구 예정)은 남긴다 */
export function endEffects(m: DisasterManager, d: Disaster) {
  for (const st of d.floods) recedeFlood(m, d, st, st.layers.length + 1);
  if (d.fire) for (const i of [...d.fire.burning.keys()]) burnOut(m, d, d.fire, i);
  m.mut.clearAllFrom(d.id, [...d.tempIdx]);
  d.tempIdx.clear(); d.floodIdx.clear();
  d.cellsDirty = true;
}

export { FLOODABLE, NATURAL_FUEL };
export const _test = { inCircle, roadDamage, occupied };
export type { };
void TILES;
