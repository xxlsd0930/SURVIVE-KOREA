// 실제 지리 데이터 전처리 파이프라인 (data/raw → data/processed)
// 원본은 읽기만 하고 수정하지 않는다. 결과는 라이선스별로 분리된 레이어 + 게임 월드 기반 타일.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { T } from '../../shared/tiles';
import { WORLD_W as W, WORLD_H as H, MAP_SCALE as S, CHUNK, CHUNKS_X, CHUNKS_Y, lonToX, latToY, KM_PER_TILE, LON_MIN, LON_MAX, LAT_MIN, LAT_MAX } from '../../shared/constants';
import { listFiles, sha256File, LICENSES, loadNaturalEarth, loadBoundarySets, buildSpawnRegions, SourceInfo, SpawnRegion, BoundaryDataset } from './sources';
import { extractOsm, OsmExtract, Road } from './osm';
import { fillRings, strokeLine, PolyFeature, ringBBox, KOREA_BBOX, bboxHit } from './vector';

import { PROV } from '../../server/world/realBase';
export { PROV };
/** 도로 등급 코드 (roadcls 레이어) */
export const RCLS = { none: 0, motorway: 1, trunk: 2, primary: 3, secondary: 4, tertiary: 5, minor: 6, generated: 7 } as const;
/** 도시 토지이용 코드 (urban 레이어) */
export const URB = { none: 0, residential: 1, commercial: 2, industrial: 3, airport: 4 } as const;

export interface PipelineOptions { root: string; rawDir?: string; outDir?: string; minorRoads?: boolean; buildings?: 'none' | 'first' | 'full'; hash?: boolean; log?: (m: string) => void }

export async function runPipeline(opt: PipelineOptions) {
  const log = opt.log ?? ((m: string) => console.log(m));
  const raw = opt.rawDir ?? path.join(opt.root, 'data/raw');
  const out = opt.outDir ?? path.join(opt.root, 'data/processed');
  const warnings: string[] = [];
  const t0 = Date.now();
  fs.mkdirSync(out, { recursive: true });
  for (const d of ['layers/osm', 'layers/ne', 'layers/sgis', 'world', 'viewer']) fs.mkdirSync(path.join(out, d), { recursive: true });

  // ---------- 1. 원본 목록 ----------
  const files = listFiles(raw);
  if (!files.length) throw new Error(`원본 데이터가 없습니다: ${raw}`);
  const sources: SourceInfo[] = [];
  const kindOf = (f: string) => /\.osm\.pbf$/i.test(f) ? 'osm-pbf' : /ne_10m_land/i.test(f) ? 'ne-land' : /ne_10m_coastline/i.test(f) ? 'ne-coastline' : /\.zip$/i.test(f) || /sgis/i.test(f) ? 'sgis' : 'other';
  for (const f of files) {
    const kind = kindOf(f);
    const lic = kind === 'osm-pbf' ? LICENSES.osm : kind.startsWith('ne-') ? LICENSES.ne : kind === 'sgis' ? LICENSES.sgis : { license: '알 수 없음', attribution: '' };
    log(`원본: ${path.relative(raw, f)} (${(fs.statSync(f).size / 1e6).toFixed(1)}MB)`);
    sources.push({ path: path.relative(opt.root, f), size: fs.statSync(f).size, sha256: opt.hash === false ? '(생략)' : sha256File(f), kind, license: lic.license, attribution: lic.attribution, notes: [] });
  }
  const src = (k: string) => sources.filter(s => s.kind === k);

  // ---------- 2. Natural Earth ----------
  let neLand: PolyFeature[] = [];
  for (const s of src('ne-land')) {
    const r = loadNaturalEarth(path.join(opt.root, s.path));
    neLand = r.polys; s.crs = 'EPSG:4326 (WGS84)'; s.crsSource = 'Natural Earth 배포 형식'; s.featureCount = r.total;
    s.notes.push(`한반도 bbox 교차 폴리곤 ${r.polys.length}개 보관`);
    writeGz(path.join(out, 'layers/ne/ne_land_korea.geojson.gz'), JSON.stringify(polysToGeoJSON(r.polys, 'ne')));
  }
  for (const s of src('ne-coastline')) {
    const r = loadNaturalEarth(path.join(opt.root, s.path));
    s.crs = 'EPSG:4326 (WGS84)'; s.crsSource = 'Natural Earth 배포 형식'; s.featureCount = r.total;
    writeGz(path.join(out, 'layers/ne/ne_coastline_korea.geojson.gz'), JSON.stringify({ type: 'FeatureCollection', features: r.lines.map(l => ({ type: 'Feature', properties: { provenance: 'ne' }, geometry: { type: 'MultiLineString', coordinates: l.lines } })) }));
    writeJson(path.join(out, 'viewer/ne_coastline.json'), r.lines.flatMap(l => l.lines.map(x => simplify(x, 0.003))));
  }

  // ---------- 3. SGIS 행정경계 ----------
  let municipal: BoundaryDataset | null = null;
  let spawnRegions: SpawnRegion[] = [];
  const sgisFiles = src('sgis').map(s => path.join(opt.root, s.path));
  if (sgisFiles.length) {
    const { sets, licenseTexts } = loadBoundarySets(sgisFiles);
    const summary = sets.map(s => ({ name: s.name, container: s.container, crs: s.crs, crsSource: s.crsSource, features: s.features.length, notes: s.notes }));
    writeJson(path.join(out, 'layers/sgis/datasets.json'), { datasets: summary, licenseFiles: licenseTexts });
    for (const s of src('sgis')) {
      s.notes.push(`데이터셋 ${sets.length}개 발견`);
      if (licenseTexts.length) s.notes.push(`라이선스/README 파일 ${licenseTexts.length}개 — layers/sgis/datasets.json 에 원문 일부 보관, 사람이 확인 후 NOTICE 확정 필요`);
      else { s.notes.push('압축 파일 안에서 라이선스 파일을 찾지 못함 — 이용 조건 확인 필요'); warnings.push('SGIS: 라이선스 파일 없음 (확인 필요)'); }
    }
    // 시군구 데이터셋 선택: 이름에 municipalit/sig/시군구 포함 + 지물 수 150~300, 최신 연도 우선
    const score = (s: BoundaryDataset) => {
      const n = s.features.length, nm = s.name.toLowerCase();
      let sc = 0;
      if (/municipal|sig|sgg|시군구/.test(nm)) sc += 100;
      if (n >= 150 && n <= 300) sc += 50;
      if (/simple|simplif|topo/.test(nm)) sc -= 5;
      const y = nm.match(/(19|20)\d\d/); if (y) sc += (Number(y[0]) - 2000) / 10;
      if (s.crs === '알 수 없음') sc -= 80;
      return sc;
    };
    // StatGarten/maps-main 형식: 시도별 '*_시군구_경계.json' 17개로 나뉘어 있음 → 같은 좌표계끼리 하나로 병합
    const sigSets = sets.filter(s => s.features.length > 0 && /시군구/.test(s.name));
    if (sigSets.length > 1) {
      const crs0 = sigSets[0].crs;
      const same = sigSets.filter(s => s.crs === crs0);
      if (same.length !== sigSets.length) warnings.push(`SGIS: 시군구 파일 좌표계 불일치 (${[...new Set(sigSets.map(s => s.crs))].join(', ')}) — ${crs0} 파일만 병합`);
      sets.push({ name: `json/*_시군구_경계.json (${same.length}개 병합)`, container: same[0].container, crs: crs0, crsSource: same[0].crsSource, features: same.flatMap(s => s.features), notes: [`병합: ${same.map(s => s.name).join(', ')}`] });
    }
    const cands = sets.filter(s => s.features.length > 0).sort((a, b) => score(b) - score(a) || b.features.length - a.features.length);
    municipal = cands[0] ?? null;
    if (municipal) {
      const r = buildSpawnRegions(municipal);
      spawnRegions = r.regions;
      log(`SGIS 시군구: ${municipal.container}:${municipal.name} (${municipal.features.length}개, 좌표계 ${municipal.crs}) → 출생 지역 ${spawnRegions.length}개`);
      for (const s of src('sgis')) { s.crs = municipal.crs; s.crsSource = municipal.crsSource; s.featureCount = municipal.features.length; }
      if (r.skipped) warnings.push(`SGIS: 이름/코드를 해석하지 못한 지물 ${r.skipped}개 제외`);
      writeGz(path.join(out, 'layers/sgis/boundaries.geojson.gz'), JSON.stringify(polysToGeoJSON(municipal.features, 'sgis')));
      writeJson(path.join(out, 'viewer/sgis_boundaries.json'), municipal.features.flatMap(f => f.polys.map(p => simplify(p[0], 0.003))));
    } else warnings.push('SGIS: 사용 가능한 경계 데이터셋을 찾지 못함');
  }

  // ---------- 4. OSM ----------
  let osm: OsmExtract | null = null;
  for (const s of src('osm-pbf')) {
    const tO = Date.now();
    osm = extractOsm(path.join(opt.root, s.path), { minorRoads: opt.minorRoads, buildings: opt.buildings ?? 'first', log });
    s.crs = 'EPSG:4326 (WGS84, 1e-7도 정수)'; s.crsSource = 'OSM PBF 규격'; s.bbox = osm.bbox;
    s.featureCount = osm.roads.length + osm.areas.length + osm.buildings.lon.length + osm.pois.length;
    s.notes.push(`추출 ${((Date.now() - tO) / 1000).toFixed(0)}초`, `통계 ${JSON.stringify(osm.stats)}`);
    if (osm.stats.excluded_military) s.notes.push(`군사시설 ${osm.stats.excluded_military}건은 가상화 원칙에 따라 추출 제외`);
    writeGz(path.join(out, 'layers/osm/roads.json.gz'), JSON.stringify(osm.roads.map(r => ({ c: r.cls, h: r.hw, b: r.bridge ? 1 : 0, t: r.tunnel ? 1 : 0, n: r.name, r: r.ref, p: r.pts.map(q => [round6(q[0]), round6(q[1])]) }))));
    writeGz(path.join(out, 'layers/osm/waterways.json.gz'), JSON.stringify(osm.waterLines));
    writeGz(path.join(out, 'layers/osm/areas.json.gz'), JSON.stringify(osm.areas.map(a => ({ k: a.kind, n: a.name, r: a.rings.map(r => r.map(q => [round6(q[0]), round6(q[1])])) }))));
    writeGz(path.join(out, 'layers/osm/coast_rings.json.gz'), JSON.stringify(osm.coastRings));
    writeJson(path.join(out, 'layers/osm/pois.json'), osm.pois);
    writeJson(path.join(out, 'layers/osm/places.json'), osm.places);
    writeJson(path.join(out, 'layers/osm/peaks.json'), osm.peaks);
    const bb = osm.buildings;
    const bbuf = Buffer.alloc(16 + bb.lon.length * 9);
    bbuf.write('SKBD', 0); bbuf.writeUInt32LE(1, 4); bbuf.writeUInt32LE(bb.lon.length, 8);
    Buffer.from(bb.lon.buffer).copy(bbuf, 16); Buffer.from(bb.lat.buffer).copy(bbuf, 16 + bb.lon.length * 4); Buffer.from(bb.kind.buffer).copy(bbuf, 16 + bb.lon.length * 8);
    writeGz(path.join(out, 'layers/osm/buildings.skbd.gz'), bbuf);
    writeJson(path.join(out, 'layers/osm/buildings_kinds.json'), { kinds: bb.kinds, format: 'SKBD v1: magic(4) ver(u32) count(u32) pad(4) lon f32[n] lat f32[n] kind u8[n]', mode: opt.buildings ?? 'first' });
  }

  // ---------- 5. 래스터화 → 게임 월드 기반 ----------
  log('래스터화');
  const tiles = new Uint8Array(W * H).fill(T.DEEP);
  const prov = new Uint8Array(W * H);
  const urban = new Uint8Array(W * H);
  const roadcls = new Uint8Array(W * H);
  const elev = new Uint8Array(W * H); // 10m 단위 추정 표고
  const toTile = (r: number[][]) => r.map(([lo, la]) => [lonToX(lo), latToY(la)]);
  const geoJson = JSON.parse(fs.readFileSync(path.join(opt.root, 'data/geo.json'), 'utf8'));
  const regionsJson = JSON.parse(fs.readFileSync(path.join(opt.root, 'data/regions.json'), 'utf8')).regions as { id: string; name: string; lon: number; lat: number; radius: number }[];

  // 5a. 대한민국 영역 마스크
  const korea = new Uint8Array(W * H);
  if (municipal) {
    for (const f of municipal.features) for (const p of f.polys) fillRings(p.map(toTile), W, H, (x, y) => { korea[y * W + x] = 1; });
  } else {
    // SGIS가 없으면 수기 근사 윤곽(data/geo.json)을 25타일 팽창해서 사용 (북한·대마도 제외 목적, generated)
    const tmp = new Uint8Array(W * H);
    for (const poly of geoJson.land) fillRings([toTile(poly.pts)], W, H, (x, y) => { tmp[y * W + x] = 1; });
    dilate(tmp, korea, 25);
    warnings.push('대한민국 영역 마스크: SGIS 없음 → data/geo.json 근사 윤곽 25타일 팽창 사용(generated)');
  }
  // 5b. 육지
  const land = new Uint8Array(W * H);
  const landSrc = new Uint8Array(W * H);
  for (const f of neLand) for (const p of f.polys) fillRings(p.map(toTile), W, H, (x, y) => { const i = y * W + x; land[i] = 1; landSrc[i] |= PROV.NE; });
  if (osm) for (const ring of osm.coastRings) {
    const bb = ringBBox(ring); if (!bboxHit(bb, KOREA_BBOX)) continue;
    fillRings([toTile(ring)], W, H, (x, y) => { const i = y * W + x; land[i] = 1; landSrc[i] |= PROV.OSM; });
  }
  if (municipal) for (let i = 0; i < W * H; i++) if (korea[i]) { land[i] = 1; landSrc[i] |= PROV.SGIS; }
  // 대한민국 밖 육지(북한·일본 등)는 통행 불가 처리
  let foreign = 0;
  for (let i = 0; i < W * H; i++) {
    if (land[i] && !korea[i]) { tiles[i] = T.ROCK; prov[i] = landSrc[i] | PROV.GENERATED; foreign++; }
    else if (land[i]) { tiles[i] = T.GRASS; prov[i] = landSrc[i]; }
  }
  if (!neLand.length && !municipal) warnings.push('육지 레이어 없음 (NE/SGIS 둘 다 없음) — OSM 섬 링만 사용');
  // 바다: 해안 12타일 이내 얕은 물
  const ld = bfs(land, 1);
  for (let i = 0; i < W * H; i++) if (!land[i]) { tiles[i] = ld[i] <= 6 * S ? T.WATER : T.DEEP; prov[i] = PROV.NE; }

  // 5c. 토지이용·수계 면
  if (osm) {
    const order = ['farm', 'forest', 'beach', 'wetland', 'residential', 'commercial', 'industrial', 'airport', 'water'];
    const areas = [...osm.areas].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    for (const a of areas) {
      fillRings(a.rings.map(toTile), W, H, (x, y) => {
        const i = y * W + x; if (!land[i] || !korea[i]) return;
        switch (a.kind) {
          case 'farm': tiles[i] = T.FARM; break;
          case 'forest': tiles[i] = T.FOREST; break;
          case 'beach': tiles[i] = T.SAND; break;
          case 'water': case 'wetland': if (a.kind === 'water') tiles[i] = T.WATER; break;
          case 'residential': urban[i] = URB.residential; break;
          case 'commercial': urban[i] = URB.commercial; break;
          case 'industrial': urban[i] = URB.industrial; break;
          case 'airport': urban[i] = URB.airport; break;
        }
        prov[i] |= PROV.OSM;
      });
    }
    // 5d. 표고 추정 (OSM 봉우리 표고의 원뿔 보간 — 실제 DEM 아님 → generated)
    if (osm.peaks.length) {
      const R = Math.round(12 / KM_PER_TILE);
      for (const pk of osm.peaks) {
        const px = lonToX(pk.lon), py = latToY(pk.lat), top = Math.min(2550, pk.ele) / 10;
        for (let y = Math.max(0, Math.floor(py - R)); y <= Math.min(H - 1, py + R); y++) for (let x = Math.max(0, Math.floor(px - R)); x <= Math.min(W - 1, px + R); x++) {
          // 원뿔이 완벽한 원으로 보이지 않도록 방향·위치에 따른 노이즈로 반경을 흔든다 (추정치이므로 generated)
          const d = Math.hypot(x - px, y - py) / (R * (0.75 + 0.5 * vnoise(x / 9, y / 9))); if (d >= 1) continue;
          const v = top * Math.pow(1 - d, 1.6);
          const i = y * W + x; if (v > elev[i]) elev[i] = v;
        }
      }
      for (let i = 0; i < W * H; i++) {
        if (!land[i] || !korea[i] || urban[i] || tiles[i] === T.WATER) continue;
        const e = elev[i] * 10;
        if (e > 1300) { tiles[i] = T.ROCK; prov[i] |= PROV.GENERATED; }
        else if (e > 650) { tiles[i] = T.MOUNTAIN; prov[i] |= PROV.GENERATED; }
        else if (e > 300 && (tiles[i] === T.GRASS)) { tiles[i] = T.FOREST; prov[i] |= PROV.GENERATED; }
      }
    } else warnings.push('표고: OSM 봉우리 없음 — 게임 생성기 노이즈 고도 사용');
    // 5e. 하천 선
    for (const wl of osm.waterLines) if (wl.kind === 'river') strokeLine(toTile(wl.pts), 0.6, W, H, (x, y) => { const i = y * W + x; if (land[i] && korea[i]) { tiles[i] = T.WATER; prov[i] |= PROV.OSM; } });
    // 5f. 도로 (낮은 등급부터 → 높은 등급이 덮음)
    const width: Record<string, number> = { minor: 0.5, tertiary: 0.5 * S, secondary: 0.75 * S, primary: 1.0 * S, trunk: 1.25 * S, motorway: 1.5 * S };
    const rank = ['minor', 'tertiary', 'secondary', 'primary', 'trunk', 'motorway'];
    const roads = [...osm.roads].sort((a, b) => rank.indexOf(a.cls) - rank.indexOf(b.cls));
    for (const r of roads) {
      if (r.cls === 'minor' && !opt.minorRoads) continue;
      const big = r.cls === 'motorway' || r.cls === 'trunk';
      strokeLine(toTile(r.pts), width[r.cls], W, H, (x, y) => {
        const i = y * W + x; if (!korea[i]) return;
        const cur = tiles[i];
        // 축척(약 190m/타일)상 고가도로·지하차도 태그를 그대로 쓰면 도심 전체가 교량·터널이 된다.
        // → 교량은 실제로 물 위일 때만, 터널은 도시 토지이용(urban) 밖일 때만 적용 (태그 정보는 layers/osm 에 보존)
        if (r.tunnel && !urban[i] && cur !== T.WATER && cur !== T.DEEP) tiles[i] = T.TUNNEL;
        else if (cur === T.WATER || cur === T.DEEP || cur === T.BRIDGE) tiles[i] = T.BRIDGE;
        else if (cur === T.TUNNEL) return;
        else if (cur === T.ROCK || cur === T.MOUNTAIN) tiles[i] = big ? T.TUNNEL : T.ROAD; // 표고 추정과 실제 도로 충돌 시 도로 우선
        else tiles[i] = big ? T.HIGHWAY : (cur === T.HIGHWAY ? T.HIGHWAY : T.ROAD);
        if (roadcls[i] === 0 || RCLS[r.cls] < roadcls[i]) roadcls[i] = RCLS[r.cls];
        prov[i] |= PROV.OSM;
      });
    }
  }

  // ---------- 6. 연결성 검증·보정 ----------
  log('연결성 검사');
  const regionPos = new Map(regionsJson.map(r => [r.id, [Math.round(lonToX(r.lon)), Math.round(latToY(r.lat))]]));
  const pairs: [string, string][] = [];
  for (const hw of geoJson.highways) { const ids = hw.via.filter((v: any) => typeof v === 'string'); for (let i = 0; i + 1 < ids.length; i++) pairs.push([ids[i], ids[i + 1]]); }
  const isRoad = (t: number) => t === T.HIGHWAY || t === T.ROAD || t === T.BRIDGE || t === T.TUNNEL || t === T.ALLEY || t === T.STEEP;
  const connectivity: { a: string; b: string; connected: boolean; generatedConnector: boolean }[] = [];
  const generatedConnectors: { a: string; b: string; from: number[]; to: number[] }[] = [];
  if (osm) {
    for (const [a, b] of pairs) {
      if (a === b) continue;
      const pa = regionPos.get(a)!, pb = regionPos.get(b)!;
      const sa = nearestMatch(tiles, pa[0], pa[1], isRoad, 40 * S), sb = nearestMatch(tiles, pb[0], pb[1], isRoad, 40 * S);
      if (sa < 0 || sb < 0) { connectivity.push({ a, b, connected: false, generatedConnector: false }); warnings.push(`연결성: ${a} 또는 ${b} 근처에 도로 없음`); continue; }
      const comp = floodRoads(tiles, sa, isRoad, pa, pb);
      if (comp.reached.has(sb)) { connectivity.push({ a, b, connected: true, generatedConnector: false }); continue; }
      // 끊김 → sb 에 가장 가까운 도달 타일에서 직선 연결(generated)
      let best = -1, bd = Infinity;
      for (const i of comp.reached) { const d = Math.hypot((i % W) - (sb % W), ((i / W) | 0) - ((sb / W) | 0)); if (d < bd) { bd = d; best = i; } }
      const from = [best % W, (best / W) | 0], to = [sb % W, (sb / W) | 0];
      strokeLine([from, to], 1.0 * S, W, H, (x, y) => {
        const i = y * W + x; const cur = tiles[i];
        if (isRoad(cur)) return;
        tiles[i] = cur === T.WATER || cur === T.DEEP ? T.BRIDGE : cur === T.ROCK || cur === T.MOUNTAIN ? T.TUNNEL : T.ROAD;
        roadcls[i] = RCLS.generated; prov[i] |= PROV.GENERATED;
      });
      generatedConnectors.push({ a, b, from, to });
      connectivity.push({ a, b, connected: true, generatedConnector: true });
    }
  } else warnings.push('OSM 없음 → 도로망은 게임 생성기(gen.ts) 절차 생성 사용');

  // ---------- 7. 상대 위치 보존 검사 ----------
  const distortion: { a: string; b: string; realKm: number; gameKm: number; ratio: number }[] = [];
  for (let i = 0; i < regionsJson.length; i++) for (let j = i + 1; j < regionsJson.length; j++) {
    const A = regionsJson[i], B = regionsJson[j];
    const realKm = haversine(A.lon, A.lat, B.lon, B.lat);
    const gameKm = Math.hypot(lonToX(A.lon) - lonToX(B.lon), latToY(A.lat) - latToY(B.lat)) * KM_PER_TILE;
    distortion.push({ a: A.id, b: B.id, realKm: Math.round(realKm), gameKm: Math.round(gameKm), ratio: +(gameKm / realKm).toFixed(3) });
  }
  const ratios = distortion.map(d => d.ratio);

  // ---------- 8. 출력: 청크 바이너리 + 메타 ----------
  log('출력');
  // chunks.bin: 헤더 16바이트("SKWC", ver, CHUNKS_X, CHUNKS_Y) + 청크마다 [tiles 1024][prov 1024][urban 1024][roadcls 1024][elev 1024]
  const PER = CHUNK * CHUNK, LAYERS = 5;
  const cb = Buffer.alloc(16 + CHUNKS_X * CHUNKS_Y * PER * LAYERS);
  cb.write('SKWC', 0); cb.writeUInt32LE(1, 4); cb.writeUInt32LE(CHUNKS_X, 8); cb.writeUInt32LE(CHUNKS_Y, 12);
  const arrs = [tiles, prov, urban, roadcls, elev];
  for (let cy = 0; cy < CHUNKS_Y; cy++) for (let cx = 0; cx < CHUNKS_X; cx++) {
    const base = 16 + (cy * CHUNKS_X + cx) * PER * LAYERS;
    for (let L = 0; L < LAYERS; L++) for (let y = 0; y < CHUNK; y++) {
      const row = (cy * CHUNK + y) * W + cx * CHUNK;
      cb.set(arrs[L].subarray(row, row + CHUNK), base + L * PER + y * CHUNK);
    }
  }
  writeGz(path.join(out, 'world/chunks.bin.gz'), cb);
  const provCount = { osm: 0, ne: 0, sgis: 0, generated: 0 };
  for (let i = 0; i < W * H; i++) { const p = prov[i]; if (p & PROV.OSM) provCount.osm++; if (p & PROV.NE) provCount.ne++; if (p & PROV.SGIS) provCount.sgis++; if (p & PROV.GENERATED) provCount.generated++; }
  const meta = {
    format: 'SKWC v1', worldW: W, worldH: H, chunk: CHUNK, chunksX: CHUNKS_X, chunksY: CHUNKS_Y, mapScale: S,
    layers: ['tiles(shared/tiles.ts T)', 'provenance(bit: 1 osm, 2 ne, 4 sgis, 8 generated)', 'urban(1 주거, 2 상업, 3 공업, 4 공항)', 'roadcls(1 motorway … 6 minor, 7 generated)', 'elev(10m 단위 추정, generated)'],
    projection: { method: '등장방형 선형 투영 (shared/constants lonToX/latToY)', lon: [LON_MIN, LON_MAX], lat: [LAT_MIN, LAT_MAX], kmPerTile: KM_PER_TILE },
    hasOsm: !!osm, hasNe: neLand.length > 0, hasSgis: !!municipal, hasElevation: !!osm && osm.peaks.length > 0,
    foreignLandTiles: foreign, provenanceTileCounts: provCount,
    connectivity, generatedConnectors,
    distortion: { pairs: distortion.length, ratioMin: Math.min(...ratios), ratioMax: Math.max(...ratios), note: '1.0 = 실제 거리 비율 유지(축척 KM_PER_TILE 기준). 경도 방향은 위도에 따라 ±3~4% 왜곡(등장방형).' },
  };
  writeJson(path.join(out, 'world/meta.json'), meta);
  writeJson(path.join(out, 'regions.json'), {
    _note: '특별시·광역시·시·군 단위 출생 지역 후보 (실제 경계 기반, SGIS 2020). 광역시 소속 군(기장·달성·강화·옹진·울주)은 광역시에 포함. 일반시의 구는 상위 시로 병합. inWorld=false 는 현재 게임 월드 범위(경도 125.9~129.9) 밖(예: 울릉군). 게임 data/regions.json 과 이름으로 매칭한 결과 포함.',
    source: municipal ? `${municipal.container}:${municipal.name}` : null,
    regions: spawnRegions.map(r => {
      const gx = Math.round(lonToX(r.lon)), gy = Math.round(latToY(r.lat));
      const inWorld = gx >= 0 && gy >= 0 && gx < W && gy < H;
      // '광주시'(경기) ↔ '광주광역시' 처럼 핵심 이름이 같은 광역시가 있으면 일반 시·군은 매칭하지 않는다
      const core = r.name.replace(/(특별자치시|특별시|광역시|시|군)$/, '');
      const metroClash = (r.type === '시' || r.type === '군') && spawnRegions.some(o => o !== r && o.type !== '시' && o.type !== '군' && o.name.replace(/(특별자치시|특별시|광역시)$/, '') === core);
      return { ...r, gameX: gx, gameY: gy, inWorld, gameRegion: metroClash ? null : matchGame(r.name, regionsJson) };
    }),
  });
  // 뷰어용 경량 데이터
  if (osm) {
    writeJson(path.join(out, 'viewer/roads.json'), osm.roads.filter(r => r.cls !== 'minor' && r.cls !== 'tertiary').map(r => ({ c: r.cls, p: simplify(r.pts, 0.0015) })));
    writeJson(path.join(out, 'viewer/water.json'), [...osm.waterLines.filter(w => w.kind === 'river').map(w => simplify(w.pts, 0.0015)), ...osm.areas.filter(a => a.kind === 'water').map(a => simplify(a.rings[0], 0.0015))]);
    writeJson(path.join(out, 'viewer/pois.json'), osm.pois.map(p => [round6(p.lon), round6(p.lat), p.kind, p.name || '']));
    const G = 0.02, gw = Math.ceil((LON_MAX - LON_MIN) / G), gh = Math.ceil((LAT_MAX - LAT_MIN) / G), grid = new Uint32Array(gw * gh);
    for (let i = 0; i < osm.buildings.lon.length; i++) { const gx = Math.floor((osm.buildings.lon[i] - LON_MIN) / G), gy = Math.floor((LAT_MAX - osm.buildings.lat[i]) / G); if (gx >= 0 && gy >= 0 && gx < gw && gy < gh) grid[gy * gw + gx]++; }
    writeJson(path.join(out, 'viewer/buildings_density.json'), { cell: G, w: gw, h: gh, lon0: LON_MIN, lat0: LAT_MAX, counts: Array.from(grid) });
  }
  writeJson(path.join(out, 'viewer/generated.json'), generatedConnectors);
  writeJson(path.join(out, 'viewer/game_regions.json'), regionsJson.map(r => ({ id: r.id, name: r.name, lon: r.lon, lat: r.lat })));
  const manifest = {
    generatedAt: new Date().toISOString(), tool: 'tools/pipeline (SURVIVE KOREA)', durationSec: Math.round((Date.now() - t0) / 1000),
    sources, warnings,
    outputs: [
      { path: 'layers/osm/*', license: LICENSES.osm.license, attribution: LICENSES.osm.attribution, note: 'ODbL 파생 데이터베이스 — 공개 배포 시 ODbL 조건(출처 표시·동일 조건) 적용' },
      { path: 'layers/ne/*', license: LICENSES.ne.license, attribution: LICENSES.ne.attribution },
      { path: 'layers/sgis/*', license: LICENSES.sgis.license, attribution: LICENSES.sgis.attribution, note: '라이선스 확인 전까지 게임 배포물에 포함하지 말 것' },
      { path: 'world/*', license: '혼합 — 타일별 provenance 비트로 출처 구분. OSM 비트가 있는 타일은 ODbL 파생', attribution: [LICENSES.osm.attribution, LICENSES.ne.attribution].join(' / ') },
      { path: 'regions.json', license: municipal ? LICENSES.sgis.license : LICENSES.generated.license },
    ],
  };
  writeJson(path.join(out, 'manifest.json'), manifest);
  log(`완료 ${manifest.durationSec}초, 경고 ${warnings.length}건`);
  return { manifest, meta, spawnRegions };
}

// ---------------- helpers ----------------
/** 결정적 값 노이즈 (0~1) — 표고 추정의 원형 인공물 완화용 */
function hash2(x: number, y: number) { let h = (x * 374761393 + y * 668265263) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }
function vnoise(x: number, y: number) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi, u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function writeJson(p: string, v: any) { fs.writeFileSync(p, JSON.stringify(v, null, 1)); }
function writeGz(p: string, v: string | Buffer) { fs.writeFileSync(p, zlib.gzipSync(v, { level: 6 })); }
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
function polysToGeoJSON(f: PolyFeature[], provenance: string) {
  return { type: 'FeatureCollection', features: f.map(x => ({ type: 'Feature', properties: { ...x.props, provenance }, geometry: { type: 'MultiPolygon', coordinates: x.polys } })) };
}
function haversine(lo1: number, la1: number, lo2: number, la2: number) {
  const R = 6371, d = Math.PI / 180, a = Math.sin(((la2 - la1) * d) / 2) ** 2 + Math.cos(la1 * d) * Math.cos(la2 * d) * Math.sin(((lo2 - lo1) * d) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
function matchGame(name: string, regs: { id: string; name: string }[]): string | null {
  const core = name.replace(/(특별자치시|특별시|광역시|시|군)$/, '');
  return regs.find(r => r.name === core || r.name === name)?.id ?? null;
}
export function simplify(pts: number[][], tol: number): number[][] {
  if (pts.length <= 2) return pts.map(p => [round6(p[0]), round6(p[1])]);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st: [number, number][] = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop()!;
    let md = 0, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1e-12;
    for (let i = a + 1; i < b; i++) { const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / L; if (d > md) { md = d; mi = i; } }
    if (md > tol && mi > 0) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]).map(p => [round6(p[0]), round6(p[1])]);
}
function dilate(src: Uint8Array, dst: Uint8Array, r: number) {
  const d = bfs(src, 1);
  for (let i = 0; i < W * H; i++) dst[i] = d[i] <= r ? 1 : 0;
}
function bfs(mask: Uint8Array, v: number): Uint8Array {
  const d = new Uint8Array(W * H).fill(255), q = new Int32Array(W * H);
  let h = 0, t = 0;
  for (let i = 0; i < W * H; i++) if (mask[i] === v) { d[i] = 0; q[t++] = i; }
  while (h < t) {
    const i = q[h++], nd = d[i] + 1; if (nd >= 255) continue;
    const x = i % W;
    if (x > 0 && d[i - 1] > nd) { d[i - 1] = nd; q[t++] = i - 1; }
    if (x < W - 1 && d[i + 1] > nd) { d[i + 1] = nd; q[t++] = i + 1; }
    if (i >= W && d[i - W] > nd) { d[i - W] = nd; q[t++] = i - W; }
    if (i + W < W * H && d[i + W] > nd) { d[i + W] = nd; q[t++] = i + W; }
  }
  return d;
}
function nearestMatch(tiles: Uint8Array, x: number, y: number, ok: (t: number) => boolean, R: number): number {
  for (let r = 0; r <= R; r++) for (let yy = y - r; yy <= y + r; yy++) for (let xx = x - r; xx <= x + r; xx++) {
    if (Math.max(Math.abs(xx - x), Math.abs(yy - y)) !== r || xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
    if (ok(tiles[yy * W + xx])) return yy * W + xx;
  }
  return -1;
}
/** 두 지점을 포함하는 bbox(여유 120타일) 안에서 도로 연결 요소 탐색 */
function floodRoads(tiles: Uint8Array, start: number, ok: (t: number) => boolean, pa: number[], pb: number[]) {
  const m = 120 * S;
  const x0 = Math.max(0, Math.min(pa[0], pb[0]) - m), x1 = Math.min(W - 1, Math.max(pa[0], pb[0]) + m);
  const y0 = Math.max(0, Math.min(pa[1], pb[1]) - m), y1 = Math.min(H - 1, Math.max(pa[1], pb[1]) + m);
  const reached = new Set<number>([start]); const q = [start];
  while (q.length) {
    const i = q.pop()!; const x = i % W, y = (i / W) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const nx = x + dx, ny = y + dy; if (nx < x0 || ny < y0 || nx > x1 || ny > y1) continue;
      const j = ny * W + nx; if (reached.has(j) || !ok(tiles[j])) continue;
      reached.add(j); q.push(j);
    }
  }
  return { reached };
}
export type { Road };
