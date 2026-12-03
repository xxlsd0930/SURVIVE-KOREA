// 도보 이동 속도 — 서버(권한)와 클라이언트(예측)가 반드시 같은 함수를 쓴다.
// 서버는 스냅샷 me.sm(속도 배율)·me.cr(달리기 가능)을 보내고, 지형 배율은 양쪽이 같은 타일 표로 계산한다.
import { TILES } from './tiles';
import { WALK_SPEED, RUN_SPEED } from './constants';

/**
 * @param run   달리기 입력
 * @param canRun 서버가 허용한 달리기 가능 여부(스태미나 등)
 * @param sm    서버가 계산한 속도 배율(직업·무게·배고픔·부상 등, 지형 제외)
 * @param tile  현재 발밑 타일 ID
 */
export function footSpeed(run: boolean, canRun: boolean, sm: number, tile: number): number {
  const base = run && canRun ? RUN_SPEED : WALK_SPEED;
  const terrain = TILES[tile]?.walkMul ?? 1;
  return base * sm * terrain;
}
