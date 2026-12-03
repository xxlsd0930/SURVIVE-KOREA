// Phase 3 재난 설정 로더 (data/director.json) — 모든 밸런스 값은 데이터 파일에서 바꿀 수 있다.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../data';

export interface CurveStep { until: number; target: number; gap: number; maxSeverity: number; chains: boolean; lateMag: number; seoulBias?: number }
export interface DirectorConfig {
  limits: {
    maxConcurrent: number; maxPerRegion: number; chainMaxDepth: number; regionCooldown: number; typeRegionCooldown: number;
    warnMin: number; warnMax: number; warnMul: number; repairSec: [number, number];
    roadObstacleCap: number; regionObstacleCap: number; collapseCap: number; floodTilesCap: number; fireBurningCap: number; fireTotalCap: number;
    spreadEvery: number; tsunamiSpreadEvery: number; exposureWindow: number; endedKeepSec: number;
  };
  damage: {
    floodDrown: number; fireHp: number; fireVehicle: number; floodVehicle: number; shallowVehicle: number; waveVehicleMul: number; waveOccupantMul: number;
    lightningDmg: number; collapseOutsideMul: number; collapseVehicle: number; quakeVehicle: number; landslideDmg: number; landslideVehicle: number;
    noMaskInfect: number; noMaskHp: number;
  };
  shelter: { indoorTemp: number; vehicleTemp: number; indoorThirst: number };
  director: {
    thinkEvery: number; firstAt: number; curve: CurveStep[]; playerRegionBonus: number; playerRegionBonusMax: number; emptyRegionMul: number;
    exposurePenalty: number; maxTickMsForNew: number;
  };
  severity: Record<string, number>;
  actions: Record<string, string>;
}

export const DCFG: DirectorConfig = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'director.json'), 'utf8'));
