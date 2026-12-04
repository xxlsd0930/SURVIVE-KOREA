// Phase 5 설정 로더 — data/phase5.json(밸런스, 서버 비공개) · data/story.json(서사 문구, 클라이언트 공개)
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../data';
import { MAP_SCALE } from '../../shared/constants';

export type FinalMode = 'normal' | 'small' | 'practice';
export interface ModeCfg { hp: number; hpPerExtra: number; hpMulMax: number; baseParticipants: number; holdSec: number; syncWindow: number; weakenSec: number; deviceCd: number; suppressSec: number; summonMax: number; dmgMul: number; cdMul: number }
export interface AttackCfg { name: string; phases?: number[]; warn: number; cd: number; weight: number; r?: number; dmg?: number; dps?: number; dur?: number; len?: number; w?: number; speed?: number; count?: [number, number]; ids?: [string, number][]; infectPerSec?: number }

const raw = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'phase5.json'), 'utf8'));
export const STORY = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'story.json'), 'utf8'));

const envNum = (k: string): number | null => { const v = Number(process.env[k]); return process.env[k] !== undefined && Number.isFinite(v) && v > 0 ? v : null; };

/**
 * 서버 설정 override (개발·QA 서버 전용 환경 변수). 기본 실행에서는 쓰지 않는다.
 *  SK_BOSS_AT=초 — 보스 등장 시각 (기본 1020 = 17분). 바꾸면 이 서버의 결과는 "개발 테스트"로 저장된다(일반 전적·업적 아님)
 *  SK_BOSS_MODE=small — 소규모(2인) 테스트 서버 난이도
 *  SK_PHASE5=0 — Phase 5 끔 (기존 Phase 4 회귀 실행용: 30분 종료만, 보스·휴전 없음)
 */
export const P5_ON = process.env.SK_PHASE5 !== '0';
const bossAtEnv = envNum('SK_BOSS_AT');
export const P5 = {
  timeline: { ...raw.timeline, bossAt: bossAtEnv ?? raw.timeline.bossAt } as { bossAt: number; endingSec: number; reconnectGraceSec: number; noRespawnAfterBoss: boolean },
  /** 기본값과 다른 시간 설정(개발 테스트 서버)인가 */
  timelineOverridden: bossAtEnv !== null && bossAtEnv !== raw.timeline.bossAt,
  arena: raw.arena as { zoneHalf: [number, number]; spawnBlockMargin: number; deviceOffsetX: number; bossSpawnOffsetY: number; deviceClear: number; buttonClear: number },
  modes: raw.modes as Record<FinalMode, ModeCfg>,
  boss: raw.boss as { radius: number; speed: number; rageSpeed: number; sight: number; phase2At: number; phase3At: number; armor: number; stuckSec: number; phaseInvulnSec: number; minAttackGap: number; maxGroundZones: number; zoneSpacing: number },
  attacks: raw.attacks as Record<'quake' | 'charge' | 'summon' | 'infect' | 'fire', AttackCfg> & { rage: { comboGap: number; gapMul: number } },
  devices: raw.devices as { reach: number },
  button: raw.button as { reach: number; holdSec: number },
  truce: raw.truce as { enabled: boolean },
  contribution: raw.contribution as { w: Record<string, number>; healCapPerTargetPerMin: number; harmWindowSec: number; bossParticipateDmgPct: number },
  achievements: raw.achievements as Record<string, { name: string; desc: string; heal?: number; dmgPct?: number }>,
};
export const BOSS_MODE_ENV: FinalMode | null = process.env.SK_BOSS_MODE === 'small' ? 'small' : null;
/** 보스 소환 NPC 출처 표시 (재난 id 와 겹치지 않는 음수) */
export const BOSS_SRC = -505;
/** 거리 값은 phase5.json 에 실제 타일로 적혀 있다 (zoneHalf 만 기준 해상도 → MAP_SCALE 배) */
export const ZONE_HALF: [number, number] = [P5.arena.zoneHalf[0], P5.arena.zoneHalf[1]];
export const SCALE = MAP_SCALE;
