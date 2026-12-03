// 벡터 데이터 공용 유틸: GeoJSON/TopoJSON/Shapefile(.shp/.dbf) 읽기, 링 조립, 면적·중심, 래스터화
import { CRS, toWgs84 } from './proj';

export type Ring = number[][]; // [[lon,lat],...]
export interface PolyFeature { props: Record<string, any>; polys: Ring[][] } // 폴리곤 = [외곽, 구멍...]
export interface LineFeature { props: Record<string, any>; lines: Ring[] }
export type BBox = [number, number, number, number]; // minLon,minLat,maxLon,maxLat

export const KOREA_BBOX: BBox = [124.5, 32.8, 131.2, 38.9];

export function ringBBox(r: Ring): BBox {
  let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
  for (const [x, y] of r) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; }
  return [a, b, c, d];
}
export const bboxHit = (a: BBox, b: BBox) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

/** 평면 근사 면적(km², 부호 없음)과 중심 */
export function ringAreaCentroid(r: Ring): { area: number; cx: number; cy: number } {
  let A = 0, cx = 0, cy = 0;
  const k = Math.cos(((r[0]?.[1] ?? 36) * Math.PI) / 180);
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const x0 = r[j][0] * k, y0 = r[j][1], x1 = r[i][0] * k, y1 = r[i][1];
    const f = x0 * y1 - x1 * y0;
    A += f; cx += (x0 + x1) * f; cy += (y0 + y1) * f;
  }
  if (Math.abs(A) < 1e-15) { const [a, b, c, d] = ringBBox(r); return { area: 0, cx: (a + c) / 2, cy: (b + d) / 2 }; }
  return { area: (Math.abs(A) / 2) * 111.32 * 110.95, cx: cx / (3 * A) / k, cy: cy / (3 * A) };
}

// ---------------- GeoJSON ----------------
export function readGeoJSON(json: any, crs: CRS | null) {
  const polys: PolyFeature[] = [], lines: LineFeature[] = [];
  const conv = (c: number[]) => (crs && crs.kind !== 'geographic') || crs?.towgs84 ? toWgs84(c[0], c[1], crs!) : [c[0], c[1]];
  const feats = json.type === 'FeatureCollection' ? json.features : json.type === 'Feature' ? [json] : [{ type: 'Feature', properties: {}, geometry: json }];
  for (const f of feats) {
    const g = f.geometry; if (!g) continue;
    const props = f.properties || {};
    const geoms = g.type === 'GeometryCollection' ? g.geometries : [g];
    for (const gg of geoms) {
      if (gg.type === 'Polygon') polys.push({ props, polys: [gg.coordinates.map((r: number[][]) => r.map(conv))] });
      else if (gg.type === 'MultiPolygon') polys.push({ props, polys: gg.coordinates.map((p: number[][][]) => p.map(r => r.map(conv))) });
      else if (gg.type === 'LineString') lines.push({ props, lines: [gg.coordinates.map(conv)] });
      else if (gg.type === 'MultiLineString') lines.push({ props, lines: gg.coordinates.map((l: number[][]) => l.map(conv)) });
    }
  }
  return { polys, lines };
}

// ---------------- TopoJSON ----------------
export function topoToGeo(topo: any): any {
  const tf = topo.transform;
  const arcs: number[][][] = topo.arcs.map((arc: number[][]) => {
    let x = 0, y = 0;
    return arc.map(p => {
      if (tf) { x += p[0]; y += p[1]; return [x * tf.scale[0] + tf.translate[0], y * tf.scale[1] + tf.translate[1]]; }
      return [p[0], p[1]];
    });
  });
  const arcPts = (i: number) => (i >= 0 ? arcs[i] : [...arcs[~i]].reverse());
  const ring = (ids: number[]) => { const out: number[][] = []; ids.forEach((id, k) => { const pts = arcPts(id); out.push(...(k ? pts.slice(1) : pts)); }); return out; };
  const geom = (g: any): any => {
    switch (g.type) {
      case 'Polygon': return { type: 'Polygon', coordinates: g.arcs.map(ring) };
      case 'MultiPolygon': return { type: 'MultiPolygon', coordinates: g.arcs.map((p: number[][]) => p.map(ring)) };
      case 'LineString': return { type: 'LineString', coordinates: ring(g.arcs) };
      case 'MultiLineString': return { type: 'MultiLineString', coordinates: g.arcs.map(ring) };
      default: return null;
    }
  };
  const features: any[] = [];
  for (const obj of Object.values<any>(topo.objects)) {
    const list = obj.type === 'GeometryCollection' ? obj.geometries : [obj];
    for (const g of list) features.push({ type: 'Feature', properties: g.properties || {}, geometry: geom(g) });
  }
  return { type: 'FeatureCollection', features };
}

// ---------------- Shapefile ----------------
export function readDbf(buf: Buffer, encoding?: string): Record<string, any>[] {
  const n = buf.readUInt32LE(4), hl = buf.readUInt16LE(8), rl = buf.readUInt16LE(10);
  const fields: { name: string; type: string; len: number }[] = [];
  for (let p = 32; p < hl - 1 && buf[p] !== 0x0d; p += 32) fields.push({ name: buf.toString('latin1', p, p + 11).replace(/\0.*$/, ''), type: String.fromCharCode(buf[p + 11]), len: buf[p + 16] });
  let dec = new TextDecoder(encoding || 'utf-8');
  if (!encoding) { // 인코딩 추정: UTF-8로 깨지면 EUC-KR(CP949)
    const sample = buf.subarray(hl, Math.min(buf.length, hl + rl * Math.min(n, 200)));
    if (new TextDecoder('utf-8').decode(sample).includes('�')) dec = new TextDecoder('euc-kr');
  }
  const rows: Record<string, any>[] = [];
  for (let i = 0; i < n; i++) {
    let p = hl + i * rl + 1;
    const row: Record<string, any> = {};
    for (const f of fields) {
      const s = dec.decode(buf.subarray(p, p + f.len)).trim();
      row[f.name] = f.type === 'N' || f.type === 'F' ? (s === '' ? null : Number(s)) : s;
      p += f.len;
    }
    rows.push(row);
  }
  return rows;
}

export function readShp(shp: Buffer, props: Record<string, any>[], crs: CRS | null) {
  const polys: PolyFeature[] = [], lines: LineFeature[] = [];
  const conv = (x: number, y: number) => (crs && (crs.kind !== 'geographic' || crs.towgs84) ? toWgs84(x, y, crs) : [x, y]);
  let p = 100, k = 0;
  while (p + 8 <= shp.length) {
    const len = shp.readInt32BE(p + 4) * 2; const r = p + 8; p = r + len;
    const type = shp.readInt32LE(r);
    const pr = props[k++] || {};
    if (type === 5 || type === 3 || type === 15 || type === 13) {
      const nParts = shp.readInt32LE(r + 36), nPts = shp.readInt32LE(r + 40);
      const parts: number[] = []; for (let i = 0; i < nParts; i++) parts.push(shp.readInt32LE(r + 44 + i * 4));
      const pts0 = r + 44 + nParts * 4;
      const rings: Ring[] = parts.map((s, i) => {
        const e = i + 1 < nParts ? parts[i + 1] : nPts; const out: Ring = [];
        for (let j = s; j < e; j++) out.push(conv(shp.readDoubleLE(pts0 + j * 16), shp.readDoubleLE(pts0 + j * 16 + 8)));
        return out;
      });
      if (type === 5 || type === 15) polys.push({ props: pr, polys: groupShpRings(rings) });
      else lines.push({ props: pr, lines: rings });
    }
  }
  return { polys, lines };
}

/** Shapefile 폴리곤: 시계방향=외곽, 반시계=구멍 */
function groupShpRings(rings: Ring[]): Ring[][] {
  const out: Ring[][] = [];
  const holes: Ring[] = [];
  for (const r of rings) (signedArea(r) < 0 ? out.push([r]) : holes.push(r));
  for (const h of holes) {
    const tgt = out.find(o => pointInRing(h[0][0], h[0][1], o[0]));
    if (tgt) tgt.push(h); else out.push([h]);
  }
  return out;
}
export function signedArea(r: Ring) { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] * r[i][1] - r[i][0] * r[j][1]); return s / 2; }
export function pointInRing(x: number, y: number, r: Ring) {
  let ins = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i], [xj, yj] = r[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) ins = !ins;
  }
  return ins;
}

/** 끝점을 공유하는 선분(노드 id 열)을 이어 닫힌 링으로 조립. 반환: 닫힌 링들, 닫히지 않은 체인 수 */
export function joinRings(chains: number[][]): { closed: number[][]; open: number[][] } {
  const pool = chains.filter(c => c.length >= 2).map(c => [...c]);
  const closed: number[][] = [], open: number[][] = [];
  const byStart = new Map<number, number[][]>();
  const add = (c: number[]) => { const a = byStart.get(c[0]); a ? a.push(c) : byStart.set(c[0], [c]); };
  const done = new Set<number[]>();
  for (const c of pool) if (c[0] === c[c.length - 1]) { closed.push(c); done.add(c); } else add(c);
  const byEnd = new Map<number, number[][]>();
  for (const c of pool) if (!done.has(c)) { const a = byEnd.get(c[c.length - 1]); a ? a.push(c) : byEnd.set(c[c.length - 1], [c]); }
  const take = (m: Map<number, number[][]>, k: number) => { const a = m.get(k); if (!a) return null; while (a.length && done.has(a[a.length - 1])) a.pop(); return a.length ? a.pop()! : null; };
  for (const c0 of pool) {
    if (done.has(c0)) continue;
    done.add(c0);
    let cur = [...c0];
    for (let guard = 0; guard < 100000; guard++) {
      if (cur[0] === cur[cur.length - 1]) break;
      let nx = take(byStart, cur[cur.length - 1]);
      if (nx) { done.add(nx); cur = cur.concat(nx.slice(1)); continue; }
      nx = take(byEnd, cur[cur.length - 1]); // 방향이 뒤집힌 조각
      if (nx) { done.add(nx); cur = cur.concat([...nx].reverse().slice(1)); continue; }
      break;
    }
    (cur[0] === cur[cur.length - 1] ? closed : open).push(cur);
  }
  return { closed, open };
}

// ---------------- 래스터화 (게임 타일 좌표) ----------------
/** 짝홀(even-odd) 규칙 스캔라인 채우기. rings 는 타일 좌표 [x,y]. fn(x,y) 호출 */
export function fillRings(rings: number[][][], W: number, H: number, fn: (x: number, y: number) => void) {
  let minY = Infinity, maxY = -Infinity;
  for (const r of rings) for (const p of r) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
  const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(H - 1, Math.ceil(maxY));
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5, xs: number[] = [];
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xa, ya] = r[j], [xb, yb] = r[i];
      if ((ya <= yc && yb > yc) || (yb <= yc && ya > yc)) xs.push(xa + ((yc - ya) / (yb - ya)) * (xb - xa));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const a = Math.max(0, Math.ceil(xs[i] - 0.5)), b = Math.min(W - 1, Math.floor(xs[i + 1] - 0.5));
      for (let x = a; x <= b; x++) fn(x, y);
    }
  }
}

/** 두께 있는 선 래스터화 (반경 rad 타일, rad<=0.5 이면 1칸 선) */
export function strokeLine(pts: number[][], rad: number, W: number, H: number, fn: (x: number, y: number) => void) {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 0.4));
    for (let k = 0; k <= n; k++) {
      const px = x1 + ((x2 - x1) * k) / n, py = y1 + ((y2 - y1) * k) / n;
      if (rad <= 0.5) { const x = Math.floor(px), y = Math.floor(py); if (x >= 0 && y >= 0 && x < W && y < H) fn(x, y); continue; }
      for (let yy = Math.floor(py - rad); yy <= Math.ceil(py + rad); yy++) for (let xx = Math.floor(px - rad); xx <= Math.ceil(px + rad); xx++) {
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        if ((xx + 0.5 - px) ** 2 + (yy + 0.5 - py) ** 2 <= rad * rad + 0.25) fn(xx, yy);
      }
    }
  }
}
