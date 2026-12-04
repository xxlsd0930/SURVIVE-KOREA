// GameSim — Phase 2 게임 로직 묶음 (docs/ARCHITECTURE.md P2-4 계약).
// Room/PlayerManager(Server Agent)는 입력·행동을 여기로 넘기고, 동기화 데이터를 여기서 받아 전송한다.
import type { Action, BoxView, EntSnap, MeSnap, ProfessionId, S2C, SelfState, DamageCause } from '../../shared/protocol';
import { moveCircle } from '../../shared/physics';
import { footSpeed } from '../../shared/movement';
import { PLAYER_RADIUS } from '../../shared/constants';
import { BAL } from './config';
import { SimCore, SimWorld, SimEvent, Character, Environment, r1, clamp } from './core';
import { initContainers, containersNear, rollLoot, checkReach, resolveBox, boxView, createDrop } from './LootSystem';
import { totalWeight, maxWeight, slotCount, takeFromInv, addStack, capacityFor, moveSlot, splitStack, boxAdd, boxWeight, itemWeight } from './InventorySystem';
import { tickSurvival, updateDerived, updateIndoor, maxHp, maxStamina, addInfection, addBleed } from './SurvivalSystem';
import { addXp, moveXp, skillView, profLevel, lvBonus } from './ProgressionSystem';
import { equip, unequip, setQuick, selectQuick, useItem, attack, initTargets, tickTargets } from './EquipmentSystem';
import { startCraft } from './CraftingSystem';
import { initVehicles, tickVehicles, enterVehicle, exitVehicle, switchSeat, refuel, repairVehicle, horn, vehicleSelf, vehicleFlags, leaveSeat } from './VehicleSystem';
import { applyDamage } from './DamageSystem';
import { canSpawn as canSpawnFn, spawn as spawnFn } from './RespawnSystem';
import { ITEMS } from '../data';
import { DisasterManager } from '../disaster/DisasterManager';
import { NpcManager } from '../npc/NpcManager';
import { FinalSim } from '../final/FinalSim';
import type { FinalMode } from '../final/config';
import { treat } from './EquipmentSystem';

export interface SimInput { seq: number; mx: number; my: number; run: boolean; aim: number; thr?: number; steer?: number; brake?: boolean }
export type { SimEvent };

// 최대 5Hz. Room 이 4틱(200ms)마다 보내므로 문턱은 그보다 약간 낮게 — 같은 0.2 면 틱 지터로 199ms 가 나올 때 한 번 건너뛰어 2.5Hz 가 된다
const SELF_MIN_INTERVAL = 0.18;
const VEH_SELF_INTERVAL = 0.5;

export class GameSim {
  readonly core: SimCore;
  readonly vehicleInit: { created: number; skipped: number };

  /** Phase 3 재난 관리자 (opts.disasters 이고 월드가 지형 변경(set)을 지원할 때만) */
  readonly disasters: DisasterManager | null = null;
  /** Phase 3 NPC (opts.npcs) */
  readonly npcs: NpcManager | null = null;
  /** Phase 5 최종 목표 (opts.final — 통제센터가 있는 실제/절차 지도) */
  readonly final: FinalSim | null = null;

  constructor(world: SimWorld, opts: { seed: number; practice: boolean; now: () => number; disasters?: boolean; director?: boolean; npcs?: boolean; ambientNpcs?: boolean; final?: FinalMode | null }) {
    this.core = new SimCore(world, opts.seed, opts.practice, opts.now);
    initContainers(this.core);
    this.vehicleInit = initVehicles(this.core);
    initTargets(this.core);
    if (opts.disasters && typeof world.set === 'function') { this.disasters = new DisasterManager(this.core); this.disasters.director.enabled = !!opts.director; }
    if (opts.npcs) {
      const npcs = new NpcManager(this.core);
      this.npcs = npcs; this.core.npcs = npcs;
      npcs.ambientEnabled = opts.ambientNpcs !== false;
      const dm = this.disasters;
      if (dm) {
        // 재난 spawn 효과 연결 → 디렉터 후보에 NPC 등장 재난(좀비 확산·폭동·약탈·무장 세력·괴생명체)이 포함된다
        dm.npcSpawn = (d, e) => { npcs.spawnForDisaster(d, e); };
        dm.effects.add('spawn');
        npcs.zoneZombie = (x, y) => dm.zoneAt(x, y).zombie;
        npcs.disasterAlive = id => dm.list.some(d => d.id === id && !d.ended);
        npcs.seoulBias = () => dm.director.step(this.core.now()).seoulBias ?? 1;
      }
    }
    if (opts.final) {
      const fin = new FinalSim(this.core, this.npcs, opts.final);
      this.final = fin;
      const dm = this.disasters;
      if (dm) {
        fin.disastersAt = (x, y) => dm.list.filter(d => d.started && !d.ended && Math.hypot(d.x - x, d.y - y) <= d.r).map(d => d.id);
        // 최종 구역 개방 이후: 일반 재난이 통제센터 단지 타일을 바꾸지 않는다 (진입로·장치·버튼 접근성, 화재·침수 과밀 방지). 보스 공격 영역은 타일이 아닌 별도 상태
        dm.mut.protect = (x, y) => fin.stage !== 'SURVIVAL' && fin.arena.inZone(x + 0.5, y + 0.5);
      }
    }
  }

  /** Phase 3 재난이 덮어쓸 환경 함수 */
  setEnvironment(env: Partial<Environment>) { Object.assign(this.core.env, env); }

  // ================= 캐릭터 수명주기 =================
  spawn(pid: number, name: string, region: string, profession: ProfessionId) { return spawnFn(this.core, pid, name, region, profession); }
  canSpawn(pid: number) { return canSpawnFn(this.core, pid); }
  hasCharacter(pid: number) { return this.core.chars.has(pid); }
  isAlive(pid: number) { return !!this.core.chars.get(pid)?.alive; }

  /** 방 퇴장: 소지품은 떨어뜨리고 캐릭터 삭제 */
  remove(pid: number) {
    const c = this.core.chars.get(pid);
    if (!c) return;
    if (c.alive) {
      if (c.vehicle !== null) leaveSeat(this.core, c, true);
      const items = [...c.inv.filter(Boolean), ...Object.values(c.equip).filter(Boolean)] as any[];
      createDrop(this.core, c.x, c.y, `${c.name}의 물건`, items);
    }
    this.core.chars.delete(pid);
  }

  /** 끊김: 숨김·정지, 생존 감소는 50%로 계속. 차량에서는 내린다(하차 지점이 없으면 좌석 유지, 운전 입력은 브레이크) */
  setConnected(pid: number, connected: boolean) {
    const c = this.core.chars.get(pid);
    if (!c) return;
    c.connected = connected;
    c.running = false; c.moving = false; c.m = 0;
    if (!connected) {
      c.job = null;
      if (c.openBox) { c.openBox = null; c.boxClosedPending = true; }
      if (c.vehicle !== null) {
        c.ctl = { thr: 0, steer: 0, brake: true };
        const r = exitVehicle(this.core, c);
        if (!r.ok) { /* 달리는 중이면 다음 틱들에서 차가 멈춘 뒤 tick 에서 하차 재시도 */ }
      }
    } else {
      c.dirty = true; c.boxVer = -1;
    }
  }

  // ================= 틱 =================
  applyInput(pid: number, inp: SimInput, dt: number) {
    const c = this.core.chars.get(pid);
    if (!c || !c.alive || !c.connected) return;
    if (Number.isFinite(inp.aim)) c.a = inp.aim;
    c.gotInput = true;
    if (c.vehicle !== null) {
      if (c.seat === 0) c.ctl = { thr: clamp(Number(inp.thr) || 0, -1, 1), steer: clamp(Number(inp.steer) || 0, -1, 1), brake: !!inp.brake };
      return; // 승객 입력은 무시
    }
    let mx = Number(inp.mx) || 0, my = Number(inp.my) || 0;
    const len = Math.hypot(mx, my);
    if (len > 1) { mx /= len; my /= len; }
    if (len < 0.01) { c.moving = false; c.running = false; c.m = 0; return; }
    const tile = this.core.get(Math.floor(c.x), Math.floor(c.y));
    const runOk = inp.run && c.canRun;
    const sp = footSpeed(!!inp.run, c.canRun, c.sm, tile);
    const r = moveCircle(this.core.get, c.x, c.y, mx * sp * dt, my * sp * dt, PLAYER_RADIUS, 'walk');
    const moved = Math.hypot(r.x - c.x, r.y - c.y);
    c.x = r.x; c.y = r.y;
    c.moving = moved > 0.005;
    c.running = c.moving && runOk;
    c.m = !c.moving ? 0 : c.running ? 2 : 1;
    if (c.job && Math.hypot(c.x - c.job.sx, c.y - c.job.sy) > 0.6) { this.core.toast(pid, `${c.job.label} 취소됨 (이동)`); c.job = null; c.dirty = true; }
    moveXp(this.core, c, moved, c.running);
  }

  private tickN = 0;
  tick(dt: number) {
    const core = this.core;
    const now = core.now();
    // Phase 3: 활성 청크 갱신 (0.5초마다) — 접속 중·생존 플레이어와 달리는 차량의 진행 방향
    if (this.tickN++ % 10 === 0) {
      const t0 = performance.now();
      const src: { x: number; y: number; vx?: number; vy?: number }[] = [];
      for (const c of core.chars.values()) {
        if (!c.alive || !c.connected) continue;
        const v = c.vehicle !== null ? core.vehicles.get(c.vehicle) : undefined;
        src.push(v ? { x: c.x, y: c.y, vx: Math.cos(v.st.a) * v.st.v, vy: Math.sin(v.st.a) * v.st.v } : { x: c.x, y: c.y });
      }
      core.active.recompute(src);
      core.noise.prune(now);
      core.perf.activeMs = performance.now() - t0;
    }
    tickVehicles(core, dt);
    this.disasters?.tick();
    this.npcs?.tick(dt);
    this.final?.tick(dt);
    for (const c of core.chars.values()) {
      if (!c.alive) continue;
      if (!c.gotInput || c.vehicle !== null) { c.moving = false; c.running = false; c.m = 0; }
      c.gotInput = false;
      if (c.vehicle === null) updateIndoor(core, c);
      tickSurvival(core, c, dt);
      if (!c.alive) continue;
      // Phase 3 소음: 달리기 (걷기는 소음 없음)
      if (c.running && c.connected) core.noise.emit(now, c.x, c.y, BAL.noise.run, 'run', 0.6, `run:${c.pid}`);
      // 끊긴 채 차량에 남은 경우: 정차하면 하차
      if (!c.connected && c.vehicle !== null) exitVehicle(core, c);
      // 작업 진행
      if (c.job) {
        c.job.left -= dt;
        if (c.job.left <= 0) { const j = c.job; c.job = null; c.dirty = true; j.done(); }
      }
      // 열린 상자 유효성
      if (c.openBox && checkReach(core, c, c.openBox)) { c.openBox = null; c.boxClosedPending = true; }
    }
    tickTargets(core);
    // 만료된 빈 드롭 정리
    for (const [id, d] of core.drops) if (!d.items.length || now > d.expireAt) core.drops.delete(id);
  }

  // ================= 행동 =================
  handleAction(pid: number, a: Action): { ok: boolean; msg?: string } {
    const core = this.core;
    const c = core.chars.get(pid);
    if (!c) return { ok: false, msg: '캐릭터가 없습니다' };
    if (!c.alive) return { ok: false, msg: '사망 상태입니다' };
    // Phase 3.5: 끊긴 캐릭터의 행동 거부 (네트워크 경로는 이미 막혀 있으나 시뮬레이션에서도 보장 — 끊김 직후 재요청·복제 방지)
    if (!c.connected) return { ok: false, msg: '연결이 끊긴 상태입니다' };
    if (!a || typeof a !== 'object') return { ok: false, msg: '잘못된 요청' };
    // Phase 4: 거래 중 잠긴 물자는 장착·버리기·분할·소비·이동·트렁크 넣기 불가, 제작·주유·수리(재료 소모)는 거래 중 불가
    const locked = core.tradeLocks?.(pid) ?? null;
    if (locked) {
      const u = (a as { uid?: unknown }).uid;
      if (typeof u === 'number' && locked.has(u) && a.k !== 'setQuick') return { ok: false, msg: '거래에 올린 물건입니다 (거래 취소 후 사용)' };
      if (a.k === 'move') { const t = c.inv[a.slot]; if (t && locked.has(t.uid)) return { ok: false, msg: '거래에 올린 물건이 있는 칸입니다' }; }
      if (a.k === 'craft' || a.k === 'refuel' || a.k === 'repairVehicle') return { ok: false, msg: '거래 중에는 할 수 없습니다' };
    }
    switch (a.k) {
      case 'search': return this.search(c, a.box);
      case 'closeBox': if (c.openBox) { c.openBox = null; c.boxClosedPending = true; } return { ok: true };
      case 'take': return this.take(c, a.box, a.uid, a.q, a.slot);
      case 'takeAll': return this.takeAll(c, a.box);
      case 'put': return this.put(c, a.box, a.uid, a.q);
      case 'use': return useItem(core, c, a.uid);
      case 'drop': return this.drop(c, a.uid, a.q);
      case 'split': return splitStack(core, c, a.uid, a.q);
      case 'move': return moveSlot(core, c, a.uid, a.slot);
      case 'equip': return equip(core, c, a.uid);
      case 'unequip': return unequip(core, c, a.part);
      case 'setQuick': return setQuick(core, c, a.q, a.uid);
      case 'selectQuick': return selectQuick(core, c, a.q);
      case 'craft': return startCraft(core, c, a.recipe);
      case 'cancelJob': if (c.job) { c.job = null; c.dirty = true; } return { ok: true };
      case 'enterVehicle': return enterVehicle(core, c, a.vehicle, a.seat);
      case 'exitVehicle': return exitVehicle(core, c);
      case 'switchSeat': return switchSeat(core, c, a.seat);
      case 'refuel': return refuel(core, c, a.vehicle);
      case 'repairVehicle': return repairVehicle(core, c, a.vehicle);
      case 'horn': return horn(core, c);
      case 'attack': return attack(core, c, a.aim);
      case 'talk': return this.npcs ? this.npcs.interact(c, a.npc) : { ok: false, msg: 'NPC 없음' };
      // ---- Phase 5 ----
      case 'device': return this.final ? this.final.handleDevice(c, a.id) : { ok: false, msg: '최종 목표가 없는 서버입니다' };
      case 'button': return this.final ? this.final.handleButton(c) : { ok: false, msg: '최종 목표가 없는 서버입니다' };
      case 'treat': return treat(core, c, a.target);
      default: return { ok: false, msg: '알 수 없는 행동' };
    }
  }

  private search(c: Character, ref: any): { ok: boolean; msg?: string } {
    const core = this.core;
    if (!ref || !['c', 'v', 'd'].includes(ref.t) || !Number.isFinite(ref.id)) return { ok: false, msg: '잘못된 대상' };
    const why = checkReach(core, c, ref);
    if (why) return { ok: false, msg: why };
    if (c.job) return { ok: false, msg: '다른 작업 중입니다' };
    const b = resolveBox(core, ref)!;
    if (ref.t === 'c' && b.cont && !b.cont.items) {
      const cont = b.cont;
      const t = BAL.inventory.searchTime * Math.max(0.4, 1 - lvBonus(c, 'survival') * BAL.progression.effects.survivalSearchPerLv);
      c.job = {
        kind: 'search', label: `${cont.name} 조사`, left: t, total: t, sx: c.x, sy: c.y,
        done: () => {
          if (checkReach(core, c, ref)) return;
          if (!cont.items) {
            cont.items = rollLoot(core, cont, c);
            cont.searched = true; cont.ver++;
            core.containersOpened++;
            // 생존 경험치: 처음 조사한 사람만, 내용물이 있을 때만
            if (cont.items.length) addXp(core, c, 'survival', BAL.progression.xp.search, `search:${cont.btype}`);
            core.fx(cont.x, cont.y, 'loot', { id: cont.id });
          }
          this.openFor(c, ref);
        },
      };
      c.dirty = true;
      return { ok: true };
    }
    this.openFor(c, ref);
    return { ok: true };
  }

  private openFor(c: Character, ref: any) { c.openBox = { t: ref.t, id: ref.id }; c.boxVer = -1; c.boxClosedPending = false; }

  private take(c: Character, ref: any, uid: number, q?: number, slot?: number): { ok: boolean; msg?: string } {
    const core = this.core;
    if (!c.openBox || c.openBox.t !== ref?.t || c.openBox.id !== ref?.id) return { ok: false, msg: '열린 상자가 아닙니다' };
    const why = checkReach(core, c, ref);
    if (why) return { ok: false, msg: why };
    const b = resolveBox(core, ref)!;
    const i = b.items.findIndex(s => s.uid === uid);
    if (i < 0) return { ok: false, msg: '이미 누군가 가져갔습니다' };
    const s = b.items[i];
    const want = clamp(Math.floor(q ?? s.q), 1, s.q);
    const n = Math.min(want, capacityFor(c, s.id));
    if (n <= 0) return { ok: false, msg: capacityFor(c, s.id, true) > 0 ? '너무 무겁습니다' : '가방에 빈 칸이 없습니다' };
    // 원자적 이동: 상자에서 떼어 낸 수량만 인벤토리에 넣는다
    let moving;
    if (n === s.q) { b.items.splice(i, 1); moving = s; } else { s.q -= n; moving = { uid: core.uid(), id: s.id, q: n, ...(s.d !== undefined ? { d: s.d } : {}) }; }
    const left = addStack(core, c, moving, slot);
    if (left > 0) boxAdd(b.items, { ...moving, uid: core.uid(), q: left }); // 이론상 0 (capacityFor 로 보장)
    b.bump();
    if (ref.t === 'c' || ref.t === 'd') core.p5?.onLoot(c, n - left);
    return { ok: true };
  }

  private takeAll(c: Character, ref: any): { ok: boolean; msg?: string } {
    if (!c.openBox || c.openBox.t !== ref?.t || c.openBox.id !== ref?.id) return { ok: false, msg: '열린 상자가 아닙니다' };
    const b = resolveBox(this.core, ref);
    if (!b) return { ok: false, msg: '대상이 없습니다' };
    let took = 0, last: string | undefined;
    for (const s of [...b.items]) { const r = this.take(c, ref, s.uid); if (r.ok) took++; else last = r.msg; }
    return took ? { ok: true, msg: last } : { ok: false, msg: last ?? '가져갈 물건이 없습니다' };
  }

  private put(c: Character, ref: any, uid: number, q?: number): { ok: boolean; msg?: string } {
    const core = this.core;
    if (!c.openBox || c.openBox.t !== ref?.t || c.openBox.id !== ref?.id) return { ok: false, msg: '열린 상자가 아닙니다' };
    const why = checkReach(core, c, ref);
    if (why) return { ok: false, msg: why };
    const b = resolveBox(core, ref)!;
    const idx = c.inv.findIndex(s => s?.uid === uid);
    if (idx < 0) return { ok: false, msg: '인벤토리에 없는 아이템' };
    const src = c.inv[idx]!;
    let n = clamp(Math.floor(q ?? src.q), 1, src.q);
    if (b.maxWeight !== null) {
      const w = ITEMS[src.id]?.w ?? 0;
      const room = w > 0 ? Math.floor((b.maxWeight - boxWeight(b.items)) / w + 1e-9) : n;
      n = Math.min(n, room);
      if (n <= 0) return { ok: false, msg: '트렁크가 가득 찼습니다' };
    }
    const st = takeFromInv(core, c, uid, n)!;
    for (let k = 0; k < 6; k++) if (c.quick[k] === uid && !c.inv.some(s => s?.uid === uid)) c.quick[k] = null;
    boxAdd(b.items, st);
    b.bump();
    return { ok: true };
  }

  private drop(c: Character, uid: number, q?: number): { ok: boolean; msg?: string } {
    const core = this.core;
    const st = takeFromInv(core, c, uid, q);
    if (!st) return { ok: false, msg: '인벤토리에 없는 아이템' };
    for (let k = 0; k < 6; k++) if (c.quick[k] === uid && !c.inv.some(s => s?.uid === uid)) c.quick[k] = null;
    createDrop(core, c.x, c.y, `${c.name}이(가) 버린 물건`, [st]);
    updateDerived(core, c);
    return { ok: true };
  }

  // ================= Phase 3·4 인터페이스 =================
  damage(pid: number, amount: number, cause: DamageCause, attacker?: number) { const c = this.core.chars.get(pid); return c ? applyDamage(this.core, c, amount, cause, { attacker }) : 0; }
  /** Phase 4: 캐릭터 직접 접근 (Room 의 Justice·Trade 가 같은 서버 시간·상태를 쓰도록) */
  char(pid: number) { return this.core.chars.get(pid) ?? null; }
  /** 출생 보호 남은 초 (방 서버 시간 — PvP 판정과 같은 시계). 사망·미출생은 0 */
  protectLeft(pid: number) { const c = this.core.chars.get(pid); return c && c.alive ? Math.max(0, c.protectUntil - this.core.now()) : 0; }
  addInfection(pid: number, amount: number) { const c = this.core.chars.get(pid); if (c) addInfection(c, amount); }
  addBleed(pid: number, rate: number) { const c = this.core.chars.get(pid); if (c) addBleed(c, rate); }

  // ================= 동기화 =================
  me(pid: number): Pick<MeSnap, 'x' | 'y' | 'alive' | 'st' | 'sm' | 'cr' | 'veh'> | null {
    const c = this.core.chars.get(pid);
    if (!c) return null;
    return {
      x: Math.round(c.x * 100) / 100, y: Math.round(c.y * 100) / 100, alive: c.alive,
      st: {
        hp: Math.round(c.hp), maxHp: maxHp(c), food: Math.round(c.food), water: Math.round(c.water), stamina: Math.round(c.stamina), maxStamina: maxStamina(c),
        temp: r1(c.temp), fatigue: Math.round(c.fatigue), bleed: Math.round(c.bleed * 100) / 100, infection: Math.round(c.infection),
      },
      sm: c.sm, cr: c.canRun, veh: c.vehicle,
    };
  }

  playerView(pid: number): Omit<EntSnap, 'n'> | null {
    const c = this.core.chars.get(pid);
    if (!c || !c.connected) return null;
    const e = c.equip;
    return {
      i: pid, k: 'p', x: Math.round(c.x * 100) / 100, y: Math.round(c.y * 100) / 100, a: Math.round(c.a * 100) / 100, m: c.alive ? c.m : 0,
      pr: c.prof.id, eq: `${e.weapon?.id ?? ''}|${e.body?.id ?? ''}|${e.head?.id ?? ''}|${e.bag ? 1 : ''}`,
      ...(c.vehicle !== null ? { v: c.vehicle } : {}), st: c.alive ? 0 : 1,
    };
  }

  worldEntsNear(x: number, y: number, r: number): EntSnap[] {
    const core = this.core;
    const out: EntSnap[] = [];
    for (const v of core.vehicles.values()) {
      if (Math.abs(v.st.x - x) > r || Math.abs(v.st.y - y) > r) continue;
      const oc = v.seats.filter((p): p is number => p !== null);
      out.push({ i: v.id, k: 'v', x: Math.round(v.st.x * 100) / 100, y: Math.round(v.st.y * 100) / 100, a: Math.round(v.st.a * 100) / 100, s: v.def.id, sp: r1(v.st.v), h: Math.round((v.hp / v.hpMax) * 100), f: vehicleFlags(core, v), ...(v.seats[0] !== null ? { dr: v.seats[0]! } : {}), ...(oc.length ? { oc } : {}) });
    }
    for (const c of containersNear(core, x, y, r)) out.push({ i: c.id, k: 'c', x: c.x, y: c.y, s: c.kind, f: (c.searched ? 1 : 0) | (c.items && !c.items.length ? 2 : 0) });
    for (const d of core.drops.values()) if (Math.abs(d.x - x) <= r && Math.abs(d.y - y) <= r) out.push({ i: d.id, k: 'd', x: Math.round(d.x * 100) / 100, y: Math.round(d.y * 100) / 100, n: d.name, f: d.items.length ? 0 : 2 });
    for (const t of core.targets) if (Math.abs(t.x - x) <= r && Math.abs(t.y - y) <= r) out.push({ i: t.id, k: 't', x: t.x, y: t.y, h: Math.round((t.hp / t.maxHp) * 100) });
    if (this.npcs) { const near: import('../npc/NpcManager').Npc[] = []; this.npcs.near(x, y, r, near); for (const n of near) out.push(this.npcs.view(n)); }
    return out;
  }

  takeSelf(pid: number): SelfState | null {
    const c = this.core.chars.get(pid);
    if (!c) return null;
    const now = this.core.now();
    const vehDue = c.vehicle !== null && now - c.lastVehSelfAt >= VEH_SELF_INTERVAL;
    const jobDue = !!c.job && now - c.lastSelfAt >= 0.5;
    if (!(c.dirty || vehDue || jobDue) || now - c.lastSelfAt < SELF_MIN_INTERVAL) return null;
    c.dirty = false; c.lastSelfAt = now; if (c.vehicle !== null) c.lastVehSelfAt = now;
    return this.selfState(c);
  }

  /** 강제로 현재 상태 (재접속 직후 등) */
  selfNow(pid: number): SelfState | null { const c = this.core.chars.get(pid); return c ? this.selfState(c) : null; }

  private selfState(c: Character): SelfState {
    return {
      prof: c.prof.id, profLv: profLevel(c), skills: skillView(c),
      inv: c.inv.map(s => (s ? { ...s } : null)), slots: slotCount(c), weight: totalWeight(c), maxWeight: maxWeight(c),
      equip: { weapon: cp(c.equip.weapon), body: cp(c.equip.body), head: cp(c.equip.head), bag: cp(c.equip.bag) },
      quick: [...c.quick], sel: c.sel,
      buffs: c.buffs.map(b => ({ type: b.type, left: Math.round(b.left), v: b.v, src: b.src })),
      status: [...c.status], alive: c.alive, respawnAt: c.respawnAt, death: c.death,
      vehicle: vehicleSelf(this.core, c),
      job: c.job ? { kind: c.job.kind, label: c.job.label, left: r1(Math.max(0, c.job.left)), total: r1(c.job.total) } : null,
    };
  }

  takeBox(pid: number): BoxView | 'closed' | null {
    const c = this.core.chars.get(pid);
    if (!c) return null;
    if (c.boxClosedPending) { c.boxClosedPending = false; c.boxVer = -1; if (!c.openBox) return 'closed'; }
    if (!c.openBox) return null;
    const b = resolveBox(this.core, c.openBox);
    if (!b) { c.openBox = null; return 'closed'; }
    if (b.ver() === c.boxVer) return null;
    c.boxVer = b.ver();
    return boxView(this.core, c.openBox);
  }

  drainEvents(): SimEvent[] { const e = this.core.events; this.core.events = []; return e as SimEvent[]; }

  stats() { return { vehicles: this.core.vehicles.size, containersOpened: this.core.containersOpened, drops: this.core.drops.size, chars: this.core.chars.size }; }

  /** Phase 3 실측 (F3·/api/health): 활성 청크, 소음, 시스템별 처리 시간 */
  phase3Stats() {
    const core = this.core;
    const p = core.perf;
    const r2 = (v: number) => Math.round(v * 100) / 100;
    return {
      hotChunks: core.active.hotChunks, warmChunks: core.active.warmChunks, noises: core.noise.list.length, noisesEmitted: core.noise.emitted,
      activeMs: r2(p.activeMs), npcMs: r2(p.npcMs), npcThinks: p.npcThinks, pathReq: p.pathReq, pathMs: r2(p.pathMs), disasterMs: r2(p.disasterMs), mutatedTiles: p.mutatedTiles,
      ...(this.npcs ? (() => { const s = this.npcs!.stats2(); return { npcs: s.npcs, hostile: s.hostile, friendly: s.friendly, npcKilled: s.killed, npcDrops: s.drops, npcSpawned: s.spawned, npcDespawned: s.despawned, bites: s.bites, npcShots: s.shots, vehicleHits: s.vehicleHits, pathFail: s.pathFail }; })() : {}),
      ...(this.final ? (() => { const f = this.final!; return { p5BossMs: r2(f.stats.bossMs), p5Attacks: f.stats.attacks, p5Hazards: f.hazards.length, p5Summons: f.summonsAlive(), p5InZone: f.view(false).inZone, p5Devices: f.devices.filter(d => d.holder !== null).length + f.buttonHolders.size, p5Phase: f.boss && !f.bossDead ? f.phase : 0, p5Blocked: f.stats.blockedHits, p5Truce: f.stats.truceBlocks }; })() : {}),
      ...(this.disasters ? (() => { const d = this.disasters!.stats(); return { disasters: d.active, disastersTotal: d.created, chains: d.chains, chainsBlocked: d.chainsBlocked, floodTiles: d.flood + d.shallow, fireTiles: d.fire, roadBlocks: d.road, permTiles: d.perm }; })() : {}),
    };
  }
}

const cp = <T>(s: T | null): T | null => (s ? { ...(s as any) } : null);
export { itemWeight };
