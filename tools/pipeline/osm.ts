// OSM PBF → 게임에 필요한 요소만 추출 (3패스, 메모리 절약형)
//  패스 A: 관계(relation) — 수계·토지이용 멀티폴리곤의 멤버 way id 수집
//  패스 B: way — 필요한 way 만 골라 참조 노드 id 를 큰 typed array 에 적재
//  패스 C: node — 필요한 노드 좌표만 저장(정렬 배열 + 이진탐색), 태그 노드(지명·봉우리·시설) 수집
// 군사시설(landuse=military, military=*)은 지시서 5절(민감 시설 가상화)에 따라 추출하지 않고 개수만 센다.
import { scanPbf, OsmWay, OsmRelation } from './pbf';
import { joinRings } from './vector';

export type RoadClass = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'minor';
export interface Road { cls: RoadClass; hw: string; bridge: boolean; tunnel: boolean; name?: string; ref?: string; pts: number[][] }
export interface Area { kind: string; name?: string; rings: number[][][] } // rings[0]=외곽 (경위도)
export interface Poi { kind: string; name?: string; lon: number; lat: number; src: 'node' | 'way' }
export interface Place { kind: string; name: string; nameKo?: string; pop?: number; lon: number; lat: number }
export interface Peak { name?: string; ele: number; lon: number; lat: number }
export interface OsmExtract {
  bbox: [number, number, number, number] | null;
  roads: Road[]; waterLines: { kind: string; name?: string; pts: number[][] }[]; areas: Area[];
  coastRings: number[][][]; coastOpenChains: number; buildings: { lon: Float32Array; lat: Float32Array; kind: Uint8Array; kinds: string[] };
  pois: Poi[]; places: Place[]; peaks: Peak[];
  stats: Record<string, number>;
}
export interface ExtractOptions { minorRoads?: boolean; buildings?: 'none' | 'first' | 'full'; log?: (m: string) => void }

const ROAD_CLASS: Record<string, RoadClass> = {
  motorway: 'motorway', motorway_link: 'motorway', trunk: 'trunk', trunk_link: 'trunk', primary: 'primary', primary_link: 'primary',
  secondary: 'secondary', secondary_link: 'secondary', tertiary: 'tertiary', tertiary_link: 'tertiary',
  unclassified: 'minor', residential: 'minor', living_street: 'minor',
};
const AREA_KIND = (t: Record<string, string>): string | null => {
  if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin') return 'water';
  if (t.natural === 'wetland') return 'wetland';
  if (t.landuse === 'forest' || t.natural === 'wood' || t.natural === 'scrub') return 'forest';
  if (t.landuse === 'farmland' || t.landuse === 'meadow' || t.landuse === 'orchard' || t.landuse === 'vineyard' || t.landuse === 'farmyard') return 'farm';
  if (t.landuse === 'residential') return 'residential';
  if (t.landuse === 'commercial' || t.landuse === 'retail') return 'commercial';
  if (t.landuse === 'industrial') return 'industrial';
  if (t.natural === 'beach' || t.natural === 'sand') return 'beach';
  if (t.aeroway === 'aerodrome') return 'airport';
  return null;
};
const POI_KIND = (t: Record<string, string>): string | null => {
  if (t.amenity === 'hospital' || t.amenity === 'clinic') return 'hospital';
  if (t.amenity === 'police') return 'police';
  if (t.amenity === 'fire_station') return 'fire_station';
  if (t.amenity === 'fuel') return 'gas';
  if (t.amenity === 'school' || t.amenity === 'university') return 'school';
  if (t.amenity === 'marketplace') return 'market';
  if (t.amenity === 'pharmacy') return 'pharmacy';
  if (t.shop === 'convenience') return 'convenience';
  if (t.shop === 'supermarket' || t.shop === 'mall' || t.shop === 'department_store') return 'mart';
  if (t.aeroway === 'aerodrome') return 'airport';
  if (t.harbour === 'yes' || t.landuse === 'port' || t.industrial === 'port') return 'port';
  if (t.amenity === 'ferry_terminal') return 'ferry';
  return null;
};
const isMilitary = (t: Record<string, string>) => t.landuse === 'military' || !!t.military;
const BUILDING_KINDS = ['yes', 'house', 'apartments', 'residential', 'commercial', 'retail', 'industrial', 'school', 'hospital', 'other'];

/** 성장형 Float64 배열 (노드 id 저장) */
class Grow {
  a = new Float64Array(1 << 16); n = 0;
  push(v: number) { if (this.n === this.a.length) { const b = new Float64Array(this.a.length * 2); b.set(this.a); this.a = b; } this.a[this.n++] = v; }
  view() { return this.a.subarray(0, this.n); }
}

export function extractOsm(path: string, opt: ExtractOptions = {}): OsmExtract {
  const log = opt.log ?? (() => {});
  const bmode = opt.buildings ?? 'first';
  const stats: Record<string, number> = {};
  const inc = (k: string, n = 1) => { stats[k] = (stats[k] || 0) + n; };
  let bbox: OsmExtract['bbox'] = null;

  // ---------- 패스 A: 관계 ----------
  log('패스 A: 관계');
  const relWays = new Map<number, { rel: number; role: string }[]>();
  const rels: { id: number; kind: string; name?: string; members: { ref: number; role: string }[] }[] = [];
  scanPbf(path, {
    header: b => { bbox = b; },
    relation: (r: OsmRelation) => {
      if (r.tags.type !== 'multipolygon') return;
      if (isMilitary(r.tags)) { inc('excluded_military'); return; }
      const kind = AREA_KIND(r.tags); if (!kind) return;
      const members = r.members.filter(m => m.type === 'way').map(m => ({ ref: m.ref, role: m.role || 'outer' }));
      rels.push({ id: r.id, kind, name: r.tags['name:ko'] || r.tags.name, members });
      for (const m of members) { const a = relWays.get(m.ref); a ? a.push({ rel: r.id, role: m.role }) : relWays.set(m.ref, [{ rel: r.id, role: m.role }]); }
    },
  });
  inc('multipolygons', rels.length);

  // ---------- 패스 B: way ----------
  log('패스 B: way');
  const refs = new Grow();
  type WRec = { kind: 'road' | 'wline' | 'area' | 'coast' | 'building' | 'poi' | 'member'; o: number; n: number; tags: Record<string, string>; id: number };
  const wrecs: WRec[] = [];
  const memberRefs = new Map<number, [number, number]>(); // way id → [offset,n]
  const bIds = new Grow(), bKind = new Grow();
  const keep = (w: OsmWay, kind: WRec['kind'], only?: 'first') => {
    const o = refs.n;
    if (only === 'first') refs.push(w.refs[0]); else for (const r of w.refs) refs.push(r);
    const slim: Record<string, string> = {};
    for (const k of ['highway', 'bridge', 'tunnel', 'name', 'name:ko', 'ref', 'waterway', 'natural', 'landuse', 'building', 'amenity', 'shop', 'aeroway', 'harbour', 'layer']) if (w.tags[k]) slim[k] = w.tags[k];
    const rec: WRec = { kind, o, n: refs.n - o, tags: slim, id: w.id };
    wrecs.push(rec);
    return rec;
  };
  scanPbf(path, {
    way: (w: OsmWay) => {
      if (relWays.has(w.id)) { const r = keep(w, 'member'); memberRefs.set(w.id, [r.o, r.n]); }
      const t = w.tags;
      if (isMilitary(t)) { inc('excluded_military'); return; }
      if (t.highway) {
        const cls = ROAD_CLASS[t.highway];
        if (cls && (cls !== 'minor' || opt.minorRoads)) { keep(w, 'road'); inc('roads'); }
        else if (cls === 'minor') inc('roads_minor_skipped');
      }
      if (t.waterway === 'river' || t.waterway === 'canal') { keep(w, 'wline'); inc('waterways'); }
      if (t.natural === 'coastline') { keep(w, 'coast'); inc('coastline_ways'); }
      const closed = w.refs.length > 3 && w.refs[0] === w.refs[w.refs.length - 1];
      if (closed && AREA_KIND(t)) { keep(w, 'area'); inc('areas'); }
      if (t.building && bmode !== 'none') {
        // 대한민국 OSM 건물은 수백만 개 → 'first' 모드는 레코드 객체 없이 typed array에만 저장 (메모리 절약)
        if (bmode === 'first') { bIds.push(w.refs[0]); refs.push(w.refs[0]); const ki = BUILDING_KINDS.indexOf(t.building); bKind.push(ki < 0 ? BUILDING_KINDS.length - 1 : ki); }
        else keep(w, 'building');
        inc('buildings');
      }
      if (POI_KIND(t)) { keep(w, 'poi'); inc('poi_ways'); }
    },
  });
  log(`  way 참조 노드 ${refs.n.toLocaleString()}개`);

  // 필요한 노드 id 정렬·중복 제거
  const need = Float64Array.from(refs.view()).sort();
  let u = 0;
  for (let i = 0; i < need.length; i++) if (i === 0 || need[i] !== need[u - 1]) need[u++] = need[i];
  const ids = need.subarray(0, u);
  const lat = new Int32Array(u).fill(-2147483648), lon = new Int32Array(u);

  // ---------- 패스 C: node ----------
  log(`패스 C: node (필요 ${u.toLocaleString()}개)`);
  const pois: Poi[] = [], places: Place[] = [], peaks: Peak[] = [];
  const find = (id: number) => { let a = 0, b = u - 1; while (a <= b) { const m = (a + b) >> 1; const v = ids[m]; if (v === id) return m; if (v < id) a = m + 1; else b = m - 1; } return -1; };
  scanPbf(path, {
    node: (id, la, lo, tags) => {
      const k = find(id);
      if (k >= 0) { lat[k] = Math.round(la * 1e7); lon[k] = Math.round(lo * 1e7); }
      if (!tags) return;
      if (isMilitary(tags)) { inc('excluded_military'); return; }
      const pk = POI_KIND(tags);
      if (pk) { pois.push({ kind: pk, name: tags['name:ko'] || tags.name, lon: lo, lat: la, src: 'node' }); inc('poi_nodes'); }
      if (tags.place && ['city', 'town', 'village'].includes(tags.place) && (tags.name || tags['name:ko'])) {
        places.push({ kind: tags.place, name: tags.name || tags['name:ko'], nameKo: tags['name:ko'], pop: tags.population ? Number(tags.population) || undefined : undefined, lon: lo, lat: la });
      }
      if (tags.natural === 'peak' && tags.ele && !Number.isNaN(parseFloat(tags.ele))) peaks.push({ name: tags['name:ko'] || tags.name, ele: parseFloat(tags.ele), lon: lo, lat: la });
    },
  });
  const coord = (id: number): number[] | null => { const k = find(id); return k < 0 || lat[k] === -2147483648 ? null : [lon[k] / 1e7, lat[k] / 1e7]; };
  const ptsOf = (o: number, n: number) => { const out: number[][] = []; const a = refs.a; for (let i = o; i < o + n; i++) { const c = coord(a[i]); if (c) out.push(c); else inc('missing_node_refs'); } return out; };

  // ---------- 조립 ----------
  log('조립');
  const roads: Road[] = [], waterLines: OsmExtract['waterLines'] = [], areas: Area[] = [];
  const coastChains: number[][] = [];
  const bl: number[] = [], bt: number[] = [], bk: number[] = [];
  for (const w of wrecs) {
    const t = w.tags;
    if (w.kind === 'road') roads.push({ cls: ROAD_CLASS[t.highway], hw: t.highway, bridge: !!t.bridge && t.bridge !== 'no', tunnel: !!t.tunnel && t.tunnel !== 'no', name: t['name:ko'] || t.name, ref: t.ref, pts: ptsOf(w.o, w.n) });
    else if (w.kind === 'wline') waterLines.push({ kind: t.waterway, name: t['name:ko'] || t.name, pts: ptsOf(w.o, w.n) });
    else if (w.kind === 'area') areas.push({ kind: AREA_KIND(t)!, name: t['name:ko'] || t.name, rings: [ptsOf(w.o, w.n)] });
    else if (w.kind === 'coast') coastChains.push(Array.from(refs.a.subarray(w.o, w.o + w.n)));
    else if (w.kind === 'building') {
      const p = bmode === 'full' ? centroidOf(ptsOf(w.o, w.n)) : coord(refs.a[w.o]);
      if (!p) continue;
      bl.push(p[0]); bt.push(p[1]);
      const ki = BUILDING_KINDS.indexOf(t.building); bk.push(ki < 0 ? BUILDING_KINDS.length - 1 : ki);
    } else if (w.kind === 'poi') {
      const c = centroidOf(ptsOf(w.o, w.n)); if (c) pois.push({ kind: POI_KIND(t)!, name: t['name:ko'] || t.name, lon: c[0], lat: c[1], src: 'way' });
    }
  }
  if (bmode === 'first') {
    const ia = bIds.view(), ka = bKind.view();
    for (let i = 0; i < ia.length; i++) { const p = coord(ia[i]); if (!p) { inc('missing_node_refs'); continue; } bl.push(p[0]); bt.push(p[1]); bk.push(ka[i]); }
  }
  // 멀티폴리곤
  for (const r of rels) {
    const outer = r.members.filter(m => m.role !== 'inner'), inner = r.members.filter(m => m.role === 'inner');
    const chain = (ms: typeof outer) => ms.map(m => memberRefs.get(m.ref)).filter(Boolean).map(([o, n]: any) => Array.from(refs.a.subarray(o, o + n)));
    const jo = joinRings(chain(outer)), ji = joinRings(chain(inner));
    if (jo.open.length) inc('multipolygon_open_rings', jo.open.length);
    const toPts = (ring: number[]) => ring.map(coord).filter(Boolean) as number[][];
    for (const ring of jo.closed) areas.push({ kind: r.kind, name: r.name, rings: [toPts(ring), ...ji.closed.map(toPts)] });
  }
  // 해안선 → 닫힌 링(섬). 본토 해안선은 추출 경계에서 끊겨 열린 체인으로 남는다.
  const jc = joinRings(coastChains);
  const coastRings = jc.closed.map(r => r.map(coord).filter(Boolean) as number[][]).filter(r => r.length > 3);
  inc('coast_closed_rings', coastRings.length); inc('coast_open_chains', jc.open.length);
  inc('pois', pois.length); inc('places', places.length); inc('peaks', peaks.length);
  return {
    bbox, roads, waterLines, areas, coastRings, coastOpenChains: jc.open.length,
    buildings: { lon: Float32Array.from(bl), lat: Float32Array.from(bt), kind: Uint8Array.from(bk), kinds: BUILDING_KINDS },
    pois, places, peaks, stats,
  };
}

function centroidOf(pts: number[][]): number[] | null {
  if (!pts.length) return null;
  let x = 0, y = 0; for (const p of pts) { x += p[0]; y += p[1]; }
  return [x / pts.length, y / pts.length];
}
