// Phase 2.5-A: 지역별 필수 시설·컨테이너 실제 접근성 검사.
// 서버 이동(moveCircle/blockedAt, PLAYER_RADIUS)과 상자 조사 조건(거리 ≤ reach, lineClear)을 그대로 써서
// "출생점에서 걸어서 가 조사할 수 있는 컨테이너"만 센다.
// 사용: node dist/tools/facilityCheck.js [seed...]   (SK_REAL_MAP=0 이면 절차 생성)  --json out.json
import fs from 'node:fs';
import { generateMap, MapGen } from '../server/world/gen';
import { reachableContainers, REQUIRED_KINDS, facilityKindsOf } from '../server/world/access';

export interface RegionReport {
  id: string; name: string; buildings: number; containers: number; reachable: number;
  kinds: Record<string, number>; // 필수 시설 종류별 "접근 가능한 컨테이너가 있는 건물" 수
  specialtyBuildings: number; // 접근 가능한 컨테이너가 있는 시장·마트 수
  specialtyGuaranteed: number; // 특산품 보장 컨테이너(접근 가능) 수
  missing: string[];
}

export function checkMap(m: MapGen): { reports: RegionReport[]; unreachableIds: number[] } {
  const reach = reachableContainers(m);
  const reports: RegionReport[] = [];
  for (const rg of m.regions) {
    const bs = m.buildings.filter(b => b.region === rg.def.id);
    const cs = m.containers.filter(c => c.region === rg.def.id);
    const okB = new Set(cs.filter(c => reach.ok.has(c.id)).map(c => c.building));
    const kinds: Record<string, number> = {};
    for (const k of REQUIRED_KINDS) kinds[k] = 0;
    for (const b of bs) if (okB.has(b.id)) for (const k of facilityKindsOf(b.type)) kinds[k] = (kinds[k] || 0) + 1;
    const missing: string[] = REQUIRED_KINDS.filter(k => !kinds[k]);
    const specB = bs.filter(b => (b.type === 'market' || b.type === 'mart') && okB.has(b.id)).length;
    const specG = cs.filter(c => (c as any).specialty && reach.ok.has(c.id)).length;
    if (rg.def.specialty && !specG) missing.push('특산품 보장 컨테이너');
    reports.push({ id: rg.def.id, name: rg.def.name, buildings: bs.length, containers: cs.length, reachable: cs.filter(c => reach.ok.has(c.id)).length, kinds, specialtyBuildings: specB, specialtyGuaranteed: specG, missing });
  }
  return { reports, unreachableIds: reach.bad };
}

if (/facilityCheck\.(js|ts)$/.test(process.argv[1] || '')) {
  const args = process.argv.slice(2);
  const ji = args.indexOf('--json');
  const jsonOut = ji >= 0 ? args.splice(ji, 2)[1] : null;
  const seeds = args.length ? args.map(Number) : [12345];
  const all: any[] = [];
  let fail = 0;
  for (const seed of seeds) {
    const m = generateMap(seed);
    const t0 = Date.now();
    const { reports, unreachableIds } = checkMap(m);
    const total = m.containers.length;
    console.log(`\n## seed=${seed} source=${m.source} 건물=${m.buildings.length} 컨테이너=${total} 접근불가=${unreachableIds.length} (검사 ${Date.now() - t0}ms, 생성 ${m.genMs}ms)`);
    if (m.stats?.facilities?.length) console.log('필수 시설 보충 로그:', m.stats.facilities.join(' / '));
    console.log('| 지역 | 건물 | 컨테이너 | 접근 가능 | 식량 | 시장·마트 | 의료 | 장비 | 주유·차량 | 특산품 보장 | 판정 |');
    console.log('|---|---|---|---|---|---|---|---|---|---|---|');
    for (const r of reports) {
      if (r.missing.length) fail++;
      console.log(`| ${r.name} | ${r.buildings} | ${r.containers} | ${r.reachable} | ${r.kinds.food} | ${r.kinds.market} | ${r.kinds.medical} | ${r.kinds.gear} | ${r.kinds.fuel} | ${r.specialtyGuaranteed} | ${r.missing.length ? '**부족: ' + r.missing.join(', ') + '**' : '충분'} |`);
    }
    all.push({ seed, source: m.source, buildings: m.buildings.length, containers: total, unreachable: unreachableIds.length, unreachableIds: unreachableIds.slice(0, 200), reports, facilityLog: m.stats?.facilities ?? [] });
  }
  if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(all, null, 1));
  console.log(fail ? `\nFAIL 필수 시설 부족 지역 ${fail}곳` : '\nPASS 모든 지역 필수 시설 충족');
  process.exit(fail ? 1 : 0);
}
