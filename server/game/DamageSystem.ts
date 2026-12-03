// DamageSystem — 모든 피해의 단일 경로. Phase 3 재난·NPC, Phase 4 PvP 도 이 함수를 쓴다.
import type { DamageCause } from '../../shared/protocol';
import { ITEMS } from '../data';
import { SimCore, Character } from './core';
import { die } from './RespawnSystem';

export interface DamageOpts {
  silent?: boolean; // 지속 피해(굶주림 등)는 피격 효과 생략
  armor?: boolean; // 방어구 적용 (npc/player 기본 true)
  attacker?: number; // Phase 4: 가해 플레이어 id (정당방위 판정 기록용)
}

/** 방어구에 의한 피해 감소율과 내구도 소모 */
function armorReduce(core: SimCore, c: Character, amount: number): number {
  let def = c.prof.stats.armor ?? 0;
  for (const part of ['body', 'head'] as const) {
    const s = c.equip[part];
    if (!s) continue;
    const a = ITEMS[s.id]?.armor;
    if (!a) continue;
    const dur = (s.d ?? 100) / 100;
    def += a.def * (0.4 + 0.6 * dur);
    s.d = Math.max(0, (s.d ?? 100) - amount * 0.4 * (c.prof.bonus.armorDurMul ?? 1));
    if (s.d <= 0) { c.equip[part] = null; core.toast(c.pid, `${ITEMS[s.id]?.name ?? '방어구'}가 망가졌습니다.`); }
    core.markDirty(c);
  }
  return amount * (1 - Math.min(0.75, def));
}

export function applyDamage(core: SimCore, c: Character, amount: number, cause: DamageCause, opts: DamageOpts = {}): number {
  if (!c.alive || amount <= 0) return 0;
  const useArmor = opts.armor ?? (cause === 'npc' || cause === 'player');
  const dmg = useArmor ? armorReduce(core, c, amount) : amount;
  c.hp -= dmg;
  if (!opts.silent) {
    c.lastHitAt = core.now();
    core.fx(c.x, c.y, 'hit', { id: c.pid, amount: Math.round(dmg) });
  }
  if (c.hp <= 0) { c.hp = 0; die(core, c, cause); }
  return dmg;
}
