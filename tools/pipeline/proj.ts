// 좌표계 변환: 한국에서 쓰는 횡메르카토르(TM) 계열 정·역투영 + .prj(WKT) 판별.
// 공식: Snyder, "Map Projections — A Working Manual" (USGS PP 1395) 횡메르카토르 타원체 급수.
export interface Ellipsoid { name: string; a: number; f: number }
export interface TMParams { name: string; epsg?: number; ell: Ellipsoid; lat0: number; lon0: number; k0: number; fe: number; fn: number; towgs84?: number[] }
export type CRS = { kind: 'geographic'; name: string; epsg?: number; towgs84?: number[]; ell?: Ellipsoid } | ({ kind: 'tm' } & TMParams);

export const GRS80: Ellipsoid = { name: 'GRS80', a: 6378137, f: 1 / 298.257222101 };
export const WGS84E: Ellipsoid = { name: 'WGS84', a: 6378137, f: 1 / 298.257223563 };
export const BESSEL: Ellipsoid = { name: 'Bessel 1841', a: 6377397.155, f: 1 / 299.1528128 };
// 구 한국측지계(Tokyo datum) → WGS84 7변수 (EPSG:2097 등에서 쓰는 값)
const KOREA_OLD_TOWGS84 = [-115.8, 474.99, 674.11, 1.16, -2.31, -1.63, 6.43];

const tm = (epsg: number, name: string, ell: Ellipsoid, lon0: number, k0: number, fe: number, fn: number, towgs84?: number[]): CRS =>
  ({ kind: 'tm', epsg, name, ell, lat0: 38, lon0, k0, fe, fn, towgs84 });
export const KNOWN_CRS: Record<number, CRS> = {
  4326: { kind: 'geographic', name: 'WGS 84', epsg: 4326 },
  4737: { kind: 'geographic', name: 'Korea 2000', epsg: 4737 },
  5179: tm(5179, 'Korea 2000 / Unified CS (UTM-K)', GRS80, 127.5, 0.9996, 1000000, 2000000),
  5181: tm(5181, 'Korea 2000 / Central Belt (FN 500000)', GRS80, 127, 1, 200000, 500000),
  5185: tm(5185, 'Korea 2000 / West Belt 2010', GRS80, 125, 1, 200000, 600000),
  5186: tm(5186, 'Korea 2000 / Central Belt 2010', GRS80, 127, 1, 200000, 600000),
  5187: tm(5187, 'Korea 2000 / East Belt 2010', GRS80, 129, 1, 200000, 600000),
  5188: tm(5188, 'Korea 2000 / East Sea Belt 2010', GRS80, 131, 1, 200000, 600000),
  2097: tm(2097, 'Korean 1985 / Central Belt (Bessel)', BESSEL, 127, 1, 200000, 500000, KOREA_OLD_TOWGS84),
};

const D2R = Math.PI / 180;

function consts(e: Ellipsoid) {
  const e2 = e.f * (2 - e.f), e4 = e2 * e2, e6 = e4 * e2;
  return { a: e.a, e2, e4, e6, ep2: e2 / (1 - e2) };
}
function meridian(c: ReturnType<typeof consts>, phi: number) {
  const { a, e2, e4, e6 } = c;
  return a * ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi - ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi)
    + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi) - ((35 * e6) / 3072) * Math.sin(6 * phi));
}

export function tmForward(lon: number, lat: number, p: TMParams): [number, number] {
  const c = consts(p.ell);
  const phi = lat * D2R, lam = lon * D2R, lam0 = p.lon0 * D2R;
  const N = c.a / Math.sqrt(1 - c.e2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2, C = c.ep2 * Math.cos(phi) ** 2, A = (lam - lam0) * Math.cos(phi);
  const M = meridian(c, phi), M0 = meridian(c, p.lat0 * D2R);
  const x = p.k0 * N * (A + ((1 - T + C) * A ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * c.ep2) * A ** 5) / 120) + p.fe;
  const y = p.k0 * (M - M0 + N * Math.tan(phi) * (A * A / 2 + ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * c.ep2) * A ** 6) / 720)) + p.fn;
  return [x, y];
}

export function tmInverse(x: number, y: number, p: TMParams): [number, number] {
  const c = consts(p.ell);
  const M = meridian(c, p.lat0 * D2R) + (y - p.fn) / p.k0;
  const mu = M / (c.a * (1 - c.e2 / 4 - (3 * c.e4) / 64 - (5 * c.e6) / 256));
  const e1 = (1 - Math.sqrt(1 - c.e2)) / (1 + Math.sqrt(1 - c.e2));
  const phi1 = mu + ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) + ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu)
    + ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) + ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const s = Math.sin(phi1), cs = Math.cos(phi1), tn = Math.tan(phi1);
  const C1 = c.ep2 * cs * cs, T1 = tn * tn, N1 = c.a / Math.sqrt(1 - c.e2 * s * s);
  const R1 = (c.a * (1 - c.e2)) / Math.pow(1 - c.e2 * s * s, 1.5);
  const D = (x - p.fe) / (N1 * p.k0);
  const phi = phi1 - ((N1 * tn) / R1) * (D * D / 2 - ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * c.ep2) * D ** 4) / 24
    + ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * c.ep2 - 3 * C1 * C1) * D ** 6) / 720);
  const lam = p.lon0 * D2R + (D - ((1 + 2 * T1 + C1) * D ** 3) / 6 + ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * c.ep2 + 24 * T1 * T1) * D ** 5) / 120) / cs;
  return [lam / D2R, phi / D2R];
}

/** 7변수 Helmert(위치벡터 방식)로 datum 변환: 원래 타원체 경위도 → WGS84 경위도 */
export function datumToWgs84(lon: number, lat: number, ell: Ellipsoid, t: number[]): [number, number] {
  const geo2ecef = (lo: number, la: number, e: Ellipsoid) => {
    const c = consts(e), p = la * D2R, l = lo * D2R, N = c.a / Math.sqrt(1 - c.e2 * Math.sin(p) ** 2);
    return [N * Math.cos(p) * Math.cos(l), N * Math.cos(p) * Math.sin(l), N * (1 - c.e2) * Math.sin(p)];
  };
  const [X, Y, Z] = geo2ecef(lon, lat, ell);
  const [tx, ty, tz, rxs, rys, rzs, sppm] = [...t, 0, 0, 0, 0].slice(0, 7);
  const AS = Math.PI / (180 * 3600), rx = rxs * AS, ry = rys * AS, rz = rzs * AS, m = 1 + sppm * 1e-6;
  const X2 = tx + m * (X - rz * Y + ry * Z), Y2 = ty + m * (rz * X + Y - rx * Z), Z2 = tz + m * (-ry * X + rx * Y + Z);
  const c = consts(WGS84E), pr = Math.hypot(X2, Y2);
  let la = Math.atan2(Z2, pr * (1 - c.e2));
  for (let i = 0; i < 6; i++) { const N = c.a / Math.sqrt(1 - c.e2 * Math.sin(la) ** 2); la = Math.atan2(Z2 + c.e2 * N * Math.sin(la), pr); }
  return [Math.atan2(Y2, X2) / D2R, la / D2R];
}

/** 임의 CRS 좌표 → WGS84 [lon, lat]. GRS80(Korea 2000)과 WGS84 차이는 수 mm라 동일 취급. */
export function toWgs84(x: number, y: number, crs: CRS): [number, number] {
  if (crs.kind === 'geographic') return crs.towgs84 && crs.ell ? datumToWgs84(x, y, crs.ell, crs.towgs84) : [x, y];
  const [lo, la] = tmInverse(x, y, crs);
  return crs.towgs84 ? datumToWgs84(lo, la, crs.ell, crs.towgs84) : [lo, la];
}

/** ESRI/OGC WKT(.prj) 해석. 실패 시 null */
export function parsePrj(wkt: string): CRS | null {
  const auth = [...wkt.matchAll(/AUTHORITY\["EPSG",\s*"?(\d+)"?\]/gi)].map(m => Number(m[1]));
  const top = auth.length ? auth[auth.length - 1] : null; // 최상위 AUTHORITY 는 보통 마지막
  if (top && KNOWN_CRS[top]) return KNOWN_CRS[top];
  const isProj = /^\s*PROJCS/i.test(wkt);
  const ellName = /bessel/i.test(wkt) ? BESSEL : /GRS[_ ]?1980|GRS80/i.test(wkt) ? GRS80 : WGS84E;
  const tw = wkt.match(/TOWGS84\[([^\]]+)\]/i)?.[1].split(',').map(Number);
  if (!isProj) return { kind: 'geographic', name: (wkt.match(/GEOGCS\["([^"]+)"/i)?.[1]) || 'geographic', ell: ellName, towgs84: tw && tw.some(v => v !== 0) ? tw : undefined };
  if (!/Transverse_Mercator/i.test(wkt)) return null;
  const par = (n: string) => { const m = wkt.match(new RegExp(`PARAMETER\\["${n}",\\s*([-0-9.eE]+)\\]`, 'i')); return m ? Number(m[1]) : NaN; };
  const p: CRS = {
    kind: 'tm', name: wkt.match(/PROJCS\["([^"]+)"/i)?.[1] || 'TM', ell: ellName,
    lat0: par('latitude_of_origin'), lon0: par('central_meridian'), k0: par('scale_factor'), fe: par('false_easting'), fn: par('false_northing'),
    towgs84: ellName === BESSEL ? (tw && tw.some(v => v !== 0) ? tw : KOREA_OLD_TOWGS84) : undefined,
  };
  if ([p.lat0, p.lon0, p.k0, p.fe, p.fn].some(Number.isNaN)) return null;
  return p;
}

/** .prj 가 없을 때 좌표 범위로 추정 (확실하지 않으므로 경고와 함께 사용) */
export function guessCrs(minX: number, minY: number, maxX: number, maxY: number): { crs: CRS | null; reason: string } {
  if (minX > 100 && maxX < 140 && minY > 20 && maxY < 50) return { crs: KNOWN_CRS[4326], reason: '경위도 범위' };
  if (minX > 600000 && maxX < 1500000 && minY > 1300000 && maxY < 2300000) return { crs: KNOWN_CRS[5179], reason: 'UTM-K(5179) 범위' };
  if (minX > -100000 && maxX < 600000 && minY > 0 && maxY < 900000) return { crs: KNOWN_CRS[5186], reason: '중부원점 범위 — 5181/5186/2097 구분 불가(가정: 5186), 확인 필요' };
  return { crs: null, reason: '알 수 없는 좌표 범위' };
}
