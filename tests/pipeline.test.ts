// 지리 데이터 파이프라인 단위·통합 테스트 (합성 데이터 — 실제 원본 아님)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { writePbf, scanPbf } from '../tools/pipeline/pbf';
import { writeZip, ZipReader } from '../tools/pipeline/zip';
import { tmForward, tmInverse, KNOWN_CRS, TMParams, parsePrj, toWgs84, datumToWgs84, BESSEL } from '../tools/pipeline/proj';
import { topoToGeo, joinRings, readDbf } from '../tools/pipeline/vector';
import { makeFixtures, makeShapefile } from '../tools/pipeline/fixtures';
import { runPipeline } from '../tools/pipeline/build';
import { loadRealBase } from '../server/world/realBase';
import { generateMap } from '../server/world/gen';
import { ROOT_DIR } from '../server/data';
import { T } from '../shared/tiles';
import { WORLD_W as W, lonToX, latToY } from '../shared/constants';

export interface TestResult { name: string; ok: boolean; detail?: string }

export async function runPipelineTests(opts: { withGen?: boolean } = {}): Promise<TestResult[]> {
  const res: TestResult[] = [];
  const ok = (name: string, cond: boolean, detail?: string) => res.push({ name, ok: !!cond, detail });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skpipe-'));
  try {
    // ---- PBF 왕복 ----
    const pbfPath = path.join(tmp, 't.osm.pbf');
    writePbf(pbfPath, [{ id: 5, lat: 37.5665, lon: 126.978, tags: { name: '서울시청' } }, { id: 9, lat: 35.1, lon: 129.04 }, { id: 12345678901, lat: 33.5, lon: 126.5 }],
      [{ id: 77, refs: [5, 9, 12345678901], tags: { highway: 'motorway', name: '테스트' } }],
      [{ id: 3, tags: { type: 'multipolygon' }, members: [{ type: 'way', ref: 77, role: 'outer' }, { type: 'node', ref: 5, role: '' }] }]);
    const got: any = { nodes: [], ways: [], rels: [] };
    scanPbf(pbfPath, { node: (id, lat, lon, tags) => got.nodes.push({ id, lat, lon, tags }), way: w => got.ways.push(w), relation: r => got.rels.push(r) });
    ok('PBF 노드 좌표·태그 왕복', got.nodes.length === 3 && Math.abs(got.nodes[0].lat - 37.5665) < 1e-7 && got.nodes[0].tags?.name === '서울시청' && got.nodes[2].id === 12345678901);
    ok('PBF way 참조(델타)·태그', got.ways[0]?.refs.join() === '5,9,12345678901' && got.ways[0].tags.highway === 'motorway');
    ok('PBF relation 멤버', got.rels[0]?.members.length === 2 && got.rels[0].members[0].ref === 77 && got.rels[0].members[1].type === 'node');

    // ---- ZIP ----
    const zp = path.join(tmp, 't.zip');
    writeZip(zp, { '한글폴더/파일.txt': '안녕', 'b.bin': Buffer.from([1, 2, 3, 250]) });
    const z = new ZipReader(zp);
    ok('ZIP 한글 파일명·inflate', z.read('한글폴더/파일.txt').toString() === '안녕' && z.read('b.bin')[3] === 250);

    // ---- 투영 ----
    const p5179 = KNOWN_CRS[5179] as TMParams;
    const [ox, oy] = tmForward(127.5, 38, p5179);
    ok('UTM-K 원점 = (1,000,000, 2,000,000)', Math.abs(ox - 1e6) < 1e-6 && Math.abs(oy - 2e6) < 1e-6);
    let maxErr = 0;
    for (const epsg of [5179, 5181, 5185, 5186, 5187, 2097]) {
      const p = KNOWN_CRS[epsg] as TMParams;
      for (const [lo, la] of [[126.978, 37.5665], [129.04, 35.1], [126.53, 33.5], [128.6, 38.2]]) {
        const [x, y] = tmForward(lo, la, p); const [lo2, la2] = tmInverse(x, y, p);
        maxErr = Math.max(maxErr, Math.abs(lo2 - lo), Math.abs(la2 - la));
      }
    }
    ok('TM 정·역투영 왕복 오차 < 1e-7도(약 1cm)', maxErr < 1e-7, `최대 ${maxErr.toExponential(2)}`);
    const [dx, dy] = datumToWgs84(127, 37.5, BESSEL, [-115.8, 474.99, 674.11, 1.16, -2.31, -1.63, 6.43]);
    const shiftM = Math.hypot((dx - 127) * 88200, (dy - 37.5) * 111000);
    ok('구 측지계(Bessel)→WGS84 이동량 300~500m', shiftM > 300 && shiftM < 500, `${shiftM.toFixed(0)}m`);
    const prj = parsePrj('PROJCS["x",GEOGCS["GCS_Korea_2000",DATUM["D",SPHEROID["GRS_1980",6378137,298.257222101]]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",200000],PARAMETER["False_Northing",600000],PARAMETER["Central_Meridian",127],PARAMETER["Scale_Factor",1],PARAMETER["Latitude_Of_Origin",38]]');
    const [xx, yy] = tmForward(127.3, 36.4, KNOWN_CRS[5186] as TMParams);
    const back = prj ? toWgs84(xx, yy, prj) : [0, 0];
    ok('.prj(WKT) 해석 → 5186 동등', !!prj && Math.abs(back[0] - 127.3) < 1e-8 && Math.abs(back[1] - 36.4) < 1e-8);

    // ---- TopoJSON / 링 조립 / DBF ----
    const geo = topoToGeo({ type: 'Topology', transform: { scale: [0.5, 0.5], translate: [100, 10] }, arcs: [[[0, 0], [2, 0], [0, 2], [-2, 0], [0, -2]]], objects: { a: { type: 'GeometryCollection', geometries: [{ type: 'Polygon', arcs: [[0]], properties: { name: 'x' } }, { type: 'Polygon', arcs: [[-1]] }] } } });
    const r0 = geo.features[0].geometry.coordinates[0];
    ok('TopoJSON 양자화·델타 복원', r0[1][0] === 101 && r0[2][1] === 11 && geo.features[1].geometry.coordinates[0][1][1] === 11);
    const jr = joinRings([[1, 2, 3], [5, 4, 3], [5, 6, 1], [10, 11]]);
    ok('링 조립(역방향 조각 포함)', jr.closed.length === 1 && jr.closed[0].length === 7 && jr.open.length === 1);
    const { dbf } = makeShapefile([{ ring: [[0, 0], [1, 0], [1, 1], [0, 0]], props: { NM: '청주시흥덕구' } }]);
    ok('DBF EUC-KR 자동 판별', readDbf(dbf)[0].NM === '청주시흥덕구');

    // ---- 통합: 합성 원본 → processed ----
    const raw = path.join(tmp, 'raw'), out = path.join(tmp, 'processed');
    makeFixtures(raw, path.join(ROOT_DIR, 'data/geo.json'));
    const logs: string[] = [];
    const r = await runPipeline({ root: ROOT_DIR, rawDir: raw, outDir: out, hash: true, log: m => logs.push(m) });
    const m = r.manifest;
    ok('manifest: 원본 4종 해시·라이선스 기록', ['osm-pbf', 'ne-land', 'ne-coastline', 'sgis'].every(k => m.sources.some((s: any) => s.kind === k && s.sha256.length === 64 && s.license)));
    const sg = m.sources.find((s: any) => s.kind === 'sgis')!;
    ok('SGIS 좌표계 판별(TopoJSON 범위→5179 또는 .prj→5186)', /5179|UTM-K|Central Belt 2010|Korea_2000/i.test(sg.crs || ''), `${sg.crs} / ${sg.crsSource}`);
    const regs = r.spawnRegions;
    const dj = regs.find(x => x.name === '대전광역시'), cj = regs.find(x => x.name === '청주시'), oc = regs.find(x => x.name === '옥천군');
    ok('출생 지역: 광역시 구 병합', !!dj && dj.type === '광역시' && dj.codes.length === 2);
    ok('출생 지역: 일반시 구 병합·군 유형', !!cj && cj.type === '시' && cj.codes.length === 2 && !!oc && oc.type === '군', regs.map(x => `${x.name}(${x.type})`).join(', '));
    ok('출생 지역 중심 위치 오차 < 0.01도', !!dj && Math.abs(dj.lon - 127.375) < 0.01 && Math.abs(dj.lat - 36.35) < 0.01, dj ? `${dj.lon.toFixed(4)},${dj.lat.toFixed(4)}` : '');
    const osmSrc = m.sources.find((s: any) => s.kind === 'osm-pbf')!;
    ok('OSM 군사시설 추출 제외', osmSrc.notes.some((n: string) => /군사시설 \d+건/.test(n)));
    const meta = r.meta;
    ok('연결성: 끊긴 대전–청주 구간 generated 연결 보정', meta.generatedConnectors.some((g: any) => (g.a === 'cheongju' && g.b === 'daejeon') || (g.a === 'daejeon' && g.b === 'cheongju')), JSON.stringify(meta.connectivity.filter((c: any) => c.connected).slice(0, 3)));
    ok('상대 위치 왜곡비 0.95~1.05', meta.distortion.ratioMin > 0.95 && meta.distortion.ratioMax < 1.05, `${meta.distortion.ratioMin}~${meta.distortion.ratioMax}`);
    const base = loadRealBase(out);
    const at = (lon: number, lat: number) => { const i = Math.floor(latToY(lat)) * W + Math.floor(lonToX(lon)); return { t: base.tiles[i], p: base.prov[i], u: base.urban[i], r: base.roadcls[i] }; };
    ok('대마도(합성)는 대한민국 밖 → 통행 불가', at(129.35, 34.4).t === T.ROCK && (at(129.35, 34.4).p & 8) !== 0);
    ok('OSM 저수지 → 물 타일', at(127.38, 36.565).t === T.WATER && (at(127.38, 36.565).p & 1) !== 0);
    ok('OSM 멀티폴리곤 호수 → 물', at(127.435, 36.715).t === T.WATER);
    ok('OSM 고속도로 → 고속도로 타일·등급', at(127.41, 36.42).t === T.HIGHWAY && at(127.41, 36.42).r === 1);
    ok('OSM 터널 태그 → 터널', at(127.425, 36.48).t === T.TUNNEL);
    ok('OSM 주거지 → urban 레이어', at(127.38, 36.35).u === 1 || at(127.38, 36.35).r > 0);
    const pois = JSON.parse(fs.readFileSync(path.join(out, 'layers/osm/pois.json'), 'utf8'));
    ok('POI 추출 (병원·편의점)', pois.some((p: any) => p.kind === 'hospital') && pois.some((p: any) => p.kind === 'convenience') && !pois.some((p: any) => /제외/.test(p.name || '')));
    const bh = zlib.gunzipSync(fs.readFileSync(path.join(out, 'layers/osm/buildings.skbd.gz')));
    ok('건물 축약 저장 (20개)', bh.toString('latin1', 0, 4) === 'SKBD' && bh.readUInt32LE(8) === 20);
    ok('라이선스별 레이어 분리 출력', ['layers/osm/roads.json.gz', 'layers/ne/ne_land_korea.geojson.gz', 'layers/sgis/boundaries.geojson.gz', 'world/chunks.bin.gz', 'viewer/roads.json'].every(f => fs.existsSync(path.join(out, f))));
    const ds = JSON.parse(fs.readFileSync(path.join(out, 'layers/sgis/datasets.json'), 'utf8'));
    ok('SGIS ZIP 내 Shapefile(.prj 5186, EUC-KR) + TopoJSON 둘 다 판독, LICENSE 원문 보관', ds.datasets.length >= 2 && ds.datasets.some((d: any) => /\.shp$/.test(d.name) && d.features === 5 && /prj/.test(d.crsSource)) && ds.licenseFiles.length >= 1);

    // ---- 게임 생성기 연동 (플래그 경로) ----
    if (opts.withGen) {
      const g = generateMap(12345, undefined, { real: base });
      const ok1 = g.source === 'real' && !!g.provenance && g.buildings.some(b => b.region === 'daejeon');
      let genBits = 0; for (let i = 0; i < g.provenance!.length; i += 97) if (g.provenance![i] & 8) genBits++;
      ok('gen.ts 실제 기반 모드(real) 생성 + provenance', ok1, `건물 ${g.buildings.length}, generated 표본 ${genBits}`);
      const g2 = generateMap(12345, undefined, { real: null });
      ok('gen.ts 기본(procedural) 경로 유지', g2.source === 'procedural' && g2.provenance === undefined);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  return res;
}

if (/pipeline\.test\.(js|ts)$/.test(process.argv[1] || '')) {
  runPipelineTests({ withGen: process.argv.includes('--gen') }).then(rs => {
    for (const r of rs) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
    console.log(`${rs.filter(r => r.ok).length}/${rs.length} 통과`);
    process.exit(rs.every(r => r.ok) ? 0 : 1);
  }).catch(e => { console.error(e); process.exit(1); });
}
