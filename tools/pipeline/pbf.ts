// OSM PBF 스트리밍 디코더/인코더 (외부 라이브러리 없이 직접 구현)
// 형식: [u32 BE 길이][BlobHeader][Blob] 반복. Blob.zlib_data → PrimitiveBlock.
// 참고 사양: https://wiki.openstreetmap.org/wiki/PBF_Format
import fs from 'node:fs';
import zlib from 'node:zlib';

// ---------------- protobuf 리더 ----------------
export class PB {
  pos = 0;
  constructor(public buf: Uint8Array, public end = buf.length) {}
  eof() { return this.pos >= this.end; }
  varint(): number {
    let r = 0, s = 1, b: number;
    do { b = this.buf[this.pos++]; r += (b & 0x7f) * s; s *= 128; } while (b & 0x80);
    return r;
  }
  svarint(): number { const v = this.varint(); return v % 2 === 1 ? -(v + 1) / 2 : v / 2; }
  key(): [number, number] { const k = this.varint(); return [Math.floor(k / 8), k & 7]; }
  bytes(): Uint8Array { const n = this.varint(); const b = this.buf.subarray(this.pos, this.pos + n); this.pos += n; return b; }
  sub(): PB { const n = this.varint(); const p = new PB(this.buf, this.pos + n); p.pos = this.pos; this.pos += n; return p; }
  skip(wt: number) {
    if (wt === 0) this.varint(); else if (wt === 1) this.pos += 8; else if (wt === 2) { const n = this.varint(); this.pos += n; } else if (wt === 5) this.pos += 4;
    else throw new Error('bad wire type ' + wt);
  }
  packed(signed: boolean, out: number[] = []): number[] {
    const n = this.varint(), end = this.pos + n;
    while (this.pos < end) out.push(signed ? this.svarint() : this.varint());
    return out;
  }
}

const utf8 = new TextDecoder('utf-8');

export interface OsmNode { id: number; lat: number; lon: number; tags: Record<string, string> | null }
export interface OsmWay { id: number; tags: Record<string, string>; refs: number[] }
export interface OsmRelation { id: number; tags: Record<string, string>; members: { type: 'node' | 'way' | 'relation'; ref: number; role: string }[] }
export interface ScanHandlers {
  /** 태그 없는 노드까지 모두 받으려면 true (2패스 좌표 수집용) */
  node?: (id: number, lat: number, lon: number, tags: Record<string, string> | null) => void;
  way?: (w: OsmWay) => void;
  relation?: (r: OsmRelation) => void;
  header?: (bbox: [number, number, number, number] | null) => void;
}

/** 파일을 블록 단위로 읽으며 콜백 호출. 필요 없는 요소 종류는 핸들러를 생략하면 파싱을 건너뛴다. */
export function scanPbf(path: string, h: ScanHandlers, onBlock?: (n: number, bytes: number) => void): { blocks: number } {
  const fd = fs.openSync(path, 'r');
  const size = fs.fstatSync(fd).size;
  let off = 0, blocks = 0;
  const lenBuf = Buffer.alloc(4);
  try {
    while (off < size) {
      fs.readSync(fd, lenBuf, 0, 4, off); off += 4;
      const hl = lenBuf.readUInt32BE(0);
      const hb = Buffer.alloc(hl); fs.readSync(fd, hb, 0, hl, off); off += hl;
      let type = '', dsize = 0;
      const hp = new PB(hb);
      while (!hp.eof()) { const [f, wt] = hp.key(); if (f === 1) type = utf8.decode(hp.bytes()); else if (f === 3) dsize = hp.varint(); else hp.skip(wt); }
      const bb = Buffer.alloc(dsize); fs.readSync(fd, bb, 0, dsize, off); off += dsize;
      const data = decodeBlob(bb);
      if (type === 'OSMHeader') { if (h.header) h.header(parseHeaderBBox(data)); }
      else if (type === 'OSMData') parsePrimitiveBlock(data, h);
      blocks++;
      onBlock?.(blocks, off);
    }
  } finally { fs.closeSync(fd); }
  return { blocks };
}

function decodeBlob(bb: Uint8Array): Uint8Array {
  const p = new PB(bb);
  let raw: Uint8Array | null = null, z: Uint8Array | null = null;
  while (!p.eof()) { const [f, wt] = p.key(); if (f === 1) raw = p.bytes(); else if (f === 3) z = p.bytes(); else if (f === 4 || f === 5 || f === 6 || f === 7) throw new Error('지원하지 않는 Blob 압축(lzma/lz4/zstd)'); else p.skip(wt); }
  if (raw) return raw;
  if (z) return zlib.inflateSync(z);
  return new Uint8Array(0);
}

function parseHeaderBBox(d: Uint8Array): [number, number, number, number] | null {
  const p = new PB(d);
  while (!p.eof()) {
    const [f, wt] = p.key();
    if (f === 1) {
      const b = p.sub(); const v = [0, 0, 0, 0];
      while (!b.eof()) { const [g] = b.key(); v[g - 1] = b.svarint() * 1e-9; }
      return [v[0], v[3], v[1], v[2]]; // left, bottom, right, top → minLon,minLat,maxLon,maxLat
    } else p.skip(wt);
  }
  return null;
}

function parsePrimitiveBlock(d: Uint8Array, h: ScanHandlers) {
  const p = new PB(d);
  let strings: string[] = [];
  const groups: [number, number][] = [];
  let gran = 100, latOff = 0, lonOff = 0;
  while (!p.eof()) {
    const [f, wt] = p.key();
    if (f === 1) { const s = p.sub(); while (!s.eof()) { const [g, w2] = s.key(); if (g === 1) strings.push(utf8.decode(s.bytes())); else s.skip(w2); } }
    else if (f === 2) { const n = p.varint(); groups.push([p.pos, p.pos + n]); p.pos += n; }
    else if (f === 17) gran = p.varint();
    else if (f === 19) latOff = p.varint();
    else if (f === 20) lonOff = p.varint();
    else p.skip(wt);
  }
  const S = strings;
  for (const [a, b] of groups) {
    const g = new PB(d, b); g.pos = a;
    while (!g.eof()) {
      const [f, wt] = g.key();
      if (f === 2 && h.node) parseDense(g.sub(), S, gran, latOff, lonOff, h.node);
      else if (f === 1 && h.node) parseNode(g.sub(), S, gran, latOff, lonOff, h.node);
      else if (f === 3 && h.way) h.way(parseWay(g.sub(), S));
      else if (f === 4 && h.relation) h.relation(parseRel(g.sub(), S));
      else g.skip(wt);
    }
  }
}

function parseDense(p: PB, S: string[], gran: number, latOff: number, lonOff: number, cb: NonNullable<ScanHandlers['node']>) {
  const ids: number[] = [], lats: number[] = [], lons: number[] = [], kv: number[] = [];
  while (!p.eof()) {
    const [f, wt] = p.key();
    if (f === 1 && wt === 2) p.packed(true, ids);
    else if (f === 8 && wt === 2) p.packed(true, lats);
    else if (f === 9 && wt === 2) p.packed(true, lons);
    else if (f === 10 && wt === 2) p.packed(false, kv);
    else p.skip(wt);
  }
  let id = 0, la = 0, lo = 0, k = 0;
  for (let i = 0; i < ids.length; i++) {
    id += ids[i]; la += lats[i]; lo += lons[i];
    let tags: Record<string, string> | null = null;
    if (kv.length) {
      while (k < kv.length && kv[k] !== 0) { (tags ??= {})[S[kv[k]]] = S[kv[k + 1]]; k += 2; }
      k++;
    }
    cb(id, 1e-9 * (latOff + gran * la), 1e-9 * (lonOff + gran * lo), tags);
  }
}

function parseNode(p: PB, S: string[], gran: number, latOff: number, lonOff: number, cb: NonNullable<ScanHandlers['node']>) {
  let id = 0, la = 0, lo = 0; const ks: number[] = [], vs: number[] = [];
  while (!p.eof()) {
    const [f, wt] = p.key();
    if (f === 1) id = p.svarint(); else if (f === 2) p.packed(false, ks); else if (f === 3) p.packed(false, vs);
    else if (f === 8) la = p.svarint(); else if (f === 9) lo = p.svarint(); else p.skip(wt);
  }
  let tags: Record<string, string> | null = null;
  for (let i = 0; i < ks.length; i++) (tags ??= {})[S[ks[i]]] = S[vs[i]];
  cb(id, 1e-9 * (latOff + gran * la), 1e-9 * (lonOff + gran * lo), tags);
}

function parseWay(p: PB, S: string[]): OsmWay {
  let id = 0; const ks: number[] = [], vs: number[] = [], refs: number[] = [];
  while (!p.eof()) {
    const [f, wt] = p.key();
    if (f === 1) id = p.varint(); else if (f === 2) p.packed(false, ks); else if (f === 3) p.packed(false, vs);
    else if (f === 8) p.packed(true, refs); else p.skip(wt);
  }
  for (let i = 1; i < refs.length; i++) refs[i] += refs[i - 1];
  const tags: Record<string, string> = {};
  for (let i = 0; i < ks.length; i++) tags[S[ks[i]]] = S[vs[i]];
  return { id, tags, refs };
}

function parseRel(p: PB, S: string[]): OsmRelation {
  let id = 0; const ks: number[] = [], vs: number[] = [], roles: number[] = [], mem: number[] = [], types: number[] = [];
  while (!p.eof()) {
    const [f, wt] = p.key();
    if (f === 1) id = p.varint(); else if (f === 2) p.packed(false, ks); else if (f === 3) p.packed(false, vs);
    else if (f === 8) p.packed(false, roles); else if (f === 9) p.packed(true, mem); else if (f === 10) p.packed(false, types); else p.skip(wt);
  }
  const tags: Record<string, string> = {};
  for (let i = 0; i < ks.length; i++) tags[S[ks[i]]] = S[vs[i]];
  let ref = 0;
  const members = mem.map((d, i) => { ref += d; return { type: (['node', 'way', 'relation'] as const)[types[i] ?? 0], ref, role: S[roles[i]] ?? '' }; });
  return { id, tags, members };
}

// ---------------- 인코더 (테스트 픽스처 생성용) ----------------
class PW {
  parts: number[] = [];
  varint(v: number) { while (v >= 128) { this.parts.push((v % 128) | 128); v = Math.floor(v / 128); } this.parts.push(v); return this; }
  svarint(v: number) { return this.varint(v < 0 ? -2 * v - 1 : 2 * v); }
  key(f: number, wt: number) { return this.varint(f * 8 + wt); }
  bytes(f: number, b: Uint8Array | number[]) { this.key(f, 2).varint(b.length); for (const x of b) this.parts.push(x); return this; }
  str(f: number, s: string) { return this.bytes(f, Buffer.from(s, 'utf8')); }
  packed(f: number, vals: number[], signed: boolean) { const w = new PW(); for (const v of vals) signed ? w.svarint(v) : w.varint(v); return this.bytes(f, w.parts); }
  u8() { return Uint8Array.from(this.parts); }
}

export interface FixtureNode { id: number; lat: number; lon: number; tags?: Record<string, string> }
export interface FixtureWay { id: number; refs: number[]; tags: Record<string, string> }
export interface FixtureRel { id: number; tags: Record<string, string>; members: { type: 'node' | 'way' | 'relation'; ref: number; role: string }[] }

/** 작은 PBF 파일 생성 (DenseNodes / Ways / Relations 각각 별도 블록) */
export function writePbf(path: string, nodes: FixtureNode[], ways: FixtureWay[], rels: FixtureRel[]) {
  const out: Buffer[] = [];
  const blob = (type: string, data: Uint8Array) => {
    const z = zlib.deflateSync(data);
    const b = new PW().varint(0); b.parts = []; b.key(2, 0).varint(data.length).bytes(3, z);
    const blobBytes = b.u8();
    const hdr = new PW().str(1, type).key(3, 0).varint(blobBytes.length).u8();
    const len = Buffer.alloc(4); len.writeUInt32BE(hdr.length);
    out.push(len, Buffer.from(hdr), Buffer.from(blobBytes));
  };
  blob('OSMHeader', new PW().str(4, 'OsmSchema-V0.6').str(4, 'DenseNodes').u8());
  const block = (fill: (g: PW, st: (s: string) => number) => void) => {
    const strings = [''];
    const st = (s: string) => { let i = strings.indexOf(s); if (i < 0) { strings.push(s); i = strings.length - 1; } return i; };
    const g = new PW(); fill(g, st);
    const stw = new PW(); for (const s of strings) stw.str(1, s);
    blob('OSMData', new PW().bytes(1, stw.parts).bytes(2, g.parts).key(17, 0).varint(100).u8());
  };
  const sorted = [...nodes].sort((a, b) => a.id - b.id);
  block((g, st) => {
    const ids: number[] = [], la: number[] = [], lo: number[] = [], kv: number[] = [];
    let pid = 0, pla = 0, plo = 0;
    for (const n of sorted) {
      const L = Math.round(n.lat * 1e7), O = Math.round(n.lon * 1e7);
      ids.push(n.id - pid); la.push(L - pla); lo.push(O - plo); pid = n.id; pla = L; plo = O;
      for (const [k, v] of Object.entries(n.tags || {})) kv.push(st(k), st(v));
      kv.push(0);
    }
    const d = new PW().packed(1, ids, true).packed(8, la, true).packed(9, lo, true).packed(10, kv, false);
    g.bytes(2, d.parts);
  });
  if (ways.length) block((g, st) => {
    for (const w of ways) {
      const ks = Object.keys(w.tags).map(st), vs = Object.values(w.tags).map(st);
      const refs = w.refs.map((r, i) => r - (i ? w.refs[i - 1] : 0));
      g.bytes(3, new PW().key(1, 0).varint(w.id).packed(2, ks, false).packed(3, vs, false).packed(8, refs, true).parts);
    }
  });
  if (rels.length) block((g, st) => {
    for (const r of rels) {
      const ks = Object.keys(r.tags).map(st), vs = Object.values(r.tags).map(st);
      const mem = r.members.map((m, i) => m.ref - (i ? r.members[i - 1].ref : 0));
      g.bytes(4, new PW().key(1, 0).varint(r.id).packed(2, ks, false).packed(3, vs, false)
        .packed(8, r.members.map(m => st(m.role)), false).packed(9, mem, true)
        .packed(10, r.members.map(m => ['node', 'way', 'relation'].indexOf(m.type)), false).parts);
    }
  });
  fs.writeFileSync(path, Buffer.concat(out));
}
