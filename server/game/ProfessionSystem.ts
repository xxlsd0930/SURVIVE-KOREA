// ProfessionSystem — 직업 10종의 능력 보정과 시작 아이템(출생 시 1회만 지급)
import type { ProfessionId } from '../../shared/protocol';
import { BAL, PROFESSIONS, ProfessionDef } from './config';
import { SimCore, Character } from './core';
import { freshSkills } from './ProgressionSystem';
import { giveItem, fitSlots } from './InventorySystem';
import { maxHp, maxStamina, updateDerived } from './SurvivalSystem';

export const isProfession = (id: unknown): id is ProfessionId => typeof id === 'string' && !!PROFESSIONS[id];
export const professionDef = (id: ProfessionId): ProfessionDef => PROFESSIONS[id];

export function createCharacter(core: SimCore, pid: number, name: string, prof: ProfessionDef, x: number, y: number, region: string | null): Character {
  const now = core.now();
  const c: Character = {
    pid, name, prof, alive: true, connected: true,
    x, y, a: Math.PI / 4, m: 0,
    hp: 0, food: 100, water: 100, stamina: 0, temp: BAL.survival.bodyTemp, fatigue: 0, bleed: 0, infection: 0,
    runLock: false, canRun: true, sm: 1, running: false, moving: false, indoor: false, gotInput: false,
    inv: [], equip: { weapon: null, body: null, head: null, bag: null }, quick: [null, null, null, null, null, null], sel: 0,
    skills: freshSkills({ prof }), buffs: [], recent: new Map(),
    vehicle: null, seat: -1, ctl: { thr: 0, steer: 0, brake: true },
    openBox: null, boxVer: -1, boxClosedPending: false, job: null,
    lastHitAt: -999, spawnedAt: now, protectUntil: now + BAL.respawn.protectSec, region,
    respawnAt: null, death: null, status: [], dirty: true, lastSelfAt: -999, lastVehSelfAt: -999,
    acc: { run: 0, walk: 0, drive: 0 }, attackReadyAt: 0,
    life: 0, bleedBy: null, pvpAt: -999,
  };
  c.life = (core.lifeSeq.get(pid) ?? 0) + 1; core.lifeSeq.set(pid, c.life);
  c.hp = maxHp(c);
  c.stamina = maxStamina(c);
  fitSlots(c);
  // 시작 아이템: 출생 시 1회. 재접속은 캐릭터를 다시 만들지 않으므로 중복 지급되지 않는다.
  let q = 0;
  for (const [id, n, d] of prof.start) {
    giveItem(core, c, id, n, d);
  }
  // 퀵슬롯 자동 배치: 무기 → 1번, 이후 음식/물/의약품
  const weapon = c.inv.find(s => s && isWeapon(s.id));
  if (weapon) c.quick[q++] = weapon.uid;
  for (const s of c.inv) if (s && s !== weapon && q < 6) c.quick[q++] = s.uid;
  updateDerived(core, c);
  return c;
}

import { ITEMS } from '../data';
const isWeapon = (id: string) => !!ITEMS[id]?.weapon;
