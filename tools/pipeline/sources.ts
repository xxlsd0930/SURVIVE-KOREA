// 원본 파일 목록·해시·형식 판별, Natural Earth / SGIS 읽기
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ZipReader } from './zip';
import { CRS, parsePrj, guessCrs, toWgs84, KNOWN_CRS } from './proj';
import { readGeoJSON, topoToGeo, readShp, readDbf, PolyFeature, LineFeature, KOREA_BBOX, bboxHit, ringBBox, ringAreaCentroid, BBox } from './vector';

export interface SourceInfo {
  path: string; size: number; sha256: string; kind: string; license: string; attribution: string;
  crs?: string; crsSource?: string; bbox?: BBox | null; featureCount?: number; notes: string[];
}

export function listFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p)); else out.push(p);
  }
  return out.sort();
}

export function sha256File(p: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(p, 'r'); const buf = Buffer.alloc(1 << 22);
  let n: number, off = 0;
  while ((n = fs.readSync(fd, buf, 0, buf.length, off)) > 0) { h.update(buf.subarray(0, n)); off += n; }
  fs.closeSync(fd);
  return h.digest('hex');
}

export const LICENSES = {
  osm: { license: 'ODbL 1.0 (Open Database License)', attribution: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },
  ne: { license: 'Public Domain (Natural Earth)', attribution: 'Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com', url: 'https://www.naturalearthdata.com/about/terms-of-use/' },
  sgis: { license: '확인 필요 — 원본 압축 파일 내 LICENSE/README 및 통계청(SGIS) 이용약관 확인 전까지 별도 레이어로만 사용', attribution: '통계청 SGIS 기반 행정경계(추정, southkorea-maps)', url: 'https://sgis.kostat.go.kr' },
  generated: { license: '프로젝트 생성물', attribution: 'SURVIVE KOREA 절차 생성', url: '' },
};

// ---------------- Natural Earth ----------------
export function loadNaturalEarth(file: string): { polys: PolyFeature[]; lines: LineFeature[]; total: number } {
  const json = JSON.parse(fs.readFileSync(file, 'utf8'));
  const { polys, lines } = readGeoJSON(json, null);
  const total = polys.length + lines.length;
  // 한반도 주변 bbox로 잘라 보관 (폴리곤은 bbox가 겹치는 링만)
  const P: PolyFeature[] = [];
  for (const f of polys) {
    const kept = f.polys.filter(p => bboxHit(ringBBox(p[0]), KOREA_BBOX));
    if (kept.length) P.push({ props: f.props, polys: kept });
  }
  const L = lines.map(f => ({ props: f.props, lines: f.lines.filter(l => bboxHit(ringBBox(l), KOREA_BBOX)) })).filter(f => f.lines.length);
  return { polys: P, lines: L, total };
}

// ---------------- SGIS / 행정경계 ----------------
export interface BoundaryDataset { name: string; container: string; crs: string; crsSource: string; features: PolyFeature[]; notes: string[]; license?: string }

/** ZIP(또는 폴더) 안의 GeoJSON/TopoJSON/Shapefile 행정경계 데이터셋을 모두 읽는다 */
export function loadBoundarySets(files: string[]): { sets: BoundaryDataset[]; licenseTexts: { file: string; text: string }[] } {
  const sets: BoundaryDataset[] = [];
  const licenseTexts: { file: string; text: string }[] = [];
  const handle = (container: string, entries: { name: string; read: () => Buffer }[]) => {
    const byName = new Map(entries.map(e => [e.name.toLowerCase(), e]));
    for (const e of entries) {
      const lower = e.name.toLowerCase();
      const base = path.basename(lower);
      if (/^(license|licence|copying|notice|readme)(\.|$)/.test(base) || base.endsWith('license.md') || base.endsWith('license.txt')) {
        licenseTexts.push({ file: `${container}:${e.name}`, text: e.read().toString('utf8').slice(0, 4000) });
        continue;
      }
      try {
        if (lower.endsWith('.json') || lower.endsWith('.geojson') || lower.endsWith('.topojson')) {
          const json = JSON.parse(e.read().toString('utf8'));
          if (!json || typeof json !== 'object') continue;
          const geo = json.type === 'Topology' ? topoToGeo(json) : json;
          if (geo.type !== 'FeatureCollection' && geo.type !== 'Feature') continue;
          const crsInfo = detectGeoJsonCrs(geo);
          const { polys } = readGeoJSON(geo, crsInfo.crs);
          if (polys.length) sets.push({ name: e.name, container, crs: crsInfo.crs?.name ?? '알 수 없음', crsSource: crsInfo.reason + (json.type === 'Topology' ? ' (TopoJSON)' : ''), features: polys, notes: [] });
        } else if (lower.endsWith('.shp')) {
          const stem = lower.slice(0, -4);
          const dbf = byName.get(stem + '.dbf'), prj = byName.get(stem + '.prj'), cpg = byName.get(stem + '.cpg');
          const shpBuf = e.read();
          let crs: CRS | null = null, reason = '';
          if (prj) { crs = parsePrj(prj.read().toString('latin1')); reason = crs ? '.prj' : '.prj 해석 실패'; }
          if (!crs) {
            const g = guessCrs(shpBuf.readDoubleLE(36), shpBuf.readDoubleLE(44), shpBuf.readDoubleLE(52), shpBuf.readDoubleLE(60));
            crs = g.crs; reason = (reason ? reason + '; ' : '') + '범위 추정: ' + g.reason;
          }
          const enc = cpg ? cpg.read().toString('latin1').trim().toLowerCase().replace(/^cp949$|^949$/, 'euc-kr') : undefined;
          const props = dbf ? readDbf(dbf.read(), enc) : [];
          const { polys } = readShp(shpBuf, props, crs);
          if (polys.length) sets.push({ name: e.name, container, crs: crs?.name ?? '알 수 없음', crsSource: reason, features: polys, notes: [] });
        }
      } catch (err: any) {
        sets.push({ name: e.name, container, crs: '-', crsSource: '-', features: [], notes: ['읽기 실패: ' + String(err?.message || err)] });
      }
    }
  };
  for (const f of files) {
    if (f.toLowerCase().endsWith('.zip')) {
      const z = new ZipReader(f);
      handle(path.basename(f), z.entries.filter(e => !e.name.endsWith('/')).map(e => ({ name: e.name, read: () => z.read(e) })));
    } else handle(path.dirname(f), [{ name: path.basename(f), read: () => fs.readFileSync(f) }]);
  }
  return { sets, licenseTexts };
}

function detectGeoJsonCrs(geo: any): { crs: CRS | null; reason: string } {
  const named = geo.crs?.properties?.name as string | undefined;
  if (named) {
    const m = named.match(/EPSG:*:?(\d+)/i);
    if (m) {
      if (KNOWN_CRS[Number(m[1])]) return { crs: KNOWN_CRS[Number(m[1])], reason: `GeoJSON crs 속성 (${named})` };
    }
    if (/CRS84/i.test(named)) return { crs: null, reason: 'GeoJSON crs 속성 CRS84' };
  }
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity, n = 0;
  const visit = (x: any) => { if (typeof x[0] === 'number') { a = Math.min(a, x[0]); b = Math.min(b, x[1]); c = Math.max(c, x[0]); d = Math.max(d, x[1]); n++; } else for (const y of x) visit(y); };
  for (const f of geo.features || [geo]) { const g = f.geometry; if (g?.coordinates) visit(g.coordinates); if (n > 20000) break; }
  const g = guessCrs(a, b, c, d);
  return { crs: g.crs && g.crs.kind === 'geographic' ? null : g.crs, reason: 'GeoJSON 좌표 범위 추정: ' + g.reason };
}

// 시도 코드 (2013 통계청 코드 / 2018+ 행정표준코드 양쪽)
const PROVINCE: Record<string, { name: string; type: string }> = {
  '11': { name: '서울특별시', type: '특별시' },
  '21': { name: '부산광역시', type: '광역시' }, '22': { name: '대구광역시', type: '광역시' }, '23': { name: '인천광역시', type: '광역시' },
  '24': { name: '광주광역시', type: '광역시' }, '25': { name: '대전광역시', type: '광역시' }, '26': { name: '울산광역시', type: '광역시' },
  '29': { name: '세종특별자치시', type: '특별자치시' },
  '31': { name: '경기도', type: '도' }, '32': { name: '강원도', type: '도' }, '33': { name: '충청북도', type: '도' }, '34': { name: '충청남도', type: '도' },
  '35': { name: '전라북도', type: '도' }, '36': { name: '전라남도', type: '도' }, '37': { name: '경상북도', type: '도' }, '38': { name: '경상남도', type: '도' }, '39': { name: '제주특별자치도', type: '도' },
};
const PROVINCE_NEW: Record<string, { name: string; type: string }> = {
  '11': PROVINCE['11'], '26': { name: '부산광역시', type: '광역시' }, '27': { name: '대구광역시', type: '광역시' }, '28': { name: '인천광역시', type: '광역시' },
  '29': { name: '광주광역시', type: '광역시' }, '30': { name: '대전광역시', type: '광역시' }, '31': { name: '울산광역시', type: '광역시' }, '36': { name: '세종특별자치시', type: '특별자치시' },
  '41': { name: '경기도', type: '도' }, '42': { name: '강원도', type: '도' }, '51': { name: '강원특별자치도', type: '도' }, '43': { name: '충청북도', type: '도' }, '44': { name: '충청남도', type: '도' },
  '45': { name: '전라북도', type: '도' }, '52': { name: '전북특별자치도', type: '도' }, '46': { name: '전라남도', type: '도' }, '47': { name: '경상북도', type: '도' }, '48': { name: '경상남도', type: '도' }, '50': { name: '제주특별자치도', type: '도' },
};

export interface SpawnRegion {
  id: string; name: string; type: string; province: string; codes: string[];
  lon: number; lat: number; bbox: BBox; areaKm2: number; parts: number; provenance: 'sgis' | 'osm';
}

const pickProp = (p: Record<string, any>, keys: string[]) => { for (const k of keys) if (p[k] != null && p[k] !== '') return String(p[k]); return ''; };

/** 시군구 경계 → 특별시·광역시·시·군 단위 출생 지역 (광역시의 구, 일반시의 구는 상위로 병합) */
export function buildSpawnRegions(set: BoundaryDataset): { regions: SpawnRegion[]; scheme: string; skipped: number } {
  type Acc = { name: string; type: string; province: string; codes: string[]; area: number; sx: number; sy: number; bbox: BBox; parts: number };
  const acc = new Map<string, Acc>();
  let skipped = 0;
  // 코드 체계 판별: 2018+ 코드는 41xxx(경기) 등 41~52 가 등장
  const codes = set.features.map(f => pickProp(f.props, ['code', 'SIG_CD', 'sig_cd', 'ADM_SECT_C', 'adm_cd', 'CODE', 'id']));
  const scheme = codes.some(c => /^(4[1-8]|5[0-2])/.test(c)) ? 'new' : 'kostat2013';
  const table = scheme === 'new' ? PROVINCE_NEW : PROVINCE;
  set.features.forEach((f, i) => {
    const code = codes[i];
    const name = pickProp(f.props, ['name', 'SIG_KOR_NM', 'sig_kor_nm', 'SGG_NM', 'NAME', 'name_kor', 'title']);
    const prov = table[code.slice(0, 2)];
    if (!name || !prov) { skipped++; return; }
    let rname: string, rtype: string;
    if (prov.type !== '도') { rname = prov.name; rtype = prov.type; }
    else {
      const m = name.match(/^(.+?시)\s*(.+구)$/);
      rname = m ? m[1] : name.replace(/\s+/g, '');
      rtype = rname.endsWith('군') ? '군' : rname.endsWith('시') ? '시' : '기타';
    }
    const key = `${prov.name}|${rname}`;
    let a = acc.get(key);
    if (!a) { a = { name: rname, type: rtype, province: prov.name, codes: [], area: 0, sx: 0, sy: 0, bbox: [Infinity, Infinity, -Infinity, -Infinity], parts: 0 }; acc.set(key, a); }
    a.codes.push(code);
    for (const poly of f.polys) {
      const r = ringAreaCentroid(poly[0]);
      a.area += r.area; a.sx += r.cx * r.area; a.sy += r.cy * r.area; a.parts++;
      const bb = ringBBox(poly[0]);
      a.bbox = [Math.min(a.bbox[0], bb[0]), Math.min(a.bbox[1], bb[1]), Math.max(a.bbox[2], bb[2]), Math.max(a.bbox[3], bb[3])];
    }
  });
  const regions: SpawnRegion[] = [...acc.values()].map(a => ({
    id: a.codes.slice().sort()[0], name: a.name, type: a.type, province: a.province, codes: a.codes.sort(),
    lon: a.area ? a.sx / a.area : (a.bbox[0] + a.bbox[2]) / 2, lat: a.area ? a.sy / a.area : (a.bbox[1] + a.bbox[3]) / 2,
    bbox: a.bbox, areaKm2: Math.round(a.area), parts: a.parts, provenance: 'sgis',
  }));
  return { regions, scheme, skipped };
}

export { toWgs84 };
