// Phase 3.5 7절: 복합 재난 전·중·후 서울 진입로·제주 탈출 경로 회귀 검사 (실제 지도).
// 지진·홍수(서울) + 산사태(남양주) + 쓰나미(부산) + 태풍(제주) + 교통 마비(대전)를 동시에 일으킨 뒤
//   - 재난 중: 경로 상태를 기록(일시 차단은 허용)
//   - 재난 종료 + 응급 복구 시간 경과 후: 4개 도시 → 서울 게이트 차량 경로와 제주 선박 탈출이 모두 다시 가능해야 한다
//   - 영구 손상 칸은 모두 도보 가능해야 한다
// 사용: node dist/tools/routeRegression.js [seed...]   (기본 12345 20261203 4242)
import { World } from '../server/world/World';
import { GameSim } from '../server/game/GameSim';
import { TILES } from '../shared/tiles';
import { DCFG } from '../server/disaster/config';
import { DISASTERS } from '../server/data';
import { measureRoutes, jejuEscape } from '../tests/world.test';
import { reachableContainers } from '../server/world/access';

/** 재난 지역 시장·마트·편의점 접근: 특산품 보장 상자 도달 여부 + 대체 파밍(도달 가능한 식료품 판매 건물 수) */
const SHOPS = ['market', 'mart', 'convenience'];
function shopAccess(w: World, regions: string[]) {
  const reach = reachableContainers(w.gen);
  return regions.map(rid => {
    const cs = w.gen.containers.filter(c => c.region === rid);
    const spec = cs.find(c => c.specialty);
    const shops = new Set(cs.filter(c => SHOPS.includes(c.btype) && reach.ok.has(c.id)).map(c => c.building));
    const hasSpec = !!w.gen.regions.find(r => r.def.id === rid)?.def.specialty;
    return { rid, hasSpec, specOk: !hasSpec || (!!spec && reach.ok.has(spec.id)), shops: shops.size };
  });
}
const fmtShop = (a: ReturnType<typeof shopAccess>) => a.map(r => `${r.rid} 특산품 ${!r.hasSpec ? '해당 없음' : r.specOk ? 'O' : 'X'}·판매 건물 ${r.shops}`).join(', ');
const HIT = ['busan', 'seoul', 'namyangju', 'daejeon'];

const COMBO: [string, string, number][] = [
  ['earthquake', 'seoul', 40], ['flood', 'seoul', 60], ['landslide', 'namyangju', 30],
  ['tsunami', 'busan', 60], ['typhoon', 'jeju', 60], ['traffic', 'daejeon', 40], ['landslide', 'gangneung', 30],
];

async function one(seed: number) {
  const w = await World.create(seed);
  let now = 0;
  const sim = new GameSim(w, { seed, practice: false, now: () => now, disasters: true });
  const mgr = sim.disasters!;
  const adv = (sec: number) => { for (let i = 0; i < sec * 20; i++) { now += 0.05; sim.tick(0.05); } };
  const fmt = (rs: ReturnType<typeof measureRoutes>) => rs.map(r => `${r.from} ${r.tiles === null ? '차단' : r.tiles + '칸'}`).join(', ');
  const before = measureRoutes(w), jBefore = jejuEscape(w), sBefore = shopAccess(w, HIT);
  const made = COMBO.map(([id, region, dur]) => { const p = mgr.placeFor(DISASTERS[id], region); return mgr.create(id, { region, x: p?.[0], y: p?.[1], warn: 2, dur, mag: 3, forced: true }); }).filter(Boolean);
  adv(25);
  const during = measureRoutes(w), jDuring = jejuEscape(w), sDuring = shopAccess(w, HIT);
  const c1 = mgr.mut.counts();
  adv(70);
  for (const d of mgr.list.filter(x => !x.ended)) mgr.end(d);
  adv(DCFG.limits.repairSec[1] + 10);
  const after = measureRoutes(w), jAfter = jejuEscape(w), sAfter = shopAccess(w, HIT);
  const c2 = mgr.mut.counts();
  let badPerm = 0;
  for (const [, t] of mgr.mut.perm) if (!TILES[t].walk) badPerm++;
  const rows: [string, boolean, string][] = [];
  rows.push([`[${seed}] 재난 전 서울 게이트 경로 4곳·제주 탈출`, before.every(r => r.tiles !== null) && jBefore.ok, `${fmt(before)} / ${jBefore.detail ?? ""}`]);
  rows.push([`[${seed}] 복합 재난 ${made.length}건 발생 중 (기록용, 일시 차단 허용)`, made.length === COMBO.length, `${fmt(during)} / 제주 ${jDuring.ok ? '가능' : '불가'} / 침수 ${c1.flood + c1.shallow}·화재 ${c1.fire}·도로 손상 ${c1.road}·영구 ${c1.perm}`]);
  rows.push([`[${seed}] 재난 종료+복구 후 일시 통행 제한 해제 (침수·화재·도로 손상 0)`, c2.flood + c2.shallow + c2.fire + c2.road === 0, `침수 ${c2.flood + c2.shallow}, 화재 ${c2.fire}, 도로 손상 ${c2.road}, 영구 ${c2.perm}`]);
  rows.push([`[${seed}] 재난 후 서울 진입 경로 4곳 모두 재개`, after.every(r => r.tiles !== null), fmt(after)]);
  rows.push([`[${seed}] 재난 후 제주 선박 탈출 가능`, jAfter.ok, jAfter.detail ?? ""]);
  rows.push([`[${seed}] 재난 중 피해 지역 대체 파밍(도달 가능한 판매 건물 ≥1)`, sDuring.every(r => r.shops >= 1), `전 ${fmtShop(sBefore)} / 중 ${fmtShop(sDuring)}`]);
  rows.push([`[${seed}] 재난 후 특산품 보장 상자 도보 접근 복구`, sAfter.every(r => r.specOk) && sAfter.every((r, i) => r.shops >= sBefore[i].shops - 1), fmtShop(sAfter)]);
  rows.push([`[${seed}] 영구 손상 칸 모두 도보 가능`, badPerm === 0, `영구 ${c2.perm}칸 중 도보 불가 ${badPerm}`]);
  return rows;
}

(async () => {
  const seeds = process.argv.slice(2).map(Number).filter(Number.isFinite);
  let fail = 0;
  for (const s of seeds.length ? seeds : [12345, 20261203, 4242]) for (const [n, ok, d] of await one(s)) { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}  — ${d}`); }
  process.exit(fail ? 1 : 0);
})();
