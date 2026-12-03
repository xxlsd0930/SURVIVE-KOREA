// 시드 기반 난수와 노이즈 (지도 생성/스폰 재현성)
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type Rng = () => number;
export const rint = (r: Rng, a: number, b: number) => a + Math.floor(r() * (b - a + 1));
export const rrange = (r: Rng, a: number, b: number) => a + r() * (b - a);
export const pick = <T>(r: Rng, arr: T[]) => arr[Math.floor(r() * arr.length)];
export function weighted<T extends string>(r: Rng, table: Record<string, number>): T {
  let sum = 0;
  for (const k in table) sum += Math.max(0, table[k]);
  let x = r() * sum;
  for (const k in table) { x -= Math.max(0, table[k]); if (x <= 0) return k as T; }
  return Object.keys(table)[0] as T;
}

/** 2D value noise + fBm */
export class Noise {
  private perm: Uint16Array;
  private vals: Float32Array;
  constructor(seed: number) {
    const r = mulberry32(seed);
    this.perm = new Uint16Array(512);
    this.vals = new Float32Array(256);
    const p = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
    for (let i = 0; i < 512; i++) this.perm[i] = p[i & 255];
    for (let i = 0; i < 256; i++) this.vals[i] = r();
  }
  private h(x: number, y: number) { return this.vals[this.perm[(x & 255) + this.perm[y & 255]]]; }
  noise(x: number, y: number) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = this.h(xi, yi), b = this.h(xi + 1, yi), c = this.h(xi, yi + 1), d = this.h(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  fbm(x: number, y: number, oct = 4) {
    let s = 0, amp = 0.5, f = 1, norm = 0;
    for (let i = 0; i < oct; i++) { s += amp * this.noise(x * f, y * f); norm += amp; amp *= 0.5; f *= 2.03; }
    return s / norm;
  }
}

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const dist = (ax: number, ay: number, bx: number, by: number) => Math.hypot(ax - bx, ay - by);
