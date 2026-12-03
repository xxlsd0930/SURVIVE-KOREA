// 차량 물리 — 결정적 함수 (서버 권한 시뮬레이션 + 클라이언트 예측/측정 도구 공용).
// 차체는 진행 방향을 따라 늘어선 원 여러 개로 근사해 타일 충돌을 판정한다.
import { TILES, T } from './tiles';
import { blockedAt, TileGetter } from './physics';
import { MAP_SCALE } from './constants';

export interface VehicleState { x: number; y: number; a: number; v: number /* 진행 방향 속도(타일/초), 음수 = 후진 */ }
export interface VehicleControl { thr: number; steer: number; brake: boolean }
/** vehicles.json 의 정의 중 물리에 필요한 부분 (len/wid 는 기준 단위 → MAP_SCALE 을 곱해 사용) */
export interface VehiclePhysDef { speed: number; accel: number; turn: number; offroad: number; len: number; wid: number; mode: 'drive' | 'boat' }
export interface VehicleTuning {
  speedScale: number; reverseMax: number; drag: number; brakeMul: number; turnMinSpeed: number; offroadFloor: number;
  steepSpeedMul: number; steepTurnMul: number;
}
export interface VehicleMods {
  /** 최고속도 배율 (직업·숙련도·내구도·재난 등 외부 요인 곱) */
  speedMul: number;
  /** 접지력 (1=정상, 폭설 등 Phase 3에서 낮아짐) */
  grip: number;
  /** 연료가 있는지 */
  hasFuel: boolean;
}
export interface StepResult { hit: boolean; impact: number; moved: number; tile: number }

export const DEFAULT_TUNING: VehicleTuning = {
  speedScale: 0.5, reverseMax: 0.35, drag: 0.35, brakeMul: 2.8, turnMinSpeed: 2.5, offroadFloor: 0.35, steepSpeedMul: 0.85, steepTurnMul: 0.65,
};

/** 차체 원 목록 (월드 좌표) */
export function bodyCircles(def: VehiclePhysDef, x: number, y: number, a: number): { x: number; y: number; r: number }[] {
  const len = def.len * MAP_SCALE, wid = def.wid * MAP_SCALE;
  const r = (wid / 2) * 0.92;
  const n = Math.max(2, Math.ceil(len / wid) + 1);
  const span = Math.max(0, len / 2 - r);
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 0 : -1 + (2 * i) / (n - 1);
    out.push({ x: x + Math.cos(a) * span * f, y: y + Math.sin(a) * span * f, r });
  }
  return out;
}

export function poseBlocked(get: TileGetter, def: VehiclePhysDef, x: number, y: number, a: number): boolean {
  const mode = def.mode === 'boat' ? 'boat' : 'drive';
  for (const c of bodyCircles(def, x, y, a)) if (blockedAt(get, c.x, c.y, c.r, mode)) return true;
  return false;
}

/** 현재 위치 타일에서의 최고속도 계수 */
export function terrainSpeedMul(def: VehiclePhysDef, tile: number, tun: VehicleTuning): number {
  const info = TILES[tile];
  if (!info) return 0;
  if (def.mode === 'boat') return info.boat ? 1 : 0;
  let m = info.driveMul;
  if (info.offroad) m *= tun.offroadFloor + (1 - tun.offroadFloor) * def.offroad;
  if (tile === T.STEEP) m *= tun.steepSpeedMul;
  return m;
}

export function maxSpeedOf(def: VehiclePhysDef, tun: VehicleTuning) { return def.speed * tun.speedScale; }

/**
 * 한 스텝 진행. state 를 직접 수정한다.
 * 충돌하면 속도를 반전·감쇠하고 impact(충돌 직전 속도 절댓값)를 돌려준다.
 */
export function stepVehicle(st: VehicleState, ctl: VehicleControl, dt: number, get: TileGetter, def: VehiclePhysDef, mods: VehicleMods, tun: VehicleTuning = DEFAULT_TUNING): StepResult {
  const tile = get(Math.floor(st.x), Math.floor(st.y));
  const vmax = maxSpeedOf(def, tun) * mods.speedMul * terrainSpeedMul(def, tile, tun);
  const accel = def.accel * tun.speedScale;
  const thr = Math.max(-1, Math.min(1, ctl.thr || 0));
  const steer = Math.max(-1, Math.min(1, ctl.steer || 0));

  // 가속/감속
  if (ctl.brake) {
    const d = accel * tun.brakeMul * dt;
    st.v = Math.abs(st.v) <= d ? 0 : st.v - Math.sign(st.v) * d;
  } else if (thr !== 0 && mods.hasFuel) {
    if (Math.sign(thr) !== Math.sign(st.v) && Math.abs(st.v) > 0.3) {
      // 반대 방향 입력 = 브레이크
      const d = accel * tun.brakeMul * Math.abs(thr) * dt;
      st.v = Math.abs(st.v) <= d ? 0 : st.v - Math.sign(st.v) * d;
    } else {
      st.v += thr * accel * dt * (thr < 0 ? 0.6 : 1);
    }
  } else {
    st.v *= Math.max(0, 1 - tun.drag * dt);
    if (Math.abs(st.v) < 0.05) st.v = 0;
  }
  // 최고속도 제한 (지형이 느려지면 강하게 감속)
  const fwdMax = vmax, revMax = vmax * tun.reverseMax;
  if (st.v > fwdMax) st.v = Math.max(fwdMax, st.v - accel * 2.5 * dt);
  if (st.v < -revMax) st.v = Math.min(-revMax, st.v + accel * 2.5 * dt);

  // 조향 (정지 상태에선 회전 불가, 후진 시 반대)
  const speedFactor = Math.min(1, Math.abs(st.v) / tun.turnMinSpeed);
  let turnRate = def.turn * steer * speedFactor * Math.sign(st.v || 1) * (tile === T.STEEP ? tun.steepTurnMul : 1);
  turnRate *= 0.5 + 0.5 * Math.max(0, Math.min(1, mods.grip));
  let na = st.a + turnRate * dt;
  // 급경사·저접지: 고속에서 바깥으로 미끄러짐 (진행 방향과 실제 이동 방향 차이)
  let slip = 0;
  if (tile === T.STEEP || mods.grip < 1) slip = steer * Math.min(0.35, Math.abs(st.v) * 0.025) * (tile === T.STEEP ? 1 : 1 - mods.grip);

  const dist = st.v * dt;
  const moveA = na - slip;
  let nx = st.x + Math.cos(moveA) * dist, ny = st.y + Math.sin(moveA) * dist;

  // 회전 자체가 막히면 각도 유지
  if (poseBlocked(get, def, st.x, st.y, na)) na = st.a;
  if (!poseBlocked(get, def, nx, ny, na)) {
    st.x = nx; st.y = ny; st.a = na;
    return { hit: false, impact: 0, moved: Math.abs(dist), tile };
  }
  // 축 분리 미끄러짐 시도 (벽을 따라 스치기)
  const impact = Math.abs(st.v);
  if (!poseBlocked(get, def, nx, st.y, na) && impact < 6) {
    const moved = Math.abs(nx - st.x);
    st.x = nx; st.a = na; st.v *= 0.7;
    return { hit: impact > 3, impact: impact > 3 ? impact * 0.5 : 0, moved, tile };
  }
  if (!poseBlocked(get, def, st.x, ny, na) && impact < 6) {
    const moved = Math.abs(ny - st.y);
    st.y = ny; st.a = na; st.v *= 0.7;
    return { hit: impact > 3, impact: impact > 3 ? impact * 0.5 : 0, moved, tile };
  }
  st.v = -st.v * 0.2;
  return { hit: true, impact, moved: 0, tile };
}
