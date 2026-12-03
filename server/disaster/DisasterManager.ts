// Phase 3 재난 관리자 — 서버 권한. 재난 생성·진행 단계·효과·연쇄·종료·동기화 상태를 모두 여기서 결정한다.
//   예고(warn) → 발생(active) → 확산(spread) → 약화(weaken) → 종료(ended)
// 지진처럼 짧고 강한 재난은 발생 순간 효과(startEffects)가 핵심이고, 침수·화재는 spreadEvery 주기로 한 단계씩 퍼진다.
// 효과 계산 빈도를 낮춰도 시간 기준(서버 경과 초)으로 진행하므로 재난 길이·피해 총량은 틱 빈도와 무관하다.
import type { SimCore, VehicleEnt } from '../game/core';
import { DISASTERS, DisasterDef, ITEMS } from '../data';
import { MAP_SCALE } from '../../shared/constants';
import { T } from '../../shared/tiles';
import { DisasterView, DisasterPhase, phaseAt, intensityAt, zoneFactor, ZoneMods, NEUTRAL_MODS, ADDITIVE_MODS, MAP_CELL, CELL_KIND, NewsItem } from '../../shared/disaster';
import { WorldMutation, MutableWorld } from './WorldMutation';
import { DCFG } from './config';
import { startEffects, periodicEffects, endEffects, FloodState, FireState } from './DisasterEffects';
import { mulberry32 } from '../util';
import { applyDamage } from '../game/DamageSystem';
import { addInfection } from '../game/SurvivalSystem';
import { WORLD_W } from '../../shared/constants';
import { Director } from './Director';

const L = DCFG.limits, DM = DCFG.damage;

export interface Disaster {
  id: number; def: DisasterDef; region: string | null; regionName: string;
  x: number; y: number; r: number; mag: number; f: number;
  warnAt: number; startAt: number; spreadAt: number; weakenAt: number; endAt: number;
  depth: number; parent: number | null; ancestry: string[]; forced: boolean;
  /** 디렉터 초반 구간: 연쇄 재난 굴림 안 함 */
  noChain: boolean;
  started: boolean; ended: boolean; endedAt: number; nextSpread: number;
  floods: FloodState[]; fire: FireState | null;
  tempIdx: Set<number>; floodIdx: Set<number>; blockIdx: Set<number>; damageIdx: Set<number>;
  hits: Set<number>;
  stats: { flood: number; fire: number; blocked: number; collapsed: number };
  zone: Partial<ZoneMods> | null; zoneGlobal: boolean; restrict: boolean;
  cells: number[]; cver: number; cellsDirty: boolean; cellsAt: number;
}

/** 이 서버 코드가 실제로 구현한 효과 종류. 하나라도 빠진 재난은 랜덤 발생 후보에서 제외된다 */
export const BASE_EFFECTS = new Set(['shake', 'collapse', 'crack', 'cutBridges', 'cutTunnels', 'wave', 'flood', 'zone', 'lightning', 'landslide', 'fire', 'global', 'restrict', 'roadblock']);

export interface CreateOpts { region?: string | null; x?: number; y?: number; mag?: number; warn?: number; dur?: number; parent?: Disaster | null; forced?: boolean }

export class DisasterManager {
  readonly core: SimCore;
  readonly mut: WorldMutation;
  readonly rng: () => number;
  list: Disaster[] = [];
  private seq = 0;
  ver = 0;
  /** 연쇄 재난 예약 */
  pending: { at: number; id: string; parent: Disaster }[] = [];
  chainsSpawned = 0; chainsBlocked = 0; createdTotal = 0; maxDepthSeen = 0;
  regionObstacles = new Map<string, number>();
  flags = { blackout: false, comms: false, ash: false, famine: false };
  /** NPC 시스템이 연결되면 spawn 효과를 처리한다 (단계 iv) */
  npcSpawn: ((d: Disaster, e: any) => void) | null = null;
  effects = new Set(BASE_EFFECTS);
  news: NewsItem[] = [];
  private newsSeq = 0;
  /** 플레이어별 최근 재난 노출 (디렉터가 같은 플레이어에게 위험을 몰아주지 않게) */
  exposure = new Map<number, { at: number; sev: number }[]>();
  private hazardAt = 0;
  private restrictMsgAt = new Map<number, number>();
  onNews: ((n: NewsItem) => void) | null = null;
  readonly director: Director;

  constructor(core: SimCore) {
    this.core = core;
    const w = core.world as unknown as MutableWorld;
    if (typeof w.set !== 'function') throw new Error('DisasterManager: world.set 필요');
    this.mut = new WorldMutation(w);
    this.rng = mulberry32((core.seed ^ 0x5d15a57e) >>> 0);
    this.installEnv();
    this.director = new Director(this);
    this.director.enabled = false; // GameSim 이 opts.director 로 켠다
  }

  now() { return this.core.now(); }
  phaseOf(d: Disaster): DisasterPhase { return d.ended ? 'ended' : phaseAt(d, this.now()); }
  active() { return this.list.filter(d => !d.ended); }
  implemented(def: DisasterDef) { return def.effects.every(e => this.effects.has(e.type)); }

  vehiclesNear(x: number, y: number, r: number): VehicleEnt[] {
    const out: VehicleEnt[] = [];
    for (const v of this.core.vehicles.values()) if (Math.abs(v.st.x - x) <= r && Math.abs(v.st.y - y) <= r && Math.hypot(v.st.x - x, v.st.y - y) <= r) out.push(v);
    return out;
  }

  /** 붕괴·화재로 손상된 건물의 미조사 컨테이너: 첫 조사 시 내용물이 줄어든다 (특산품 보장은 유지) */
  damageContainers(x: number, y: number, w: number, h: number) {
    for (const c of this.core.containers) if (!c.items && c.x >= x && c.x < x + w && c.y >= y && c.y < y + h) c.damaged = true;
  }

  // ------------------------------------------------------------ 생성
  create(id: string, o: CreateOpts = {}): Disaster | null {
    const def = DISASTERS[id];
    if (!def) return null;
    const now = this.now();
    const gen = this.core.world.gen;
    const rg = o.region ? gen.regions.find(r => r.def.id === o.region) : null;
    const global = !!def.global;
    const mag = Math.max(1, Math.min(3, Math.round(o.mag ?? 1 + Math.floor(this.rng() * 2))));
    const [r0, r1] = def.radius;
    const r = global ? 0 : (r0 + this.rng() * (r1 - r0)) * MAP_SCALE * (0.9 + 0.1 * mag);
    const [w0, w1] = def.warn;
    const warn = o.warn ?? Math.max(L.warnMin, Math.min(L.warnMax, (w0 + this.rng() * (w1 - w0)) * L.warnMul));
    const [d0, d1] = def.dur;
    const dur = o.dur ?? (d0 + this.rng() * (d1 - d0)) * (0.85 + 0.15 * mag);
    const x = o.x ?? (rg ? rg.cx : WORLD_W / 2), y = o.y ?? (rg ? rg.cy : 0);
    const startAt = now + warn;
    const d: Disaster = {
      id: ++this.seq, def, region: rg ? rg.def.id : null, regionName: rg ? rg.def.name : global ? '전국' : this.core.world.placeName(x, y),
      x, y, r, mag, f: 0.7 + 0.15 * mag,
      warnAt: now, startAt, spreadAt: startAt + Math.min(6, dur * 0.15), weakenAt: startAt + dur * 0.75, endAt: startAt + dur,
      depth: o.parent ? o.parent.depth + 1 : 0, parent: o.parent?.id ?? null, ancestry: o.parent ? [...o.parent.ancestry, o.parent.def.id] : [], forced: !!o.forced, noChain: false,
      started: false, ended: false, endedAt: 0, nextSpread: startAt,
      floods: [], fire: null, tempIdx: new Set(), floodIdx: new Set(), blockIdx: new Set(), damageIdx: new Set(), hits: new Set(),
      stats: { flood: 0, fire: 0, blocked: 0, collapsed: 0 },
      zone: null, zoneGlobal: false, restrict: def.effects.some(e => e.type === 'restrict'),
      cells: [], cver: 0, cellsDirty: false, cellsAt: 0,
    };
    for (const e of def.effects) if (e.type === 'zone') { d.zone = { ...(d.zone || {}), ...e.mods }; if (e.global) d.zoneGlobal = true; }
    this.list.push(d);
    this.createdTotal++;
    this.maxDepthSeen = Math.max(this.maxDepthSeen, d.depth);
    this.director.noteCreated(d);
    this.ver++;
    // 노출 기록 (영향 범위 안 플레이어)
    const sev = DCFG.severity[def.id] ?? 2;
    for (const c of this.core.chars.values()) if (c.alive && (global || Math.hypot(c.x - x, c.y - y) <= r * 1.2)) {
      const a = this.exposure.get(c.pid) ?? []; a.push({ at: now, sev }); this.exposure.set(c.pid, a);
    }
    this.addNews('news', newsText('warn', d), d.id);
    return d;
  }

  /** 즉시 종료 (테스트·관리용). 일시 레이어 정리 */
  end(d: Disaster) {
    if (d.ended) return;
    if (!d.started) { d.started = true; } // 예고 단계에서 취소: 효과 없음
    else endEffects(this, d);
    d.ended = true; d.endedAt = this.now(); d.endAt = Math.min(d.endAt, d.endedAt);
    this.applyGlobals();
    this.ver++;
    this.addNews('news', newsText('end', d), d.id);
  }

  // ------------------------------------------------------------ 진행
  tick() {
    const t0 = performance.now();
    const now = this.now();
    for (const d of this.list) {
      if (d.ended) continue;
      if (!d.started && now >= d.startAt) {
        d.started = true;
        startEffects(this, d);
        this.rollChains(d);
        this.applyGlobals();
        this.ver++;
        this.addNews('news', newsText('start', d), d.id);
      }
      if (d.started && now >= d.endAt) { endEffects(this, d); d.ended = true; d.endedAt = now; this.applyGlobals(); this.ver++; this.addNews('news', newsText('end', d), d.id); continue; }
      if (d.started && now >= d.nextSpread) {
        const every = d.def.effects.some(e => e.type === 'wave') ? L.tsunamiSpreadEvery : L.spreadEvery;
        d.nextSpread = now + every;
        periodicEffects(this, d, intensityAt(d, now));
      }
      if (d.cellsDirty && now - d.cellsAt >= 1.5) this.rebuildCells(d);
    }
    this.director.tick();
    // 연쇄 재난
    if (this.pending.length) {
      const due = this.pending.filter(p => p.at <= now);
      if (due.length) { this.pending = this.pending.filter(p => p.at > now); for (const p of due) this.spawnChain(p.id, p.parent); }
    }
    // 도로 응급 복구
    const repaired = this.mut.tick(now);
    if (repaired) { this.ver++; for (const d of this.list) { let ch = false; for (const i of d.blockIdx) if (!this.mut.road.has(i)) { d.blockIdx.delete(i); ch = true; } if (ch) d.cellsDirty = true; } this.recountObstacles(); }
    // 생존자 위험(침수·화재·통행 제한·마스크 없는 오염) — 0.5초 주기, 시간 기준 피해
    if (now - this.hazardAt >= 0.5) { const dt = this.hazardAt ? Math.min(1, now - this.hazardAt) : 0.5; this.hazardAt = now; this.hazards(dt); }
    // 끝난 재난은 잠시 보관 후 목록에서 제거 (지도·뉴스 표시용)
    if (this.list.some(d => d.ended && now - d.endedAt > L.endedKeepSec)) { this.list = this.list.filter(d => !d.ended || now - d.endedAt <= L.endedKeepSec); this.ver++; }
    this.core.perf.disasterMs = performance.now() - t0;
    this.core.perf.mutatedTiles = this.mut.changes;
  }

  private recountObstacles() {
    this.regionObstacles.clear();
    for (const [, r] of this.mut.road) { const d = this.list.find(x => x.id === r.src); const k = d?.region ?? ''; this.regionObstacles.set(k, (this.regionObstacles.get(k) ?? 0) + 1); }
  }

  private rollChains(d: Disaster) {
    if (d.noChain) return;
    for (const c of d.def.chains ?? []) {
      if (this.rng() >= c.chance) continue;
      this.pending.push({ at: d.startAt + c.delay, id: c.id, parent: d });
    }
  }

  /** 연쇄 재난: 깊이 제한·같은 종류 반복 금지·지역 조건·동시 발생 제한. 같은 지역에 같은 재난이 있으면 새로 만들지 않고 강화 */
  spawnChain(id: string, parent: Disaster): Disaster | null {
    const def = DISASTERS[id];
    if (!def || !this.implemented(def)) { this.chainsBlocked++; return null; }
    if (parent.depth + 1 > L.chainMaxDepth || parent.ancestry.includes(id) || parent.def.id === id) { this.chainsBlocked++; return null; }
    const rg = parent.region ? this.core.world.gen.regions.find(r => r.def.id === parent.region) : null;
    if (def.requireTags && !(rg && def.requireTags.every(t => rg.def.tags.includes(t)))) { this.chainsBlocked++; return null; }
    const same = this.active().find(x => x.def.id === id && (def.global || x.region === parent.region));
    if (same) {
      same.endAt += 20; same.weakenAt = Math.max(same.weakenAt, same.endAt - (same.endAt - same.startAt) * 0.25);
      same.mag = Math.min(3, same.mag + 1); same.f = 0.7 + 0.15 * same.mag; this.ver++;
      this.chainsBlocked++;
      return null;
    }
    const act = this.active();
    // 연쇄도 동시 재난 상한·지역당 상한을 그대로 지킨다 (넘치면 연쇄 취소)
    if (act.length >= L.maxConcurrent) { this.chainsBlocked++; return null; }
    if (!def.global && act.filter(x => x.region === parent.region).length >= L.maxPerRegion) { this.chainsBlocked++; return null; }
    const p = def.global ? null : this.placeFor(def, parent.region, parent);
    const d = this.create(id, { region: def.global ? null : parent.region, x: p?.[0], y: p?.[1], mag: parent.mag, parent, warn: Math.max(10, Math.min(L.warnMax, 15)) });
    if (d) { this.chainsSpawned++; this.addNews('news', `[연쇄] ${parent.regionName} ${parent.def.name} 여파로 ${d.def.name} 발생 우려.`, d.id); }
    return d;
  }

  /** 재난 종류에 맞는 발생 좌표 (해안·하천·산지 등). 찾지 못하면 지역 중심 근처 */
  placeFor(def: DisasterDef, region: string | null, near?: { x: number; y: number } | null): [number, number] | null {
    const gen = this.core.world.gen;
    const rg = region ? gen.regions.find(r => r.def.id === region) : null;
    if (!rg) return null;
    const cx = near?.x ?? rg.cx, cy = near?.y ?? rg.cy;
    const want = (t: number, i: number) => {
      if (def.id === 'tsunami' || (def.requireTags?.includes('coastal') && def.id !== 'typhoon')) return (t === T.DEEP || t === T.WATER) && (!gen.coastDist || gen.coastDist[i] === 0);
      if (def.id === 'flood') return t === T.WATER && (!gen.coastDist || gen.coastDist[i] > 0);
      if (def.id === 'landslide' || def.id === 'wildfire') return t === T.MOUNTAIN || t === T.FOREST;
      return true;
    };
    if (def.id === 'tsunami' || def.id === 'flood' || def.id === 'landslide' || def.id === 'wildfire') {
      let best: [number, number] | null = null, bd = 1e9;
      const R = Math.round(rg.r * 1.4);
      for (let k = 0; k < 900; k++) {
        const a = this.rng() * Math.PI * 2, rr = Math.sqrt(this.rng()) * R;
        const x = Math.floor(cx + Math.cos(a) * rr), y = Math.floor(cy + Math.sin(a) * rr);
        const i = y * WORLD_W + x;
        if (!want(this.mut.groundAt(x, y), i)) continue;
        const dd = Math.hypot(x - cx, y - cy);
        if (dd < bd) { bd = dd; best = [x, y]; }
      }
      if (best) {
        // 해안 재난은 중심을 바다에서 육지 쪽으로 약간 옮긴다 (범위 절반 이상이 육지에 걸리게)
        if (def.id === 'tsunami') { const dx = rg.cx - best[0], dy = rg.cy - best[1], l = Math.hypot(dx, dy) || 1; return [best[0] + (dx / l) * 12, best[1] + (dy / l) * 12]; }
        return best;
      }
    }
    const a = this.rng() * Math.PI * 2, rr = this.rng() * rg.r * 0.35;
    return [cx + Math.cos(a) * rr, cy + Math.sin(a) * rr];
  }

  // ------------------------------------------------------------ 환경 연결 (SurvivalSystem·VehicleSystem·LootSystem)
  /** (x,y)의 구역 효과 합성: 배율은 1+(m-1)×강도×가장자리, 더하는 값은 m×강도×가장자리 의 합 */
  zoneAt(x: number, y: number): ZoneMods {
    let out: ZoneMods | null = null;
    const now = this.now();
    for (const d of this.list) {
      if (!d.zone || d.ended || now < d.startAt) continue;
      // 규모 계수 f(0.85~1.15)까지 곱한다 (규모 3 폭염이 규모 1보다 덥다)
      const k = intensityAt(d, now) * d.f * (d.zoneGlobal || d.def.global ? 1 : zoneFactor(d.x, d.y, d.r, x, y));
      if (k <= 0) continue;
      if (!out) out = { ...NEUTRAL_MODS };
      for (const key in d.zone) {
        const v = (d.zone as any)[key];
        if (typeof v !== 'number') continue;
        if (ADDITIVE_MODS.has(key)) (out as any)[key] += v * k;
        else (out as any)[key] *= 1 + (v - 1) * k;
      }
    }
    return out ?? (NEUTRAL_MODS as ZoneMods);
  }

  /** 새로 조사하는 상자의 아이템 가중치 배율 (가뭄: 물 감소, 식량 부족: 음식 감소) — 이미 가진 물건은 건드리지 않는다 */
  lootMul(x: number, y: number, itemId: string): number {
    let m = 1;
    const now = this.now();
    const cat = ITEMS[itemId]?.cat;
    for (const d of this.list) {
      if (d.ended || now < d.startAt) continue;
      if (d.def.id === 'famine' && (cat === 'food' || cat === 'special')) m *= 0.5;
      const loot = (d.zone as any)?.loot as string | undefined;
      if (loot && !d.def.global && zoneFactor(d.x, d.y, d.r, x, y) > 0) {
        const [id, mul] = loot.split('-');
        if (id === itemId || (id === 'water' && (itemId === 'water' || itemId === 'soda'))) m *= Number(mul) || 1;
      }
    }
    return m;
  }

  private installEnv() {
    const env = this.core.env;
    const baseAmbient = env.ambientAt.bind(env);
    env.ambientAt = (x, y) => baseAmbient(x, y) + this.zoneAt(x, y).temp;
    env.gripAt = (x, y) => this.zoneAt(x, y).vehicleGrip;
    env.pumpsWork = () => !this.flags.blackout;
    env.zone = (x, y) => this.zoneAt(x, y);
    env.lootMul = (x, y, id) => this.lootMul(x, y, id);
  }

  applyGlobals() {
    const now = this.now();
    const on = (mod: string) => this.list.some(d => !d.ended && d.started && now >= d.startAt && d.def.effects.some(e => e.type === 'global' && e.mod === mod));
    const prev = JSON.stringify(this.flags);
    this.flags = { blackout: on('blackout'), comms: on('comms'), ash: on('ash'), famine: on('famine') };
    if (JSON.stringify(this.flags) !== prev) this.ver++;
  }

  /** 침수(깊은 물) 익수 피해, 불 위·옆 화상, 차량 침수·화재 피해, 마스크 없는 오염, 통행 제한 구역 알림 */
  private hazards(dt: number) {
    const core = this.core;
    const now = this.now();
    const anyFire = this.list.some(d => d.fire && d.fire.burning.size > 0);
    const anyFlood = this.list.some(d => d.floodIdx.size > 0);
    for (const c of core.chars.values()) {
      if (!c.alive || !c.connected) continue;
      const fx = Math.floor(c.x), fy = Math.floor(c.y);
      if (c.vehicle === null) {
        const t = core.get(fx, fy);
        if (anyFlood && t === T.FLOOD) applyDamage(core, c, DM.floodDrown * dt, 'drowning', { silent: true });
        if (anyFire) {
          let near = t === T.FIRE;
          if (!near) for (let yy = fy - 1; yy <= fy + 1 && !near; yy++) for (let xx = fx - 1; xx <= fx + 1; xx++) if (core.get(xx, yy) === T.FIRE) { near = true; break; }
          if (near) applyDamage(core, c, DM.fireHp * dt * (1 - (c.prof.bonus.fireResist ?? 0)), 'environment', { silent: false });
        }
      }
      // 마스크(필터) 없는 오염: 전염병·화산재·유독가스
      const z = this.zoneAt(c.x, c.y);
      if (z.infectNoMask > 0 || z.hpDrainNoMask > 0) {
        const head = c.equip.head ? ITEMS[c.equip.head.id] : undefined;
        const mask = !!head?.armor?.filter;
        const shelter = c.indoor || c.vehicle !== null ? 0.4 : 1;
        if (!mask && z.infectNoMask > 0) addInfection(c, z.infectNoMask * DM.noMaskInfect * dt * shelter);
        if (!mask && z.hpDrainNoMask > 0) applyDamage(core, c, z.hpDrainNoMask * DM.noMaskHp * dt * shelter, 'environment', { silent: true });
      }
      // 통행 제한 구역 (가상 무장 세력)
      for (const d of this.list) {
        if (!d.restrict || d.ended || now < d.startAt) continue;
        if (Math.hypot(c.x - d.x, c.y - d.y) > d.r) continue;
        if (now - (this.restrictMsgAt.get(c.pid) ?? -99) > 20) { this.restrictMsgAt.set(c.pid, now); core.toast(c.pid, `통행 제한 구역입니다 (${d.regionName}, 가상 무장 세력). 즉시 벗어나십시오.`); }
      }
    }
    if (anyFire || anyFlood) {
      for (const v of core.vehicles.values()) {
        if (v.hp <= 0) continue;
        const t = core.get(Math.floor(v.st.x), Math.floor(v.st.y));
        if (anyFlood && t === T.FLOOD) { v.hp = Math.max(0, v.hp - DM.floodVehicle * dt); v.ver++; }
        else if (anyFlood && t === T.SHALLOW && Math.abs(v.st.v) > 1) { v.hp = Math.max(0, v.hp - DM.shallowVehicle * dt); v.ver++; }
        if (anyFire) {
          const fx = Math.floor(v.st.x), fy = Math.floor(v.st.y);
          let near = false;
          for (let yy = fy - 1; yy <= fy + 1 && !near; yy++) for (let xx = fx - 1; xx <= fx + 1; xx++) if (core.get(xx, yy) === T.FIRE) { near = true; break; }
          if (near) { v.hp = Math.max(0, v.hp - DM.fireVehicle * dt); v.ver++; }
        }
      }
    }
  }

  // ------------------------------------------------------------ 지도·동기화
  private rebuildCells(d: Disaster) {
    const S = MAP_CELL, CX = Math.ceil(WORLD_W / S);
    const set = new Map<number, number>();
    const put = (i: number, kind: number) => {
      const x = i % WORLD_W, y = (i - x) / WORLD_W;
      const c = Math.floor(x / S) + Math.floor(y / S) * CX;
      const ex = set.get(c);
      // 같은 칸에 여러 종류: 차단 > 화재 > 침수 > 손상
      const rank = (k: number) => (k === CELL_KIND.block ? 3 : k === CELL_KIND.fire ? 2 : k === CELL_KIND.flood ? 1 : 0);
      if (ex === undefined || rank(kind) > rank(ex)) set.set(c, kind);
    };
    for (const i of d.damageIdx) put(i, CELL_KIND.damage);
    for (const i of d.floodIdx) put(i, CELL_KIND.flood);
    if (d.fire) for (const i of d.fire.burning.keys()) put(i, CELL_KIND.fire);
    for (const i of d.blockIdx) if (this.mut.road.has(i)) put(i, CELL_KIND.block);
    const cells: number[] = [];
    for (const [c, k] of set) cells.push(c * 4 + k);
    cells.sort((a, b) => a - b);
    if (cells.join() !== d.cells.join()) { d.cells = cells; d.cver++; this.ver++; }
    d.cellsDirty = false; d.cellsAt = this.now();
  }

  view(d: Disaster, withCells: boolean): DisasterView {
    const z = d.zone || {} as any;
    const fx = (n: number | undefined, neutral: number) => (n === undefined ? 0 : Math.round(Math.abs(n - neutral) * 100) / 100);
    return {
      id: d.id, type: d.def.id, name: d.def.name, kind: d.def.kind, color: d.def.color,
      region: d.region, regionName: d.regionName, x: Math.round(d.x), y: Math.round(d.y), r: Math.round(d.r), mag: d.mag,
      phase: this.phaseOf(d), global: !!d.def.global, forced: d.forced, parent: d.parent, depth: d.depth,
      warnAt: r2(d.warnAt), startAt: r2(d.startAt), spreadAt: r2(d.spreadAt), weakenAt: r2(d.weakenAt), endAt: r2(d.endAt),
      alert: { type: d.def.alert.type, text: fillAlert(d), action: DCFG.actions[d.def.id] ?? '' },
      vis: {
        fog: fx(z.vis, 1), snow: z.snow ? 1 : 0, rain: d.def.id === 'typhoon' || d.def.id === 'flood' || d.def.id === 'lightning' ? 1 : 0,
        ash: d.def.id === 'ashfall' ? 1 : 0, heat: d.def.id === 'heatwave' || d.def.id === 'drought' ? 1 : 0,
        shake: d.def.effects.some(e => e.type === 'shake') ? d.mag : 0, dark: d.def.id === 'blackout' ? 1 : 0,
      },
      stats: { ...d.stats, flood: d.floodIdx.size, fire: d.fire ? d.fire.burning.size : 0, blocked: [...d.blockIdx].filter(i => this.mut.road.has(i)).length },
      restrict: d.restrict,
      ...(withCells ? { cells: d.cells } : {}), cver: d.cver,
    };
  }

  /** 플레이어 위치 기준 경보 대상 재난 id (지역 경보: 범위 1.3배 + 40칸 / 전국 경보: 전국 재난·규모 3) */
  alertsFor(x: number, y: number, hasChar: boolean): number[] {
    const out: number[] = [];
    for (const d of this.list) {
      if (d.ended) continue;
      if (d.def.global || d.mag >= 3 || (hasChar && Math.hypot(x - d.x, y - d.y) <= d.r * 1.3 + 40)) out.push(d.id);
    }
    return out;
  }

  addNews(kind: 'news' | 'radio', text: string, ref: number | null) {
    const n: NewsItem = { id: ++this.newsSeq, at: r2(this.now()), text, kind, ref };
    this.news.push(n);
    if (this.news.length > 30) this.news.shift();
    this.ver++;
    this.onNews?.(n);
  }

  stats() {
    const c = this.mut.counts();
    return { active: this.active().length, created: this.createdTotal, chains: this.chainsSpawned, chainsBlocked: this.chainsBlocked, maxDepth: this.maxDepthSeen, ...c };
  }
}

const r2 = (v: number) => Math.round(v * 100) / 100;

function fillAlert(d: Disaster): string {
  const magText = d.def.id === 'earthquake' ? (4.2 + d.mag * 0.7).toFixed(1) : String(d.mag);
  return d.def.alert.text.replace('{region}', d.regionName).replace('{mag}', magText);
}

/** 템플릿 뉴스 — 실제로 일어난 사건(재난 생성·발생·종료)에서만 만든다 */
function newsText(kind: 'warn' | 'start' | 'end', d: Disaster): string {
  const where = d.def.global ? '전국' : d.regionName;
  const strength = ['', '약한', '강한', '매우 강한'][d.mag];
  if (kind === 'warn') return `[속보] ${where} ${d.def.name} ${d.def.kind === 'natural' ? '예보' : '징후'} — ${strength} 규모로 예상됩니다.`;
  if (kind === 'start') return `[속보] ${where} ${d.def.name} 발생.${d.depth ? ' (연쇄 재난)' : ''}`;
  const s = d.stats;
  const tail = [s.collapsed ? `건물 ${s.collapsed}동 붕괴` : '', s.blocked ? `도로 ${s.blocked}칸 차단(복구 예정)` : '', s.fire ? `화재 ${s.fire}칸` : '', s.flood ? `침수 ${s.flood}칸` : ''].filter(Boolean).join(', ');
  return `${where} ${d.def.name} 상황 종료.${tail ? ` 피해: ${tail}.` : ''}`;
}
