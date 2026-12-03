// Phase 2 게임 설정 로더 (balance.json, professions.json) — server/data.ts 와 같은 ROOT_DIR 사용
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ITEMS, RECIPES, VEHICLES } from '../data';
import type { ProfessionId, SkillId } from '../../shared/protocol';

const load = (f: string) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));

export const BAL = load('balance.json');

export interface ProfessionDef {
  id: ProfessionId; name: string; desc: string;
  stats: { maxHp?: number; maxStamina?: number; speedMul?: number; staminaRegenMul?: number; armor?: number };
  skills: Partial<Record<SkillId, number>>;
  xpMul: Partial<Record<SkillId | 'all', number>>;
  bonus: {
    weaponDmgMul?: number; weaponWearMul?: number; armorDurMul?: number; healMul?: number; infectionCureMul?: number;
    repairMul?: number; fuelMul?: number; repairTimeMul?: number; fireResist?: number; foodMul?: number; foodLootBonus?: number;
    vehicleSpeedMul?: number; craftTimeMul?: number; itemRepairMul?: number;
  };
  start: [string, number, number?][];
  outfit: { top: string; bottom: string; hat: string | null };
}

export const PROFESSIONS: Record<string, ProfessionDef> = Object.fromEntries(load('professions.json').professions.map((p: ProfessionDef) => [p.id, p]));
export const SKILLS: SkillId[] = ['endurance', 'survival', 'crafting', 'driving', 'mechanics', 'medicine', 'combat'];
export const SKILL_NAMES: Record<SkillId, string> = {
  endurance: '지구력', survival: '생존', crafting: '제작', driving: '운전', mechanics: '정비', medicine: '의학', combat: '전투',
};

/** 설정 무결성 검사 */
export function validateGameConfig(): string[] {
  const errs: string[] = [];
  for (const p of Object.values(PROFESSIONS)) {
    for (const [id] of p.start) if (!ITEMS[id]) errs.push(`profession ${p.id}: unknown item ${id}`);
    for (const k of Object.keys(p.skills)) if (!SKILLS.includes(k as SkillId)) errs.push(`profession ${p.id}: unknown skill ${k}`);
  }
  if (Object.keys(PROFESSIONS).length !== 10) errs.push(`professions count ${Object.keys(PROFESSIONS).length} != 10`);
  for (const r of RECIPES) if (!(r as any).time) errs.push(`recipe ${r.id}: no time`);
  for (const v of Object.values(VEHICLES)) if (!(v.speed > 0)) errs.push(`vehicle ${v.id}: speed`);
  return errs;
}
