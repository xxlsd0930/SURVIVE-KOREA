// RespawnSystem — 출생·사망(멱등)·재출생 대기. 악명(Phase 4)은 프로필에 붙이므로 캐릭터 초기화와 분리된다.
import type { DamageCause, ProfessionId, ItemStack, SkillId } from '../../shared/protocol';
import { REGIONS } from '../data';
import { BAL, PROFESSIONS, SKILLS } from './config';
import { SimCore, Character, CAUSE_TEXT } from './core';
import { createCharacter } from './ProfessionSystem';
import { createDrop } from './LootSystem';
import { leaveSeat } from './VehicleSystem';
import { equipFirstWeapon } from './EquipmentSystem';

export function canSpawn(core: SimCore, pid: number): { ok: boolean; waitSec?: number } {
  const c = core.chars.get(pid);
  if (!c) return { ok: true };
  if (c.alive) return { ok: false };
  const wait = (c.respawnAt ?? 0) - core.now();
  return wait > 0 ? { ok: false, waitSec: Math.ceil(wait) } : { ok: true };
}

export function spawn(core: SimCore, pid: number, name: string, region: string, profession: ProfessionId): { ok: boolean; msg?: string; x?: number; y?: number } {
  const prof = PROFESSIONS[profession];
  if (!prof) return { ok: false, msg: '직업을 선택하세요' };
  if (!REGIONS.find(r => r.id === region)) return { ok: false, msg: '알 수 없는 지역' };
  const cs = canSpawn(core, pid);
  if (!cs.ok) return { ok: false, msg: cs.waitSec ? `재출생 대기 중 (${cs.waitSec}초)` : '이미 출생했습니다' };
  const avoid = [...core.chars.values()].filter(o => o.alive && o.pid !== pid).map(o => ({ x: o.x, y: o.y }));
  const p = core.world.spawnPoint(region, avoid);
  if (!p) return { ok: false, msg: '출생 지점을 찾지 못했습니다' };
  const c = createCharacter(core, pid, name, prof, p.x, p.y, region);
  equipFirstWeapon(core, c);
  core.chars.set(pid, c);
  return { ok: true, x: p.x, y: p.y };
}

/** 사망 처리 — alive 플래그로 멱등. 소지품·장비는 전부 '유품' 드롭으로 옮긴다(복사하지 않음). */
export function die(core: SimCore, c: Character, cause: DamageCause) {
  if (!c.alive) return;
  c.alive = false;
  c.hp = 0;
  c.job = null;
  if (c.openBox) { c.openBox = null; c.boxClosedPending = true; }
  if (c.vehicle !== null) leaveSeat(core, c, true);
  const items: ItemStack[] = [];
  for (let i = 0; i < c.inv.length; i++) { const s = c.inv[i]; if (s) items.push(s); c.inv[i] = null; }
  for (const k of ['weapon', 'body', 'head', 'bag'] as const) { const s = c.equip[k]; if (s) items.push(s); c.equip[k] = null; }
  c.quick = [null, null, null, null, null, null];
  createDrop(core, c.x, c.y, `${c.name}의 유품`, items);
  const skills: Partial<Record<SkillId, number>> = {};
  for (const k of SKILLS) skills[k] = c.skills[k].lv;
  c.buffs = [];
  c.death = {
    cause, causeText: CAUSE_TEXT[cause], survivedSec: Math.round(core.now() - c.spawnedAt),
    region: core.world.placeName(c.x, c.y), skills,
  };
  c.respawnAt = core.now() + BAL.respawn.respawnSec;
  c.running = false; c.moving = false; c.m = 0;
  core.markDirty(c);
  core.fx(c.x, c.y, 'death', { id: c.pid });
  core.emit(c.pid, { t: "death", info: c.death, respawnAt: c.respawnAt! });
}
