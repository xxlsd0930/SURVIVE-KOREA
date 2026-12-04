// Phase 3 NPC 관리자 — 서버 권한. 좀비·약탈자·무장 집단·괴생명체(적대)와 시민·생존자·상인·의료진·구조대원(우호).
// 성능: 활성 청크 등급(ActiveArea)에 따라 판단 빈도를 나눈다 (2 활성: 0.25초, 1 인접: 1초, 0 원거리: 정지).
// 경로: 목표가 보이면 직선 조향, 막히면 A*(노드 상한·틱당 요청 상한·결과 캐시). 근거리 검색은 공간 격자.
// 피해는 DamageSystem.applyDamage 단일 경로, 전리품은 사망 시 정확히 한 번(dropped 플래그).
import fs from 'node:fs';
import path from 'node:path';
import { NPCS, NpcDef, DATA_DIR } from '../data';
import type { SimCore, Character, VehicleEnt } from '../game/core';
import { SpatialHash } from '../game/spatial';
import { moveCircle, lineClear } from '../../shared/physics';
import { TILES, T } from '../../shared/tiles';
import { WORLD_W, WORLD_H, MAP_SCALE } from '../../shared/constants';
import { applyDamage } from '../game/DamageSystem';
import { addInfection, addBleed, maxHp } from '../game/SurvivalSystem';
import { createDrop } from '../game/LootSystem';
import { addXp } from '../game/ProgressionSystem';
import { giveItem } from '../game/InventorySystem';
import { ITEMS } from '../data';
import { mulberry32 } from '../util';
import { bodyCircles, VehiclePhysDef } from '../../shared/vehicle';
import { findPath, walkLine } from './path';

export const ID_NPC = 5_000_000;
export const NB = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'npc_balance.json'), 'utf8'));

export type NpcState = 'idle' | 'wander' | 'investigate' | 'chase' | 'attack' | 'flee' | 'guard' | 'dead';
export interface Npc {
  id: number; def: NpcDef; x: number; y: number; a: number; hp: number; maxHp: number;
  state: NpcState; target: number | null; tx: number; ty: number; lostAt: number; until: number;
  path: [number, number][] | null; pathI: number; pathAt: number; pathGoal: number;
  nextThink: number; attackReadyAt: number; gunReadyAt: number;
  homeX: number; homeY: number; homeR: number;
  src: number | null; persistent: boolean; ambient: boolean;
  m: 0 | 1 | 2; lastHitBy: number | null; dropped: boolean; diedAt: number; farSince: number;
  vehHitAt: number; r: number;
  served: Set<number>;
  _cell?: number;
}

const HOSTILE = new Set(['zombie', 'raider', 'armed', 'monster']);
export const isHostile = (n: Npc) => HOSTILE.has(n.def.ai) || !!n.def.hostile;
const walkable = (core: SimCore, x: number, y: number) => TILES[core.get(Math.floor(x), Math.floor(y))]?.walk ?? false;

export class NpcManager {
  readonly core: SimCore;
  readonly npcs = new Map<number, Npc>();
  readonly grid = new SpatialHash<Npc>(16);
  readonly rng: () => number;
  private seq = 0;
  private pathBudget = 0;
  private ambientAt = 0;
  private medicCd = new Map<string, number>();
  stats = { spawned: 0, killed: 0, despawned: 0, drops: 0, bites: 0, shots: 0, vehicleHits: 0, pathFail: 0, pathCache: 0 };
  /** 테스트·디렉터 조정 */
  ambientEnabled = true;
  /** 재난 관리자 연결 (지역 zombie 배율·재난 종료 시 정리) */
  zoneZombie: (x: number, y: number) => number = () => 1;
  disasterAlive: (id: number) => boolean = () => true;
  seoulBias: () => number = () => 1;
  /** Phase 5: 최종 보스 피해 경로 (FinalSim.bossDamage). 보스는 방어막·단계 규칙이 있어 일반 피해식을 쓰지 않는다 */
  bossHook: ((n: Npc, amount: number, by: Character | null, kind: string) => number) | null = null;
  /** Phase 5: 생성 허용 여부 (최종 구역 개방 이후 구역 안에는 보스·소환체 외 생성 금지). false = 생성 안 함 */
  spawnFilter: ((def: NpcDef, x: number, y: number, src: number | null) => boolean) | null = null;

  constructor(core: SimCore) {
    this.core = core;
    this.rng = mulberry32((core.seed ^ 0x2bd1e995) >>> 0);
    // 생성기 배치 NPC (군 기지 무장 집단·병원 의료진·상인) — 지속 NPC
    for (const s of core.world.gen.npcs ?? []) {
      const def = NPCS[s.npc];
      if (!def) continue;
      const n = this.spawn(def.id, s.x, s.y, { persistent: true, force: true });
      if (n && def.ai === 'armed') { n.state = 'guard'; n.homeR = 14 * MAP_SCALE; }
    }
  }

  get(id: number) { return this.npcs.get(id) ?? null; }
  count(filter?: (n: Npc) => boolean) { let k = 0; for (const n of this.npcs.values()) if (!filter || filter(n)) k++; return k; }

  // ------------------------------------------------------------ 생성
  spawn(defId: string, x: number, y: number, o: { src?: number | null; persistent?: boolean; ambient?: boolean; force?: boolean } = {}): Npc | null {
    const def = NPCS[defId];
    if (!def) return null;
    if (this.spawnFilter && !this.spawnFilter(def, x, y, o.src ?? null)) return null;
    if (!o.force) {
      if (this.npcs.size >= NB.caps.total) return null;
      if (!HOSTILE.has(def.ai) && !def.hostile && this.count(n => !isHostile(n)) >= NB.caps.friendlyTotal) return null;
    }
    if (!walkable(this.core, x, y)) return null;
    const n: Npc = {
      id: ID_NPC + ++this.seq, def, x, y, a: this.rng() * Math.PI * 2, hp: def.hp, maxHp: def.hp,
      state: 'idle', target: null, tx: x, ty: y, lostAt: 0, until: 0,
      path: null, pathI: 0, pathAt: -99, pathGoal: -1,
      nextThink: this.core.now() + this.rng() * 0.5, attackReadyAt: 0, gunReadyAt: 0,
      homeX: x, homeY: y, homeR: 12 * MAP_SCALE,
      src: o.src ?? null, persistent: !!o.persistent, ambient: !!o.ambient,
      m: 0, lastHitBy: null, dropped: false, diedAt: 0, farSince: 0, vehHitAt: -9, r: (def.radius ?? NB.radius),
      served: new Set(),
    };
    this.npcs.set(n.id, n);
    this.grid.insert(n);
    this.stats.spawned++;
    return n;
  }

  /** 플레이어 주변 고리(보이지 않는 곳 우선)에서 걸을 수 있는 바깥 지점 */
  ringPoint(cx: number, cy: number, rMin: number, rMax: number, tries = 24): [number, number] | null {
    const core = this.core;
    for (let k = 0; k < tries; k++) {
      const a = this.rng() * Math.PI * 2, r = rMin + this.rng() * (rMax - rMin);
      const x = Math.floor(cx + Math.cos(a) * r) + 0.5, y = Math.floor(cy + Math.sin(a) * r) + 0.5;
      if (x < 2 || y < 2 || x > WORLD_W - 2 || y > WORLD_H - 2) continue;
      const t = core.get(Math.floor(x), Math.floor(y));
      if (!TILES[t]?.walk || t === T.FLOOR || t === T.FLOOD || t === T.FIRE) continue;
      // 생존자 눈앞에 갑자기 생기지 않게: 가장 가까운 생존자와 시야가 트였으면 다른 지점
      let seen = false;
      for (const c of core.chars.values()) if (c.alive && Math.hypot(c.x - x, c.y - y) < rMin * 0.9) { seen = true; break; }
      if (seen) continue;
      if (k < tries - 6) { let vis = false; for (const c of core.chars.values()) if (c.alive && Math.hypot(c.x - x, c.y - y) < rMax && lineClear(core.get, c.x, c.y, x, y)) { vis = true; break; } if (vis) continue; }
      return [x, y];
    }
    return null;
  }

  /** 재난 spawn 효과: around players(범위 안 생존자 주변 고리) / center(재난 중심 근처) */
  spawnForDisaster(d: { id: number; x: number; y: number; r: number; f: number; region: string | null }, e: { npc: string; count: [number, number]; around?: string; minTime?: number }) {
    const now = this.core.now();
    if (e.minTime && now < e.minTime) return 0;
    const [a, b] = e.count;
    let want = Math.round((a + this.rng() * (b - a)) * d.f);
    want = Math.min(want, NB.caps.perDisaster - this.count(n => n.src === d.id));
    let made = 0;
    const centers: [number, number][] = [];
    if (e.around === 'players') {
      for (const c of this.core.chars.values()) if (c.alive && c.connected && Math.hypot(c.x - d.x, c.y - d.y) <= d.r) centers.push([c.x, c.y]);
    }
    for (let k = 0; k < want; k++) {
      let p: [number, number] | null = null;
      if (centers.length) { const [cx, cy] = centers[k % centers.length]; p = this.ringPoint(cx, cy, NB.disasterSpawn.ringMin, NB.disasterSpawn.ringMax); }
      else { p = this.ringPoint(d.x, d.y, 0, Math.max(6, d.r * 0.5)); }
      if (!p) continue;
      const n = this.spawn(e.npc, p[0], p[1], { src: d.id });
      if (!n) continue;
      if (e.npc === 'armed') { n.state = 'guard'; n.homeX = d.x; n.homeY = d.y; n.homeR = d.r; }
      else if (centers.length) { n.state = 'investigate'; n.tx = centers[k % centers.length][0]; n.ty = centers[k % centers.length][1]; n.until = now + NB.perception.investigateSec; }
      made++;
    }
    return made;
  }

  // ------------------------------------------------------------ 진행
  tick(dt: number) {
    const t0 = performance.now();
    const core = this.core;
    const now = core.now();
    this.pathBudget = NB.path.budgetPerTick;
    core.perf.pathReq = 0; core.perf.pathMs = 0; // 이번 틱 값 (F3·phase3Stats)
    let thinks = 0;
    for (const n of this.npcs.values()) {
      if (n.state === 'dead') {
        if (now - n.diedAt > 8) this.remove(n);
        continue;
      }
      if (n.def.ai === 'boss') continue; // Phase 5: 최종 보스는 FinalSim 이 판단·이동·공격
      const tier = core.active.tierAt(n.x, n.y);
      if (tier === 0) { this.maybeDespawn(n, now); continue; }
      n.farSince = 0;
      if (now >= n.nextThink) {
        n.nextThink = now + (tier === 2 ? NB.think.hot : NB.think.warm) + this.rng() * NB.think.jitter;
        this.think(n, now);
        thinks++;
      }
      this.move(n, dt * (tier === 2 ? 1 : 1), now);
      if (n.state === 'attack' || n.state === 'chase') this.tryAttack(n, now);
    }
    this.vehicleHits(now);
    if (this.ambientEnabled && now >= this.ambientAt) { this.ambientAt = now + NB.ambient.every; this.ambient(now); }
    core.perf.npcMs = performance.now() - t0;
    core.perf.npcThinks = thinks;
  }

  private remove(n: Npc) { this.grid.remove(n); this.npcs.delete(n.id); }

  private maybeDespawn(n: Npc, now: number) {
    if (n.persistent) return;
    const srcAlive = n.src !== null && this.disasterAlive(n.src);
    if (srcAlive) return;
    let near = 1e9;
    for (const c of this.core.chars.values()) if (c.alive && c.connected) near = Math.min(near, Math.hypot(c.x - n.x, c.y - n.y));
    if (near < NB.ambient.despawnDist) { n.farSince = 0; return; }
    if (!n.farSince) n.farSince = now;
    if (now - n.farSince > (n.src !== null ? NB.disasterSpawn.keepAfterEnd : NB.ambient.despawnAfter)) { this.remove(n); this.stats.despawned++; }
  }

  // ------------------------------------------------------------ 판단
  private sightOf(n: Npc, c: Character) {
    const night = this.core.isNight();
    let s = night && n.def.nightSight ? n.def.nightSight : n.def.sight;
    s *= MAP_SCALE;
    if (c.indoor) s *= NB.perception.indoorSightMul;
    if (c.m === 2) s *= NB.perception.runNoticeMul;
    return s;
  }

  /** 가장 가까운 보이는 생존자 (시야 거리 + 벽 차단) */
  private perceive(n: Npc): Character | null {
    let best: Character | null = null, bd = 1e9;
    for (const c of this.core.chars.values()) {
      if (!c.alive || !c.connected) continue;
      const d = Math.hypot(c.x - n.x, c.y - n.y);
      if (d > this.sightOf(n, c) || d >= bd) continue;
      if (!lineClear(this.core.get, n.x, n.y, c.x, c.y)) continue;
      best = c; bd = d;
    }
    return best;
  }

  private think(n: Npc, now: number) {
    const ai = n.def.ai;
    if (!isHostile(n)) return this.thinkFriendly(n, now);
    const seen = this.perceive(n);
    if (n.state === 'guard') {
      // 무장 집단: 구역(home) 안으로 들어온 생존자만 공격, 구역 밖으로 멀리 쫓지 않음
      if (seen && Math.hypot(seen.x - n.homeX, seen.y - n.homeY) <= n.homeR * 1.2) { n.target = seen.pid; n.lostAt = now; this.setState(n, 'chase'); }
      else if (Math.hypot(n.x - n.homeX, n.y - n.homeY) > 3) { n.tx = n.homeX; n.ty = n.homeY; n.m = 1; }
      else n.m = 0;
      return;
    }
    if (seen) { n.target = seen.pid; n.lostAt = now; if (n.state !== 'attack') this.setState(n, 'chase'); n.tx = seen.x; n.ty = seen.y; return; }
    if ((n.state === 'chase' || n.state === 'attack') && n.target !== null) {
      const c = this.core.chars.get(n.target);
      if (c && c.alive && now - n.lostAt < NB.perception.loseSec) { n.tx = c.x; n.ty = c.y; return; } // 마지막으로 본 쪽으로 계속
      n.target = null;
      if (ai === 'armed') { this.setState(n, 'guard'); return; }
      this.setState(n, 'investigate'); n.until = now + NB.perception.investigateSec;
      return;
    }
    // 소리: 들리는 가장 큰 소음 → 조사
    const heard = this.core.noise.loudestAt(n.x, n.y);
    if (heard && (n.state !== 'investigate' || Math.hypot(heard.x - n.tx, heard.y - n.ty) > 4)) {
      this.setState(n, 'investigate'); n.tx = heard.x + (this.rng() - 0.5) * 3; n.ty = heard.y + (this.rng() - 0.5) * 3; n.until = now + NB.perception.investigateSec;
      return;
    }
    if (n.state === 'investigate') {
      if (now < n.until && Math.hypot(n.tx - n.x, n.ty - n.y) > 1.2) return;
      this.setState(n, 'wander');
    }
    if (n.state === 'idle' || n.state === 'wander') {
      if (this.rng() < 0.35) { this.setState(n, 'idle'); n.m = 0; return; }
      const a = this.rng() * Math.PI * 2, r = 3 + this.rng() * 6;
      const wx = n.x + Math.cos(a) * r, wy = n.y + Math.sin(a) * r;
      if (walkable(this.core, wx, wy) && walkLine(this.core.get, n.x, n.y, wx, wy, n.r)) { this.setState(n, 'wander'); n.tx = wx; n.ty = wy; }
    }
  }

  private thinkFriendly(n: Npc, now: number) {
    if (n.def.ai === 'merchant' || n.def.speed <= 0) { n.m = 0; return; }
    // 가까운 적대 NPC에게서 도망
    const near: Npc[] = [];
    this.grid.query(n.x, n.y, 10, near);
    const threat = near.find(o => o !== n && o.state !== 'dead' && isHostile(o));
    if (threat) {
      const dx = n.x - threat.x, dy = n.y - threat.y, l = Math.hypot(dx, dy) || 1;
      this.setState(n, 'flee'); n.tx = n.x + (dx / l) * 8; n.ty = n.y + (dy / l) * 8; n.until = now + 4; return;
    }
    if (n.state === 'flee' && now < n.until) return;
    // 의료진·구조대원은 자리(home) 근처에 머문다
    const leash = n.def.ai === 'medic' || n.def.ai === 'rescuer' ? 4 : 10;
    if (this.rng() < 0.5) { this.setState(n, 'idle'); n.m = 0; return; }
    const a = this.rng() * Math.PI * 2, r = 1 + this.rng() * leash;
    const wx = n.homeX + Math.cos(a) * r, wy = n.homeY + Math.sin(a) * r;
    if (walkable(this.core, wx, wy) && walkLine(this.core.get, n.x, n.y, wx, wy, n.r)) { this.setState(n, 'wander'); n.tx = wx; n.ty = wy; }
  }

  private setState(n: Npc, s: NpcState) { if (n.state !== s) { n.state = s; n.path = null; } }

  // ------------------------------------------------------------ 이동
  private speedOf(n: Npc) {
    let s = (this.core.isNight() && n.def.nightSpeed ? n.def.nightSpeed : n.def.speed) * NB.speedScale;
    if (n.state === 'wander' || n.state === 'idle' || n.state === 'guard') s *= 0.45;
    else if (n.state === 'investigate') s *= 0.75;
    const t = TILES[this.core.get(Math.floor(n.x), Math.floor(n.y))];
    if (t?.walkMul) s *= t.walkMul;
    return s;
  }

  private move(n: Npc, dt: number, now: number) {
    if (n.state === 'idle' || (n.state === 'guard' && n.m === 0) || n.def.speed <= 0) { n.m = 0; return; }
    let gx = n.tx, gy = n.ty;
    if ((n.state === 'chase' || n.state === 'attack') && n.target !== null) {
      const c = this.core.chars.get(n.target);
      if (c && c.alive) {
        const reach = (n.def.range ?? 1) * MAP_SCALE * 0.5 + n.r;
        const d = Math.hypot(c.x - n.x, c.y - n.y);
        n.a = Math.atan2(c.y - n.y, c.x - n.x);
        if (d <= reach * 0.9) { this.setState(n, 'attack'); n.m = 0; return; }
        if (n.state === 'attack') this.setState(n, 'chase');
        // 총이 있으면 사거리 안에서 멈춰 사격
        if (n.def.gun && n.def.gun > 0.5 && n.def.gunRange && d < n.def.gunRange * MAP_SCALE * 0.6 && lineClear(this.core.get, n.x, n.y, c.x, c.y)) { n.m = 0; return; }
        gx = c.x; gy = c.y;
      }
    }
    const dist = Math.hypot(gx - n.x, gy - n.y);
    if (dist < 0.3) { n.m = 0; if (n.state === 'wander' || n.state === 'flee') this.setState(n, 'idle'); return; }
    // 직선으로 보이면 조향, 아니면 A* 경로
    let sx = gx, sy = gy;
    if (!walkLine(this.core.get, n.x, n.y, gx, gy, n.r) || (n.path && n.pathI < n.path.length)) {
      const goalKey = Math.floor(gx) + Math.floor(gy) * WORLD_W;
      if ((!n.path || n.pathGoal !== goalKey) && now - n.pathAt > NB.path.repathSec && this.pathBudget > 0 && dist < NB.path.maxDist * MAP_SCALE) {
        this.pathBudget--;
        n.pathAt = now;
        const t0 = performance.now();
        const p = findPath(this.core.get, Math.floor(n.x), Math.floor(n.y), Math.floor(gx), Math.floor(gy), NB.path.maxNodes);
        this.core.perf.pathMs += performance.now() - t0;
        this.core.perf.pathReq++;
        if (p) { n.path = p; n.pathI = 0; n.pathGoal = goalKey; } else { n.path = null; this.stats.pathFail++; if (n.state === 'wander' || n.state === 'investigate') { this.setState(n, 'idle'); n.m = 0; return; } }
      }
      if (n.path && n.pathI < n.path.length) {
        while (n.pathI < n.path.length && Math.hypot(n.path[n.pathI][0] + 0.5 - n.x, n.path[n.pathI][1] + 0.5 - n.y) < 0.28) n.pathI++;
        if (n.pathI < n.path.length) { sx = n.path[n.pathI][0] + 0.5; sy = n.path[n.pathI][1] + 0.5; }
        else n.path = null; // 경로 끝: 목표가 아직 직선으로 안 보이면 다음 판단에서 다시 찾는다
      }
    }
    const sp = this.speedOf(n);
    const dx = sx - n.x, dy = sy - n.y, l = Math.hypot(dx, dy) || 1;
    let vx = (dx / l) * sp * dt, vy = (dy / l) * sp * dt;
    // 분리: 가까운 NPC와 겹치지 않게
    const near: Npc[] = [];
    this.grid.query(n.x, n.y, 1.2, near);
    for (const o of near) {
      if (o === n || o.state === 'dead') continue;
      const ox = n.x - o.x, oy = n.y - o.y, od = Math.hypot(ox, oy);
      const min = n.r + o.r;
      if (od > 0.001 && od < min) { vx += (ox / od) * (min - od) * 0.5; vy += (oy / od) * (min - od) * 0.5; }
    }
    let r = moveCircle(this.core.get, n.x, n.y, vx, vy, n.r, 'walk');
    if (r.hit && Math.hypot(r.x - n.x, r.y - n.y) < sp * dt * 0.2) {
      // 좁은 문·모서리에 걸림: 지금 칸 가운데로 먼저 맞춘다
      const cx = Math.floor(n.x) + 0.5 - n.x, cy = Math.floor(n.y) + 0.5 - n.y, cl = Math.hypot(cx, cy);
      if (cl > 0.02) r = moveCircle(this.core.get, n.x, n.y, (cx / cl) * Math.min(cl, sp * dt), (cy / cl) * Math.min(cl, sp * dt), n.r, 'walk');
    }
    const moved = Math.hypot(r.x - n.x, r.y - n.y);
    n.x = r.x; n.y = r.y;
    n.a = Math.atan2(vy, vx);
    n.m = moved > 0.001 ? (sp > 2.8 ? 2 : 1) : 0;
    this.grid.update(n);
  }

  // ------------------------------------------------------------ 공격 (NPC → 생존자)
  private tryAttack(n: Npc, now: number) {
    if (n.target === null) return;
    const c = this.core.chars.get(n.target);
    if (!c || !c.alive) { n.target = null; this.setState(n, 'idle'); return; }
    const d = Math.hypot(c.x - n.x, c.y - n.y);
    const C = NB.combat;
    // 차량 안 생존자: 좀비는 차체를 때린다 (탑승자는 직접 맞지 않음)
    if (c.vehicle !== null) {
      const v = this.core.vehicles.get(c.vehicle);
      if (v && d < 2.6 * MAP_SCALE && now >= n.attackReadyAt && n.def.dmg && Math.abs(v.st.v) < 2) {
        n.attackReadyAt = now + (n.def.cd ?? 1);
        v.hp = Math.max(0, v.hp - n.def.dmg * C.zombieVehicleDmgMul); v.ver++;
        this.core.fx(v.st.x, v.st.y, 'bite', { id: v.id });
      }
      return;
    }
    const reach = (n.def.range ?? 1) * MAP_SCALE * 0.5 + n.r + 0.35;
    if (d <= reach && now >= n.attackReadyAt && n.def.dmg && lineClear(this.core.get, n.x, n.y, c.x, c.y)) {
      n.attackReadyAt = now + (n.def.cd ?? 1);
      n.m = 2;
      const dmg = applyDamage(this.core, c, n.def.dmg, 'npc');
      this.core.fx(n.x, n.y, n.def.kind === 'z' ? 'bite' : 'swing', { id: n.id });
      if (n.def.infect) {
        // 감염: 방어구(몸)로 일부 막는다. 의사 직업은 치료 쪽 보너스만 있고 감염 저항은 없음
        const body = c.equip.body ? ITEMS[c.equip.body.id]?.armor : undefined;
        const resist = body ? Math.min(0.6, body.def * C.infectResistArmor * 2) : 0;
        addInfection(c, n.def.infect * (1 - resist));
        this.stats.bites++;
        this.core.markDirty(c);
      }
      if (dmg > 0 && this.rng() < C.bleedChance) { addBleed(c, C.bleedRate); this.core.markDirty(c); }
      return;
    }
    // 원거리 사격 (약탈자 일부·무장 집단)
    if (n.def.gun && n.def.gunDmg && n.def.gunRange && now >= n.gunReadyAt && d <= n.def.gunRange * MAP_SCALE && d > reach) {
      n.gunReadyAt = now + C.gunCd + this.rng() * 0.6;
      if (this.rng() >= n.def.gun) return; // 이번에는 총을 쓰지 않음
      if (!lineClear(this.core.get, n.x, n.y, c.x, c.y)) return;
      this.stats.shots++;
      this.core.fx(n.x, n.y, 'shot', { id: n.id, amount: Math.round(Math.atan2(c.y - n.y, c.x - n.x) * 100) / 100 });
      this.core.noise.emit(now, n.x, n.y, 30, 'gun', 2, `npcgun:${n.id}`);
      const acc = C.gunAccNear + (C.gunAccFar - C.gunAccNear) * Math.min(1, d / (n.def.gunRange * MAP_SCALE)) * (c.m === 2 ? 1.2 : 1);
      if (this.rng() < acc) applyDamage(this.core, c, n.def.gunDmg, 'npc');
    }
  }

  // ------------------------------------------------------------ 피해 (생존자 → NPC)
  /** 피해 적용. 반환: 실제 피해량 (우호 NPC는 0) */
  damage(n: Npc, amount: number, by: Character | null, kind: 'melee' | 'gun' | 'vehicle' = 'melee'): number {
    if (n.state === 'dead' || amount <= 0) return 0;
    if (n.def.ai === 'boss') return this.bossHook ? this.bossHook(n, amount, by, kind) : 0;
    if (!isHostile(n) && NB.combat.friendlyInvulnerable) return 0;
    const dmg = amount * (1 - (n.def.armor ?? 0));
    n.hp -= dmg;
    if (by) {
      n.lastHitBy = by.pid;
      // 맞으면 공격자를 쫓는다 (보이지 않아도)
      if (n.state !== 'guard' || Math.hypot(by.x - n.homeX, by.y - n.homeY) < n.homeR * 2) { n.target = by.pid; n.lostAt = this.core.now(); if (n.state !== 'attack') this.setState(n, 'chase'); }
    }
    this.core.fx(n.x, n.y, 'npcHit', { id: n.id, amount: Math.round(dmg) });
    if (n.hp <= 0) this.kill(n, by, kind);
    return dmg;
  }

  /** 사망: 전리품은 정확히 한 번, 처치 경험치는 반복 처치 감쇠(repeatFactor) 적용 */
  kill(n: Npc, by: Character | null, kind: 'melee' | 'gun' | 'vehicle' | 'disaster' = 'melee') {
    if (n.state === 'dead') return;
    n.hp = 0; n.state = 'dead'; n.m = 0; n.diedAt = this.core.now(); n.target = null; n.path = null;
    this.stats.killed++;
    this.core.fx(n.x, n.y, 'npcDie', { id: n.id, text: n.def.name });
    if (!n.dropped) {
      n.dropped = true;
      const items = this.rollDrops(n);
      if (items.length) { createDrop(this.core, n.x, n.y, NB.reward.corpseName.replace('{name}', n.def.name), items); this.stats.drops++; }
    }
    if (by && by.alive) {
      const xp = NB.reward.killXp[n.def.id] ?? 0;
      if (xp > 0) addXp(this.core, by, kind === 'vehicle' ? 'driving' : 'combat', kind === 'vehicle' ? xp * 0.5 : xp, `kill:${n.def.id}`);
    }
    this.core.p5?.onNpcKill(n, by);
  }

  rollDrops(n: Npc) {
    const out: { uid: number; id: string; q: number; d?: number }[] = [];
    const R = NB.reward;
    for (const [id, w, a, b] of n.def.drops) {
      if (!ITEMS[id]) continue;
      if (this.rng() >= Math.min(R.dropChanceMax, w * R.dropChanceMul)) continue;
      const q = a + Math.floor(this.rng() * (b - a + 1));
      const it = ITEMS[id];
      out.push({ uid: this.core.uid(), id, q, ...(it.weapon || it.armor ? { d: 40 + Math.floor(this.rng() * 50) } : {}) });
    }
    return out;
  }

  // ------------------------------------------------------------ 차량 충돌
  private vehicleHits(now: number) {
    const C = NB.combat;
    for (const v of this.core.vehicles.values()) {
      const sp = Math.abs(v.st.v);
      if (sp < C.vehicleHitMinSpeed || v.hp <= 0) continue;
      const near: Npc[] = [];
      this.grid.query(v.st.x, v.st.y, 4, near);
      if (!near.length) continue;
      const circles = bodyCircles(v.def as unknown as VehiclePhysDef, v.st.x, v.st.y, v.st.a);
      const driver = v.seats[0] !== null ? this.core.chars.get(v.seats[0]!) ?? null : null;
      for (const n of near) {
        if (n.state === 'dead' || now - n.vehHitAt < C.vehicleHitCd) continue;
        if (!circles.some(b => Math.hypot(b.x - n.x, b.y - n.y) < b.r + n.r)) continue;
        n.vehHitAt = now;
        this.stats.vehicleHits++;
        if (n.def.ai === 'boss') { v.hp = Math.max(0, v.hp - C.vehicleSelfDmgPerHit * 6); v.ver++; v.st.v *= 0.2; this.damage(n, sp * C.vehicleHitDmgPerSpeed, driver, 'vehicle'); continue; } // 보스는 밀리지 않는다
        // 밀어내기 (진행 방향)
        const kx = Math.cos(v.st.a) * C.knockback, ky = Math.sin(v.st.a) * C.knockback;
        const r = moveCircle(this.core.get, n.x, n.y, kx, ky, n.r, 'walk'); n.x = r.x; n.y = r.y; this.grid.update(n);
        v.hp = Math.max(0, v.hp - C.vehicleSelfDmgPerHit * (n.def.hp > 150 ? 4 : 1)); v.ver++;
        v.st.v *= n.def.hp > 150 ? 0.4 : 0.8;
        if (isHostile(n)) this.damage(n, sp * C.vehicleHitDmgPerSpeed, driver, 'vehicle');
        else {
          // 우호 NPC: 피해 면역(밀려남). Phase 4: 서버가 실제 운전자(접속 중·운전석)에게 귀속할 수 있으면 별도 범죄 유형으로 기록 — 같은 접촉의 반복은 Justice 가 합친다
          this.core.fx(n.x, n.y, 'crash', { id: v.id }); this.setState(n, 'flee');
          if (driver && driver.alive && driver.vehicle === v.id && driver.seat === 0) this.core.pvp?.onNpcCollision(driver, n.id, v.id);
        }
      }
    }
  }

  // ------------------------------------------------------------ 주변 자연 발생 (좀비 밀도: 시간·밤·도심·서울·재난 배율)
  private interp(table: [number, number][], t: number) {
    let v = table[0][1];
    for (let i = 0; i < table.length; i++) { if (t >= table[i][0]) v = table[i][1]; }
    return v;
  }

  private ambient(now: number) {
    const A = NB.ambient;
    if (now < A.startAt) return;
    for (const c of this.core.chars.values()) {
      if (!c.alive || !c.connected) continue;
      const rg = this.core.world.regionIdAt(c.x, c.y);
      const regionDef = rg ? this.core.world.gen.regions.find(r => r.def.id === rg) : null;
      const urban = regionDef?.def.tags.includes('urban') ? A.urbanMul : 1;
      const seoul = rg === 'seoul' ? A.seoulMul * this.seoulBias() : 1;
      const zMul = this.zoneZombie(c.x, c.y);
      const target = Math.round(this.interp(A.nearTarget, now) * Math.min(2.5, urban * seoul) * (this.core.isNight() ? 1.3 : 1) * zMul);
      const near: Npc[] = [];
      this.grid.query(c.x, c.y, NB.caps.nearRadius, near);
      const hostileNear = near.filter(n => n.state !== 'dead' && isHostile(n)).length;
      if (hostileNear >= Math.min(NB.caps.hostileNearPlayer, target)) continue;
      const rate = A.baseRate * this.interp(A.timeMul, now) * (this.core.isNight() ? A.nightMul : 1) * urban * seoul * zMul;
      let n = Math.floor(rate) + (this.rng() < rate - Math.floor(rate) ? 1 : 0);
      n = Math.min(n, Math.min(NB.caps.hostileNearPlayer, target) - hostileNear);
      for (let k = 0; k < n; k++) {
        const p = this.ringPoint(c.x, c.y, A.ringMin, A.ringMax);
        if (!p) continue;
        let id = 'zombie';
        const r = this.rng();
        if (now >= A.bruteAt && r < A.bruteChance) id = 'brute';
        else if (now >= A.runnerAt && r < A.bruteChance + A.runnerChance) id = 'runner';
        else if (now >= A.raiderAt && r < A.bruteChance + A.runnerChance + A.raiderChance) id = 'raider';
        this.spawn(id, p[0], p[1], { ambient: true });
      }
      // 가끔 시민·생존자 (우호)
      if (this.rng() < A.civilianChance * 0.25) { const p = this.ringPoint(c.x, c.y, A.ringMin * 0.6, A.ringMax); if (p) this.spawn(this.rng() < 0.6 ? 'civilian' : 'survivor', p[0], p[1], { ambient: true }); }
    }
  }

  // ------------------------------------------------------------ 우호 NPC 상호작용 (의료진·구조대원·상인)
  interact(c: Character, id: number): { ok: boolean; msg?: string } {
    const n = this.npcs.get(id);
    if (!n || n.state === 'dead') return { ok: false, msg: '대상이 없습니다' };
    if (isHostile(n)) return { ok: false, msg: '말을 걸 수 없습니다' };
    if (Math.hypot(n.x - c.x, n.y - c.y) > 2.2 || !lineClear(this.core.get, c.x, c.y, n.x, n.y)) return { ok: false, msg: '너무 멉니다' };
    const S = NB.service, now = this.core.now();
    if (n.def.ai === 'medic') {
      const key = `${n.id}:${c.pid}`;
      if (now < (this.medicCd.get(key) ?? 0)) return { ok: false, msg: `의료진: "조금 쉬었다 오세요." (${Math.ceil((this.medicCd.get(key)! - now))}초)` };
      this.medicCd.set(key, now + S.medicCd);
      c.hp = Math.min(maxHp(c), c.hp + S.medicHeal); c.bleed = 0; c.bleedBy = null; addInfection(c, S.medicInfect);
      this.core.markDirty(c);
      this.core.fx(c.x, c.y, 'heal', { id: c.pid, amount: S.medicHeal });
      this.core.toast(c.pid, '의료진에게 치료를 받았습니다. (체력 회복·지혈·감염 완화)');
      return { ok: true };
    }
    if (n.def.ai === 'rescuer') {
      if (S.rescuerOncePerPlayer && n.served.has(c.pid)) return { ok: false, msg: '구조대원: "가진 건 다 드렸어요. 안전한 곳으로 가세요."' };
      n.served.add(c.pid);
      for (const [id2, q] of S.rescuerItems as [string, number][]) giveItem(this.core, c, id2, q);
      this.core.toast(c.pid, '구조대원에게 구호품을 받았습니다.');
      return { ok: true };
    }
    if (n.def.ai === 'merchant') { this.core.toast(c.pid, S.merchantText); return { ok: true }; }
    this.core.toast(c.pid, n.def.ai === 'survivor' ? '생존자: "같이 살아남읍시다. 감염자는 소리에 몰려와요."' : '시민: "여기도 위험해요…"');
    return { ok: true };
  }

  /** 근접·원거리 공격 대상 후보 (적대 NPC만) */
  near(x: number, y: number, r: number, out: Npc[] = []) { return this.grid.query(x, y, r, out); }

  view(n: Npc) {
    return { i: n.id, k: 'n' as const, x: Math.round(n.x * 100) / 100, y: Math.round(n.y * 100) / 100, a: Math.round(n.a * 100) / 100, m: n.m, s: n.def.id, h: Math.round((n.hp / n.maxHp) * 100), ...(n.state === 'dead' ? { st: 1 as const } : {}) };
  }

  /** 재난 종료 시 해당 재난 NPC: 플레이어 근처면 남겨 두고(즉시 사라지지 않음), 멀면 maybeDespawn 이 정리 */
  stats2() {
    let hostile = 0, friendly = 0;
    for (const n of this.npcs.values()) if (n.state !== 'dead') { if (isHostile(n)) hostile++; else friendly++; }
    return { npcs: this.npcs.size, hostile, friendly, ...this.stats };
  }
}

export type { VehicleEnt };
