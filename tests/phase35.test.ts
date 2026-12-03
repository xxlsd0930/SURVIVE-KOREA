// Phase 3.5 안정화 단위 테스트 — 아이템·사망 처리 동시성 (지시서 8절)
// 원칙: 처리 전후로 방 전체 아이템 원장(인벤토리·장비·컨테이너·드롭·트렁크)을 비교한다.
//       정상적인 소비·제작·드롭 외에는 수량이 생기거나 사라지면 안 되고, 같은 uid 가 두 곳에 있으면 안 된다.
// 실행: node build.mjs && node dist/tests/phase35.test.js
import { GameSim } from '../server/game/GameSim';
import { ID_CONTAINER, ID_VEHICLE } from '../server/game/core';
import { BAL } from '../server/game/config';
import { makeFakeWorld } from './game.test';
import type { ItemStack } from '../shared/protocol';
import { makeSim3 } from './phase3.test';

type R = { name: string; ok: boolean; detail?: string };

function makeSim() {
  let now = 0;
  const world = makeFakeWorld();
  const sim = new GameSim(world, { seed: 777, practice: false, now: () => now });
  const adv = (sec: number) => { const dt = 0.05; for (let i = 0; i < Math.round(sec / dt); i++) { now += dt; sim.tick(dt); } };
  return { sim, adv };
}
const ch = (sim: GameSim, pid: number) => sim.core.chars.get(pid)!;
const place = (sim: GameSim, pid: number, x: number, y: number) => { const c = ch(sim, pid); c.x = x; c.y = y; };
const give = (sim: GameSim, pid: number, id: string, q: number) => { const { giveItem } = require('../server/game/InventorySystem'); return giveItem(sim.core, ch(sim, pid), id, q); };

/** 방 전체 아이템 원장: 아이템 ID별 총수량 + uid 중복 목록 */
export function ledger(sim: GameSim) {
  const tot: Record<string, number> = {};
  const seen = new Map<number, string>();
  const dup: string[] = [];
  const add = (where: string, s: ItemStack | null | undefined) => {
    if (!s) return;
    tot[s.id] = (tot[s.id] ?? 0) + s.q;
    if (seen.has(s.uid)) dup.push(`${s.uid}(${s.id}) ${seen.get(s.uid)} & ${where}`); else seen.set(s.uid, where);
  };
  for (const c of sim.core.chars.values()) { c.inv.forEach(s => add(`char${c.pid}.inv`, s)); Object.values(c.equip).forEach(s => add(`char${c.pid}.equip`, s as ItemStack | null)); }
  for (const b of sim.core.containers) (b.items ?? []).forEach(s => add(`box${b.id}`, s));
  for (const d of sim.core.drops.values()) d.items.forEach(s => add(`drop${d.id}`, s));
  for (const v of sim.core.vehicles.values()) v.trunk.forEach(s => add(`trunk${v.id}`, s));
  return { tot, dup };
}
const sameTot = (a: Record<string, number>, b: Record<string, number>) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const diff: string[] = [];
  for (const k of keys) if ((a[k] ?? 0) !== (b[k] ?? 0)) diff.push(`${k}:${a[k] ?? 0}→${b[k] ?? 0}`);
  return diff;
};

export function phase35Tests(): R[] {
  const out: R[] = [];
  const test = (name: string, fn: () => string | void) => {
    try { const r = fn(); out.push({ name, ok: !(typeof r === 'string' && r.startsWith('✗')), detail: r || undefined }); } catch (e: any) { out.push({ name, ok: false, detail: e?.message ?? String(e) }); }
  };
  const assert = (cond: any, msg: string) => { if (!cond) throw new Error(msg); };
  const box0 = { t: 'c' as const, id: ID_CONTAINER + 0 };

  /** 두 사람이 상자 0 앞에 서서 열어 둔 상태 */
  const twoAtBox = () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed'); sim.spawn(2, 'b', 'busan', 'unemployed');
    place(sim, 1, 25.5, 26.8); place(sim, 2, 26.5, 26.8);
    sim.handleAction(1, { k: 'search', box: box0 }); adv(2);
    sim.handleAction(2, { k: 'search', box: box0 }); adv(0.2);
    return { sim, adv };
  };

  test('사망과 아이템 획득 동시 요청: 죽은 쪽 획득 거부, 원장 보존', () => {
    const { sim } = twoAtBox();
    const cont = sim.core.containers[0];
    cont.items = [{ uid: 900001, id: 'water', q: 1 }]; cont.ver++;
    const l0 = ledger(sim);
    // 같은 틱: A 사망 처리 → A 의 take 요청 → B 의 take 요청
    sim.damage(1, 1e6, 'environment');
    const a = sim.handleAction(1, { k: 'take', box: box0, uid: 900001 });
    const b = sim.handleAction(2, { k: 'take', box: box0, uid: 900001 });
    const l1 = ledger(sim);
    assert(!a.ok && b.ok, `a=${a.ok}(${a.msg}) b=${b.ok}`);
    const d = sameTot(l0.tot, l1.tot);
    assert(!d.length && !l1.dup.length, `원장 변화 ${d} 중복 ${l1.dup}`);
    return `A "${a.msg}", B 획득, 원장 동일(${Object.keys(l1.tot).length}종)`;
  });

  test('사망과 인벤토리 이동·버리기·장착 동시 요청: 사망 후 전부 거부, 유품 1개, 원장 보존', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'soldier');
    give(sim, 1, 'cloth', 3);
    const c = ch(sim, 1);
    const uid = c.inv.find(s => s?.id === 'cloth')!.uid;
    const l0 = ledger(sim);
    sim.damage(1, 1e6, 'environment');
    const rs = [
      sim.handleAction(1, { k: 'move', uid, slot: 9 }),
      sim.handleAction(1, { k: 'drop', uid }),
      sim.handleAction(1, { k: 'equip', uid }),
      sim.handleAction(1, { k: 'split', uid, q: 1 }),
      sim.handleAction(1, { k: 'use', uid }),
    ];
    sim.damage(1, 1e6, 'environment'); // 같은 틱 두 번째 치명타
    const l1 = ledger(sim);
    assert(rs.every(r => !r.ok), `사망 후 허용됨 ${rs.map(r => r.ok)}`);
    assert(sim.core.drops.size === 1, `유품 ${sim.core.drops.size}개`);
    const d = sameTot(l0.tot, l1.tot);
    assert(!d.length && !l1.dup.length, `원장 ${d} 중복 ${l1.dup}`);
    const deaths = sim.drainEvents().filter(e => e.msg.t === 'death').length;
    assert(deaths === 1, `death 이벤트 ${deaths}`);
    return `5개 행동 거부, 유품 1개, death 1회, 원장 동일`;
  });

  test('아이템 버리기와 장착 동시 요청: 하나만 성공, 원장 보존', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    give(sim, 1, 'pipe', 1);
    const c = ch(sim, 1);
    const uid = c.inv.find(s => s?.id === 'pipe')!.uid;
    const l0 = ledger(sim);
    const a = sim.handleAction(1, { k: 'drop', uid });
    const b = sim.handleAction(1, { k: 'equip', uid });
    const l1 = ledger(sim);
    assert(a.ok !== b.ok || (a.ok && !b.ok), `drop=${a.ok} equip=${b.ok}`);
    const d = sameTot(l0.tot, l1.tot);
    assert(!d.length && !l1.dup.length, `원장 ${d} 중복 ${l1.dup}`);
    // 반대 순서
    const { sim: s2 } = makeSim();
    s2.spawn(1, 'a', 'busan', 'unemployed'); give(s2, 1, 'pipe', 1);
    const u2 = ch(s2, 1).inv.find(s => s?.id === 'pipe')!.uid;
    const m0 = ledger(s2);
    const e = s2.handleAction(1, { k: 'equip', uid: u2 });
    const f = s2.handleAction(1, { k: 'drop', uid: u2 });
    const m1 = ledger(s2);
    assert(e.ok && !f.ok, `equip=${e.ok} drop=${f.ok}(${f.msg})`);
    assert(!sameTot(m0.tot, m1.tot).length && !m1.dup.length, '원장(반대 순서)');
    return `버리기→장착: 장착 "${b.msg}" / 장착→버리기: 버리기 "${f.msg}"`;
  });

  test('연결 종료 직후 재요청: 끊긴 캐릭터의 획득·버리기 거부, 원장 보존', () => {
    const { sim } = twoAtBox();
    const cont = sim.core.containers[0];
    cont.items = [{ uid: 900002, id: 'water', q: 1 }]; cont.ver++;
    give(sim, 1, 'cloth', 2);
    const cu = ch(sim, 1).inv.find(s => s?.id === 'cloth')!.uid;
    const l0 = ledger(sim);
    sim.setConnected(1, false);
    const a = sim.handleAction(1, { k: 'take', box: box0, uid: 900002 });
    const b = sim.handleAction(1, { k: 'drop', uid: cu });
    const l1 = ledger(sim);
    assert(!a.ok && !b.ok, `끊김 후 take=${a.ok} drop=${b.ok}`);
    assert(cont.items.length === 1, '상자에서 빠짐');
    assert(!sameTot(l0.tot, l1.tot).length && !l1.dup.length, '원장');
    // 재접속하면 상자를 다시 열어야 가져갈 수 있다 (열린 상자는 끊길 때 닫힘)
    sim.setConnected(1, true);
    const c2 = sim.handleAction(1, { k: 'take', box: box0, uid: 900002 });
    return `끊김 후 take "${a.msg}", drop "${b.msg}"; 재접속 후 다시 열기 전 take=${c2.ok ? '허용(같은 거리)' : '"' + c2.msg + '"'}`;
  });

  test('동일 아이템 반복 획득(같은 uid 두 번): 두 번째 거부', () => {
    const { sim } = twoAtBox();
    const cont = sim.core.containers[0];
    cont.items = [{ uid: 900003, id: 'water', q: 2 }]; cont.ver++;
    const l0 = ledger(sim);
    const a = sim.handleAction(1, { k: 'take', box: box0, uid: 900003 });
    const b = sim.handleAction(1, { k: 'take', box: box0, uid: 900003 });
    const c = sim.handleAction(1, { k: 'takeAll', box: box0 });
    const l1 = ledger(sim);
    assert(a.ok && !b.ok, `a=${a.ok} b=${b.ok}`);
    assert(!sameTot(l0.tot, l1.tot).length && !l1.dup.length, `원장 ${sameTot(l0.tot, l1.tot)}`);
    return `두 번째 "${b.msg}", 모두 가져가기 ${c.ok ? '빈 상자 OK' : c.msg}`;
  });

  test('재접속을 이용한 복제 시도: 획득→끊김→재접속 후 인벤토리·상자 동일', () => {
    const { sim, adv } = twoAtBox();
    const cont = sim.core.containers[0];
    cont.items = [{ uid: 900004, id: 'bandage', q: 1 }, { uid: 900005, id: 'water', q: 1 }]; cont.ver++;
    sim.handleAction(1, { k: 'take', box: box0, uid: 900004 });
    const l0 = ledger(sim);
    const inv0 = JSON.stringify(ch(sim, 1).inv);
    sim.setConnected(1, false); adv(1); sim.setConnected(1, true); adv(0.5);
    // 재접속 후 같은 uid 를 다시 가져가려는 시도 + 시작 장비 재지급 시도(spawn)
    sim.handleAction(1, { k: 'search', box: box0 }); adv(0.5);
    const again = sim.handleAction(1, { k: 'take', box: box0, uid: 900004 });
    const resp = sim.spawn(1, 'a', 'busan', 'unemployed');
    const l1 = ledger(sim);
    assert(!again.ok, '같은 uid 재획득');
    assert(!resp.ok, '생존 중 재출생 허용');
    assert(JSON.stringify(ch(sim, 1).inv) === inv0, '인벤토리 변화');
    assert(!sameTot(l0.tot, l1.tot).length && !l1.dup.length, `원장 ${sameTot(l0.tot, l1.tot)}`);
    return `재획득 "${again.msg}", 재출생 "${resp.msg}", 원장 동일`;
  });

  test('차량 운전자 연결 종료: 차량 정지·운전석 비움, 승객 유지, 원장 보존', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed'); sim.spawn(2, 'b', 'busan', 'unemployed');
    const v = sim.core.vehicles.get(ID_VEHICLE + 0)!;
    place(sim, 1, v.st.x, v.st.y + 2); place(sim, 2, v.st.x + 1, v.st.y + 2);
    assert(sim.handleAction(1, { k: 'enterVehicle', vehicle: v.id }).ok, '운전석');
    assert(sim.handleAction(2, { k: 'enterVehicle', vehicle: v.id }).ok, '승객');
    v.trunk.push({ uid: 900006, id: 'fuel_can', q: 1 });
    const l0 = ledger(sim);
    // 주행 중 끊김
    for (let i = 0; i < 40; i++) { sim.applyInput(1, { mx: 0, my: 0, run: false, aim: 0, thr: 1, steer: 0, brake: false } as any, 0.05); adv(0.05); }
    const sp0 = Math.abs(v.st.v);
    sim.setConnected(1, false);
    adv(6);
    const l1 = ledger(sim);
    assert(sp0 > 1, `주행 속도 ${sp0}`);
    assert(Math.abs(v.st.v) < 0.05, `끊긴 뒤 정지 안 함 ${v.st.v}`);
    assert(ch(sim, 1).vehicle === null && v.seats[0] === null, '운전석 점유 유지');
    assert(ch(sim, 2).vehicle === v.id, '승객이 내려짐');
    assert(!sameTot(l0.tot, l1.tot).length && !l1.dup.length, '원장');
    return `끊김 시 속도 ${sp0.toFixed(1)} → ${Math.abs(v.st.v).toFixed(2)}, 승객 좌석 유지, 트렁크 보존`;
  });

  test('승객 연결 종료·재접속: 끊기면 좌석 비움, 재접속 후 도보 상태·좌석 재탑승 가능', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed'); sim.spawn(2, 'b', 'busan', 'unemployed');
    const v = sim.core.vehicles.get(ID_VEHICLE + 0)!;
    place(sim, 1, v.st.x, v.st.y + 2); place(sim, 2, v.st.x + 1, v.st.y + 2);
    sim.handleAction(1, { k: 'enterVehicle', vehicle: v.id }); sim.handleAction(2, { k: 'enterVehicle', vehicle: v.id });
    const seat = ch(sim, 2).seat;
    sim.setConnected(2, false); adv(1);
    assert(ch(sim, 2).vehicle === null && v.seats[seat!] === null, '승객 좌석 유지됨');
    sim.setConnected(2, true); adv(0.5);
    const re = sim.handleAction(2, { k: 'enterVehicle', vehicle: v.id });
    assert(re.ok && ch(sim, 2).vehicle === v.id, `재탑승 ${re.msg}`);
    assert(v.seats.filter(s => s === 2).length === 1, '좌석 중복');
    return `좌석 ${seat} 비움 → 재접속 후 재탑승(좌석 ${ch(sim, 2).seat})`;
  });

  test('사망 시 트렁크 이동 동시 요청: 트렁크·유품 합계 보존', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'unemployed');
    const v = sim.core.vehicles.get(ID_VEHICLE + 0)!;
    place(sim, 1, v.st.x, v.st.y + 1.6);
    give(sim, 1, 'cloth', 4);
    const uid = ch(sim, 1).inv.find(s => s?.id === 'cloth')!.uid;
    const tref = { t: 'v' as const, id: v.id };
    sim.handleAction(1, { k: 'search', box: tref });
    const l0 = ledger(sim);
    sim.damage(1, 1e6, 'environment');
    const p = sim.handleAction(1, { k: 'put', box: tref, uid });
    const l1 = ledger(sim);
    assert(!p.ok, '사망 후 트렁크 넣기 허용');
    assert(!sameTot(l0.tot, l1.tot).length && !l1.dup.length, `원장 ${sameTot(l0.tot, l1.tot)} ${l1.dup}`);
    return `사망 후 put "${p.msg}", 원장 동일`;
  });

  test('사망 후 장비 드롭·재출생 능력치 초기화·유품 회수 시 수량 보존', () => {
    const { sim, adv } = makeSim();
    sim.spawn(1, 'a', 'busan', 'soldier'); sim.spawn(2, 'b', 'busan', 'unemployed');
    const c = ch(sim, 1);
    (c.skills as any).endurance = { lv: 4, xp: 500 }; c.skills.driving = { lv: 3, xp: 200 } as any;
    const eqN = Object.values(c.equip).filter(Boolean).length;
    const l0 = ledger(sim);
    sim.damage(1, 1e6, 'environment');
    const d = [...sim.core.drops.values()][0];
    place(sim, 2, d.x + 0.5, d.y);
    sim.handleAction(2, { k: 'search', box: { t: 'd', id: d.id } });
    sim.handleAction(2, { k: 'takeAll', box: { t: 'd', id: d.id } });
    const l1 = ledger(sim);
    assert(!sameTot(l0.tot, l1.tot).length && !l1.dup.length, `원장 ${sameTot(l0.tot, l1.tot)}`);
    adv(BAL.respawn.respawnSec + 0.5);
    const r = sim.spawn(1, 'a', 'busan', 'farmer');
    const c2 = ch(sim, 1);
    const lv = Object.entries(c2.skills).filter(([k, s]: any) => s.lv > (k === 'survival' ? 2 : 1));
    assert(r.ok && !lv.length, `초기화 안 됨 ${JSON.stringify(lv)}`);
    assert(c2.alive && c2.hp > 0, '재출생 상태');
    return `장착 ${eqN}개 포함 유품 회수 후 원장 동일, 재출생 숙련도 초기화`;
  });

  test('같은 틱 여러 피해(환경+NPC+출혈)로 사망: death·유품·경험치 처리 1회', () => {
    const { sim } = makeSim();
    sim.spawn(1, 'a', 'busan', 'soldier');
    sim.addBleed(1, 50);
    const l0 = ledger(sim);
    sim.damage(1, 60, 'environment');
    sim.damage(1, 60, 'npc' as any);
    sim.damage(1, 60, 'bleed' as any);
    sim.tick(0.05);
    const l1 = ledger(sim);
    const deaths = sim.drainEvents().filter(e => e.msg.t === 'death').length;
    assert(deaths === 1 && sim.core.drops.size === 1, `death ${deaths}, 유품 ${sim.core.drops.size}`);
    assert(!sameTot(l0.tot, l1.tot).length && !l1.dup.length, '원장');
    return `death 1회, 유품 1개, 원장 동일`;
  });

  test('NPC 과밀: 좀비 30마리가 정지한 생존자를 20초 추적해도 한 점에 겹치지 않음', () => {
    const { sim, adv } = makeSim3({ npcs: true, ambient: false });
    const npcs = (sim as any).npcs;
    sim.spawn(1, 'P', 'busan', 'athlete'); const c = ch(sim, 1); c.x = 70.5; c.y = 45.5;
    for (let k = 0; k < 30; k++) { const a = k / 30 * Math.PI * 2; npcs.spawn('zombie', 70.5 + Math.cos(a) * 10, 45.5 + Math.sin(a) * 10, { force: true }); }
    let worst = { pairs: 0, maxNear: 0 }, minD = 99;
    for (let t = 0; t < 20; t++) {
      adv(1, () => { c.gotInput = true; c.hp = 100; c.infection = 0; c.food = 100; c.water = 100; });
      const L = [...npcs.npcs.values()].filter((n: any) => !n.dead);
      let pairs = 0, maxNear = 0;
      for (const a of L) { let near = 0; for (const b of L) if (a !== b && Math.hypot(a.x - b.x, a.y - b.y) < 0.35) near++; maxNear = Math.max(maxNear, near); pairs += near; }
      for (const a of L) minD = Math.min(minD, Math.hypot(a.x - c.x, a.y - c.y));
      if (pairs / 2 > worst.pairs) worst = { pairs: pairs / 2, maxNear };
    }
    assert(worst.pairs <= 3 && worst.maxNear <= 2, `겹침 ${JSON.stringify(worst)}`);
    assert(minD < 2, `추적 안 함(최소 거리 ${minD})`);
    return `최악 겹친 쌍 ${worst.pairs}, 한 좀비 주변 최대 ${worst.maxNear}, 생존자 최소 거리 ${minD.toFixed(2)}`;
  });

  return out;
}

if (/phase35\.test\.js$/.test(process.argv[1] ?? '')) {
  const res = phase35Tests();
  let fail = 0;
  for (const r of res) { if (!r.ok) fail++; console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`); }
  console.log(`\nPhase 3.5 단위 테스트: ${res.length - fail}/${res.length} 통과`);
  process.exit(fail ? 1 : 0);
}
