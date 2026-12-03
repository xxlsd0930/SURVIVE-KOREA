// ZIP 리더/라이터 (중앙 디렉터리 파서 + node:zlib inflateRaw). ZIP64·암호화는 지원하지 않는다.
import fs from 'node:fs';
import zlib from 'node:zlib';

export interface ZipEntry { name: string; method: number; compSize: number; size: number; offset: number; crc: number }

function decodeName(b: Buffer, utf8Flag: boolean): string {
  if (utf8Flag) return b.toString('utf8');
  const u = new TextDecoder('utf-8', { fatal: false }).decode(b);
  if (!u.includes('�')) return u;
  return new TextDecoder('euc-kr').decode(b); // 한국어 Windows에서 만든 ZIP(CP949) 대비
}

export class ZipReader {
  readonly entries: ZipEntry[] = [];
  private buf: Buffer;
  constructor(pathOrBuf: string | Buffer) {
    this.buf = typeof pathOrBuf === 'string' ? fs.readFileSync(pathOrBuf) : pathOrBuf;
    const b = this.buf;
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('ZIP EOCD를 찾을 수 없음');
    const n = b.readUInt16LE(eocd + 10);
    let p = b.readUInt32LE(eocd + 16);
    if (p === 0xffffffff) throw new Error('ZIP64 미지원');
    for (let k = 0; k < n; k++) {
      if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('중앙 디렉터리 손상');
      const flags = b.readUInt16LE(p + 8), method = b.readUInt16LE(p + 10), crc = b.readUInt32LE(p + 16);
      const compSize = b.readUInt32LE(p + 20), size = b.readUInt32LE(p + 24);
      const nl = b.readUInt16LE(p + 28), el = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32);
      const offset = b.readUInt32LE(p + 42);
      const name = decodeName(b.subarray(p + 46, p + 46 + nl), (flags & 0x800) !== 0);
      this.entries.push({ name, method, compSize, size, offset, crc });
      p += 46 + nl + el + cl;
    }
  }
  read(e: ZipEntry | string): Buffer {
    const ent = typeof e === 'string' ? this.entries.find(x => x.name === e) : e;
    if (!ent) throw new Error('없는 항목: ' + e);
    const b = this.buf, p = ent.offset;
    if (b.readUInt32LE(p) !== 0x04034b50) throw new Error('로컬 헤더 손상');
    const start = p + 30 + b.readUInt16LE(p + 26) + b.readUInt16LE(p + 28);
    const raw = b.subarray(start, start + ent.compSize);
    if (ent.method === 0) return Buffer.from(raw);
    if (ent.method === 8) return zlib.inflateRawSync(raw);
    throw new Error(`지원하지 않는 압축 방식 ${ent.method}: ${ent.name}`);
  }
}

// CRC32 (라이터용)
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function crc32(b: Uint8Array) { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** 테스트용 간단한 ZIP 생성 (deflate) */
export function writeZip(path: string, files: Record<string, Buffer | string>) {
  const locals: Buffer[] = [], central: Buffer[] = [];
  let off = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = zlib.deflateRawSync(data), nb = Buffer.from(name, 'utf8'), crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nb.length, 26);
    locals.push(lh, nb, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(off, 42);
    central.push(ch, nb);
    off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(files).length, 8); eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  fs.writeFileSync(path, Buffer.concat([...locals, cd, eocd]));
}
