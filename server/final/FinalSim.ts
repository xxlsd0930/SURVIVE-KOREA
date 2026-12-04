// FinalSim — Phase 5 최종 목표의 시뮬레이션 부분 (GameSim 안, 같은 서버 시계 core.now).
//  - 단계: SURVIVAL → (bossAt) FINAL_ACTIVE → (보스 사망 1회) BOSS_DEFEATED → NORMALIZATION_READY → (Room 이 확정) VICTORY / DEFEAT
//  - 보스 '재앙의 근원: 제로': NpcManager 에 등록된 NPC 엔티티(스냅샷·공격 대상 선정·피해 경로를 그대로 씀). 판단·이동·공격은 여기서만.
//    3단계(방어막 100~70% / 감염체의 습격 70~30% / 폭주 30~0%), 공격 5종(지진 충격파·돌진·변이체 소환·감염 지대·화염 지대) + 폭주 조합.
//    공격은 예고(warn) → 판정(hitAt) → 지속(endAt). 클라이언트에는 예고 정보만 보내고 피해는 서버가 계산한다.
//  - 제어 장치 A·B: 서로 다른 두 생존자가 각자 holdSec 유지 → syncWindow 안에 둘 다 완료되면 성공 (연습 모드는 한 사람이 차례로 가능).
//    1단계 = 방어막 약화(weakenSec), 2·3단계 = 공격·소환 억제(suppressSec). 성공 후 재사용 대기.
//  - 정상화 버튼: 보스 처치 후 holdSec 유지. 완료 판정·승리 확정은 Room(onButtonDone)이 정확히 한 번.
//  - 휴전: 보스 등장 이후 휴전 구역(통제센터 단지) 안의 공격자·피해자가 낀 PvP 는 차단 (Justice.check 가 truceBlock 을 묻는다).
//  - 기여도: 실제 서버 사건만 집계 (보스 유효 피해·소환체/적대 NPC 처치·장치 성공·타인 치료·거래·동승 운전·이동·생존 등).
import type { SimCore, Character, P5Hooks } from '../game/core';
import type { NpcManager, Npc } from '../npc/NpcManager';
import { isHostile } from '../npc/NpcManager';
import { applyDamage } from '../game/DamageSystem';
import { addInfection } from '../game/SurvivalSystem';
import { moveCircle, lineClear } from '../../shared/physics';
import { findPath, walkLine } from '../npc/path';
import { TILES } from '../../shared/tiles';
import { mulberry32 } from '../util';
import { Arena } from './Arena';
import { P5, BOSS_SRC, type FinalMode, type ModeCfg, type AttackCfg } from './config';
import type { FinalStage, FinalState, HazardView, ContribView } from '../../shared/protocol';

type AtkKind = 'quake' | 'charge' | 'summon' | 'infect' | 'fire';
interface Hazard extends HazardView { dmg: number; dps: number; ipsec: number; hits: Set<number>; done: boolean; dashed: number }
interface Device { id: 'A' | 'B'; x: number; y: number; holder: number | null; armedUntil: number; armedBy: number | null }

export interface Contrib {
  bossDmg: number; summonKills: number; hostileKills: number; deviceOps: number; heal: number; cure: number; bleedStops: number; tradeShares: number; passengerKm: number;
  survivalSec: number; walk: number; drive: number; regions: Set<string>; disasters: Set<number>; loot: number; deaths: number; spawns: number; bossTimeSec: number; button: boolean;
  /** 부산 출생 생명으로 휴전 구역 도착 (순간이동 없이) */
  busanSeoul: boolean;
  /** 순간이동 테스트 훅 사용 (이동 기록·이동 업적 제외) */
  tp: boolean;
  lastX: number; lastY: number; lastLife: number; wasAlive: boolean;
  /** 최근 이 사람에게 PvP 피해를 준 기록: 피해자 pid → 서버 시각 */
  harm: Map<number, number>;
  /** 치료 기여 상한: 대상 pid → [분 시작, 그 분 누적] */
  healCap: Map<number, [number, number]>;
  tradeAt: Map<number, number>;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

export class FinalSim implements P5Hooks {
  readonly arena: Arena;
  readonly mode: FinalMode;
  readonly cfg: ModeCfg;
  stage: FinalStage = 'SURVIVAL';
  readonly bossAt = P5.timeline.bossAt;
  boss: Npc | null = null;
  bossDead = false;
  bossDefeatedAt = 0;
  activatedAt = 0;
  phase: 1 | 2 | 3 = 1;
  weakUntil = 0; suppressUntil = 0; invulnUntil = 0;
  private nextAttackAt = 0; private comboLeft = 0;
  private cdUntil: Record<string, number> = {};
  private casting: Hazard | null = null;
  private charging: Hazard | null = null;
  private targetPid: number | null = null; private retargetAt = 0;
  private path: [number, number][] | null = null; private pathI = 0; private pathAt = -9;
  private stuckSince = 0;
  private scaledFor = 0;
  /** 휴전 구역 안에서 보스 전투 공간에 한 번이라도 들어온 생존자 */
  readonly engaged = new Set<number>();
  /** 개방 때 철수시킨 무장 세력·약탈자 수 */
  withdrawn = 0;
  hazards: Hazard[] = [];
  private hzSeq = 0;
  hzVer = 0;
  readonly devices: Device[];
  readonly buttonHolders = new Set<number>();
  buttonBy: number | null = null;
  ver = 1;
  readonly contrib = new Map<number, Contrib>();
  private rng: () => number;
  private lastSample = -9; private lastDisasterSample = -9;
  stats = { bossMs: 0, attacks: 0, hazards: 0, summoned: 0, blockedHits: 0, deviceOk: 0, deviceFail: 0, buttonDone: 0, truceBlocks: 0 };
  /** Room 연결 */
  onActivate: (() => void) | null = null;
  onBossDefeated: (() => void) | null = null;
  /** 정상화 버튼 유지 완료 — Room 이 제한시간·종료 여부를 확인하고 승리를 확정하면 true */
  onButtonDone: ((pid: number) => boolean) | null = null;
  /** 버튼을 지금 누를 수 있는가 (세션이 끝나지 않았고 제한시간 전) */
  canFinish: () => boolean = () => true;
  /** 재난 노출 판정 (Room/GameSim 이 DisasterManager 로 연결) */
  disastersAt: ((x: number, y: number) => number[]) | null = null;

  constructor(private core: SimCore, private npcs: NpcManager | null, mode: FinalMode) {
    this.arena = new Arena(core.world);
    this.mode = mode;
    this.cfg = P5.modes[mode];
    this.devices = this.arena.devices.map(d => ({ id: d.id, x: d.x, y: d.y, holder: null, armedUntil: 0, armedBy: null }));
    this.rng = mulberry32((core.seed ^ 0x5a17e) >>> 0);
    core.p5 = this;
    core.spawnBlocked = (x, y) => this.arena.spawnBlocked(x, y);
    if (npcs) {
      npcs.bossHook = (n, amount, by, kind) => this.bossDamage(n, amount, by, kind);
      // 개방 이후 최종 구역 안에는 보스·보스 소환체 외 NPC 를 새로 만들지 않는다 (재난 약탈자·무장 세력 등). 바깥에서 걸어 들어오는 좀비는 막지 않는다
      npcs.spawnFilter = (def, x, y, src) => this.stage === 'SURVIVAL' || def.ai === 'boss' || src === BOSS_SRC || !this.arena.inZone(x, y);
    }
  }

  bump() { this.ver++; }
  active() { return this.stage === 'FINAL_ACTIVE'; }
  /** 휴전 적용 중 (보스 등장 이후 게임 끝까지) */
  truceOn() { return P5.truce.enabled && this.stage !== 'SURVIVAL'; }
  /** PvP 휴전 차단 사유 (공격자·피해자의 실제 서버 위치 기준). null = 차단 아님 */
  truceBlock(att: Character, vic: Character): string | null {
    if (!this.truceOn()) return null;
    const a = this.arena.inZone(att.x, att.y), v = this.arena.inZone(vic.x, vic.y);
    if (!a && !v) return null;
    this.stats.truceBlocks++;
    return a && v ? '최종 구역 휴전 중입니다 — 생존자끼리 공격할 수 없습니다' : '휴전 구역 경계를 넘는 공격은 차단됩니다';
  }

  c(pid: number): Contrib {
    let k = this.contrib.get(pid);
    if (!k) {
      const ch = this.core.chars.get(pid);
      k = { bossDmg: 0, summonKills: 0, hostileKills: 0, deviceOps: 0, heal: 0, cure: 0, bleedStops: 0, tradeShares: 0, passengerKm: 0, survivalSec: 0, walk: 0, drive: 0,
        regions: new Set(), disasters: new Set(), loot: 0, deaths: 0, spawns: 0, bossTimeSec: 0, button: false, busanSeoul: false, tp: false,
        lastX: ch?.x ?? 0, lastY: ch?.y ?? 0, lastLife: 0, wasAlive: false, harm: new Map(), healCap: new Map(), tradeAt: new Map() };
      this.contrib.set(pid, k);
    }
    return k;
  }
  /** 테스트 훅 순간이동: 이 사람의 이동 기록·이동 업적에서 제외 */
  markTeleport(pid: number) { const k = this.c(pid); k.tp = true; const ch = this.core.chars.get(pid); if (ch) { k.lastX = ch.x; k.lastY = ch.y; } }

  // ================================================================== 진행
  tick(dt: number) {
    const now = this.core.now();
    if (this.stage === 'SURVIVAL' && now >= this.bossAt) this.activate();
    this.sampleContrib(now, dt);
    if (this.stage === 'BOSS_DEFEATED' && now - this.bossDefeatedAt >= 2.5) { this.stage = 'NORMALIZATION_READY'; this.bump(); }
    if (this.stage === 'VICTORY' || this.stage === 'DEFEAT' || this.stage === 'RESULTS') return;
    this.tickDevices(now);
    this.tickButton();
    if (this.active() && this.boss && !this.bossDead) {
      const t0 = performance.now();
      this.tickBoss(dt, now);
      this.tickHazards(dt, now);
      this.stats.bossMs = performance.now() - t0;
    }
  }

  /** 최종 구역 개방 + 보스 등장 (정확히 한 번 — 단계 가드) */
  activate() {
    if (this.stage !== 'SURVIVAL') return;
    this.stage = 'FINAL_ACTIVE';
    this.activatedAt = this.core.now();
    // 통제센터를 점거하던 무장 세력·약탈자 철수 (지도 생성 때 배치된 경비 포함). 처치가 아니므로 전리품·경험치·기여 없음
    if (this.npcs) for (const m of [...this.npcs.npcs.values()]) {
      if (m.state === 'dead' || m.def.ai === 'boss' || (m.def.ai !== 'armed' && m.def.ai !== 'raider') || !this.arena.inZone(m.x, m.y)) continue;
      this.npcs.npcs.delete(m.id); this.npcs.grid.remove(m); this.withdrawn++;
    }
    if (this.npcs && !this.boss) {
      const s = this.arena.bossSpawn;
      const n = this.npcs.spawn('zero', s.x, s.y, { persistent: true, force: true });
      if (n) {
        n.maxHp = this.cfg.hp; n.hp = this.cfg.hp; n.r = P5.boss.radius; n.state = 'guard'; n.homeX = s.x; n.homeY = s.y;
        this.boss = n;
      }
    }
    this.nextAttackAt = this.core.now() + 4;
    this.bump();
    this.onActivate?.();
  }

  // ------------------------------------------------------------------ 보스
  private participants(): Character[] {
    const out: Character[] = [];
    for (const c of this.core.chars.values()) if (c.alive && c.connected && c.vehicle === null && this.arena.inInner(c.x, c.y)) out.push(c);
    return out;
  }
  private zoneCount() { let k = 0; for (const c of this.core.chars.values()) if (c.alive && c.connected && this.arena.inZone(c.x, c.y)) k++; return k; }

  /** 참가 인원에 따른 체력 조정 — 최초 교전·단계 전환 때만, 올리기만 한다 (끊고 재접속해 체력을 낮추는 악용 방지) */
  private scaleHp() {
    const n = this.boss!;
    const k = this.zoneCount();
    if (k <= this.scaledFor) return;
    this.scaledFor = k;
    const mul = Math.max(1, Math.min(this.cfg.hpMulMax, 1 + (k - this.cfg.baseParticipants) * this.cfg.hpPerExtra));
    const newMax = Math.round(this.cfg.hp * mul);
    if (newMax <= n.maxHp) return;
    n.hp = n.hp * (newMax / n.maxHp);
    n.maxHp = newMax;
    this.bump();
  }

  private tickBoss(dt: number, now: number) {
    const n = this.boss!;
    const ps = this.participants();
    for (const c of ps) if (!this.engaged.has(c.pid)) { const first = this.engaged.size === 0; this.engaged.add(c.pid); if (first) this.scaleHp(); this.bump(); }
    // 목표 선정 (1초마다): 보이는 가장 가까운 참가자 → 없으면 가장 가까운 참가자
    if (now >= this.retargetAt) {
      this.retargetAt = now + 1;
      let best: Character | null = null, bd = 1e9, bestVis = false;
      for (const c of ps) {
        const d = Math.hypot(c.x - n.x, c.y - n.y);
        const vis = d < P5.boss.sight && lineClear(this.core.get, n.x, n.y, c.x, c.y);
        if ((vis && !bestVis) || (vis === bestVis && d < bd)) { best = c; bd = d; bestVis = vis; }
      }
      const prev = this.targetPid;
      this.targetPid = best?.pid ?? null;
      n.target = this.targetPid;
      if (prev !== this.targetPid) this.path = null;
    }
    const tgt = this.targetPid !== null ? this.core.chars.get(this.targetPid) ?? null : null;
    const tOk = !!tgt && tgt.alive && tgt.connected && this.arena.inInner(tgt.x, tgt.y);
    // 돌진 중
    if (this.charging) { this.dash(this.charging, dt, now); return; }
    if (this.casting) { n.m = 0; if (now >= this.casting.hitAt) this.casting = null; return; }
    // 이동
    if (tOk) {
      const d = Math.hypot(tgt!.x - n.x, tgt!.y - n.y);
      n.a = Math.atan2(tgt!.y - n.y, tgt!.x - n.x);
      n.state = 'chase';
      // 근접 무기(맨손 사거리 1.1 + 판정 여유)로 닿는 거리까지 붙는다 — 멀리 멈추면 근접 공격이 영원히 닿지 않는다
      if (d > n.r + 0.8) this.moveToward(tgt!.x, tgt!.y, (this.phase === 3 ? P5.boss.rageSpeed : P5.boss.speed) * dt, now);
      else n.m = 0;
    } else {
      // 참가자가 없으면 출현 지점으로 돌아가 대기 (회복하지 않음)
      const s = this.arena.bossSpawn;
      if (Math.hypot(s.x - n.x, s.y - n.y) > 1.5) this.moveToward(s.x, s.y, P5.boss.speed * 0.6 * dt, now); else n.m = 0;
      n.state = 'guard';
    }
    // 공격
    if (!tOk || now < this.nextAttackAt || now < this.invulnUntil) return;
    if (this.phase >= 2 && now < this.suppressUntil) return;
    this.chooseAttack(tgt!, ps, now);
  }

  private moveToward(tx: number, ty: number, step: number, now: number) {
    const n = this.boss!;
    const get = this.core.get;
    let sx = tx, sy = ty;
    if (!walkLine(get, n.x, n.y, tx, ty, n.r)) {
      if ((!this.path || this.pathI >= this.path.length) && now - this.pathAt > 1.0) {
        this.pathAt = now;
        this.path = findPath(get, Math.floor(n.x), Math.floor(n.y), Math.floor(tx), Math.floor(ty), 1500);
        this.pathI = 0;
      }
      if (this.path) {
        while (this.pathI < this.path.length && Math.hypot(this.path[this.pathI][0] + 0.5 - n.x, this.path[this.pathI][1] + 0.5 - n.y) < 0.6) this.pathI++;
        if (this.pathI < this.path.length) { sx = this.path[this.pathI][0] + 0.5; sy = this.path[this.pathI][1] + 0.5; }
      }
    } else this.path = null;
    const dx = sx - n.x, dy = sy - n.y, l = Math.hypot(dx, dy) || 1;
    const r = moveCircle(get, n.x, n.y, (dx / l) * step, (dy / l) * step, n.r, 'walk');
    const moved = Math.hypot(r.x - n.x, r.y - n.y);
    if (this.arena.inInner(r.x, r.y)) { n.x = r.x; n.y = r.y; }
    n.m = moved > 0.001 ? 1 : 0;
    this.npcs!.grid.update(n);
    // 끼임 방지: 오래 못 움직이면 경로를 버리고 출현 지점(넓은 공간) 쪽으로 한 칸씩 빼낸다
    if (moved < step * 0.2) {
      if (!this.stuckSince) this.stuckSince = now;
      if (now - this.stuckSince > P5.boss.stuckSec) {
        const s = this.arena.bossSpawn, bx = s.x - n.x, by = s.y - n.y, bl = Math.hypot(bx, by) || 1;
        const rr = moveCircle(get, n.x, n.y, (bx / bl) * 0.5, (by / bl) * 0.5, n.r, 'walk');
        if (Math.hypot(rr.x - n.x, rr.y - n.y) < 0.05 && bl > 1) { n.x = s.x; n.y = s.y; } // 완전히 끼였으면 출현 지점으로 복귀 (전투 공간 안)
        else { n.x = rr.x; n.y = rr.y; }
        this.npcs!.grid.update(n);
        this.path = null; this.stuckSince = 0;
      }
    } else this.stuckSince = 0;
  }

  private eligible(now: number): AtkKind[] {
    const A = P5.attacks;
    return (['quake', 'charge', 'summon', 'infect', 'fire'] as AtkKind[]).filter(k => (A[k].phases ?? [1, 2, 3]).includes(this.phase) && now >= (this.cdUntil[k] ?? 0));
  }

  private chooseAttack(tgt: Character, ps: Character[], now: number) {
    const A = P5.attacks;
    let list = this.eligible(now);
    if (this.summonsAlive() >= this.cfg.summonMax) list = list.filter(k => k !== 'summon');
    if (!list.length) return;
    // 가중 무작위 (근접한 참가자가 있으면 지진, 멀면 돌진·지대 가중)
    const d = Math.hypot(tgt.x - this.boss!.x, tgt.y - this.boss!.y);
    const w = list.map(k => A[k].weight * (k === 'quake' ? (d < A.quake.r! ? 1.6 : 0.4) : k === 'charge' ? (d > 4 ? 1.4 : 0.6) : 1));
    let roll = this.rng() * w.reduce((a, b) => a + b, 0), pick = list[0];
    for (let i = 0; i < list.length; i++) { roll -= w[i]; if (roll <= 0) { pick = list[i]; break; } }
    const made = this.cast(pick, tgt, ps, now) || (pick !== 'quake' && list.includes('quake') && this.cast('quake', tgt, ps, now));
    if (!made) { this.nextAttackAt = now + 0.8; return; }
    const cfg: AttackCfg = A[pick];
    let gap = Math.max(P5.boss.minAttackGap, cfg.warn + 0.6) * this.cfg.cdMul;
    if (this.phase === 3) {
      gap *= A.rage.gapMul;
      // 폭주: 가끔 다른 공격을 이어서 (조합) — 예고 시간은 그대로 보장
      if (this.comboLeft > 0) this.comboLeft--;
      else if (this.rng() < 0.5) { this.comboLeft = 1; gap = A.rage.comboGap; }
    }
    this.nextAttackAt = now + gap;
  }

  summonsAlive() { let k = 0; if (this.npcs) for (const n of this.npcs.npcs.values()) if (n.src === BOSS_SRC && n.state !== 'dead') k++; return k; }

  private groundZones() { return this.hazards.filter(h => (h.k === 'infect' || h.k === 'fire') && !h.done); }

  /** 지대 공격 위치: 대상 생존자 발밑 — 기존 지대와 겹치지 않게, 장치·버튼 주변은 비워 둔다 (회피·조작 공간 보장) */
  private zoneSpot(r: number, prefer: Character, ps: Character[]): { x: number; y: number } | null {
    if (this.groundZones().length >= P5.boss.maxGroundZones) return null;
    const cands = [prefer, ...ps.filter(c => c !== prefer)];
    for (const c of cands) {
      const x = c.x, y = c.y;
      if (this.groundZones().some(h => Math.hypot(h.x - x, h.y - y) < (h.r ?? 0) + r + P5.boss.zoneSpacing)) continue;
      if (this.devices.some(dv => Math.hypot(dv.x - x, dv.y - y) < r + P5.arena.deviceClear)) continue;
      if (Math.hypot(this.arena.button.x - x, this.arena.button.y - y) < r + P5.arena.buttonClear) continue;
      return { x, y };
    }
    return null;
  }

  private addHazard(k: AtkKind, x: number, y: number, warn: number, dur: number, o: Partial<Hazard> = {}): Hazard {
    const now = this.core.now();
    const h: Hazard = { id: ++this.hzSeq, k, x: r2(x), y: r2(y), warnAt: r2(now), hitAt: r2(now + warn), endAt: r2(now + warn + dur), dmg: 0, dps: 0, ipsec: 0, hits: new Set(), done: false, dashed: 0, ...o };
    this.hazards.push(h);
    this.hzVer++; this.stats.hazards++;
    return h;
  }

  private cast(k: AtkKind, tgt: Character, ps: Character[], now: number): boolean {
    const A = P5.attacks, n = this.boss!, M = this.cfg;
    const cfg = A[k];
    if (k === 'quake') {
      const h = this.addHazard('quake', n.x, n.y, cfg.warn, 0.6, { r: cfg.r, dmg: cfg.dmg! * M.dmgMul });
      this.casting = h; n.m = 0;
    } else if (k === 'charge') {
      const a = Math.atan2(tgt.y - n.y, tgt.x - n.x);
      // 벽까지 길이 (예고와 실제 돌진 경로를 맞춘다)
      let len = 0; const step = 0.25;
      while (len < cfg.len!) { const nx = n.x + Math.cos(a) * (len + step), ny = n.y + Math.sin(a) * (len + step); if (!walkLine(this.core.get, n.x, n.y, nx, ny, n.r) || !this.arena.inInner(nx, ny)) break; len += step; }
      if (len < 2) return false;
      const h = this.addHazard('charge', n.x, n.y, cfg.warn, len / cfg.speed!, { a: r2(a), len: r1(len), w: cfg.w, dmg: cfg.dmg! * M.dmgMul });
      this.casting = h; n.a = a; n.m = 0;
    } else if (k === 'summon') {
      this.addHazard('summon', n.x, n.y, cfg.warn, 0.5, { r: 4 });
    } else {
      const spot = this.zoneSpot(cfg.r!, tgt, ps);
      if (!spot) return false;
      this.addHazard(k, spot.x, spot.y, cfg.warn, cfg.dur!, { r: cfg.r, dps: (cfg.dps ?? 0) * M.dmgMul, ipsec: (cfg.infectPerSec ?? 0) * M.dmgMul });
    }
    this.cdUntil[k] = now + cfg.cd * M.cdMul;
    this.stats.attacks++;
    this.bump();
    return true;
  }

  private dash(h: Hazard, dt: number, now: number) {
    const n = this.boss!;
    const sp = P5.attacks.charge.speed!;
    const step = Math.min(sp * dt, (h.len ?? 0) - h.dashed);
    const r = moveCircle(this.core.get, n.x, n.y, Math.cos(h.a!) * step, Math.sin(h.a!) * step, n.r, 'walk');
    const moved = Math.hypot(r.x - n.x, r.y - n.y);
    if (this.arena.inInner(r.x, r.y)) { n.x = r.x; n.y = r.y; }
    h.dashed += moved; n.m = 2;
    this.npcs!.grid.update(n);
    for (const c of this.core.chars.values()) {
      if (!c.alive || c.vehicle !== null || h.hits.has(c.pid)) continue;
      if (Math.hypot(c.x - n.x, c.y - n.y) <= n.r + (h.w ?? 1) * 0.5 + 0.32) { h.hits.add(c.pid); applyDamage(this.core, c, h.dmg, 'npc'); }
    }
    if (moved < step * 0.3 || h.dashed >= (h.len ?? 0) - 0.05 || now >= h.endAt + 0.5) { this.charging = null; h.done = true; h.endAt = r2(now); this.hzVer++; }
  }

  private tickHazards(dt: number, now: number) {
    let changed = false;
    for (const h of this.hazards) {
      if (h.k === 'quake' && !h.done && now >= h.hitAt) {
        h.done = true;
        for (const c of this.core.chars.values()) if (c.alive && c.vehicle === null && Math.hypot(c.x - h.x, c.y - h.y) <= (h.r ?? 0)) applyDamage(this.core, c, h.dmg, 'npc');
        this.core.noise.emit(now, h.x, h.y, 30, 'crash', 2, `quake:${h.id}`);
      } else if (h.k === 'charge' && !h.done && now >= h.hitAt && !this.charging) {
        this.charging = h; this.casting = null;
      } else if (h.k === 'summon' && !h.done && now >= h.hitAt) {
        h.done = true;
        this.summon(h);
      } else if ((h.k === 'infect' || h.k === 'fire') && now >= h.hitAt && now < h.endAt) {
        for (const c of this.core.chars.values()) {
          if (!c.alive || c.vehicle !== null || Math.hypot(c.x - h.x, c.y - h.y) > (h.r ?? 0)) continue;
          if (h.k === 'infect') { addInfection(c, h.ipsec * dt); if (h.dps) applyDamage(this.core, c, h.dps * dt, 'npc', { silent: true, armor: false }); }
          else applyDamage(this.core, c, h.dps * dt * (1 - (c.prof.bonus.fireResist ?? 0)), 'npc', { silent: true, armor: false });
          this.core.markDirty(c);
        }
      }
    }
    const before = this.hazards.length;
    this.hazards = this.hazards.filter(h => now <= h.endAt + 0.4 || (h.k === 'charge' && this.charging === h));
    if (this.hazards.length !== before) changed = true;
    if (changed) this.hzVer++;
  }

  private summon(h: Hazard) {
    if (!this.npcs) return;
    const A = P5.attacks.summon;
    const [a, b] = A.count!;
    let want = Math.round(a + this.rng() * (b - a));
    want = Math.min(want, this.cfg.summonMax - this.summonsAlive());
    const tot = A.ids!.reduce((s, x) => s + x[1], 0);
    for (let k = 0, tries = 0; k < want && tries < want * 8; tries++) {
      const ang = this.rng() * Math.PI * 2, rr = 2.5 + this.rng() * 3.5;
      const x = Math.floor(h.x + Math.cos(ang) * rr) + 0.5, y = Math.floor(h.y + Math.sin(ang) * rr) + 0.5;
      if (!this.arena.inInner(x, y) || !TILES[this.core.get(Math.floor(x), Math.floor(y))]?.walk) continue;
      let roll = this.rng() * tot, id = A.ids![0][0];
      for (const [nid, w] of A.ids!) { roll -= w; if (roll <= 0) { id = nid; break; } }
      // 서버 활성 NPC 전체 상한을 따른다 (force 아님)
      const m = this.npcs.spawn(id, x, y, { src: BOSS_SRC });
      if (!m) break;
      if (this.targetPid !== null) { m.target = this.targetPid; m.state = 'chase'; m.lostAt = this.core.now(); }
      k++; this.stats.summoned++;
    }
  }

  private cancelPending(alsoZones: boolean) {
    const now = this.core.now();
    for (const h of this.hazards) {
      if (h === this.charging) continue;
      if (now < h.hitAt || (alsoZones && (h.k === 'infect' || h.k === 'fire'))) { h.done = true; h.endAt = r2(now); }
    }
    this.casting = null;
    this.hzVer++;
  }

  /** NpcManager.damage → 보스. 반환: 실제로 줄어든 체력 (방어막·무적·단계 바닥에 막힌 부분은 0) */
  bossDamage(n: Npc, amount: number, by: Character | null, _kind: string): number {
    if (n !== this.boss || this.bossDead || this.stage !== 'FINAL_ACTIVE' || amount <= 0) return 0;
    const now = this.core.now();
    if (now < this.invulnUntil || (this.phase === 1 && now >= this.weakUntil)) {
      this.stats.blockedHits++;
      this.core.fx(n.x, n.y, 'shield', { id: n.id });
      return 0;
    }
    const floor = this.phase === 1 ? n.maxHp * P5.boss.phase2At : this.phase === 2 ? n.maxHp * P5.boss.phase3At : 0;
    const before = n.hp;
    n.hp = Math.max(floor, n.hp - amount * (1 - P5.boss.armor));
    const dealt = before - n.hp;
    if (dealt > 0) {
      this.core.fx(n.x, n.y, 'npcHit', { id: n.id, amount: Math.round(dealt) });
      if (by) { this.c(by.pid).bossDmg += dealt; n.lastHitBy = by.pid; this.engaged.add(by.pid); }
      this.bump();
    }
    if (this.phase < 3 && n.hp <= floor + 1e-6) this.enterPhase((this.phase + 1) as 2 | 3);
    else if (this.phase === 3 && n.hp <= 0) this.bossDie(by);
    return dealt;
  }

  private enterPhase(p: 2 | 3) {
    const now = this.core.now();
    this.phase = p;
    this.invulnUntil = now + P5.boss.phaseInvulnSec;
    this.weakUntil = 0;
    this.cancelPending(false);
    this.charging = null;
    this.nextAttackAt = this.invulnUntil + 0.6;
    this.scaleHp();
    const text = p === 2 ? '재앙의 근원의 방어막이 파괴되었습니다 — 2단계: 감염체의 습격' : '재앙의 근원이 폭주합니다 — 3단계: 재앙의 폭주';
    for (const c of this.core.chars.values()) if (c.connected && this.arena.inZone(c.x, c.y)) this.core.toast(c.pid, text);
    this.bump();
  }

  /** 보스 처치 확정 — 정확히 한 번 (bossDead 가드). 체력은 다시 올라가지 않는다 */
  private bossDie(by: Character | null) {
    if (this.bossDead) return;
    const n = this.boss!;
    this.bossDead = true;
    n.hp = 0;
    this.npcs?.kill(n, by, 'melee');
    this.core.fx(n.x, n.y, 'bossDie', { id: n.id });
    this.stage = 'BOSS_DEFEATED';
    this.bossDefeatedAt = this.core.now();
    this.hazards = []; this.casting = null; this.charging = null; this.hzVer++;
    // 소환체는 근원과 함께 무너진다 (전리품 없음)
    if (this.npcs) for (const m of [...this.npcs.npcs.values()]) if (m.src === BOSS_SRC && m.state !== 'dead') { m.dropped = true; this.npcs.kill(m, null, 'disaster'); }
    for (const d of this.devices) { d.holder = null; d.armedUntil = 0; d.armedBy = null; }
    for (const c of this.core.chars.values()) if (c.job?.kind === 'device') { c.job = null; c.dirty = true; }
    this.bump();
    this.onBossDefeated?.();
  }

  /** 개발 훅: 강제 처치 (forced) — 결과는 개발 테스트로 저장된다 */
  forceKill() { if (this.boss && !this.bossDead && this.stage === 'FINAL_ACTIVE') { this.phase = 3; this.bossDie(null); return true; } return false; }
  forceHp(pct: number) {
    const n = this.boss; if (!n || this.bossDead) return false;
    n.hp = Math.max(1, Math.min(n.maxHp, n.maxHp * pct));
    const p = pct <= P5.boss.phase3At ? 3 : pct <= P5.boss.phase2At ? 2 : 1;
    if (p !== this.phase) { this.phase = p as 1 | 2 | 3; this.weakUntil = 0; }
    this.bump(); return true;
  }
  forceAttack(k: string) {
    if (!this.boss || this.bossDead || !this.active()) return false;
    const ps = this.participants();
    const tgt = ps[0] ?? [...this.core.chars.values()].find(c => c.alive) ?? null;
    if (!tgt || !(['quake', 'charge', 'summon', 'infect', 'fire'] as string[]).includes(k)) return false;
    return this.cast(k as AtkKind, tgt, ps.length ? ps : [tgt], this.core.now());
  }

  // ------------------------------------------------------------------ 제어 장치
  private holderValid(pid: number | null, ref: string) {
    if (pid === null) return false;
    const c = this.core.chars.get(pid);
    return !!c && c.alive && c.connected && c.job?.kind === (ref === 'button' ? 'button' : 'device') && c.job.ref === ref;
  }
  private tickDevices(now: number) {
    for (const d of this.devices) {
      if (d.holder !== null && !this.holderValid(d.holder, d.id)) { d.holder = null; this.stats.deviceFail++; this.bump(); } // 이동·사망·끊김·취소
      if (d.armedUntil && now >= d.armedUntil) { d.armedUntil = 0; d.armedBy = null; this.bump(); }
    }
  }
  deviceCdUntil = 0;

  handleDevice(c: Character, id: string): { ok: boolean; msg?: string } {
    const d = this.devices.find(x => x.id === id);
    if (!d) return { ok: false, msg: '없는 장치입니다' };
    const now = this.core.now();
    if (this.stage === 'SURVIVAL') return { ok: false, msg: `제어 장치가 잠겨 있습니다 — 최종 구역은 게임 시작 ${Math.round(this.bossAt / 60)}분 후 열립니다` };
    if (this.stage !== 'FINAL_ACTIVE') return { ok: false, msg: '재앙의 근원이 이미 제압되었습니다' };
    if (c.vehicle !== null) return { ok: false, msg: '차량에서 내려야 합니다' };
    if (c.job) return { ok: false, msg: '다른 작업 중입니다' };
    if (Math.hypot(d.x - c.x, d.y - c.y) > P5.devices.reach) return { ok: false, msg: '제어 장치에 더 가까이 가야 합니다' };
    if (!lineClear(this.core.get, c.x, c.y, d.x, d.y)) return { ok: false, msg: '제어 장치가 벽 너머에 있습니다' };
    if (d.holder !== null && this.holderValid(d.holder, d.id)) return { ok: false, msg: `${this.core.chars.get(d.holder)?.name ?? '다른 생존자'} 님이 조작 중입니다` };
    if (this.devices.some(o => o !== d && o.holder === c.pid && this.holderValid(o.holder, o.id))) return { ok: false, msg: '한 사람은 장치 하나만 조작할 수 있습니다' };
    if (d.armedUntil > now) return { ok: false, msg: `장치 ${d.id} 는 이미 작동 대기 중입니다 — 다른 장치를 조작하세요` };
    if (now < this.deviceCdUntil) return { ok: false, msg: `제어 장치 재충전 중 (${Math.ceil(this.deviceCdUntil - now)}초)` };
    if (this.phase === 1 && now < this.weakUntil) return { ok: false, msg: '방어막이 이미 약화되어 있습니다 — 지금 공격하세요' };
    if (this.phase >= 2 && now < this.suppressUntil) return { ok: false, msg: '이미 억제 중입니다' };
    const t = this.cfg.holdSec * (c.prof.id === 'engineer' ? 0.75 : 1);
    d.holder = c.pid;
    c.job = {
      kind: 'device', ref: d.id, label: `제어 장치 ${d.id} 조작`, left: t, total: t, sx: c.x, sy: c.y,
      done: () => this.deviceDone(c, d),
    };
    c.dirty = true;
    this.bump();
    return { ok: true };
  }

  private deviceDone(c: Character, d: Device) {
    const now = this.core.now();
    if (d.holder === c.pid) d.holder = null;
    if (this.stage !== 'FINAL_ACTIVE' || !c.alive || !c.connected || Math.hypot(d.x - c.x, d.y - c.y) > P5.devices.reach || !lineClear(this.core.get, c.x, c.y, d.x, d.y)) { this.stats.deviceFail++; this.bump(); return; }
    d.armedUntil = now + this.cfg.syncWindow; d.armedBy = c.pid;
    const other = this.devices.find(o => o !== d)!;
    const pair = other.armedUntil > now && other.armedBy !== null && (other.armedBy !== c.pid || this.mode === 'practice');
    if (!pair) { this.core.toast(c.pid, `장치 ${d.id} 준비 완료 — ${Math.round(this.cfg.syncWindow)}초 안에 장치 ${other.id} 도 조작해야 합니다`); this.bump(); return; }
    // 성공: 두 조작자 모두 기여
    const ops = new Set([c.pid, other.armedBy!]);
    for (const p of ops) this.c(p).deviceOps++;
    d.armedUntil = 0; d.armedBy = null; other.armedUntil = 0; other.armedBy = null;
    this.deviceCdUntil = now + this.cfg.deviceCd;
    this.stats.deviceOk++;
    let text: string;
    if (this.phase === 1) { this.weakUntil = now + this.cfg.weakenSec; text = `방어막 약화! ${Math.round(this.cfg.weakenSec)}초 동안 재앙의 근원에게 피해를 줄 수 있습니다`; }
    else { this.suppressUntil = now + this.cfg.suppressSec; this.cancelPending(true); this.nextAttackAt = Math.max(this.nextAttackAt, this.suppressUntil); text = `제어 장치 가동 — ${Math.round(this.cfg.suppressSec)}초 동안 보스의 공격·소환이 억제됩니다`; }
    this.core.fx(this.boss?.x ?? d.x, this.boss?.y ?? d.y, 'deviceOk', { text });
    for (const p of this.core.chars.values()) if (p.connected && this.arena.inZone(p.x, p.y)) this.core.toast(p.pid, text);
    this.bump();
  }

  // ------------------------------------------------------------------ 정상화 버튼
  private tickButton() {
    for (const pid of [...this.buttonHolders]) if (!this.holderValid(pid, 'button')) { this.buttonHolders.delete(pid); this.bump(); }
  }
  buttonState(): 'LOCKED' | 'READY' | 'ACTIVATING' | 'ACTIVATED' {
    if (this.stage === 'VICTORY' || this.stage === 'RESULTS' && this.buttonBy !== null) return 'ACTIVATED';
    if (this.stage !== 'NORMALIZATION_READY') return 'LOCKED';
    return this.buttonHolders.size ? 'ACTIVATING' : 'READY';
  }
  handleButton(c: Character): { ok: boolean; msg?: string } {
    const b = this.arena.button;
    if (this.stage === 'VICTORY' || this.stage === 'DEFEAT' || this.stage === 'RESULTS') return { ok: false, msg: '게임이 이미 끝났습니다' };
    if (this.stage === 'BOSS_DEFEATED') return { ok: false, msg: '정상화 장치가 가동 준비 중입니다 — 잠시 후 다시 시도하세요' };
    if (this.stage !== 'NORMALIZATION_READY') return { ok: false, msg: '정상화 장치가 잠겨 있습니다 — 재앙의 근원이 살아 있습니다' };
    if (!this.canFinish()) return { ok: false, msg: '제한시간이 끝났습니다' };
    if (c.vehicle !== null) return { ok: false, msg: '차량에서 내려야 합니다' };
    if (c.job) return { ok: false, msg: '다른 작업 중입니다' };
    if (Math.hypot(b.x - c.x, b.y - c.y) > P5.button.reach) return { ok: false, msg: '정상화 버튼에 더 가까이 가야 합니다' };
    if (!lineClear(this.core.get, c.x, c.y, b.x, b.y)) return { ok: false, msg: '정상화 버튼이 벽 너머에 있습니다' };
    const t = P5.button.holdSec;
    this.buttonHolders.add(c.pid);
    c.job = { kind: 'button', ref: 'button', label: '세상 정상화 버튼 작동', left: t, total: t, sx: c.x, sy: c.y, done: () => this.buttonDone(c) };
    c.dirty = true;
    this.bump();
    return { ok: true };
  }
  private buttonDone(c: Character) {
    this.buttonHolders.delete(c.pid);
    const b = this.arena.button;
    // 완료 시점 재검증: 단계·생존·접속·거리·벽. 제한시간·종료 여부는 Room(onButtonDone)이 판정
    if (this.stage !== 'NORMALIZATION_READY' || !c.alive || !c.connected || Math.hypot(b.x - c.x, b.y - c.y) > P5.button.reach || !lineClear(this.core.get, c.x, c.y, b.x, b.y)) { this.bump(); return; }
    // 결과 계산(onButtonDone → MatchOutcome.decide)이 버튼 기여를 보도록 먼저 기록하고, 확정되지 않으면 되돌린다
    this.buttonBy = c.pid;
    this.c(c.pid).button = true;
    if (!this.onButtonDone?.(c.pid)) { this.buttonBy = null; this.c(c.pid).button = false; this.bump(); return; }
    this.stats.buttonDone++;
    this.core.fx(b.x, b.y, 'normalize', { id: c.pid });
    this.bump();
  }

  /** Room 이 승패를 확정할 때 (정확히 한 번) — 이후 모든 진행 정지 */
  finish(stage: 'VICTORY' | 'DEFEAT') {
    this.stage = stage;
    this.hazards = []; this.casting = null; this.charging = null; this.hzVer++;
    for (const c of this.core.chars.values()) if (c.job) { c.job = null; c.dirty = true; }
    for (const d of this.devices) { d.holder = null; d.armedUntil = 0; d.armedBy = null; }
    this.buttonHolders.clear();
    this.bump();
  }

  // ------------------------------------------------------------------ 기여도 훅 (P5Hooks)
  onHeal(healer: Character, target: Character, hp: number, cure: number, bleedStop: boolean) {
    if (healer.pid === target.pid) return;
    const k = this.c(healer.pid), now = this.core.now();
    const harmAt = k.harm.get(target.pid);
    if (harmAt !== undefined && now - harmAt < P5.contribution.harmWindowSec) return; // 자기가 때린 사람 치료는 기여 아님
    const cap = P5.contribution.healCapPerTargetPerMin;
    const slot = k.healCap.get(target.pid);
    const minute = Math.floor(now / 60);
    const used = slot && slot[0] === minute ? slot[1] : 0;
    const room = Math.max(0, cap - used);
    const credit = Math.min(room, hp + cure + (bleedStop ? 6 : 0));
    if (credit <= 0) return;
    const f = credit / Math.max(1e-6, hp + cure + (bleedStop ? 6 : 0));
    k.heal += hp * f; k.cure += cure * f; if (bleedStop) k.bleedStops++;
    k.healCap.set(target.pid, [minute, used + credit]);
  }
  onPvpHit(att: Character, vic: Character, _dmg: number) { this.c(att.pid).harm.set(vic.pid, this.core.now()); }
  onNpcKill(n: Npc, by: Character | null) {
    if (!by || n === this.boss || n.def.ai === 'boss') return;
    if (n.src === BOSS_SRC) this.c(by.pid).summonKills++;
    else if (isHostile(n)) this.c(by.pid).hostileKills++;
  }
  onLoot(c: Character, n: number) { this.c(c.pid).loot += n; }
  onTrade(a: Character, b: Character, gaveA: number, gaveB: number) {
    // 같은 상대와는 60초에 한 번만 (주고받기 반복 농사 방지)
    const now = this.core.now();
    for (const [x, y, g] of [[a, b, gaveA], [b, a, gaveB]] as [Character, Character, number][]) {
      if (g <= 0) continue;
      const k = this.c(x.pid);
      if (now - (k.tradeAt.get(y.pid) ?? -1e9) < 60) continue;
      k.tradeAt.set(y.pid, now); k.tradeShares++;
    }
  }

  private sampleContrib(now: number, dt: number) {
    const core = this.core;
    for (const c of core.chars.values()) {
      const k = this.c(c.pid);
      if (c.life !== k.lastLife) { k.lastLife = c.life; k.spawns++; k.lastX = c.x; k.lastY = c.y; k.wasAlive = true; }
      if (k.wasAlive && !c.alive) { k.deaths++; k.wasAlive = false; }
      if (!c.alive) continue;
      if (c.connected) k.survivalSec += dt;
      const dd = Math.hypot(c.x - k.lastX, c.y - k.lastY);
      if (dd > 0 && dd < 6) { if (c.vehicle !== null) k.drive += dd; else k.walk += dd; } // 6타일 이상 한 틱 이동 = 순간이동(테스트 훅) — 기록하지 않음
      k.lastX = c.x; k.lastY = c.y;
      if (this.active() && this.arena.inInner(c.x, c.y) && c.connected) k.bossTimeSec += dt;
    }
    // 동승 운전 (운전자가 다른 생존자를 태우고 달린 거리)
    for (const v of core.vehicles.values()) {
      const d = v.seats[0]; if (d === null) continue;
      const pas = v.seats.slice(1).filter(p => p !== null && core.chars.get(p!)?.alive).length;
      if (!pas) continue;
      const sp = Math.abs(v.st.v);
      if (sp > 0.3) this.c(d).passengerKm += sp * dt * 0.19 * Math.min(pas, 3);
    }
    if (now - this.lastSample >= 1) {
      this.lastSample = now;
      for (const c of core.chars.values()) {
        if (!c.alive) continue;
        const k = this.c(c.pid);
        const rg = core.world.regionIdAt(c.x, c.y); if (rg) k.regions.add(rg);
        if (!k.tp && !k.busanSeoul && c.region === 'busan' && this.arena.inZone(c.x, c.y)) k.busanSeoul = true;
      }
    }
    if (this.disastersAt && now - this.lastDisasterSample >= 2) {
      this.lastDisasterSample = now;
      for (const c of core.chars.values()) if (c.alive && c.connected) for (const id of this.disastersAt(c.x, c.y)) this.c(c.pid).disasters.add(id);
    }
  }

  contribView(pid: number, illegalKills: number): ContribView {
    const k = this.c(pid);
    return {
      bossDmg: Math.round(k.bossDmg), summonKills: k.summonKills, hostileKills: k.hostileKills, deviceOps: k.deviceOps, heal: Math.round(k.heal), cure: Math.round(k.cure),
      tradeShares: k.tradeShares, passengerKm: r1(k.passengerKm), survivalSec: Math.round(k.survivalSec), km: k.tp ? 0 : r1((k.walk + k.drive) * 0.19),
      regions: k.regions.size, disasters: k.disasters.size, loot: k.loot, deaths: k.deaths, respawns: Math.max(0, k.spawns - 1), bossTimeSec: Math.round(k.bossTimeSec), button: k.button,
      illegalKills,
    };
  }
  score(v: ContribView) {
    const w = P5.contribution.w;
    return Math.round(v.bossDmg * w.bossDmg + v.summonKills * w.summonKill + v.hostileKills * w.hostileKill + v.deviceOps * w.deviceOp + v.heal * w.heal + v.cure * w.cure
      + v.tradeShares * w.tradeShare + v.passengerKm * w.passengerKm + (v.survivalSec / 60) * w.survivalMin + v.km * w.km + v.regions * w.regions + v.disasters * w.disasters
      + v.loot * w.loot + v.deaths * w.death + v.bossTimeSec * w.bossTime + (v.button ? w.button : 0));
  }

  // ------------------------------------------------------------------ 동기화
  view(withHz: boolean): FinalState {
    const now = this.core.now();
    const n = this.boss;
    const nameOf = (pid: number | null) => (pid === null ? null : this.core.chars.get(pid)?.name ?? '?');
    const progress = (pid: number | null) => { const c = pid !== null ? this.core.chars.get(pid) : null; return c?.job ? r2(1 - c.job.left / Math.max(0.01, c.job.total)) : 0; };
    let sm = 0; if (this.npcs) for (const m of this.npcs.npcs.values()) if (m.src === BOSS_SRC && m.state !== 'dead') sm++;
    return {
      stage: this.stage, time: r2(now), bossAt: this.bossAt, sessionSec: 0, mode: this.mode, truce: this.truceOn(),
      boss: n ? {
        id: n.id, hp: Math.ceil(Math.max(0, n.hp)), max: n.maxHp, phase: this.phase,
        shield: this.phase >= 2 ? 'broken' : now < this.weakUntil ? 'weak' : 'on', weakLeft: r1(Math.max(0, this.weakUntil - now)), suppressLeft: r1(Math.max(0, this.suppressUntil - now)),
        invuln: now < this.invulnUntil, dead: this.bossDead, attack: this.casting ? this.casting.k : this.charging ? 'charge' : null, x: r1(n.x), y: r1(n.y),
      } : null,
      devices: this.devices.map(d => {
        const valid = d.holder !== null && this.holderValid(d.holder, d.id);
        const state = this.stage !== 'FINAL_ACTIVE' ? 'locked' : valid ? 'holding' : d.armedUntil > now ? 'armed' : now < this.deviceCdUntil ? 'cooldown' : 'idle';
        return { id: d.id, state, holder: valid ? nameOf(d.holder) : d.armedUntil > now ? nameOf(d.armedBy) : null, progress: valid ? progress(d.holder) : 0,
          left: r1(state === 'armed' ? d.armedUntil - now : state === 'cooldown' ? this.deviceCdUntil - now : 0) };
      }),
      button: { state: this.buttonState(), holders: [...this.buttonHolders].map(p => ({ name: nameOf(p) ?? '?', progress: progress(p) })), by: nameOf(this.buttonBy) },
      participants: this.participants().length, inZone: this.zoneCount(), summons: sm,
      ...(withHz ? { hz: this.hazards.filter(h => !h.done || h.k === 'infect' || h.k === 'fire' || h.k === 'quake').map(h => ({ id: h.id, k: h.k, x: h.x, y: h.y, r: h.r, a: h.a, len: h.len, w: h.w, warnAt: h.warnAt, hitAt: h.hitAt, endAt: h.endAt })) } : {}),
      ver: this.ver,
    };
  }
}
