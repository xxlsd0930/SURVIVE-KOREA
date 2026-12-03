// Game Agent 단위 테스트 — 서버 없이 GameSim 을 작은 가짜 월드로 돌린다.
// 실행: node build.mjs && node dist/tests/game.test.js        (실제 지도 이동시간 측정: GAME_TEST_REAL=1)
// 또한 실제 지도 경로 주행 시뮬레이션 함수(findDrivePath, simulateDrive)를 export 한다 (World/QA 측정용).
import { T, TILES } from '../shared/tiles';
import { blockedAt } from '../shared/physics';
import { stepVehicle, terrainSpeedMul, VehiclePhysDef, VehicleState } from '../shared/vehicle';
import { GameSim } from '../server/game/GameSim';
import { validateGameConfig, PROFESSIONS, BAL } from '../server/game/config';
import { TUNING } from '../server/game/VehicleSystem';
import { ID_CONTAINER, ID_VEHICLE, SimWorld } from '../server/game/core';
import { rollLoot } from '../server/game/LootSystem';
import { REGIONS, VEHICLES, ITEMS } from '../server/data';
import type { ProfessionId } from '../shared/protocol';

type R = { name: string; ok: boolean; detail?: string };

// ------------------------------------------------------------------ 가짜 월드
// 200x200: 풀밭. (20..40,20..30) 건물(벽, 문 (30,30)), 내부 컨테이너 2개, 벽 너머 컨테이너 1개.
// y=60..63 고속도로 (x 10..190), x=150 벽 기둥(충돌 테스트), (100..199, 100..199) 바다 + 부두.
export function makeFakeWorld(): SimWorld {
  const W = 200, H = 200;
  const t = new Uint8Array(W * H).fill(T.GRASS);
  const set = (x: number, y: number, v: number) => { t[y * W + x] = v; };
  for (let y = 20; y <= 30; y++) for (let x = 20; x <= 40; x++) set(x, y, x === 20 || x === 40 || y === 20 || y === 30 ? T.WALL : T.FLOOR);
  set(30, 30, T.DOOR);
  set(25, 25, T.F_FRIDGE); set(35, 25, T.F_SHELF);
  for (let y = 60; y <= 63; y++) for (let x = 10; x <= 190; x++) set(x, y, T.HIGHWAY);
  for (let y = 58; y <= 66; y++) set(150, y, T.WALL);
  for (let y = 100; y < 200; y++) for (let x = 100; x < 200; x++) set(x, y, T.DEEP);
  for (let x = 100; x < 104; x++) for (let y = 120; y < 124; y++) set(x, y, T.PIER);
  set(60, 40, T.F_PUMP);
  const busan = REGIONS.find(r => r.id === 'busan')!;
  const gen: any = {
    seed: 777, tiles: t,
    containers: [
      { x: 25.5, y: 25.5, btype: 'convenience', region: 'busan', building: 0, furn: T.F_FRIDGE },
      { x: 35.5, y: 25.5, btype: 'hospital', region: 'busan', building: 0, furn: T.F_SHELF },
      { x: 30.5, y: 19.4, btype: 'police', region: 'busan', building: 0 }, // 벽(y=20) 너머 바깥 — 안쪽에서 조사하면 차단돼야 함
    ],
    vehicles: [
      { x: 40.5, y: 61.5, type: 'sedan', angle: 0 },
      { x: 30.5, y: 61.5, type: 'suv', angle: 0 },
      { x: 110.5, y: 130.5, type: 'boat', angle: 0 },
    ],
    regions: [{ def: busan, cx: 50, cy: 50, r: 40, spawnPts: [[50.5, 50.5], [52.5, 50.5], [54.5, 50.5]] }],
    buildings: [{ id: 0, type: 'convenience', x: 20, y: 20, w: 21, h: 11, region: 'busan', door: [30, 30] }],
    towns: [], npcs: [], ports: [], control: { x: 0, y: 0 }, source: 'procedural',
  };
  const get = (x: number, y: number) => { x = Math.floor(x); y = Math.floor(y); return x < 0 || y < 0 || x >= W || y >= H ? T.DEEP : t[y * W + x]; };
  return {
    gen, get,
    regionIdAt: () => 'busan',
    placeName: () => '부산',
    spawnPoint: (_r: string, _a: any) => ({ x: 50.5, y: 50.5 }),
  } as unknown as SimWorld;
}

function makeSim() {
  let now = 0;
  const world = makeFakeWorld();
  const sim = new GameSim(world, { seed: 777, practice: false, now: () => now });
  const adv = (sec: number, perTick?: (dt: number) => void) => {
    const dt = 0.05;
    for (let i = 0; i < Math.round(sec / dt); i++) { perTick?.(dt); now += dt; sim.tick(dt); }
  };
  return { sim, world, adv, setNow: (v: number) => { now = v; }, getNow: () => now };
}

const ch = (sim: GameSim, pid: number) => sim.core.chars.get(pid)!;
const place = (sim: GameSim, pid: number, x: number, y: number) => { const c = ch(sim, pid); c.x = x; c.y = y; };
const invCount = (sim: GameSim, pid: number, id: string) => ch(sim, pid).inv.reduce((a, s) => a + (s && s.id === id ? s.q : 0), 0);
const give = (sim: GameSim, pid: number, id: string, q: number) => { const { giveItem } = require('../server/game/InventorySystem'); return giveItem(sim.core, ch(sim, pid), id, q); };

export async function runGameTests(): Promise<R[]> {
  const out: R[] = [];
  const test = (name: string, fn: () => string | boolean | void) => {
    try {
      const r = fn();
      if (r === false) out.push({ name, ok: false });
      else out.push({ name, ok: true, detail: typeof r === 'string' ? r : undefined });
    } catch (e: any) { out.push({ name, ok: false, detail: e?.message ?? String(e) }); }
  };
  const assert = (cond: any, msg: string) => { if (!cond) throw new Error(msg); };

  test('설정 데이터 검증 (직업 10종·제작 시간·차량)', () => { const e = validateGameConfig(); assert(!e.length, e.join('; ')); return `직업 ${Object.keys(PROFESSIONS).length}종`; });

  test('직업별 시작 아이템 지급 (식량·물 보장, 강력 장비 금지)', () => {
    const banned = ['rifle', 'shotgun', 'pistol', 'bulletproof', 'helmet'];
    const rows: string[] = [];
    let pid = 1;
    for (const p of Object.keys(PROFESSIONS) as ProfessionId[]) {
      const { sim } = makeSim();
      const r = sim.spawn(pid, 't', 'busan', p);
      assert(r.ok, `${p} spawn: ${r.msg}`);
      const c = ch(sim, pid);
      const all = [...c.inv, ...Object.values(c.equip)].filter(Boolean) as any[];
      const food = all.some(s => ['food', 'special'].includes(ITEMS[s.id].cat) && ITEMS[s.id].use?.hunger);
      const water = all.some(s => ITEMS[s.id].use?.thirst && ITEMS[s.id].use!.thirst! > 0);
      assert(food && water, `${p}: 식량/물 없음`);
      assert(!all.some(s => banned.includes(s.id)), `${p}: 금지 장비`);
      rows.push(`${p}:${all.map(s => s.id).join('+')}`);
    }
    return rows.slice(0, 3).join(' / ') + ' …';
  });

  test('직업 능력 보정 반영 (소방관 체력, 운동선수 스태미나, 시작 숙련도)', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'firefighter'); sim.spawn(2, 'b', 'busan', 'athlete'); sim.spawn(3, 'c', 'busan', 'mechanic');
    const s1 = sim.me(1)!.st!, s2 = sim.me(2)!.st!;
    assert(s1.maxHp === 115, `소방관 maxHp ${s1.maxHp}`);
    assert(s2.maxStamina >= 125, `운동선수 stamina ${s2.maxStamina}`);
    assert(ch(sim, 3).skills.mechanics.lv === 2, '정비사 정비 Lv2');
    return `소방관 hp${s1.maxHp}, 운동선수 sta${s2.maxStamina}`;
  });

  test('생존 중 재출생 거부 + 재접속 시 시작 장비 중복 지급 없음', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'doctor');
    const n0 = invCount(sim, 1, 'bandage');
    assert(!sim.spawn(1, 'a', 'busan', 'doctor').ok, '생존 중 spawn 허용됨');
    sim.setConnected(1, false); sim.setConnected(1, true);
    assert(invCount(sim, 1, 'bandage') === n0, '중복 지급');
    return `붕대 ${n0}개 유지`;
  });

  test('포만감·수분 감소 속도 (무섭취 시 5~8분 후 관리 필요)', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    let tw = -1, tf = -1, t = 0;
    while (t < 900 && (tw < 0 || tf < 0)) { adv(1); t++; const st = sim.me(1)!.st!; if (tw < 0 && st.water < BAL.survival.lowThreshold) tw = t; if (tf < 0 && st.food < BAL.survival.lowThreshold) tf = t; }
    assert(tw >= 300 && tw <= 480, `수분 부족 진입 ${tw}s`);
    assert(tf >= 300 && tf <= 480, `포만감 부족 진입 ${tf}s`);
    return `수분 ${(tw / 60).toFixed(1)}분, 포만감 ${(tf / 60).toFixed(1)}분`;
  });

  test('스태미나: 달리면 감소, 0이면 달리기 불가, 정지하면 회복', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    place(sim, 1, 15, 75);
    const s0 = sim.me(1)!.st!.stamina;
    let seq = 0;
    adv(5, dt => sim.applyInput(1, { seq: seq++, mx: 1, my: 0, run: true, aim: 0 }, dt));
    const s1 = sim.me(1)!.st!.stamina;
    assert(s1 < s0 - 30, `감소 부족 ${s0}→${s1}`);
    let locked = false;
    adv(10, dt => { sim.applyInput(1, { seq: seq++, mx: 0, my: 1, run: true, aim: 0 }, dt); if (!sim.me(1)!.cr) locked = true; });
    assert(locked, '스태미나 0인데 달리기 가능');
    adv(6);
    const s2 = sim.me(1)!.st!.stamina;
    assert(s2 > 40 && sim.me(1)!.cr, `회복 부족 ${s2}`);
    return `${s0}→${s1}(5초 달리기)→고갈→6초 휴식 ${s2}`;
  });

  test('음식·물·의료품 사용 + 의학 경험치', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'doctor');
    const c = ch(sim, 1);
    adv(200);
    const f0 = c.food, w0 = c.water;
    give(sim, 1, 'dosirak', 1); give(sim, 1, 'water', 1);
    sim.handleAction(1, { k: 'use', uid: c.inv.find(s => s?.id === 'dosirak')!.uid });
    sim.handleAction(1, { k: 'use', uid: c.inv.find(s => s?.id === 'water')!.uid });
    assert(c.food > f0 + 30 && c.water > w0 + 30, `회복 안 됨 ${f0}->${c.food}, ${w0}->${c.water}`);
    c.hp = 50; c.bleed = 0.5;
    const xp0 = c.skills.medicine.xp;
    sim.handleAction(1, { k: 'use', uid: c.inv.find(s => s?.id === 'bandage')!.uid });
    assert(c.bleed === 0 && c.hp > 50 && c.skills.medicine.xp > xp0, '붕대 효과/경험치');
    return `포만감 ${Math.round(f0)}→${Math.round(c.food)}, 체력 50→${Math.round(c.hp)}, 의학xp +${(c.skills.medicine.xp - xp0).toFixed(1)}`;
  });

  test('지역 특산품 효과·버프·중첩 제한·문구', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const c = ch(sim, 1);
    give(sim, 1, 'jeju_gyul', 3);
    sim.drainEvents();
    const uid = c.inv.find(s => s?.id === 'jeju_gyul')!.uid;
    sim.handleAction(1, { k: 'use', uid }); sim.handleAction(1, { k: 'use', uid }); sim.handleAction(1, { k: 'use', uid });
    const b = c.buffs.find(x => x.type === 'stamina')!;
    assert(b && b.left <= 90 * BAL.buffs.maxDurationMul + 0.01, `버프 상한 ${b?.left}`);
    const ev = sim.drainEvents().find(e => (e.msg as any).kind === 'special');
    assert(ev && (ev.msg as any).text, '특산품 문구 fx 없음');
    give(sim, 1, 'gangneung_coffee', 1); c.fatigue = 60;
    sim.handleAction(1, { k: 'use', uid: c.inv.find(s => s?.id === 'gangneung_coffee')!.uid });
    assert(c.fatigue < 20, '강릉 커피 피로 감소');
    return `감귤 3개 → 스태미나 버프 ${Math.round(b.left)}초(상한 ${90 * BAL.buffs.maxDurationMul}), "${(ev!.msg as any).text}"`;
  });

  test('파밍: 조사(진행시간) → 시드 기반 내용물 → 생존 경험치', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    place(sim, 1, 25.5, 26.8);
    const ref = { t: 'c' as const, id: ID_CONTAINER + 0 };
    const r = sim.handleAction(1, { k: 'search', box: ref });
    assert(r.ok, r.msg ?? '');
    adv(2);
    const box = sim.takeBox(1);
    assert(box && box !== 'closed', '상자 열림 안 됨');
    const { sim: sim2, adv: adv2 } = makeSim();
    sim2.spawn(1, 'a', 'busan', 'unemployed'); place(sim2, 1, 25.5, 26.8);
    sim2.handleAction(1, { k: 'search', box: ref }); adv2(2);
    const b2 = sim2.takeBox(1) as any;
    assert(JSON.stringify((box as any).items.map((s: any) => s.id + s.q)) === JSON.stringify(b2.items.map((s: any) => s.id + s.q)), '같은 시드인데 내용물 다름');
    return `편의점 냉장고: ${(box as any).items.map((s: any) => `${ITEMS[s.id].name}x${s.q}`).join(', ') || '(빈 상자)'}`;
  });

  test('벽 너머 파밍 차단 / 먼 거리 차단', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    place(sim, 1, 30.5, 21.4); // 벽(y=20) 안쪽. 컨테이너는 바깥 y=19.4
    const r = sim.handleAction(1, { k: 'search', box: { t: 'c', id: ID_CONTAINER + 2 } });
    assert(!r.ok && /벽/.test(r.msg ?? ''), `차단 안 됨: ${r.msg}`);
    place(sim, 1, 25.5, 28.9);
    const r2 = sim.handleAction(1, { k: 'search', box: { t: 'c', id: ID_CONTAINER + 0 } });
    assert(!r2.ok, '먼 거리 허용됨');
    return `${r.msg} / ${r2.msg}`;
  });

  test('컨테이너 동시 획득: 마지막 아이템은 한 명만', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed'); sim.spawn(2, 'b', 'busan', 'unemployed');
    place(sim, 1, 25.5, 26.8); place(sim, 2, 26.5, 26.8);
    const ref = { t: 'c' as const, id: ID_CONTAINER + 0 };
    sim.handleAction(1, { k: 'search', box: ref }); adv(2);
    sim.handleAction(2, { k: 'search', box: ref });
    const cont = sim.core.containers[0];
    cont.items = [{ uid: 999999, id: 'water', q: 1 }]; cont.ver++;
    const a = sim.handleAction(1, { k: 'take', box: ref, uid: 999999 });
    const b = sim.handleAction(2, { k: 'take', box: ref, uid: 999999 });
    const total = invCount(sim, 1, 'water') + invCount(sim, 2, 'water');
    assert(a.ok && !b.ok, `a=${a.ok} b=${b.ok}`);
    return `A 성공, B "${b.msg}" (총 물 ${total})`;
  });

  test('인벤토리 무게 제한', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    place(sim, 1, 25.5, 26.8);
    give(sim, 1, 'fuel_can', 3); give(sim, 1, 'scrap', 5);
    const ref = { t: 'c' as const, id: ID_CONTAINER + 0 };
    sim.handleAction(1, { k: 'search', box: ref }); adv(2);
    const cont = sim.core.containers[0];
    cont.items = [{ uid: 888888, id: 'fuel_can', q: 3 }]; cont.ver++;
    const r = sim.handleAction(1, { k: 'take', box: ref, uid: 888888 });
    const w = sim.selfNow(1)!;
    assert(w.weight <= w.maxWeight + 1e-6, `초과 ${w.weight}/${w.maxWeight}`);
    assert(!r.ok || cont.items.length > 0, '무게 무시하고 전부 획득');
    return `무게 ${w.weight}/${w.maxWeight}kg, 결과: ${r.ok ? '일부만 획득' : r.msg}`;
  });

  test('아이템 분할·합치기·버리기·줍기', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const c = ch(sim, 1);
    give(sim, 1, 'cloth', 6);
    const uid = c.inv.find(s => s?.id === 'cloth')!.uid;
    assert(sim.handleAction(1, { k: 'split', uid, q: 2 }).ok, 'split');
    const parts = c.inv.filter(s => s?.id === 'cloth');
    assert(parts.length === 2, 'split 결과');
    const i0 = c.inv.findIndex(s => s?.uid === parts[0]!.uid);
    assert(sim.handleAction(1, { k: 'move', uid: parts[1]!.uid, slot: i0 }).ok && c.inv.filter(s => s?.id === 'cloth').length === 1, 'merge');
    assert(sim.handleAction(1, { k: 'drop', uid: parts[0]!.uid, q: 6 }).ok && invCount(sim, 1, 'cloth') === 0, 'drop');
    const d = [...sim.core.drops.values()][0];
    sim.handleAction(1, { k: 'search', box: { t: 'd', id: d.id } });
    const r = sim.handleAction(1, { k: 'takeAll', box: { t: 'd', id: d.id } });
    assert(r.ok && invCount(sim, 1, 'cloth') === 6, '줍기');
    return '분할→합치기→버리기→줍기 수량 보존 6개';
  });

  test('제작: 재료 검증·차감·결과 지급, 이동 시 취소(재료 유지)', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const c = ch(sim, 1);
    give(sim, 1, 'cloth', 4);
    const b0 = invCount(sim, 1, 'bandage');
    assert(sim.handleAction(1, { k: 'craft', recipe: 'r_bandage' }).ok, 'craft start');
    let seq = 0;
    adv(0.5, dt => sim.applyInput(1, { seq: seq++, mx: 1, my: 0, run: false, aim: 0 }, dt));
    assert(!c.job && invCount(sim, 1, 'cloth') === 4, '이동 취소 시 재료 차감됨');
    sim.handleAction(1, { k: 'craft', recipe: 'r_bandage' });
    adv(4);
    assert(invCount(sim, 1, 'cloth') === 2 && invCount(sim, 1, 'bandage') === b0 + 2, `결과 cloth ${invCount(sim, 1, 'cloth')} bandage ${invCount(sim, 1, 'bandage')}`);
    const r = sim.handleAction(1, { k: 'craft', recipe: 'r_molotov' });
    assert(!r.ok, '비활성 제작법 허용');
    return `천2→붕대2, 화염병: "${r.msg}"`;
  });

  test('장비 착용·해제 (방어구 방어력, 무기 교체)', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'soldier');
    const c = ch(sim, 1);
    assert(c.equip.weapon?.id === 'pipe', '시작 무기 장착');
    give(sim, 1, 'stab_vest', 1); give(sim, 1, 'bat', 1);
    sim.handleAction(1, { k: 'equip', uid: c.inv.find(s => s?.id === 'stab_vest')!.uid });
    assert(c.equip.body?.id === 'stab_vest', 'armor equip');
    const hp0 = c.hp;
    sim.damage(1, 20, 'npc');
    const lost = hp0 - c.hp;
    assert(lost < 20 && lost > 5, `방어력 미반영 ${lost}`);
    sim.handleAction(1, { k: 'equip', uid: c.inv.find(s => s?.id === 'bat')!.uid });
    assert(c.equip.weapon?.id === 'bat' && c.inv.some(s => s?.id === 'pipe'), 'weapon swap');
    assert(sim.handleAction(1, { k: 'unequip', part: 'body' }).ok && !c.equip.body, 'unequip');
    return `20 피해 → ${lost.toFixed(1)} (방검조끼)`;
  });

  test('경험치: 실제 이동만 인정(벽에 막히면 0), 반복 감쇠', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const c = ch(sim, 1);
    place(sim, 1, 21.5, 25.5); // 왼쪽 벽 바로 안
    let seq = 0;
    const x0 = c.skills.endurance.xp;
    adv(4, dt => sim.applyInput(1, { seq: seq++, mx: -1, my: 0, run: false, aim: 0 }, dt));
    assert(c.skills.endurance.xp === x0, '벽에 막혔는데 xp');
    place(sim, 1, 15, 80);
    adv(6, dt => sim.applyInput(1, { seq: seq++, mx: 1, my: 0, run: true, aim: 0 }, dt));
    const gained = c.skills.endurance.xp - x0;
    assert(gained > 0, '달리기 xp 없음');
    // 반복 감쇠: 같은 표적을 연속 타격
    place(sim, 1, 52.5, 50.5);
    const t = sim.core.targets[0];
    place(sim, 1, t.x - 1, t.y);
    const xs: number[] = [];
    for (let k = 0; k < 4; k++) { const b = c.skills.combat.xp; adv(1); sim.handleAction(1, { k: 'attack', aim: 0 }); xs.push(c.skills.combat.xp - b); }
    assert(xs[0] > 0 && xs[3] < xs[0], `감쇠 없음 ${xs}`);
    return `달리기 6초 지구력 +${gained.toFixed(0)}xp, 표적 타격 xp ${xs.map(v => v.toFixed(1)).join('→')}`;
  });

  test('5~10분 안에 성장 체감 (달리기 위주 플레이 시뮬)', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const c = ch(sim, 1);
    let seq = 0, dir = 1;
    place(sim, 1, 15, 80);
    for (let s = 0; s < 300; s++) { // 5분: 스태미나 허용 내에서 달리기·걷기 왕복
      adv(1, dt => { if (c.x > 90) dir = -1; if (c.x < 15) dir = 1; sim.applyInput(1, { seq: seq++, mx: dir, my: 0, run: true, aim: 0 }, dt); });
      c.food = 100; c.water = 100;
    }
    assert(c.skills.endurance.lv >= 2, `지구력 Lv${c.skills.endurance.lv}`);
    return `5분 후 지구력 Lv${c.skills.endurance.lv} (xp ${Math.floor(c.skills.endurance.xp)})`;
  });

  test('차량: 탑승·운전·연료 소모·운전 경험치', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'courier');
    const vid = ID_VEHICLE + 0;
    const v = sim.core.vehicles.get(vid)!;
    place(sim, 1, v.st.x, v.st.y + 2);
    v.fuel = 30;
    assert(sim.handleAction(1, { k: 'enterVehicle', vehicle: vid }).ok, 'enter');
    const x0 = v.st.x, f0 = v.fuel;
    let seq = 0;
    adv(4, dt => sim.applyInput(1, { seq: seq++, mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 0, brake: false }, dt));
    assert(v.st.x > x0 + 10 && v.fuel < f0, `이동 ${v.st.x - x0}, 연료 ${f0}→${v.fuel}`);
    const me = sim.me(1)!;
    assert(Math.abs(me.x - v.st.x) < 0.01 && me.veh === vid, '탑승자 위치');
    return `4초 가속 ${(v.st.x - x0).toFixed(1)}타일, 속도 ${v.st.v.toFixed(1)}t/s, 연료 ${f0}→${v.fuel.toFixed(2)}L`;
  });

  test('차량 다인 탑승: 좌석 충돌 방지, 승객 조작 불가, 정차 전 하차 금지', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'courier'); sim.spawn(2, 'b', 'busan', 'doctor'); sim.spawn(3, 'c', 'busan', 'doctor');
    const vid = ID_VEHICLE + 0;
    const v = sim.core.vehicles.get(vid)!; v.fuel = 30;
    for (const p of [1, 2, 3]) place(sim, p, v.st.x, v.st.y + 2);
    assert(sim.handleAction(1, { k: 'enterVehicle', vehicle: vid, seat: 0 }).ok, 'driver');
    assert(!sim.handleAction(2, { k: 'enterVehicle', vehicle: vid, seat: 0 }).ok, '운전석 중복');
    assert(sim.handleAction(2, { k: 'enterVehicle', vehicle: vid }).ok, 'passenger');
    let seq = 0;
    adv(2, dt => sim.applyInput(2, { seq: seq++, mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 1, brake: false }, dt));
    assert(Math.abs(v.st.v) < 0.01, '승객이 차를 움직임');
    adv(3, dt => sim.applyInput(1, { seq: seq++, mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 0, brake: false }, dt));
    assert(!sim.handleAction(2, { k: 'exitVehicle' }).ok, '주행 중 하차');
    adv(3, dt => sim.applyInput(1, { seq: seq++, mx: 0, my: 0, run: false, aim: 0, thr: 0, steer: 0, brake: true }, dt));
    const p2 = sim.me(2)!;
    assert(Math.abs(p2.x - v.st.x) < 0.01, '승객 위치 불일치');
    const r = sim.handleAction(2, { k: 'exitVehicle' });
    assert(r.ok, `정차 후 하차 실패 ${r.msg}`);
    const c2 = ch(sim, 2);
    assert(!blockedAt(sim.core.get, c2.x, c2.y, 0.3, 'walk'), '하차 지점이 막힘');
    return `운전자1+승객1, 하차 지점 (${c2.x.toFixed(1)}, ${c2.y.toFixed(1)})`;
  });

  test('차량 충돌: 내구도 감소 + 탑승자 피해', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const vid = ID_VEHICLE + 0;
    const v = sim.core.vehicles.get(vid)!; v.fuel = 40; v.hp = v.hpMax;
    v.st.x = 120; // 벽 기둥 x=150 쪽으로 돌진
    place(sim, 1, v.st.x, v.st.y + 2);
    sim.handleAction(1, { k: 'enterVehicle', vehicle: vid });
    const hp0 = ch(sim, 1).hp;
    let seq = 0;
    adv(8, dt => sim.applyInput(1, { seq: seq++, mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 0, brake: false }, dt));
    assert(v.hp < v.hpMax, '차량 피해 없음');
    assert(ch(sim, 1).hp < hp0, '탑승자 피해 없음');
    assert(v.st.x < 150, '벽 통과');
    return `차량 ${v.hpMax}→${Math.round(v.hp)}, 탑승자 ${Math.round(hp0)}→${Math.round(ch(sim, 1).hp)}`;
  });

  test('연료 주입(연료통·주유기)·차량 수리(정비사 효율)', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'mechanic'); sim.spawn(2, 'b', 'busan', 'unemployed');
    const v = sim.core.vehicles.get(ID_VEHICLE + 0)!; v.fuel = 2; v.hp = 40;
    const v2 = sim.core.vehicles.get(ID_VEHICLE + 1)!; v2.hp = 40;
    place(sim, 1, v.st.x, v.st.y + 2); place(sim, 2, v2.st.x, v2.st.y + 2);
    give(sim, 1, 'fuel_can', 1); give(sim, 1, 'car_part', 1); give(sim, 2, 'car_part', 1);
    assert(sim.handleAction(1, { k: 'refuel', vehicle: v.id }).ok, 'refuel'); adv(4);
    assert(v.fuel > 20 && invCount(sim, 1, 'fuel_can') === 0, `연료 ${v.fuel}`);
    assert(sim.handleAction(1, { k: 'repairVehicle', vehicle: v.id }).ok, 'repair'); adv(5);
    assert(sim.handleAction(2, { k: 'repairVehicle', vehicle: v2.id }).ok, 'repair2'); adv(5);
    assert(v.hp > v2.hp, `정비사 효율 ${v.hp} vs ${v2.hp}`);
    // 주유기(가짜 월드 (60,40))
    v2.st.x = 62; v2.st.y = 42; v2.fuel = 1; place(sim, 2, 62, 44.5);
    const r = sim.handleAction(2, { k: 'refuel', vehicle: v2.id }); adv(4);
    assert(r.ok && v2.fuel > 10, `주유기 ${r.msg} ${v2.fuel}`);
    return `연료통 2→${v.fuel.toFixed(0)}L, 수리 정비사 40→${Math.round(v.hp)} / 무직 40→${Math.round(v2.hp)}, 주유기 1→${v2.fuel.toFixed(0)}L`;
  });

  test('선박: 물 위만 이동, 부두 근처 하차', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const b = sim.core.vehicles.get(ID_VEHICLE + 2)!;
    place(sim, 1, 103.5, 125.5); // 부두 위
    b.st.x = 108; b.st.y = 122; b.st.a = Math.PI;
    assert(sim.handleAction(1, { k: 'enterVehicle', vehicle: b.id }).ok, 'boat enter');
    let seq = 0;
    adv(6, dt => sim.applyInput(1, { seq: seq++, mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 0, brake: false }, dt));
    assert(b.st.x > 100, `육지로 올라감 x=${b.st.x}`);
    adv(3, dt => sim.applyInput(1, { seq: seq++, mx: 0, my: 0, run: false, aim: 0, thr: 0, steer: 0, brake: true }, dt));
    const r = sim.handleAction(1, { k: 'exitVehicle' });
    assert(r.ok, `하차 실패 ${r.msg}`);
    return `보트 정지 위치 x=${b.st.x.toFixed(1)}, 하차 (${ch(sim, 1).x.toFixed(1)}, ${ch(sim, 1).y.toFixed(1)})`;
  });

  test('사망: 전부 드롭(멱등)·숙련도 초기화·재출생 대기 20초', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'soldier');
    const c = ch(sim, 1);
    c.skills.endurance = { lv: 3, xp: 300 };
    const items = [...c.inv, ...Object.values(c.equip)].filter(Boolean).reduce((a, s: any) => a + s.q, 0);
    sim.damage(1, 999, 'environment');
    sim.damage(1, 999, 'environment');
    const drops = [...sim.core.drops.values()];
    assert(drops.length === 1, `드롭 ${drops.length}개`);
    const dropped = drops[0].items.reduce((a, s) => a + s.q, 0);
    assert(dropped === items, `수량 ${items}→${dropped}`);
    assert(!sim.canSpawn(1).ok, '즉시 재출생');
    adv(BAL.respawn.respawnSec + 0.5);
    assert(sim.canSpawn(1).ok, '대기 후 재출생 불가');
    assert(sim.spawn(1, 'a', 'busan', 'farmer').ok, 'respawn');
    assert(ch(sim, 1).skills.endurance.lv === 1 && ch(sim, 1).prof.id === 'farmer', '초기화');
    const ev = sim.drainEvents().filter(e => e.msg.t === 'death');
    assert(ev.length === 1, `death 이벤트 ${ev.length}`);
    return `소지품 ${items}개 → 유품 ${dropped}개, 재출생 직업 변경 OK`;
  });

  test('끊김: 차량에서 하차, 생존 감소 50%', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed'); sim.spawn(2, 'b', 'busan', 'unemployed');
    const v = sim.core.vehicles.get(ID_VEHICLE + 0)!;
    place(sim, 1, v.st.x, v.st.y + 2);
    sim.handleAction(1, { k: 'enterVehicle', vehicle: v.id });
    sim.setConnected(1, false);
    assert(ch(sim, 1).vehicle === null && v.seats[0] === null, '끊김 후 좌석 점유');
    assert(sim.playerView(1) === null, '끊긴 캐릭터 노출');
    adv(100);
    const a = ch(sim, 1).water, b = ch(sim, 2).water;
    assert(a > b && a < 100, `감소율 ${a} vs ${b}`);
    return `100초 후 수분: 끊김 ${a.toFixed(0)} / 접속 ${b.toFixed(0)}`;
  });

  test('동기화 데이터: self(본인 전용)·box·ents', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const s = sim.takeSelf(1);
    assert(s && s.inv.length === 20 && s.maxWeight === 20 && s.quick.length === 6, 'self 형식');
    adv(0.05);
    assert(sim.takeSelf(1) === null, '변경 없는데 self 재전송');
    const ents = sim.worldEntsNear(50, 50, 60);
    const kinds = new Set(ents.map(e => e.k));
    assert(kinds.has('v') && kinds.has('c') && kinds.has('t'), `ents ${[...kinds]}`);
    const pv = sim.playerView(1)!;
    assert(pv.pr === 'unemployed' && typeof pv.eq === 'string', 'playerView');
    return `ents ${ents.length}개 (${[...kinds].join(',')})`;
  });

  return out;
}

// ------------------------------------------------------------------ 실제 지도 주행 측정 도구
/** 차량이 지나갈 수 있는 타일(차체 반폭 여유 포함) 위의 최단 시간 경로 (Dijkstra, 비용 = 1/지형속도) */
export function findDrivePath(get: (x: number, y: number) => number, W: number, H: number, def: VehiclePhysDef, from: [number, number], to: [number, number], step = 2): [number, number][] | null {
  // step 격자로 다운샘플해 탐색 (6.4M 타일 전체 탐색 회피)
  const gw = Math.ceil(W / step), gh = Math.ceil(H / step);
  const N = gw * gh;
  const dist = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const rad = (def.wid * 2) / 2 * 0.9 + 0.9; // MAP_SCALE=2, 벽과 여유 0.9타일
  const passCache = new Int8Array(N); // 0 미확인 1 통과 2 막힘
  const pass = (i: number) => {
    if (passCache[i]) return passCache[i] === 1;
    const x = (i % gw) * step + step / 2, y = Math.floor(i / gw) * step + step / 2;
    const ok = !blockedAt(get, x, y, rad, def.mode === 'boat' ? 'boat' : 'drive');
    passCache[i] = ok ? 1 : 2;
    return ok;
  };
  const cost = (i: number) => { const x = (i % gw) * step + step / 2, y = Math.floor(i / gw) * step + step / 2; const m = terrainSpeedMul(def, get(Math.floor(x), Math.floor(y)), TUNING); return m > 0 ? step / m : Infinity; };
  const snap = (p: [number, number]) => {
    const cx = Math.floor(p[0] / step), cy = Math.floor(p[1] / step);
    for (let r = 0; r < 30; r++) for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= gw || y >= gh) continue;
      if (pass(y * gw + x)) return y * gw + x;
    }
    return cy * gw + cx;
  };
  const s = snap(from);
  const g = snap(to);
  // 이진 힙
  const heap: number[] = []; const hk: number[] = [];
  const push = (i: number, k: number) => { heap.push(i); hk.push(k); let j = heap.length - 1; while (j > 0) { const p = (j - 1) >> 1; if (hk[p] <= hk[j]) break; [heap[p], heap[j]] = [heap[j], heap[p]]; [hk[p], hk[j]] = [hk[j], hk[p]]; j = p; } };
  const pop = () => { const top = heap[0], tk = hk[0]; const li = heap.pop()!, lk = hk.pop()!; if (heap.length) { heap[0] = li; hk[0] = lk; let j = 0; for (;;) { const l = 2 * j + 1, r = l + 1; let m = j; if (l < heap.length && hk[l] < hk[m]) m = l; if (r < heap.length && hk[r] < hk[m]) m = r; if (m === j) break; [heap[m], heap[j]] = [heap[j], heap[m]]; [hk[m], hk[j]] = [hk[j], hk[m]]; j = m; } } return [top, tk]; };
  dist[s] = 0; push(s, 0);
  const nb = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.414], [1, -1, 1.414], [-1, 1, 1.414], [-1, -1, 1.414]];
  while (heap.length) {
    const [i, k] = pop();
    if (k > dist[i]) continue;
    if (i === g) break;
    const x = i % gw, y = Math.floor(i / gw);
    for (const [dx, dy, m] of nb) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
      const j = ny * gw + nx;
      if (!pass(j)) continue;
      const nd = k + cost(j) * m;
      if (nd < dist[j]) { dist[j] = nd; prev[j] = i; push(j, nd); }
    }
  }
  if (!isFinite(dist[g])) return null;
  const path: [number, number][] = [];
  for (let i = g; i !== -1; i = prev[i]) path.push([(i % gw) * step + step / 2, Math.floor(i / gw) * step + step / 2]);
  return path.reverse();
}

/** 경로 추종 주행 시뮬레이션 (가속·감속·회전·도로 종류 포함). 반환: 소요 초, 도착 여부 */
export function simulateDrive(get: (x: number, y: number) => number, path: [number, number][], vehicleType = 'sedan', opts: { speedMul?: number; maxSec?: number } = {}): { sec: number; arrived: boolean; dist: number; stuck: number } {
  const def = VEHICLES[vehicleType] as unknown as VehiclePhysDef;
  // 누적 거리
  const cum = [0];
  for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = cum[cum.length - 1];
  const at = (s: number): [number, number] => {
    s = Math.min(total, Math.max(0, s));
    let i = 1; while (i < cum.length - 1 && cum[i] < s) i++;
    const f = (s - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
    return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * f, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * f];
  };
  const p1 = at(3);
  const st: VehicleState = { x: path[0][0], y: path[0][1], a: Math.atan2(p1[1] - path[0][1], p1[0] - path[0][0]), v: 0 };
  const dt = 0.05;
  let t = 0, prog = 0, best = 0, bestAt = 0, dist = 0, stuck = 0, revUntil = -1, revSteer = 0;
  const maxSec = opts.maxSec ?? 1200;
  let idx = 0;
  while (t < maxSec) {
    // 경로상 현재 진행도 (가까운 점, 앞쪽 창에서만)
    let bd = 1e9;
    for (let i = idx; i < Math.min(path.length, idx + 40); i++) { const d = Math.hypot(path[i][0] - st.x, path[i][1] - st.y); if (d < bd) { bd = d; idx = i; } }
    prog = cum[idx];
    if (total - prog < 4) return { sec: t, arrived: true, dist, stuck };
    if (prog > best + 0.5) { best = prog; bestAt = t; }
    const la = 4 + Math.abs(st.v) * 0.9;
    const [tx, ty] = at(prog + la);
    let da = Math.atan2(ty - st.y, tx - st.x) - st.a; da = Math.atan2(Math.sin(da), Math.cos(da));
    // 앞 20타일 굽힘으로 목표 속도
    let bend = 0;
    const [ax, ay] = at(prog + 6), [bx, by] = at(prog + 14), [cx, cy] = at(prog + 22);
    const h1 = Math.atan2(by - ay, bx - ax), h2 = Math.atan2(cy - by, cx - bx);
    bend = Math.abs(Math.atan2(Math.sin(h2 - h1), Math.cos(h2 - h1)));
    bend = Math.max(bend, Math.abs(da) * 0.8);
    const targetV = bend > 1.2 ? 2.5 : bend > 0.7 ? 4 : bend > 0.35 ? 6 : 99;
    let ctl;
    if (t < revUntil) ctl = { thr: -1, steer: revSteer, brake: false };
    else ctl = { thr: st.v > targetV ? 0 : 1, steer: Math.max(-1, Math.min(1, da * 2.5)), brake: st.v > targetV + 1 };
    const r = stepVehicle(st, ctl, dt, get, def, { speedMul: opts.speedMul ?? 1, grip: 1, hasFuel: true }, TUNING);
    dist += r.moved;
    t += dt;
    if (t - bestAt > 2.5 && t >= revUntil) { stuck++; revUntil = t + 1.0; revSteer = -Math.sign(da || 1); bestAt = t; }
  }
  return { sec: t, arrived: false, dist, stuck };
}

/** Phase 2.5: 특산품 보장 컨테이너 — 첫 조사에 특산품이 반드시 있고, 한 번 생성된 내용은 다시 조사해도 바뀌지 않는다 */
async function specialtyTests(): Promise<R[]> {
  const out: R[] = [];
  const { World } = await import('../server/world/World');
  const w = await World.create(12345);
  const sim = new GameSim(w, { seed: 12345, practice: false, now: () => 0 });
  const core = sim.core;
  const spec = core.containers.filter(c => c.specialty);
  const bad = spec.filter(c => { const sp = REGIONS.find(r => r.id === c.region)?.specialty; return !sp || !rollLoot(core, c).some(s => s.id === sp); });
  out.push({ name: 'P2.5 특산품 보장 컨테이너: 지역마다 1개, 조사 시 특산품 포함', ok: spec.length >= 18 && bad.length === 0, detail: `보장 컨테이너 ${spec.length}, 특산품 없음 ${bad.length}` });
  const busan = spec.find(c => c.region === 'busan');
  out.push({ name: 'P2.5 부산 보장 컨테이너 내용 = 어묵 포함', ok: !!busan && rollLoot(core, busan).some(s => s.id === 'busan_eomuk'), detail: busan ? `${busan.name} (${busan.x},${busan.y})` : '없음' });
  // 재조사로 다시 채워지지 않는 것(한 번만 생성·공유)은 기존 '조사 결과 공유·재조사' 테스트가 같은 경로(cont.items 가 null 일 때만 rollLoot)를 검증한다
  return out;
}

async function measureReal(): Promise<R[]> {
  const out: R[] = [];
  const { World } = await import('../server/world/World');
  const w = await World.create(12345);
  const sim = new GameSim(w, { seed: 12345, practice: false, now: () => 0 });
  out.push({ name: '실제 지도: 차량 생성', ok: sim.vehicleInit.created > 100, detail: `생성 ${sim.vehicleInit.created}, 막힘 제외 ${sim.vehicleInit.skipped}, 컨테이너 ${sim.core.containers.length}` });
  const get = w.get.bind(w);
  const { WORLD_W, WORLD_H } = await import('../shared/constants');
  const ctl = w.gen.control;
  const findDrivable = (x: number, y: number): [number, number] => {
    const def = VEHICLES.sedan as unknown as VehiclePhysDef;
    for (let r = 0; r < 60; r++) for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2; const px = x + Math.cos(a) * r, py = y + Math.sin(a) * r; if (!blockedAt(get, px, py, def.wid * 0.9, 'drive') && TILES[get(Math.floor(px), Math.floor(py))].offroad === 0) return [px, py]; }
    return [x, y];
  };
  const goal = findDrivable(ctl.x, ctl.y + 46);
  for (const [rid, target] of [['namyangju', '1~2분'], ['daejeon', '2~3분'], ['daegu', '3~4분'], ['busan', '4~6분']] as const) {
    const rg = w.gen.regions.find(r => r.def.id === rid)!;
    const start = findDrivable(rg.cx, rg.cy);
    const path = findDrivePath(get, WORLD_W, WORLD_H, VEHICLES.sedan as unknown as VehiclePhysDef, start, goal);
    if (!path) { out.push({ name: `주행 ${rid}→서울 통제센터`, ok: false, detail: '경로 없음' }); continue; }
    const sim2 = simulateDrive(get, path, 'sedan');
    out.push({ name: `주행 ${rid}→서울 통제센터 (승용차, 목표 ${target})`, ok: sim2.arrived, detail: `${(sim2.sec / 60).toFixed(2)}분, 주행 ${sim2.dist.toFixed(0)}타일, 평균 ${(sim2.dist / sim2.sec).toFixed(1)}t/s, 막힘 ${sim2.stuck}` });
  }
  return out;
}

if (/game\.test\.js$/.test(process.argv[1] ?? '')) {
  (async () => {
    const res = await runGameTests();
    res.push(...await specialtyTests());
    if (process.env.GAME_TEST_REAL) res.push(...await measureReal());
    let fail = 0;
    for (const r of res) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`); }
    console.log(`\n게임 단위 테스트: ${res.length - fail}/${res.length} 통과`);
    process.exit(fail ? 1 : 0);
  })();
}
