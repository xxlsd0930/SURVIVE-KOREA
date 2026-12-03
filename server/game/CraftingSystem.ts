// CraftingSystem — 제작·장비 수리. 시작 시 재료를 확인하고, 완료 순간에 다시 확인한 뒤
// "재료 차감 + 결과 지급"을 한 번에 처리한다. 도중에 사망·끊김·이동하면 취소되며 재료는 차감되지 않는다.
import { RECIPES, ITEMS } from '../data';
import { BAL } from './config';
import { SimCore, Character } from './core';
import { countItem, consumeItem, giveItem } from './InventorySystem';
import { addXp, lvBonus } from './ProgressionSystem';
import { createDrop } from './LootSystem';

const CR = BAL.crafting;
const E = BAL.progression.effects;

export function recipeStatus(c: Character, id: string): { ok: boolean; msg?: string } {
  const r = RECIPES.find(x => x.id === id);
  if (!r) return { ok: false, msg: '알 수 없는 제작법' };
  if (CR.disabled[id] || (r as any).enabled === false) return { ok: false, msg: CR.disabled[id] ?? '비활성화된 제작법' };
  for (const i of r.in) if (countItem(c, i.id) < i.q) return { ok: false, msg: `재료 부족: ${ITEMS[i.id]?.name ?? i.id} ${i.q}개 필요` };
  if (r.kind === 'repairWeapon') { const w = c.equip.weapon; if (!w || w.d === undefined) return { ok: false, msg: '수리할 무기를 들고 있어야 합니다' }; if (w.d >= 100) return { ok: false, msg: '이미 멀쩡합니다' }; }
  if (r.kind === 'repairArmor') { const a = c.equip.body; if (!a || a.d === undefined) return { ok: false, msg: '수리할 몸 방어구를 입고 있어야 합니다' }; if (a.d >= 100) return { ok: false, msg: '이미 멀쩡합니다' }; }
  return { ok: true };
}

export function craftTime(c: Character, id: string): number {
  const r = RECIPES.find(x => x.id === id) as any;
  const base = r?.time ?? CR.times[id] ?? CR.baseTime;
  return base * (c.prof.bonus.craftTimeMul ?? 1) * Math.max(0.4, 1 - lvBonus(c, 'crafting') * E.craftingTimePerLv);
}

export function startCraft(core: SimCore, c: Character, id: string): { ok: boolean; msg?: string } {
  if (!c.alive) return { ok: false, msg: '사망 상태' };
  if (c.job) return { ok: false, msg: '다른 작업 중입니다' };
  if (c.vehicle !== null) return { ok: false, msg: '차량에서 내려서 제작하세요' };
  const st = recipeStatus(c, id);
  if (!st.ok) return st;
  const r = RECIPES.find(x => x.id === id)!;
  const t = craftTime(c, id);
  c.job = {
    kind: 'craft', label: r.name, left: t, total: t, sx: c.x, sy: c.y,
    done: () => finishCraft(core, c, id),
  };
  core.markDirty(c);
  return { ok: true };
}

function finishCraft(core: SimCore, c: Character, id: string) {
  const st = recipeStatus(c, id);
  if (!st.ok) { core.toast(c.pid, `제작 실패: ${st.msg}`); return; }
  const r = RECIPES.find(x => x.id === id)!;
  for (const i of r.in) consumeItem(core, c, i.id, i.q);
  const amount = CR.repairAmount * (c.prof.bonus.itemRepairMul ?? 1) * (1 + lvBonus(c, 'crafting') * 0.08);
  if (r.kind === 'repairWeapon' && c.equip.weapon) c.equip.weapon.d = Math.min(100, Math.round((c.equip.weapon.d ?? 0) + amount));
  else if (r.kind === 'repairArmor' && c.equip.body) c.equip.body.d = Math.min(100, Math.round((c.equip.body.d ?? 0) + amount));
  else if (r.out) {
    const left = giveItem(core, c, r.out.id, r.out.q);
    if (left > 0) { // 가방이 가득 차면 발밑에 놓는다 (아이템 소실 없음)
      createDrop(core, c.x, c.y, '떨어진 물건', [{ uid: core.uid(), id: r.out.id, q: left }]);
      core.toast(c.pid, '가방이 가득 차 제작품을 바닥에 놓았습니다.');
    }
  }
  addXp(core, c, 'crafting', BAL.progression.xp.craft, `craft:${id}`);
  core.fx(c.x, c.y, r.kind ? 'repair' : 'craft', { id: c.pid, item: r.out?.id, text: r.name });
  core.markDirty(c);
}
