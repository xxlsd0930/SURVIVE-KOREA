// Phase 4 설정 (data/phase4.json) 과 기능 스위치.
// 기능 스위치: SK_PHASE4=0 이면 Phase 4 전체를 끈다(Phase 3.5 동작). 세부: SK_PVP, SK_JUSTICE(악명·현상금), SK_PARTY, SK_TRADE, SK_MAPRULES(지도 공개 규칙), SK_VISION(근거리 시야·벽).
// 각 값은 '0' 일 때만 끔. 테스트는 P4 객체를 직접 바꿔도 된다(같은 프로세스 단위 테스트).
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../data';

export interface Phase4Config {
  pvp: { selfDefenseSec: number; combatLockSec: number; partyLeaveGraceSec: number; pvpBleedChance: number; pvpBleedRate: number; bleedAttributionSec: number; npcPriority: boolean };
  wanted: { durationSec: number; zoneUpdateSec: number; zoneCell: number };
  bounty: { contractSec: number; reward: number; pairPayoutsPer24h: number };
  party: { max: number; inviteSec: number };
  trade: { range: number; breakRange: number; requestSec: number; sessionSec: number; maxOfferStacks: number };
  npcCollision: { contactGapSec: number };
}

export const P4CFG: Phase4Config = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'phase4.json'), 'utf8'));

const env = (k: string) => process.env[k] !== '0';
const ALL = process.env.SK_PHASE4 !== '0';

/** Phase 4 기능 스위치 (서버 시작 시 환경 변수로 결정) */
export const P4 = {
  pvp: ALL && env('SK_PVP'),
  justice: ALL && env('SK_PVP') && env('SK_JUSTICE'),
  party: ALL && env('SK_PARTY'),
  trade: ALL && env('SK_TRADE'),
  mapRules: ALL && env('SK_MAPRULES'),
  vision: ALL && env('SK_VISION'),
};
export const p4Summary = () => Object.entries(P4).map(([k, v]) => `${k}=${v ? 'on' : 'off'}`).join(' ');
