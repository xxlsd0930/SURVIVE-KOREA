// 합성 테스트 데이터 생성기 — 실제 원본이 오기 전 파이프라인 검증용.
// 생성물은 실제 지리 데이터가 아니다 (좌표는 대략적인 도시 위치만 흉내).
import fs from 'node:fs';
import path from 'node:path';
import { writePbf, FixtureNode, FixtureWay, FixtureRel } from './pbf';
import { writeZip } from './zip';
import { tmForward, KNOWN_CRS, TMParams } from './proj';

export function makeFixtures(rawDir: string, geoJsonPath: string) {
  fs.mkdirSync(path.join(rawDir, 'osm'), { recursive: true });
  fs.mkdirSync(path.join(rawDir, 'sgis'), { recursive: true });
  fs.mkdirSync(path.join(rawDir, 'natural-earth'), { recursive: true });

  // ---- OSM ----
  const nodes: FixtureNode[] = [], ways: FixtureWay[] = [], rels: FixtureRel[] = [];
  let nid = 1000, wid = 1;
  const N = (lon: number, lat: number, tags?: Record<string, string>) => { nodes.push({ id: ++nid, lon, lat, tags }); return nid; };
  const line = (pts: number[][], tags: Record<string, string>) => { const refs = pts.map(([a, b]) => N(a, b)); ways.push({ id: ++wid, refs, tags }); return wid; };
  const ring = (pts: number[][], tags: Record<string, string>) => { const refs = pts.map(([a, b]) => N(a, b)); refs.push(refs[0]); ways.push({ id: ++wid, refs, tags }); return wid; };
  N(127.38, 36.35, { place: 'city', name: '대전광역시', 'name:ko': '대전', population: '1450000' });
  N(127.49, 36.64, { place: 'city', name: '청주시', population: '850000' });
  N(127.45, 36.5, { natural: 'peak', name: '가상봉', ele: '900' });
  N(127.40, 36.36, { amenity: 'hospital', name: '가상병원' });
  N(127.39, 36.34, { shop: 'convenience', name: '가상편의점' });
  N(127.41, 36.35, { military: 'barracks', name: '제외돼야 할 시설' });
  // 대전 → 청주 방향 고속도로 (청주 0.06도 앞에서 끊김 → 연결 보정 대상)
  line([[127.38, 36.35], [127.41, 36.42], [127.44, 36.5], [127.46, 36.58]], { highway: 'motorway', name: '가상고속도로', ref: '35' });
  line([[127.30, 36.30], [127.38, 36.35]], { highway: 'primary', name: '가상국도' });
  line([[127.33, 36.40], [127.43, 36.40]], { highway: 'secondary', bridge: 'yes' });
  line([[127.42, 36.47], [127.43, 36.49]], { highway: 'trunk', tunnel: 'yes' });
  line([[127.20, 36.45], [127.60, 36.45]], { waterway: 'river', name: '가상강' });
  ring([[127.36, 36.55], [127.40, 36.55], [127.40, 36.58], [127.36, 36.58]], { natural: 'water', name: '가상저수지' });
  line([[127.49, 36.64], [127.52, 36.66]], { highway: 'primary', name: '청주 시내 도로(고속도로와 분리)' });
  ring([[127.50, 36.30], [127.58, 36.30], [127.58, 36.38], [127.50, 36.38]], { landuse: 'forest' });
  ring([[127.36, 36.33], [127.40, 36.33], [127.40, 36.37], [127.36, 36.37]], { landuse: 'residential' });
  ring([[127.60, 36.60], [127.62, 36.60], [127.62, 36.62], [127.60, 36.62]], { landuse: 'military' });
  for (let k = 0; k < 20; k++) ring([[127.37 + k * 0.001, 36.35], [127.3705 + k * 0.001, 36.35], [127.3705 + k * 0.001, 36.3505]], { building: k % 2 ? 'house' : 'apartments' });
  // 멀티폴리곤 호수: 바깥 링이 두 way 로 나뉨 (하나는 방향 반대)
  const a1 = N(127.42, 36.70), a2 = N(127.45, 36.70), a3 = N(127.45, 36.73), a4 = N(127.42, 36.73);
  ways.push({ id: ++wid, refs: [a1, a2, a3], tags: {} }); const w1 = wid;
  ways.push({ id: ++wid, refs: [a1, a4, a3], tags: {} }); const w2 = wid;
  rels.push({ id: 1, tags: { type: 'multipolygon', natural: 'water', name: '가상호수' }, members: [{ type: 'way', ref: w1, role: 'outer' }, { type: 'way', ref: w2, role: 'outer' }] });
  // 해안선 닫힌 링 (섬, 진도 부근)
  const c = [[126.20, 34.40], [126.30, 34.40], [126.30, 34.48], [126.20, 34.48]].map(([a, b]) => N(a, b));
  ways.push({ id: ++wid, refs: [c[0], c[1], c[2]], tags: { natural: 'coastline' } });
  ways.push({ id: ++wid, refs: [c[2], c[3], c[0]], tags: { natural: 'coastline' } });
  writePbf(path.join(rawDir, 'osm/south-korea-latest.osm.pbf'), nodes, ways, rels);

  // ---- Natural Earth (합성) ----
  const geo = JSON.parse(fs.readFileSync(geoJsonPath, 'utf8'));
  const land = { type: 'FeatureCollection', features: [
    ...geo.land.map((p: any) => ({ type: 'Feature', properties: { featurecla: 'Land', note: 'fixture' }, geometry: { type: 'Polygon', coordinates: [[...p.pts, p.pts[0]]] } })),
    { type: 'Feature', properties: { featurecla: 'Land', note: 'fixture: 대마도 흉내 (제외 대상)' }, geometry: { type: 'Polygon', coordinates: [[[129.2, 34.1], [129.5, 34.1], [129.5, 34.7], [129.2, 34.7], [129.2, 34.1]]] } },
    { type: 'Feature', properties: { featurecla: 'Land', note: 'fixture: 먼 대륙 (bbox 밖)' }, geometry: { type: 'Polygon', coordinates: [[[10, 10], [11, 10], [11, 11], [10, 10]]] } },
  ] };
  fs.writeFileSync(path.join(rawDir, 'natural-earth/ne_10m_land.geojson'), JSON.stringify(land));
  fs.writeFileSync(path.join(rawDir, 'natural-earth/ne_10m_coastline.geojson'), JSON.stringify({ type: 'FeatureCollection', features: geo.land.map((p: any) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: p.pts } })) }));

  // ---- SGIS (합성): TopoJSON(EPSG:5179 좌표, .prj 없음) + Shapefile(EPSG:5186, .prj, EUC-KR dbf) ----
  const sq = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
  const muni: { code: string; name: string; box: number[] }[] = [
    { code: '25010', name: '동구', box: [127.20, 36.20, 127.40, 36.50] },
    { code: '25020', name: '중구', box: [127.40, 36.20, 127.55, 36.50] },
    { code: '33010', name: '청주시상당구', box: [127.35, 36.50, 127.52, 36.80] },
    { code: '33020', name: '청주시흥덕구', box: [127.52, 36.50, 127.70, 36.80] },
    { code: '33310', name: '옥천군', box: [127.55, 36.20, 127.80, 36.50] },
  ];
  const utmk = KNOWN_CRS[5179] as TMParams;
  // TopoJSON: 각 지물 = 아크 하나(닫힌 사각형), 양자화 transform 사용
  const scale = [1, 1], translate = [0, 0];
  const arcs = muni.map(m => {
    const pts = sq(m.box[0], m.box[1], m.box[2], m.box[3]).map(([lo, la]) => tmForward(lo, la, utmk).map(Math.round));
    return pts.map((p, i) => (i === 0 ? p : [p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]]));
  });
  const topo = { type: 'Topology', transform: { scale, translate }, arcs, objects: { skorea_municipalities_2013: { type: 'GeometryCollection', geometries: muni.map((m, i) => ({ type: 'Polygon', arcs: [[i]], properties: { code: m.code, name: m.name, base_year: '2013' } })) } } };
  // Shapefile (5186) — 같은 지물
  const tm5186 = KNOWN_CRS[5186] as TMParams;
  const { shp, shx, dbf } = makeShapefile(muni.map(m => ({ ring: sq(m.box[0], m.box[1], m.box[2], m.box[3]).map(([lo, la]) => tmForward(lo, la, tm5186)), props: { SIG_CD: m.code, SIG_KOR_NM: m.name } })));
  const prj5186 = 'PROJCS["Korea_2000_Korea_Central_Belt_2010",GEOGCS["GCS_Korea_2000",DATUM["D_Korea_2000",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",200000.0],PARAMETER["False_Northing",600000.0],PARAMETER["Central_Meridian",127.0],PARAMETER["Scale_Factor",1.0],PARAMETER["Latitude_Of_Origin",38.0],UNIT["Meter",1.0]]';
  writeZip(path.join(rawDir, 'sgis/maps-main.zip'), {
    'maps-main/README.md': '# 합성 테스트 데이터\n실제 SGIS 데이터가 아님.',
    'maps-main/LICENSE': 'FIXTURE LICENSE TEXT (테스트용)',
    'maps-main/kostat/2013/json/skorea_municipalities_2013_topo.json': JSON.stringify(topo),
    'maps-main/shp/sig_5186.shp': shp, 'maps-main/shp/sig_5186.shx': shx, 'maps-main/shp/sig_5186.dbf': dbf, 'maps-main/shp/sig_5186.prj': prj5186,
  });
  return { nodes: nodes.length, ways: ways.length, rels: rels.length };
}

/** 폴리곤 Shapefile + EUC-KR DBF 생성 */
export function makeShapefile(feats: { ring: number[][]; props: Record<string, string> }[]) {
  const recs: Buffer[] = [];
  let all = [Infinity, Infinity, -Infinity, -Infinity];
  feats.forEach((f, i) => {
    const pts = [...f.ring].reverse(); // 시계방향 = 외곽
    const n = pts.length, len = 44 + 4 + n * 16;
    const b = Buffer.alloc(8 + len);
    b.writeInt32BE(i + 1, 0); b.writeInt32BE(len / 2, 4); b.writeInt32LE(5, 8);
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
    const bb = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    all = [Math.min(all[0], bb[0]), Math.min(all[1], bb[1]), Math.max(all[2], bb[2]), Math.max(all[3], bb[3])];
    bb.forEach((v, k) => b.writeDoubleLE(v, 12 + k * 8));
    b.writeInt32LE(1, 44); b.writeInt32LE(n, 48); b.writeInt32LE(0, 52);
    pts.forEach((p, k) => { b.writeDoubleLE(p[0], 56 + k * 16); b.writeDoubleLE(p[1], 64 + k * 16); });
    recs.push(b);
  });
  const body = Buffer.concat(recs);
  const hdr = (total: number) => { const h = Buffer.alloc(100); h.writeInt32BE(9994, 0); h.writeInt32BE(total / 2, 24); h.writeInt32LE(1000, 28); h.writeInt32LE(5, 32); all.forEach((v, k) => h.writeDoubleLE(v, 36 + k * 8)); return h; };
  const shp = Buffer.concat([hdr(100 + body.length), body]);
  const shxBody = Buffer.alloc(recs.length * 8); let off = 50;
  recs.forEach((r, i) => { shxBody.writeInt32BE(off, i * 8); shxBody.writeInt32BE((r.length - 8) / 2, i * 8 + 4); off += r.length / 2; });
  const shx = Buffer.concat([hdr(100 + shxBody.length), shxBody]);
  // DBF (EUC-KR)
  const keys = Object.keys(feats[0].props), flen = 40;
  const hl = 32 + keys.length * 32 + 1, rl = 1 + keys.length * flen;
  const dbf = Buffer.alloc(hl + rl * feats.length + 1, 0x20);
  dbf[0] = 3; dbf.writeUInt32LE(feats.length, 4); dbf.writeUInt16LE(hl, 8); dbf.writeUInt16LE(rl, 10);
  keys.forEach((k, i) => { const p = 32 + i * 32; dbf.fill(0, p, p + 32); dbf.write(k, p, 'latin1'); dbf[p + 11] = 'C'.charCodeAt(0); dbf[p + 16] = flen; });
  dbf[hl - 1] = 0x0d;
  const enc = (s: string) => eucKrEncode(s);
  feats.forEach((f, r) => { const p = hl + r * rl; dbf[p] = 0x20; keys.forEach((k, i) => enc(f.props[k]).copy(dbf, p + 1 + i * flen)); });
  dbf[dbf.length - 1] = 0x1a;
  return { shp, shx, dbf };
}

/** Node 에는 EUC-KR 인코더가 없으므로 디코딩 표를 뒤집어 필요한 글자만 인코딩 */
let EUCKR_MAP: Map<string, number[]> | null = null;
function eucKrEncode(s: string): Buffer {
  if (!EUCKR_MAP) {
    EUCKR_MAP = new Map();
    const dec = new TextDecoder('euc-kr');
    for (let a = 0xb0; a <= 0xc8; a++) for (let b = 0xa1; b <= 0xfe; b++) { const ch = dec.decode(Uint8Array.from([a, b])); if (ch.length === 1 && !EUCKR_MAP.has(ch)) EUCKR_MAP.set(ch, [a, b]); }
  }
  const out: number[] = [];
  for (const ch of s) { if (ch.charCodeAt(0) < 128) out.push(ch.charCodeAt(0)); else { const m = EUCKR_MAP.get(ch); if (!m) throw new Error('EUC-KR 표에 없는 글자: ' + ch); out.push(...m); } }
  return Buffer.from(out);
}
