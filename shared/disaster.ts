// Phase 3 재난 공용 정의 — 서버(효과 계산)와 클라이언트(경보·지도·날씨 표현)가 같은 진행 단계·강도 식을 쓴다.
// 서버가 재난의 발생·진행·종료와 피해를 모두 결정하고, 클라이언트는 받은 상태를 표시만 한다.

/** 진행 단계: 예고 → 발생 → 확산 → 약화 → 종료 */
export type DisasterPhase = 'warn' | 'active' | 'spread' | 'weaken' | 'ended';
export const PHASE_NAME: Record<DisasterPhase, string> = { warn: '예고', active: '발생', spread: '확산', weaken: '약화', ended: '종료' };

export interface DisasterTimes { warnAt: number; startAt: number; spreadAt: number; weakenAt: number; endAt: number }

export function phaseAt(d: DisasterTimes, t: number): DisasterPhase {
  if (t < d.startAt) return 'warn';
  if (t >= d.endAt) return 'ended';
  if (t >= d.weakenAt) return 'weaken';
  if (t >= d.spreadAt) return 'spread';
  return 'active';
}

/** 효과 강도 0~1: 예고 0 → 발생 후 3초에 걸쳐 1 → 약화 구간에서 0.3 까지 감소 → 종료 0 */
export function intensityAt(d: DisasterTimes, t: number): number {
  if (t < d.startAt || t >= d.endAt) return 0;
  const ramp = Math.min(1, (t - d.startAt) / 3);
  if (t < d.weakenAt) return ramp;
  const f = (t - d.weakenAt) / Math.max(1, d.endAt - d.weakenAt);
  return ramp * (1 - 0.7 * f);
}

/** 영향 범위 가장자리 완화: 반경 85% 안은 1, 바깥 15% 동안 0으로 */
export function zoneFactor(cx: number, cy: number, r: number, x: number, y: number): number {
  const d = Math.hypot(x - cx, y - cy);
  if (d >= r) return 0;
  if (d <= r * 0.85) return 1;
  return (r - d) / (r * 0.15);
}

/** 구역 효과 (지역 재난의 zone 효과 합성 결과). 배율 항목은 1 = 변화 없음 */
export interface ZoneMods {
  speed: number; vis: number; temp: number; stamina: number; thirst: number; hunger: number; fatigue: number;
  vehicleGrip: number; vehicleSpeed: number; infectNoMask: number; hpDrainNoMask: number; snow: number; zombie: number;
}
export const NEUTRAL_MODS: Readonly<ZoneMods> = Object.freeze({
  speed: 1, vis: 1, temp: 0, stamina: 1, thirst: 1, hunger: 1, fatigue: 1, vehicleGrip: 1, vehicleSpeed: 1, infectNoMask: 0, hpDrainNoMask: 0, snow: 0, zombie: 1,
});
/** 더하는 항목 (나머지는 곱하는 배율) */
export const ADDITIVE_MODS = new Set(['temp', 'infectNoMask', 'hpDrainNoMask', 'snow']);

/** 재난 지도 칸: 16x16 타일 블록. 칸 번호 = cx + cy * MAP_CELLS_X, 전송값 = 칸 번호 * 4 + 종류 */
export const MAP_CELL = 16;
export const CELL_KIND = { flood: 0, fire: 1, block: 2, damage: 3 } as const;

/** 서버 → 클라이언트 재난 상태 (전국 요약 — 모든 플레이어에게 같은 내용) */
export interface DisasterView extends DisasterTimes {
  id: number; type: string; name: string; kind: 'natural' | 'catastrophe'; color: string;
  region: string | null; regionName: string; x: number; y: number; r: number; mag: number;
  phase: DisasterPhase; global: boolean; forced: boolean;
  /** 연쇄 재난: 원인 재난 id, 깊이(0 = 최초) */
  parent: number | null; depth: number;
  alert: { type: string; text: string; action: string };
  /** 클라이언트 날씨 표현용 구역 효과 요약 (시야·눈·비·재·더위 등) */
  vis: { fog: number; snow: number; rain: number; ash: number; heat: number; shake: number; dark: number };
  /** 실제 영향 (서버 집계): 침수 칸, 화재 칸, 차단 도로 칸, 붕괴 건물 */
  stats: { flood: number; fire: number; blocked: number; collapsed: number };
  /** 통행 제한 구역(가상 무장 세력) */
  restrict: boolean;
  /** 지도 칸 (cells 가 바뀐 경우에만 포함, 클라이언트는 마지막 값을 유지) */
  cells?: number[]; cver: number;
}

export interface NewsItem { id: number; at: number; text: string; kind: 'news' | 'radio'; ref: number | null }
