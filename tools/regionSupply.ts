// 출생 지역별 파밍 가능성 검증 (Phase 2-A).
// 각 지역의 출생점 반경 안에 식량·의료·장비 시설, 컨테이너, 차량이 충분한지 표로 출력한다.
// 사용: node dist/tools/regionSupply.js [seed]   (기본: 실제 지도, SK_REAL_MAP=0 이면 절차 생성)
import { generateMap, MapGen } from '../server/world/gen';
import { MAP_SCALE as S } from '../shared/constants';

const FOOD = new Set(['convenience', 'mart', 'market', 'house', 'apartment', 'farmhouse', 'warehouse', 'port_wh']);
const MED = new Set(['hospital', 'convenience', 'lab']);
const GEAR = new Set(['police', 'military', 'factory', 'gas', 'warehouse']);

export interface SupplyRow { id: string; name: string; buildings: number; food: number; med: number; gear: number; hospital: number; police: number; gas: number; containers: number; vehicles: number; ok: boolean; why: string[] }

/** 출생점들의 중심에서 반경 R(기본 70*S 타일) 안을 센다 */
export function regionSupply(m: MapGen, R = 70 * S): SupplyRow[] {
  const rows: SupplyRow[] = [];
  for (const rg of m.regions) {
    const pts = rg.spawnPts.length ? rg.spawnPts : [[rg.cx, rg.cy] as [number, number]];
    const near = (x: number, y: number) => pts.some(([px, py]) => Math.hypot(px - x, py - y) <= R);
    const bs = m.buildings.filter(b => near(b.x + b.w / 2, b.y + b.h / 2));
    const cnt = (set: Set<string>) => bs.filter(b => set.has(b.type)).length;
    const one = (t: string) => bs.filter(b => b.type === t).length;
    const containers = m.containers.filter(c => near(c.x, c.y)).length;
    const vehicles = m.vehicles.filter(v => v.type !== 'boat' && near(v.x, v.y)).length;
    const row: SupplyRow = { id: rg.def.id, name: rg.def.name, buildings: bs.length, food: cnt(FOOD), med: cnt(MED), gear: cnt(GEAR), hospital: one('hospital'), police: one('police'), gas: one('gas'), containers, vehicles, ok: true, why: [] };
    if (row.food < 4) row.why.push('식량시설<4');
    if (row.med < 2) row.why.push('의료<2');
    if (row.gear < 2) row.why.push('장비<2');
    if (row.containers < 15) row.why.push('컨테이너<15');
    if (row.vehicles < 3) row.why.push('차량<3');
    row.ok = row.why.length === 0;
    rows.push(row);
  }
  return rows;
}

if (/regionSupply\.(js|ts)$/.test(process.argv[1] || '')) {
  const seed = Number(process.argv[2] || 12345);
  const m = generateMap(seed);
  console.log(`source=${m.source} seed=${seed} 건물=${m.buildings.length} 컨테이너=${m.containers.length} 차량=${m.vehicles.length} 생성=${m.genMs}ms`);
  console.log('| 지역 | 건물 | 식량 | 의료 | 장비 | 병원 | 경찰 | 주유 | 컨테이너 | 차량 | 판정 |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const r of regionSupply(m)) console.log(`| ${r.name} | ${r.buildings} | ${r.food} | ${r.med} | ${r.gear} | ${r.hospital} | ${r.police} | ${r.gas} | ${r.containers} | ${r.vehicles} | ${r.ok ? '충분' : '부족: ' + r.why.join(', ')} |`);
}
