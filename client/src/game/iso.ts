// 아이소메트릭 투영 (docs/ARCHITECTURE.md 4절)
// sx = (x - y) * TW/2, sy = (x + y) * TH/2   (기준 픽셀, 줌 적용 전)
export const TW = 32;
export const TH = 16;
export const HW = TW / 2;
export const HH = TH / 2;

export const toIso = (x: number, y: number) => ({ sx: (x - y) * HW, sy: (x + y) * HH });
export const fromIso = (sx: number, sy: number) => {
  const a = sx / HW, b = sy / HH; // a = x - y, b = x + y
  return { x: (a + b) / 2, y: (b - a) / 2 };
};

/** 화면 기준 입력(오른쪽 +, 아래 +) → 월드 이동 벡터 (정규화) */
export function screenToWorldDir(sxIn: number, syIn: number): [number, number] {
  let x = sxIn + syIn, y = -sxIn + syIn;
  const l = Math.hypot(x, y);
  if (l < 1e-6) return [0, 0];
  return [x / l, y / l];
}

/** 월드 각도 → 화면 8방향 인덱스 (0=→, 1=↘, 2=↓, 3=↙, 4=←, 5=↖, 6=↑, 7=↗) */
export function worldAngleToDir8(a: number): number {
  const c = Math.cos(a), s = Math.sin(a);
  const sx = (c - s) * HW, sy = (c + s) * HH;
  const ang = Math.atan2(sy, sx);
  return ((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 8;
}

/** 정수 해시 (타일 변주용) */
export function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}
