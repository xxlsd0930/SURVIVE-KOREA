// JSON 설정 데이터 로더. 지역/아이템/차량/NPC/재난/지리 데이터는 모두 data/*.json 에서 읽는다.
import fs from 'node:fs';
import path from 'node:path';

// 데이터 폴더 탐색: SK_ROOT → 실행 파일 위치에서 위로 올라가며 data/regions.json 이 있는 폴더 → 현재 작업 폴더
function findRoot(): string {
  if (process.env.SK_ROOT) return process.env.SK_ROOT;
  let dir = __dirname;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'data', 'regions.json'))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}
export const ROOT_DIR = findRoot();
export const DATA_DIR = path.join(ROOT_DIR, 'data');
const load = (f: string) => JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));

export interface RegionDef {
  id: string; name: string; lon: number; lat: number; radius: number; style: 'grid' | 'dense' | 'busan' | 'island';
  difficulty: number; danger: number; resource: number; vehicleDifficulty: number; specialty: string | null;
  tags: string[]; hazardBias: Record<string, number>; desc: string;
}
export interface ItemDef {
  id: string; name: string; cat: string; grade: string; w: number; stack: number; region?: string;
  use?: { hunger?: number; thirst?: number; hp?: number; stamina?: number; fatigue?: number; infection?: number; bleedStop?: boolean; temp?: number; buff?: { type: string; sec: number; v: number } };
  weapon?: { dmg: number; range: number; cd: number; ammo?: string; wear?: number; spread?: number; pellets?: number; bleed?: number; throw?: string };
  armor?: { slot: 'body' | 'head'; def: number; warmth: number; filter?: boolean };
  passive?: { carry?: number; light?: number; radio?: number; rest?: number };
}
export interface RecipeDef { id: string; name: string; kind?: string; in: { id: string; q: number }[]; out: { id: string; q: number } | null }
export interface BuildingDef { name: string; label: string; size: [number, number][]; containers: [number, number]; rolls: [number, number]; loot: [string, number, number, number][] }
export interface VehicleDef { id: string; name: string; speed: number; accel: number; turn: number; fuelMax: number; fuelUse: number; hp: number; trunk: number; seats: number; offroad: number; len: number; wid: number; color: string; mode: 'drive' | 'boat'; loot?: string[] }
export interface NpcDef { id: string; name: string; ai: string; hp: number; speed: number; nightSpeed?: number; dmg?: number; range?: number; cd?: number; sight: number; nightSight?: number; infect?: number; kind: 'z' | 'n'; hostile?: boolean; gun?: number; gunDmg?: number; gunRange?: number; armor?: number; radius?: number; drops: [string, number, number, number][] }
export interface DisasterEffect { type: string; [k: string]: any }
export interface DisasterDef {
  id: string; name: string; kind: 'natural' | 'catastrophe'; color: string; weight: number; minTime: number; global?: boolean;
  tagMul?: Record<string, number>; requireTags?: string[]; radius: [number, number]; warn: [number, number]; dur: [number, number];
  alert: { type: string; text: string }; effects: DisasterEffect[]; chains?: { id: string; chance: number; delay: number }[];
}
export interface GeoData {
  land: { name: string; pts: [number, number][] }[];
  rivers: { name: string; w: number; pts: [number, number][] }[];
  highways: { name: string; via: (string | [number, number])[]; type?: string }[];
  airports: { name: string; lon: number; lat: number; len: number; dir: 'h' | 'v' }[];
  military: { name: string; lon: number; lat: number; armed: boolean }[];
  industrial: { name: string; lon: number; lat: number; r: number }[];
  towns: [number, number, string][];
}

export const REGIONS: RegionDef[] = load('regions.json').regions;
const itemsJson = load('items.json');
export const ITEMS: Record<string, ItemDef> = Object.fromEntries(itemsJson.items.map((i: ItemDef) => [i.id, i]));
export const RECIPES: RecipeDef[] = itemsJson.recipes;
const lootJson = load('loot.json');
export const BUILDINGS: Record<string, BuildingDef> = lootJson.buildings;
export const CITY_MIX: Record<string, Record<string, number>> = lootJson.cityMix;
export const REQUIRED_BUILDINGS: string[] = lootJson.required;
const vehJson = load('vehicles.json');
export const VEHICLES: Record<string, VehicleDef> = Object.fromEntries(vehJson.vehicles.map((v: VehicleDef) => [v.id, v]));
export const VEHICLE_SPAWN: Record<string, Record<string, number>> = vehJson.spawn;
export const NPCS: Record<string, NpcDef> = Object.fromEntries(load('npcs.json').npcs.map((n: NpcDef) => [n.id, n]));
export const DISASTERS: Record<string, DisasterDef> = Object.fromEntries(load('disasters.json').disasters.map((d: DisasterDef) => [d.id, d]));
export const GEO: GeoData = load('geo.json');
/** Phase 2.5: 월드 생성 밸런스 (서울 잔해 등). 파일이 없으면 기본값 */
export interface WorldGenConfig {
  seoulWrecks: {
    target: number; maxAttempts: number; radiusMul: number; coreRadius: number; coreProb: number; midProb: number; outerProb: number;
    accidentChance: number; accidentCoreChance: number; carsPerGroup: [number, number]; accidentCars: [number, number]; laneMin: number; neighborCityMul: number;
    ring: { enabled: boolean; radius: number; neighborKeep: number; openingsDeg: number[]; openingHalf: number; checkpointCars: number };
  };
}
export const WORLDGEN: WorldGenConfig = (() => {
  const dflt: WorldGenConfig = { seoulWrecks: { target: 500, maxAttempts: 120000, radiusMul: 1.35, coreRadius: 0.55, coreProb: 0.9, midProb: 0.45, outerProb: 0.12, accidentChance: 0.3, accidentCoreChance: 0.55, carsPerGroup: [1, 2], accidentCars: [2, 4], laneMin: 3, neighborCityMul: 1, ring: { enabled: true, radius: 100, neighborKeep: 0.6, openingsDeg: [110, 200, 250], openingHalf: 10, checkpointCars: 4 } } };
  try { const j = load('worldgen.json'); return { seoulWrecks: { ...dflt.seoulWrecks, ...(j.seoulWrecks || {}), ring: { ...dflt.seoulWrecks.ring, ...(j.seoulWrecks?.ring || {}) } } }; } catch { return dflt; }
})();

// 데이터 무결성 검사 (잘못된 참조를 조기에 발견)
export function validateData(): string[] {
  const errs: string[] = [];
  for (const r of REGIONS) if (r.specialty && !ITEMS[r.specialty]) errs.push(`region ${r.id}: unknown specialty ${r.specialty}`);
  for (const [bid, b] of Object.entries(BUILDINGS)) for (const [id] of b.loot) if (id !== '@SPECIALTY' && !ITEMS[id]) errs.push(`building ${bid}: unknown item ${id}`);
  for (const rc of RECIPES) { for (const i of rc.in) if (!ITEMS[i.id]) errs.push(`recipe ${rc.id}: ${i.id}`); if (rc.out && !ITEMS[rc.out.id]) errs.push(`recipe ${rc.id}: out ${rc.out.id}`); }
  for (const n of Object.values(NPCS)) for (const [id] of n.drops) if (!ITEMS[id]) errs.push(`npc ${n.id}: drop ${id}`);
  for (const d of Object.values(DISASTERS)) for (const c of d.chains || []) if (!DISASTERS[c.id]) errs.push(`disaster ${d.id}: chain ${c.id}`);
  for (const d of Object.values(DISASTERS)) for (const e of d.effects) if (e.type === 'spawn' && !NPCS[e.npc]) errs.push(`disaster ${d.id}: npc ${e.npc}`);
  for (const h of GEO.highways) for (const v of h.via) if (typeof v === 'string' && !REGIONS.find(r => r.id === v)) errs.push(`highway ${h.name}: ${v}`);
  for (const v of Object.values(VEHICLES)) for (const id of v.loot || []) if (!ITEMS[id]) errs.push(`vehicle ${v.id}: loot ${id}`);
  return errs;
}
