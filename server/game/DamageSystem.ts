// DamageSystem — 모든 피해의 단일 경로. Phase 3 재난·NPC, Phase 4 PvP 도 이 함수를 쓴다.
import type { DamageCause } from '../../shared/protocol';
import { ITEMS } from '../data';
import { SimCore, Character, HitRef, KillRef } from './core';
import { P4CFG } from '../social/config';
import { die } from './RespawnSystem';

export interface DamageOpts {
  silent?: boolean; // 지속 피해(굶주림 등)는 피격 효과 생략
  armor?: boolean; // 방어구 적용 (npc/player 기본 true)
  attacker?: number; // Phase 4: 가해 플레이어 id (정당방위 판정 기록용)
  /** Phase 4: 서버가 판정한 PvP 피격 기록 (cause 'player' 일 때만 처치 귀속에 쓰임) */
  hit?: HitRef;
  pvpKind?: 'melee' | 'gun';
}

/**
 * Phase 4 처치 귀속. 직접 피해(cause 'player' + hit 기록)와 서버가 귀속을 확인한 지연 출혈(bleedBy, 유효 시간 안)만 인정한다.
 * 재난·NPC·환경·자해·생존 상태 악화는 null. 가해자가 그 뒤 재출생했다면(life 불일치) 이전 생명의 기록이므로 null.
 */
function killerOf(core: SimCore, c: Character, cause: DamageCause, hit?: HitRef): KillRef | null {
  let ref: HitRef | null = null, kind: KillRef['kind'] = 'direct';
  if (cause === 'player' && hit) ref = hit;
  else if (cause === 'bleeding' && c.bleedBy && core.now() - c.bleedBy.at <= P4CFG.pvp.bleedAttributionSec) { ref = c.bleedBy; kind = 'bleed'; }
  if (!ref || ref.pid === c.pid) return null;
  const k = core.chars.get(ref.pid);
  if (!k || k.life !== ref.life) return null;
  return { ...ref, kind };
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
  // Phase 4: 유효 PvP 피해 기록은 사망 처리보다 먼저 (불법 유효타 → 불법 살해 순서)
  if (cause === 'player' && opts.hit && dmg > 0 && core.pvp) {
    const att = core.chars.get(opts.hit.pid);
    if (att) { core.pvp.onHit(att, c, dmg, opts.hit.legal, opts.hit.basis, opts.pvpKind ?? 'melee'); core.p5?.onPvpHit(att, c, dmg); }
  }
  if (!opts.silent) {
    c.lastHitAt = core.now();
    core.fx(c.x, c.y, 'hit', { id: c.pid, amount: Math.round(dmg) });
  }
  if (c.hp <= 0) { c.hp = 0; die(core, c, cause, core.pvp ? killerOf(core, c, cause, opts.hit) : null); }
  return dmg;
}
