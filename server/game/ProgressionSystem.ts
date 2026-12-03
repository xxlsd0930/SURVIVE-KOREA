// ProgressionSystem — 숙련도 7종 Lv1~5. 경험치는 서버에서 "실제로 성공한 행동"에만 지급한다.
import type { SkillId, SkillView } from '../../shared/protocol';
import { BAL, SKILLS, SKILL_NAMES } from './config';
import { SimCore, Character } from './core';

const P = BAL.progression;
const LV: number[] = P.levels; // 누적 xp 임계값 (Lv1=0)

export function freshSkills(c: Pick<Character, 'prof'>): Character['skills'] {
  const s = {} as Character['skills'];
  for (const k of SKILLS) {
    const lv = Math.min(P.maxLevel, c.prof.skills[k] ?? 1);
    s[k] = { lv, xp: LV[lv - 1] };
  }
  return s;
}

/** 같은 키의 행동을 짧은 시간에 반복하면 감쇠 (빈 행동 반복 파밍 방지) */
export function repeatFactor(core: SimCore, c: Character, key: string): number {
  const now = core.now();
  const r = c.recent.get(key);
  let n = 0;
  if (r && now - r.t < P.repeatWindowSec) n = r.n + 1;
  c.recent.set(key, { n, t: now });
  if (c.recent.size > 200) { // 오래된 기록 정리
    for (const [k, v] of c.recent) if (now - v.t > P.repeatWindowSec) c.recent.delete(k);
  }
  return Math.max(P.repeatFloor, Math.pow(P.repeatDecay, n));
}

/** 경험치 지급. 반환: 실제 지급량 */
export function addXp(core: SimCore, c: Character, skill: SkillId, base: number, repeatKey?: string): number {
  if (!c.alive || base <= 0) return 0;
  const mul = (c.prof.xpMul[skill] ?? 1) * (c.prof.xpMul.all ?? 1);
  const f = repeatKey ? repeatFactor(core, c, repeatKey) : 1;
  const xp = base * mul * f;
  const sk = c.skills[skill];
  if (sk.lv >= P.maxLevel) return 0;
  sk.xp += xp;
  let leveled = false;
  while (sk.lv < P.maxLevel && sk.xp >= LV[sk.lv]) { sk.lv++; leveled = true; }
  if (leveled) {
    core.fx(c.x, c.y, 'levelup', { id: c.pid, text: `${SKILL_NAMES[skill]} Lv${sk.lv}` });
    core.toast(c.pid, `${SKILL_NAMES[skill]} 숙련도가 Lv${sk.lv}로 올랐습니다.`);
    core.markDirty(c);
  }
  return xp;
}

export function skillView(c: Character): Record<SkillId, SkillView> {
  const out = {} as Record<SkillId, SkillView>;
  for (const k of SKILLS) {
    const s = c.skills[k];
    out[k] = { lv: s.lv, xp: Math.floor(s.xp), next: s.lv >= P.maxLevel ? 0 : LV[s.lv] };
  }
  return out;
}

/** 직업 종합 레벨 (UI 표시용): 1 + 오른 레벨 합 */
export function profLevel(c: Character): number {
  let n = 1;
  for (const k of SKILLS) n += c.skills[k].lv - 1;
  return n;
}

export const lvBonus = (c: Character, skill: SkillId) => c.skills[skill].lv - 1;

/** 이동 거리 누적 → 지구력 xp (벽에 막혀 실제로 움직이지 않으면 0) */
export function moveXp(core: SimCore, c: Character, dist: number, running: boolean) {
  if (dist <= 0) return;
  if (running) {
    c.acc.run += dist;
    const n = Math.floor(c.acc.run / P.xp.runTilesPerXp);
    if (n > 0) { c.acc.run -= n * P.xp.runTilesPerXp; addXp(core, c, 'endurance', n); }
  } else {
    c.acc.walk += dist;
    const n = Math.floor(c.acc.walk / P.xp.walkTilesPerXp);
    if (n > 0) { c.acc.walk -= n * P.xp.walkTilesPerXp; addXp(core, c, 'endurance', n); }
  }
}

export function driveXp(core: SimCore, c: Character, dist: number) {
  if (dist <= 0) return;
  c.acc.drive += dist;
  const n = Math.floor(c.acc.drive / P.xp.driveTilesPerXp);
  if (n > 0) { c.acc.drive -= n * P.xp.driveTilesPerXp; addXp(core, c, 'driving', n); }
}
