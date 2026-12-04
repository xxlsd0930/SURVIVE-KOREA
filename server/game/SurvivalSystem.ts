// SurvivalSystem — 생존 상태 8종. 20Hz 서버 루프에서만 계산한다.
// food/water: 100 정상 → 0 위험. fatigue/infection: 높을수록 위험. 체온·감염은 Phase 3 재난/NPC가 외부에서 가한다.
import { TILES } from '../../shared/tiles';
import { ITEMS } from '../data';
import { BAL } from './config';
import { SimCore, Character, HitRef, clamp, r3 } from './core';
import { lvBonus } from './ProgressionSystem';
import { totalWeight, maxWeight } from './InventorySystem';
import { applyDamage } from './DamageSystem';
import { DCFG } from '../disaster/config';

const S = BAL.survival;
const E = BAL.progression.effects;

export function maxHp(c: Character) { return c.prof.stats.maxHp ?? S.maxHp; }
export function maxStamina(c: Character) { return (c.prof.stats.maxStamina ?? S.maxStamina) + lvBonus(c, 'endurance') * E.enduranceStaminaPerLv; }

export function tickSurvival(core: SimCore, c: Character, dt: number) {
  if (!c.alive) return;
  const now = core.now();
  const decayMul = (c.connected ? 1 : S.disconnectedDecayMul) * Math.max(0.5, 1 - lvBonus(c, 'survival') * E.survivalDecayPerLv);
  const running = c.running;

  // Phase 3 재난 구역 효과 (폭염: 갈증·스태미나·체온, 폭설: 체온, 식량 부족: 허기 …). 실내·차량은 일부 완화
  const z = core.env.zone(c.x, c.y);
  const SH = DCFG.shelter;
  const thirstMul = c.indoor ? 1 + (z.thirst - 1) * SH.indoorThirst : z.thirst;
  // 포만감·수분
  c.food = clamp(c.food - S.foodDecay * (running ? S.runFoodMul : 1) * decayMul * z.hunger * dt, 0, 100);
  c.water = clamp(c.water - S.waterDecay * (running ? S.runWaterMul : 1) * decayMul * thirstMul * dt, 0, 100);

  // 스태미나
  const maxSt = maxStamina(c);
  if (running) {
    c.stamina -= S.staminaRunDrain * Math.max(0.5, 1 - lvBonus(c, 'endurance') * E.enduranceDrainPerLv) * z.stamina * dt;
  } else {
    let regen = c.moving ? S.staminaRegenWalk : S.staminaRegenIdle;
    regen *= c.prof.stats.staminaRegenMul ?? 1;
    if (c.water < S.lowThreshold || c.food < S.lowThreshold) regen *= S.lowStaminaRegenMul;
    if (c.fatigue > S.tiredThreshold) regen *= 0.8;
    const sb = c.buffs.find(b => b.type === 'stamina');
    if (sb) regen *= 1 + sb.v;
    regen /= Math.max(0.5, z.stamina); // 폭염 등: 회복 효율 감소
    if (c.infection > S.infectionGrowStart) regen *= 1 - Math.min(0.5, (c.infection - S.infectionGrowStart) / 140); // 감염: 스태미나 회복 감소
    c.stamina += regen * dt;
  }
  c.stamina = clamp(c.stamina, 0, maxSt);
  if (c.stamina <= 0.01) c.runLock = true;
  if (c.runLock && c.stamina >= S.runResumeStamina) c.runLock = false;

  // 피로도
  c.fatigue += S.fatigueGain * z.fatigue * dt;
  if (!c.moving && c.vehicle === null) c.fatigue -= (c.indoor ? S.fatigueIndoorIdleRecover : S.fatigueIdleRecover) * dt;
  c.fatigue = clamp(c.fatigue, 0, 100);

  // 출혈
  if (c.bleed > 0) {
    applyDamage(core, c, c.bleed * dt, 'bleeding', { silent: true });
    c.bleed = Math.max(0, c.bleed - S.bleedDecay * dt);
    if (c.bleed <= 0) c.bleedBy = null; // 출혈이 멈추면 귀속도 끝
  } else if (c.bleedBy) c.bleedBy = null; // 붕대·의료진 치료로 멈춘 경우

  // 체온 (Phase 3: env.ambientAt 를 재난이 덮어씀)
  const warmth = c.equip.body ? (ITEMS[c.equip.body.id]?.armor?.warmth ?? 0) : 0;
  // 재난 기온 변화(env.ambientAt 에 포함된 z.temp)는 실내·차량에서 일부만 받는다
  const shelterT = c.vehicle !== null ? SH.vehicleTemp : c.indoor ? SH.indoorTemp : 1;
  const eff = core.env.ambientAt(c.x, c.y) - z.temp * (1 - shelterT) + warmth + (c.indoor ? 6 : 0) + (c.vehicle !== null ? 8 : 0);
  if (eff < S.tempComfortLow) c.temp -= S.tempRate * (S.tempComfortLow - eff) * dt;
  else if (eff > S.tempComfortHigh) c.temp += S.tempRate * (eff - S.tempComfortHigh) * dt;
  else c.temp += clamp(S.bodyTemp - c.temp, -0.02 * dt, 0.02 * dt);
  c.temp = clamp(c.temp, 30, 43);
  if (c.temp < S.hypothermia) applyDamage(core, c, S.tempHpLoss * dt, 'hypothermia', { silent: true });
  if (c.temp > S.hyperthermia) applyDamage(core, c, S.tempHpLoss * dt, 'hyperthermia', { silent: true });

  // 감염 (Phase 3: NPC·전염병이 addInfection 으로 증가)
  if (c.infection > S.infectionGrowStart) c.infection = Math.min(100, c.infection + S.infectionGrow * dt);
  if (c.infection >= 100) applyDamage(core, c, S.infectionHpLoss * dt, 'infection', { silent: true });

  // 극단적 악화 → 체력 감소
  if (c.food <= 0) applyDamage(core, c, S.zeroHpLoss * dt, 'starvation', { silent: true });
  if (c.water <= 0) applyDamage(core, c, S.zeroHpLoss * dt, 'dehydration', { silent: true });
  if (!c.alive) return;

  // 자연 회복
  const mh = maxHp(c);
  if (c.food >= S.hpRegenMinFoodWater && c.water >= S.hpRegenMinFoodWater && c.bleed <= 0 && now - c.lastHitAt > S.hpRegenNoHitSec) c.hp = Math.min(mh, c.hp + S.hpRegen * dt);
  const rb = c.buffs.find(b => b.type === 'regen');
  if (rb) c.hp = Math.min(mh, c.hp + rb.v * dt);

  // 버프 시간
  if (c.buffs.length) {
    for (const b of c.buffs) b.left -= dt;
    const before = c.buffs.length;
    c.buffs = c.buffs.filter(b => b.left > 0);
    if (c.buffs.length !== before) core.markDirty(c);
  }

  // 속도 배율·상태 이상
  updateDerived(core, c);
}

export function updateDerived(core: SimCore, c: Character) {
  const sp = S.speed;
  let sm = c.prof.stats.speedMul ?? 1;
  const st: string[] = [];
  if (c.food < S.criticalThreshold) { sm *= sp.critical; st.push('starving'); } else if (c.food < S.lowThreshold) { sm *= sp.low; st.push('hungry'); }
  if (c.water < S.criticalThreshold) { sm *= sp.critical; st.push('dehydrated'); } else if (c.water < S.lowThreshold) { sm *= sp.low; st.push('thirsty'); }
  if (c.fatigue >= S.exhaustedThreshold) { sm *= sp.exhausted; st.push('exhausted'); } else if (c.fatigue >= S.tiredThreshold) { sm *= sp.tired; st.push('tired'); }
  const w = totalWeight(c), mw = maxWeight(c);
  if (w > mw * sp.overweightRatio) { sm *= sp.overweight; st.push('overweight'); }
  if (c.hp < maxHp(c) * 0.25) sm *= sp.lowHp;
  // Phase 3: 재난 구역 보행 속도 (태풍 강풍·폭설) — 실내·차량 제외. 클라이언트 예측도 같은 sm 을 쓴다
  if (c.vehicle === null && !c.indoor) { const zs = core.env.zone(c.x, c.y).speed; if (zs !== 1) sm *= zs; }
  if (c.bleed > 0) st.push('bleeding');
  if (c.infection > S.infectionGrowStart) { sm *= sp.infected; st.push('infected'); }
  if (c.temp < 35.5) st.push('cold');
  if (c.temp > 38.5) st.push('hot');
  if (c.runLock) st.push('winded');
  c.sm = r3(sm);
  c.canRun = !c.runLock && c.stamina > 0;
  if (st.join() !== c.status.join()) { c.status = st; core.markDirty(c); }
}

/** 실내 여부 (피로 회복·체온) */
export function updateIndoor(core: SimCore, c: Character) {
  c.indoor = TILES[core.get(Math.floor(c.x), Math.floor(c.y))]?.indoor ?? false;
}

/** Phase 3 인터페이스 */
export function addInfection(c: Character, amount: number) { c.infection = clamp(c.infection + amount, 0, 100); }
/** 출혈 추가. by = 서버가 귀속을 확인한 PvP 피격(Phase 4). 다른 원인(NPC·사고·재난)이 섞이면 귀속을 지운다 */
export function addBleed(c: Character, rate: number, by?: HitRef | null) { c.bleed = Math.min(3, c.bleed + rate); c.bleedBy = by ?? null; }
