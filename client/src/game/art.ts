// 코드로 생성하는 픽셀아트 에셋 — 임시 에셋 (Phase 7에서 정식 에셋으로 교체 예정)
// 지면 타일, 벽/나무/암벽 등 높이 있는 오브젝트, 캐릭터 8방향 애니메이션 스프라이트.
import { T } from '../../../shared/tiles';
import { TW, TH } from './iso';

type RGB = [number, number, number];
const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mk = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const rnd = (seed: number) => { let s = seed >>> 0 || 1; return () => ((s = Math.imul(s ^ (s >>> 15), 2246822519) + 0x9e3779b9 >>> 0) / 4294967296); };
const shade = (c: RGB, f: number): string => `rgb(${Math.min(255, c[0] * f) | 0},${Math.min(255, c[1] * f) | 0},${Math.min(255, c[2] * f) | 0})`;

// ---------------- 지면 타일 ----------------
/** 타일 기본 색 (지도·미니맵에도 사용) */
export const GROUND: Record<number, string> = {
  [T.DEEP]: '#0d2230', [T.WATER]: '#1c4256', [T.SAND]: '#8c8160', [T.GRASS]: '#46552f', [T.FARM]: '#5d5733', [T.FOREST]: '#2f4126',
  [T.MOUNTAIN]: '#5a5444', [T.ROCK]: '#6b665c', [T.ROAD]: '#3a3b3e', [T.HIGHWAY]: '#333438', [T.BRIDGE]: '#57595c', [T.TUNNEL]: '#1b1b1d',
  [T.FLOOR]: '#6b5a45', [T.WALL]: '#8a857c', [T.DOOR]: '#5a4836', [T.RUBBLE]: '#5d544a', [T.FLOOD]: '#2b5468', [T.BURNT]: '#26211d',
  [T.FIRE]: '#c2561e', [T.CRACK]: '#080808', [T.CONCRETE]: '#55575a', [T.PIER]: '#6a573f', [T.RUNWAY]: '#3c3d40', [T.FENCE]: '#4d5242',
  [T.STEEP]: '#45403b', [T.ALLEY]: '#47464a', [T.LANE]: '#3a3b3e', [T.CONTROL]: '#3a4a47', [T.BARRICADE]: '#55575a', [T.SHALLOW]: '#3d6274', [T.CARWRECK]: '#3a3b3e',
  // 가구 밑바닥은 실내 바닥, 주유기 밑은 콘크리트, 차량 잔해 밑은 도로
  [T.F_SHELF]: '#6b5a45', [T.F_FRIDGE]: '#6b5a45', [T.F_COUNTER]: '#6b5a45', [T.F_BED]: '#6b5a45', [T.F_SOFA]: '#6b5a45', [T.F_TABLE]: '#6b5a45',
  [T.F_CABINET]: '#6b5a45', [T.F_LOCKER]: '#6b5a45', [T.F_WORKBENCH]: '#6b5a45', [T.F_STALL]: '#6b5a45', [T.F_PUMP]: '#55575a', [T.F_CRATE]: '#6b5a45', [T.F_DESK]: '#6b5a45',
  [T.WRECK]: '#3a3b3e',
};
const VARIANTS = 4;
const groundCache = new Map<number, HTMLCanvasElement[]>();

function diamondMask(): boolean[] {
  const m: boolean[] = [];
  for (let y = 0; y < TH; y++) {
    const hw = y < TH / 2 ? (y + 1) * 2 : (TH - y) * 2;
    for (let x = 0; x < TW; x++) m.push(x >= TW / 2 - hw && x < TW / 2 + hw);
  }
  return m;
}
const MASK = diamondMask();

function makeGround(tile: number, v: number): HTMLCanvasElement {
  const c = mk(TW, TH);
  const g = c.getContext('2d')!;
  const img = g.createImageData(TW, TH);
  const base = hex(GROUND[tile] || '#ff00ff');
  const r = rnd(tile * 977 + v * 131 + 7);
  for (let y = 0; y < TH; y++) for (let x = 0; x < TW; x++) {
    const i = y * TW + x;
    if (!MASK[i]) continue;
    let f = 0.92 + r() * 0.16;
    // 타일별 질감
    const wx = x / 2 + y, wy = y - x / 2; // 대략적인 월드 방향 좌표
    switch (tile) {
      case T.GRASS: if (r() < 0.08) f = 1.35; else if (r() < 0.1) f = 0.75; break;
      case T.FOREST: if (r() < 0.12) f = 0.7; break;
      case T.FARM: f *= ((Math.floor(wx) & 3) < 2) ? 1.08 : 0.86; break;
      case T.MOUNTAIN: case T.ROCK: if (r() < 0.12) f = 1.25; else if (r() < 0.08) f = 0.7; break;
      case T.WATER: case T.DEEP: case T.FLOOD: case T.SHALLOW: f = 0.95 + 0.1 * Math.sin((wx + v) * 0.9); break;
      case T.ROAD: case T.HIGHWAY: case T.ALLEY: case T.STEEP: case T.RUNWAY: if (r() < 0.04) f = 1.25; else if (r() < 0.03) f = 0.7; break;
      case T.CONCRETE: if (((x + 2 * y) % 16 === 0) || ((x - 2 * y + 64) % 16 === 0)) f = 0.82; break;
      case T.FLOOR: if (((x + 2 * y) % 8 === 0)) f = 0.8; break;
      case T.CONTROL: if (((x + 2 * y) % 8 === 0) || ((x - 2 * y + 64) % 8 === 0)) f = 1.18; break;
      case T.PIER: if (((x + 2 * y) % 6 === 0)) f = 0.7; break;
      case T.SAND: if (r() < 0.06) f = 1.15; break;
      case T.TUNNEL: if (r() < 0.02) f = 3.0; break;
    }
    const o = i * 4;
    img.data[o] = Math.min(255, base[0] * f); img.data[o + 1] = Math.min(255, base[1] * f); img.data[o + 2] = Math.min(255, base[2] * f); img.data[o + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  // 급경사 표시 (부산): 노란 갈매기 무늬
  if (tile === T.STEEP && v % 2 === 0) { g.fillStyle = 'rgba(210,170,40,.55)'; g.fillRect(12, 6, 8, 1); g.fillRect(14, 8, 4, 1); }
  if (tile === T.RUNWAY && v === 0) { g.fillStyle = 'rgba(230,230,220,.6)'; g.fillRect(12, 7, 8, 2); }
  if ((tile === T.ROAD || tile === T.ALLEY) && v === 3) { g.fillStyle = 'rgba(20,20,20,.6)'; g.fillRect(15, 7, 3, 2); } // 맨홀/균열
  return c;
}
export function groundSprite(tile: number, h: number): HTMLCanvasElement {
  let arr = groundCache.get(tile);
  if (!arr) { arr = Array.from({ length: VARIANTS }, (_, v) => makeGround(tile, v)); groundCache.set(tile, arr); }
  return arr[h % VARIANTS];
}

// ---------------- 높이 있는 오브젝트 ----------------
export const WALL_H = 26;
export const WALL_LOW = 5;

export interface WallStyle { top: string; left: string; right: string; window: string; trim: string }
export const BUILDING_STYLE: Record<string, WallStyle> = {
  house:       { top: '#7a5145', left: '#6d4a3c', right: '#835a4a', window: '#2a3236', trim: '#9c8c76' },
  apartment:   { top: '#a6a294', left: '#8a8679', right: '#a3a091', window: '#2b3338', trim: '#c4bfae' },
  convenience: { top: '#c9c9c2', left: '#a9aaa3', right: '#c2c3bb', window: '#3b5a66', trim: '#2f8a5a' },
  mart:        { top: '#b9b5a6', left: '#958f80', right: '#ada795', window: '#3b5866', trim: '#d6762a' },
  market:      { top: '#8e7a5a', left: '#6f5f45', right: '#866f50', window: '#2e2a24', trim: '#c94a2a' },
  hospital:    { top: '#d2d2cc', left: '#b4b4ae', right: '#cacac3', window: '#3a5462', trim: '#c23b3b' },
  police:      { top: '#7d8796', left: '#636c79', right: '#7a8492', window: '#26313a', trim: '#2f5ea8' },
  gas:         { top: '#bfb9a8', left: '#9b9685', right: '#b6b09e', window: '#33474f', trim: '#d9a52a' },
  factory:     { top: '#76776f', left: '#5c5d56', right: '#6f706a', window: '#2a2e30', trim: '#9a7b2a' },
  warehouse:   { top: '#80796c', left: '#655f54', right: '#7a7366', window: '#2a2e30', trim: '#7a7a7a' },
  farmhouse:   { top: '#8a6a4a', left: '#6e543b', right: '#856646', window: '#2a2b26', trim: '#3c6a8a' },
  school:      { top: '#a68a6a', left: '#876f55', right: '#9e8364', window: '#2c3a40', trim: '#d0c8b0' },
  lab:         { top: '#a3abad', left: '#848c8e', right: '#9ca4a6', window: '#2a4a5a', trim: '#5ab0c0' },
  military:    { top: '#5f664a', left: '#4b513b', right: '#5a6046', window: '#22261c', trim: '#8a8a5c' },
  terminal:    { top: '#9ea6ae', left: '#7f878f', right: '#97a0a8', window: '#355a70', trim: '#4a7ab0' },
  port_wh:     { top: '#6f7a80', left: '#566066', right: '#6a757b', window: '#262c30', trim: '#b05a2a' },
  control:     { top: '#4d5a58', left: '#3a4644', right: '#4a5654', window: '#1b2a2a', trim: '#c23b3b' },
  _default:    { top: '#8a857c', left: '#6f6b63', right: '#837f76', window: '#2a3034', trim: '#9a9a8a' },
};

const objCache = new Map<string, HTMLCanvasElement>();
function cached(key: string, f: () => HTMLCanvasElement) { let c = objCache.get(key); if (!c) { c = f(); objCache.set(key, c); } return c; }

function poly(g: CanvasRenderingContext2D, pts: number[], fill: string) {
  g.beginPath(); g.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
  g.closePath(); g.fillStyle = fill; g.fill();
}

/** 블록(벽) 스프라이트. 앵커: 캔버스 (16, h+8) = 타일 중심 지면 */
export function wallSprite(style: string, h: number, variant: number, winLeft: boolean, winRight: boolean): HTMLCanvasElement {
  return cached(`w:${style}:${h}:${variant}:${winLeft ? 1 : 0}${winRight ? 1 : 0}`, () => {
    const st = BUILDING_STYLE[style] || BUILDING_STYLE._default;
    const c = mk(TW, TH + h), g = c.getContext('2d')!;
    // 왼쪽 면 (+y 방향), 오른쪽 면 (+x 방향), 윗면
    poly(g, [0, 8, 16, 16, 16, 16 + h, 0, 8 + h], st.left);
    poly(g, [16, 16, 32, 8, 32, 8 + h, 16, 16 + h], st.right);
    poly(g, [16, 0, 32, 8, 16, 16, 0, 8], st.top);
    // 윗면 테두리
    g.strokeStyle = 'rgba(0,0,0,.25)'; g.lineWidth = 1;
    if (h > 10) {
      // 창문 (평행사변형). 일부는 불 켜짐(희박)
      const lit = variant % 9 === 0;
      const drawWin = (x0: number, dir: number, color: string) => {
        for (const yy of [8 + h * 0.3, 8 + h * 0.62]) {
          g.fillStyle = color;
          g.beginPath(); g.moveTo(x0, yy); g.lineTo(x0 + 6 * dir, yy + 3); g.lineTo(x0 + 6 * dir, yy + 7); g.lineTo(x0, yy + 4); g.closePath(); g.fill();
        }
      };
      if (winLeft) drawWin(5, 1, lit ? '#c9a45a' : st.window);
      if (winRight) drawWin(27, -1, st.window);
      // 처마 띠
      g.fillStyle = st.trim; g.globalAlpha = 0.8;
      poly(g, [0, 8, 16, 16, 16, 18, 0, 10], st.trim);
      poly(g, [16, 16, 32, 8, 32, 10, 16, 18], st.trim);
      g.globalAlpha = 1;
    }
    // 바닥 그림자 선
    g.fillStyle = 'rgba(0,0,0,.3)';
    poly(g, [0, 8 + h, 16, 16 + h, 16, 15 + h, 0, 7 + h], 'rgba(0,0,0,.35)');
    return c;
  });
}

export function fenceSprite(): HTMLCanvasElement {
  return cached('fence', () => {
    const h = 14, c = mk(TW, TH + h), g = c.getContext('2d')!;
    // 철조망: 반투명 면 + 격자 + 기둥
    poly(g, [0, 8, 16, 16, 16, 16 + h, 0, 8 + h], 'rgba(120,125,110,.22)');
    poly(g, [16, 16, 32, 8, 32, 8 + h, 16, 16 + h], 'rgba(120,125,110,.18)');
    g.strokeStyle = 'rgba(175,180,165,.55)'; g.lineWidth = 1;
    for (let k = 0; k <= h; k += 3) { g.beginPath(); g.moveTo(0, 8 + k); g.lineTo(16, 16 + k); g.lineTo(32, 8 + k); g.stroke(); }
    g.fillStyle = '#7a7e6e';
    for (const [x, y] of [[0, 8], [16, 16], [31, 8]]) g.fillRect(x, y - 2, 1, h + 2);
    g.strokeStyle = 'rgba(210,210,200,.8)';
    g.beginPath(); g.moveTo(0, 6); g.lineTo(16, 14); g.lineTo(32, 6); g.stroke();
    return c;
  });
}

export function barricadeSprite(): HTMLCanvasElement {
  return cached('barricade', () => {
    const h = 12, c = mk(TW, TH + h), g = c.getContext('2d')!;
    poly(g, [0, 8, 16, 16, 16, 16 + h, 0, 8 + h], '#6d5a32');
    poly(g, [16, 16, 32, 8, 32, 8 + h, 16, 16 + h], '#806a3b');
    poly(g, [16, 0, 32, 8, 16, 16, 0, 8], '#9a8248');
    g.fillStyle = '#d2a020';
    for (let k = 0; k < 4; k++) { poly(g, [2 + k * 4, 9 + k * 2 + 4, 4 + k * 4, 10 + k * 2 + 4, 4 + k * 4, 14 + k * 2 + 4, 2 + k * 4, 13 + k * 2 + 4], k % 2 ? '#d2a020' : '#1a1a1a'); }
    return c;
  });
}

export function cliffSprite(v: number): HTMLCanvasElement {
  return cached(`cliff:${v}`, () => {
    const h = 18 + (v % 3) * 6, c = mk(TW, TH + h), g = c.getContext('2d')!;
    const r = rnd(v * 31 + 5);
    poly(g, [0, 8 + 2, 16, 16, 16, 16 + h, 0, 8 + h], '#55514a');
    poly(g, [16, 16, 32, 8 + 2, 32, 8 + h, 16, 16 + h], '#6a655c');
    poly(g, [16, 2 + r() * 4, 30, 8, 16, 15, 2, 8], '#7b776d');
    g.fillStyle = 'rgba(0,0,0,.2)';
    for (let k = 0; k < 6; k++) g.fillRect(2 + r() * 28, 10 + r() * h, 3, 1);
    return c;
  });
}

/** 나무: 앵커 (16, 이미지높이-8) */
export function treeSprite(v: number): HTMLCanvasElement {
  return cached(`tree:${v}`, () => {
    const c = mk(TW, 56), g = c.getContext('2d')!;
    const r = rnd(v * 97 + 3);
    const base = 48;
    g.fillStyle = 'rgba(0,0,0,.28)'; g.beginPath(); g.ellipse(16, base, 10, 4, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#3b2a1c'; g.fillRect(15, base - 14, 3, 14);
    const greens = v % 3 === 0 ? ['#1f3320', '#2d4a2a', '#3d5f34'] : v % 3 === 1 ? ['#24361f', '#33502b', '#4a6a3a'] : ['#2a3a22', '#3f5a2e', '#556f3a'];
    if (v % 4 === 3) { // 침엽수
      for (let k = 0; k < 4; k++) { g.fillStyle = greens[k % 3]; const y = base - 12 - k * 8; poly(g, [16, y - 14, 27 - k, y + 2, 5 + k, y + 2], greens[Math.min(2, k)]); }
    } else {
      const blobs = [[16, base - 26, 11], [10, base - 20, 8], [22, base - 20, 8], [16, base - 34, 7]];
      for (let k = 0; k < blobs.length; k++) { const [x, y, rr] = blobs[k]; g.fillStyle = greens[k === 3 ? 2 : k === 0 ? 1 : 0]; g.beginPath(); g.arc(x + r() * 2 - 1, y, rr, 0, Math.PI * 2); g.fill(); }
      g.fillStyle = greens[2]; for (let k = 0; k < 10; k++) g.fillRect(8 + r() * 16, base - 38 + r() * 18, 2, 2);
    }
    return c;
  });
}

export function rockSprite(v: number): HTMLCanvasElement {
  return cached(`rock:${v}`, () => {
    const c = mk(TW, 28), g = c.getContext('2d')!;
    const r = rnd(v * 13 + 1);
    g.fillStyle = 'rgba(0,0,0,.25)'; g.beginPath(); g.ellipse(16, 22, 9, 3, 0, 0, Math.PI * 2); g.fill();
    poly(g, [8, 22, 11 + r() * 3, 12, 19, 9 + r() * 3, 24, 14, 25, 22], '#77736a');
    poly(g, [16, 22, 19, 10, 24, 14, 25, 22], '#5d5a53');
    return c;
  });
}

export function bushSprite(v: number): HTMLCanvasElement {
  return cached(`bush:${v}`, () => {
    const c = mk(TW, 24), g = c.getContext('2d')!;
    g.fillStyle = 'rgba(0,0,0,.2)'; g.beginPath(); g.ellipse(16, 18, 7, 2.5, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = v % 2 ? '#3d5a2c' : '#4a6232';
    g.beginPath(); g.arc(13, 14, 5, 0, Math.PI * 2); g.arc(19, 14, 5, 0, Math.PI * 2); g.arc(16, 11, 5, 0, Math.PI * 2); g.fill();
    return c;
  });
}

/** 한글 간판 */
export function signSprite(text: string, color: string): HTMLCanvasElement {
  return cached(`sign:${text}:${color}`, () => {
    const scale = 3; // 글자는 고해상도로 그려서 축소 시에도 읽히게
    const meas = mk(1, 1).getContext('2d')!;
    meas.font = `bold ${9 * scale}px "Noto Sans KR","Noto Sans CJK KR","Malgun Gothic","Apple SD Gothic Neo",sans-serif`;
    const w = Math.ceil(meas.measureText(text).width) + 8 * scale, h = 13 * scale;
    const c = mk(w, h), g = c.getContext('2d')!;
    g.fillStyle = color; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(0, h - 2 * scale, w, 2 * scale);
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = scale; g.strokeRect(scale / 2, scale / 2, w - scale, h - scale);
    g.font = meas.font; g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.textAlign = 'center';
    g.fillText(text, w / 2, h / 2);
    return c;
  });
}

// ---------------- 캐릭터 ----------------
export interface CharPalette {
  jacket: string; pants: string; skin: string; hair: string; shoe: string;
  /** Phase 2: 직업 의상·장비 외형 */
  style?: 'camo' | 'gown' | 'stripe' | 'overall' | 'vest' | null;
  hat?: { kind: 'cap' | 'helmet' | 'hard' | 'bike'; color: string } | null;
  vest?: string | null; // 방탄/방검조끼 등 몸 방어구 색
  bag?: boolean;
  dead?: boolean;
}
export const PAL_ME: CharPalette = { jacket: '#3f73b8', pants: '#2b3040', skin: '#e0b48e', hair: '#1c1612', shoe: '#1a1a1a' };
export const PAL_OTHERS: CharPalette[] = [
  { jacket: '#6b6a3c', pants: '#36382c', skin: '#d8ab86', hair: '#2a1d14', shoe: '#222' },
  { jacket: '#7a2f2a', pants: '#2f2f33', skin: '#e3b995', hair: '#121212', shoe: '#222' },
  { jacket: '#4d5f4a', pants: '#3a3226', skin: '#c99a76', hair: '#3a2a1a', shoe: '#2a2a2a' },
  { jacket: '#8a6a2a', pants: '#2c2c2c', skin: '#e0b48e', hair: '#1a1a1a', shoe: '#1e1e1e' },
  { jacket: '#5a5a62', pants: '#20242a', skin: '#d4a682', hair: '#4a3a2a', shoe: '#1a1a1a' },
  { jacket: '#c06a1c', pants: '#2a2e36', skin: '#e3b995', hair: '#0e0e0e', shoe: '#222' },
];
export const CHAR_W = 20, CHAR_H = 34;
export const FRAMES = 9; // 0 정지, 1~4 걷기, 5~8 달리기

/** 한 프레임 그리기. dir: 화면 8방향 (0=→ … 2=↓ … 6=↑) */
function drawChar(g: CanvasRenderingContext2D, ox: number, oy: number, dir: number, frame: number, p: CharPalette) {
  const run = frame >= 5, walk = frame >= 1 && frame <= 4;
  const ph = walk ? ((frame - 1) / 4) * Math.PI * 2 : run ? ((frame - 5) / 4) * Math.PI * 2 : 0;
  const amp = run ? 3.2 : walk ? 2 : 0;
  const sw = Math.sin(ph) * amp;
  const bob = (walk || run) ? Math.abs(Math.cos(ph)) * (run ? 1.5 : 0.8) : 0;
  const faceDown = dir >= 1 && dir <= 3; // 화면 아래쪽을 봄 → 얼굴 보임
  const faceUp = dir >= 5 && dir <= 7;
  const side = dir === 0 || dir === 4;
  const flip = dir >= 3 && dir <= 5;
  const cx = ox + 10;
  const by = oy + 33 - bob; // 발 위치
  const lean = run ? (side ? (flip ? -1 : 1) : 0) : 0;
  g.save();
  if (flip) { g.translate(cx * 2, 0); g.scale(-1, 1); }
  const px = (x: number, y: number, w: number, h: number, c: string) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), w, h); };
  // 다리
  if (side || dir === 1 || dir === 7 || dir === 3 || dir === 5) {
    px(cx - 3 + sw * 0.8, by - 9, 3, 8, p.pants); px(cx - 3 + sw * 0.8, by - 2, 4, 2, p.shoe);
    px(cx + 0 - sw * 0.8, by - 9, 3, 8, p.pants); px(cx + 0 - sw * 0.8, by - 2, 4, 2, p.shoe);
  } else {
    const l = Math.max(0, sw), r = Math.max(0, -sw);
    px(cx - 4, by - 9, 3, 8 - l, p.pants); px(cx - 4, by - 2 - l, 3, 2, p.shoe);
    px(cx + 1, by - 9, 3, 8 - r, p.pants); px(cx + 1, by - 2 - r, 3, 2, p.shoe);
  }
  // 몸통
  const ty = by - 20;
  if (p.bag && faceDown) { px(cx - 6 + lean, ty + 1, 12, 9, shadeHex('#4a5a32', 0.8)); } // 가방 (뒤로 살짝 보임)
  px(cx - 5 + lean, ty, 10, 12, p.jacket);
  if (p.style === 'gown') { px(cx - 5 + lean, ty + 10, 10, 6, p.jacket); px(cx - 5 + lean, ty + 15, 10, 1, shadeHex(p.jacket, 0.8)); }
  else px(cx - 5 + lean, ty + 10, 10, 2, shadeHex(p.jacket, 0.75));
  if (p.style === 'camo') { px(cx - 4 + lean, ty + 2, 3, 2, '#3a4226'); px(cx + 1 + lean, ty + 5, 3, 2, '#6a6a3a'); px(cx - 3 + lean, ty + 8, 2, 2, '#2e3420'); }
  if (p.style === 'stripe') { px(cx - 5 + lean, ty + 4, 10, 1, '#e8e070'); px(cx - 5 + lean, ty + 8, 10, 1, '#e8e070'); }
  if (p.style === 'vest') { px(cx - 5 + lean, ty + 1, 10, 7, '#c8e02a'); px(cx - 5 + lean, ty + 4, 10, 1, '#e8e8e0'); }
  if (p.vest) { px(cx - 5 + lean, ty + 1, 10, 8, p.vest); px(cx - 5 + lean, ty + 1, 10, 1, shadeHex(p.vest, 1.3)); }
  if (faceDown && !p.vest) { px(cx - 1 + lean, ty + 1, 2, 9, shadeHex(p.jacket, 1.2)); } // 지퍼
  if (p.bag && faceUp) { px(cx - 4 + lean, ty + 1, 8, 9, '#4a5a32'); px(cx - 4 + lean, ty + 4, 8, 1, '#38442a'); }
  if (p.bag && side) { px(cx - 6 + lean, ty + 1, 3, 8, '#4a5a32'); }
  // 팔
  const armSw = sw * 0.9;
  if (side) {
    px(cx - 1 - armSw + lean, ty + 1, 3, 9, shadeHex(p.jacket, 0.85)); px(cx - 1 - armSw + lean, ty + 9, 3, 2, p.skin);
  } else {
    px(cx - 7 + lean, ty + 1 + (faceUp ? armSw : -armSw) * 0.4, 2, 9, shadeHex(p.jacket, 0.85)); px(cx - 7 + lean, ty + 9 + (faceUp ? armSw : -armSw) * 0.4, 2, 2, p.skin);
    px(cx + 5 + lean, ty + 1 - (faceUp ? armSw : -armSw) * 0.4, 2, 9, shadeHex(p.jacket, 0.85)); px(cx + 5 + lean, ty + 9 - (faceUp ? armSw : -armSw) * 0.4, 2, 2, p.skin);
  }
  // 머리
  const hy = ty - 8;
  px(cx - 4 + lean, hy, 8, 8, p.skin);
  px(cx - 4 + lean, hy - 1, 8, 3, p.hair);
  if (faceUp) px(cx - 4 + lean, hy, 8, 6, p.hair);
  else if (side) { px(cx - 4 + lean, hy, 3, 5, p.hair); px(cx + 2 + lean, hy + 3, 1, 1, '#1a1a1a'); }
  else if (faceDown) { px(cx - 2 + lean, hy + 3, 1, 1, '#1a1a1a'); px(cx + 1 + lean, hy + 3, 1, 1, '#1a1a1a'); if (dir === 1) px(cx - 4, hy, 2, 4, p.hair); if (dir === 3) px(cx + 2, hy, 2, 4, p.hair); }
  if (p.hat) {
    const hc = p.hat.color;
    if (p.hat.kind === 'helmet' || p.hat.kind === 'bike' || p.hat.kind === 'hard') {
      px(cx - 5 + lean, hy - 2, 10, 4, hc); px(cx - 4 + lean, hy - 3, 8, 1, shadeHex(hc, 1.2));
      if (p.hat.kind === 'bike' && faceDown) px(cx - 4 + lean, hy + 2, 8, 2, '#1c2a3a');
      if (p.hat.kind === 'hard') px(cx - 6 + lean, hy + 1, 12, 1, shadeHex(hc, 0.8));
    } else { // cap
      px(cx - 4 + lean, hy - 2, 8, 3, hc);
      if (faceDown || side) px(cx - 1 + lean + (side ? 3 : 0), hy + 1, 5, 1, shadeHex(hc, 0.7));
    }
  }
  g.restore();
}
function shadeHex(h: string, f: number) { return shade(hex(h), f); }

const charCache = new Map<string, HTMLCanvasElement>();
/** 아틀라스: 가로 FRAMES, 세로 8방향 */
export function charAtlas(p: CharPalette): HTMLCanvasElement {
  const key = JSON.stringify(p);
  let c = charCache.get(key);
  if (!c && charCache.size > 120) charCache.clear();
  if (c) return c;
  c = mk(CHAR_W * FRAMES, CHAR_H * 8);
  const g = c.getContext('2d')!;
  for (let d = 0; d < 8; d++) for (let f = 0; f < FRAMES; f++) drawChar(g, f * CHAR_W, d * CHAR_H, d, f, p);
  charCache.set(key, c);
  return c;
}

// ---------------- Phase 2: 직업 의상 ----------------
export const PROF_PAL: Record<string, Partial<CharPalette>> = {
  soldier: { jacket: '#59633c', pants: '#4a5232', style: 'camo', hat: { kind: 'cap', color: '#4a5232' } },
  police: { jacket: '#253a68', pants: '#1c2436', style: 'vest', hat: { kind: 'cap', color: '#1c2a4a' } },
  doctor: { jacket: '#e6e6e0', pants: '#4a6a8a', style: 'gown' },
  mechanic: { jacket: '#3e5266', pants: '#3e5266', style: 'overall', hat: { kind: 'cap', color: '#8a2a1e' } },
  firefighter: { jacket: '#c8621c', pants: '#3a3226', style: 'stripe', hat: { kind: 'hard', color: '#d8b020' } },
  athlete: { jacket: '#c43232', pants: '#1e1e26' },
  farmer: { jacket: '#7a6a3a', pants: '#3a4a6a', hat: { kind: 'cap', color: '#c8b070' } },
  courier: { jacket: '#1f8a6a', pants: '#26262c', hat: { kind: 'bike', color: '#e8e8e8' } },
  engineer: { jacket: '#5c4f82', pants: '#30303a', hat: { kind: 'hard', color: '#e8e8e0' } },
  unemployed: { jacket: '#6a6a6a', pants: '#3a3a40' },
};
// ---------------- Phase 3: NPC 외형 (임시 도트 — 사람 아틀라스에 색만 바꿔 씀) ----------------
export const NPC_PAL: Record<string, CharPalette> = {
  zombie: { jacket: '#4e5a44', pants: '#33372e', skin: '#8fa47a', hair: '#2a2a22', shoe: '#1a1a1a', style: null },
  runner: { jacket: '#6a4a3a', pants: '#2e2a26', skin: '#9ab07e', hair: '#1a1a14', shoe: '#1a1a1a' },
  brute: { jacket: '#5a3a3a', pants: '#2a2424', skin: '#7c9468', hair: '#141410', shoe: '#111', vest: '#4a2e2a' },
  raider: { jacket: '#2a2a2e', pants: '#3a3226', skin: '#d4a682', hair: '#121212', shoe: '#111', hat: { kind: 'cap', color: '#8a1e1e' } },
  armed: { jacket: '#3e4630', pants: '#2e3424', skin: '#c99a76', hair: '#121212', shoe: '#111', style: 'camo', vest: '#2c3428', hat: { kind: 'helmet', color: '#2e3424' } },
  rioter: { jacket: '#5a2a5a', pants: '#2a2a30', skin: '#e0b48e', hair: '#2a1d14', shoe: '#222' },
  monster: { jacket: '#3a1e4a', pants: '#2a1438', skin: '#6a4a8a', hair: '#1a0a24', shoe: '#120818', vest: '#4a2a5e' },
  civilian: { jacket: '#8a8a7a', pants: '#3a3e4a', skin: '#e3b995', hair: '#3a2a1a', shoe: '#222' },
  survivor: { jacket: '#6a5a3a', pants: '#34382c', skin: '#d8ab86', hair: '#121212', shoe: '#222', bag: true },
  merchant: { jacket: '#7a5a2a', pants: '#3a3226', skin: '#d8ab86', hair: '#4a3a2a', shoe: '#222', hat: { kind: 'cap', color: '#c8b070' }, bag: true },
  medic: { jacket: '#e6e6e0', pants: '#e6e6e0', skin: '#e0b48e', hair: '#1c1612', shoe: '#ddd', style: 'gown', vest: '#d8d8d0' },
  rescuer: { jacket: '#e8741c', pants: '#2e3440', skin: '#d4a682', hair: '#121212', shoe: '#111', style: 'stripe', hat: { kind: 'hard', color: '#e8e8e0' } },
  // Phase 5 최종 보스 '재앙의 근원: 제로' (가상 개체 — 큰 체격·검붉은 변이)
  zero: { jacket: '#2a0e12', pants: '#1a080a', skin: '#5a1e2a', hair: '#0a0204', shoe: '#0a0204', vest: '#6a1420', style: 'camo' },
};
const SKIN = ['#e0b48e', '#d8ab86', '#e3b995', '#c99a76', '#d4a682'];
const HAIR = ['#1c1612', '#2a1d14', '#121212', '#3a2a1a', '#4a3a2a'];
/** 직업 + 장비 + 개인 변주로 팔레트 조립. eq = "무기|몸|머리|가방" */
export function paletteFor(id: number, prof: string | undefined, eq: string | undefined, me: boolean): CharPalette {
  const base: CharPalette = me ? { ...PAL_ME } : { ...PAL_OTHERS[id % PAL_OTHERS.length] };
  base.skin = SKIN[id % SKIN.length]; base.hair = HAIR[(id >> 1) % HAIR.length];
  if (prof && PROF_PAL[prof]) Object.assign(base, PROF_PAL[prof]);
  const [, body, head, bag] = (eq || '').split('|');
  if (body === 'bulletproof') base.vest = '#2c3428'; else if (body === 'stab_vest') base.vest = '#3a3e48'; else if (body === 'scrap_armor') base.vest = '#77736a'; else if (body === 'coat') { base.jacket = '#2e3a52'; base.style = null; }
  if (head === 'helmet') base.hat = { kind: 'helmet', color: '#3e4a30' }; else if (head === 'mask') base.hat = base.hat || null;
  base.bag = bag === '1' || bag === 'bag';
  return base;
}

// ---------------- Phase 2: 가구 ----------------
/** 직육면체(아이소) — 앵커: 캔버스 (16, h+8) = 타일 중심. 여백 sx(0~1): 타일 대비 크기 */
function prism(g: CanvasRenderingContext2D, h: number, top: string, left: string, right: string, s = 0.8, ox = 16, oy?: number) {
  const hw = 16 * s, hh = 8 * s;
  const cy = (oy ?? h + 8);
  poly(g, [ox - hw, cy, ox, cy + hh, ox, cy + hh - h, ox - hw, cy - h], left);
  poly(g, [ox, cy + hh, ox + hw, cy, ox + hw, cy - h, ox, cy + hh - h], right);
  poly(g, [ox, cy - hh - h, ox + hw, cy - h, ox, cy + hh - h, ox - hw, cy - h], top);
}
export const FURN_H = 30; // 스프라이트 높이 여유
export function furnitureSprite(tile: number, v: number): HTMLCanvasElement {
  return cached(`furn:${tile}:${v % 4}`, () => {
    const c = mk(TW, TH + FURN_H), g = c.getContext('2d')!;
    const H = FURN_H;
    const sh = (col: string, f: number) => shadeHex(col, f);
    const box = (h: number, col: string, s = 0.8) => prism(g, h, sh(col, 1.15), sh(col, 0.75), sh(col, 0.95), s, 16, H + 8);
    g.fillStyle = 'rgba(0,0,0,.25)'; poly(g, [3, H + 8, 16, H + 15, 29, H + 8, 16, H + 1], 'rgba(0,0,0,.22)');
    switch (tile) {
      case T.F_SHELF: {
        box(18, '#6e6658', 0.82);
        const cols = ['#c0302a', '#2a7ab0', '#e0b030', '#3a9a4a', '#e8e8e0'];
        for (let k = 0; k < 3; k++) for (let j = 0; j < 4; j++) { g.fillStyle = cols[(j + k + v) % cols.length]; g.fillRect(6 + j * 2, H + 8 - 4 - k * 5 + j, 2, 3); g.fillRect(18 + j * 2, H + 8 + 2 - 4 - k * 5 - j, 2, 3); }
        break;
      }
      case T.F_FRIDGE: box(22, '#c8d0d4', 0.7); g.fillStyle = '#7ab0d0'; poly(g, [17, H + 13 - 4, 26, H + 8 - 4, 26, H + 8 - 18, 17, H + 13 - 18], 'rgba(150,200,230,.55)'); g.fillStyle = '#555'; g.fillRect(18, H - 4, 1, 6); break;
      case T.F_COUNTER: box(9, '#5d4a38', 0.85); g.fillStyle = '#2a2a2a'; g.fillRect(13, H - 4, 6, 3); g.fillStyle = '#4a8a3a'; g.fillRect(14, H - 3, 4, 1); break;
      case T.F_BED: box(5, '#e8e4dc', 0.85); g.fillStyle = sh(['#6e5c8a', '#8a5c5c', '#5c7a8a', '#7a7a5c'][v % 4], 1); poly(g, [6, H + 6, 16, H + 11, 26, H + 6, 16, H + 1], g.fillStyle as string); g.fillStyle = '#fff'; g.fillRect(19, H + 1, 5, 3); break;
      case T.F_SOFA: box(6, '#5a4b3e', 0.85); prism(g, 5, sh('#6a5848', 1.1), sh('#6a5848', 0.7), sh('#6a5848', 0.9), 0.45, 9, H + 5); break;
      case T.F_TABLE: { const col = '#7a5a3a'; prism(g, 2, sh(col, 1.2), sh(col, 0.8), sh(col, 1), 0.8, 16, H + 8 - 7); g.fillStyle = sh(col, 0.6); for (const [x, y] of [[6, 4], [16, 9], [26, 4], [16, -1]]) g.fillRect(x, H + 1 + y, 1, 6); g.fillStyle = '#e8e8e0'; g.fillRect(12, H - 2, 3, 2); break; }
      case T.F_CABINET: box(20, '#d8dcd8', 0.72); g.fillStyle = '#c0302a'; g.fillRect(20, H - 8, 4, 1); g.fillRect(21.5, H - 9.5, 1, 4); break;
      case T.F_LOCKER: box(24, '#4f5a5f', 0.66); g.fillStyle = '#222'; for (let k = 0; k < 3; k++) g.fillRect(19, H - 12 + k * 2, 5, 1); break;
      case T.F_WORKBENCH: box(10, '#6a4a2a', 0.85); g.fillStyle = '#9a9a9a'; g.fillRect(9, H - 5, 6, 1); g.fillStyle = '#c0302a'; g.fillRect(18, H - 6, 5, 3); break;
      case T.F_STALL: { box(8, '#7a5a3a', 0.85); const aw = ['#c0302a', '#e8e8e0']; for (let k = 0; k < 6; k++) { g.fillStyle = aw[k % 2]; g.fillRect(4 + k * 4, H - 16 + Math.abs(k - 2.5), 4, 3); } g.fillStyle = '#e0a030'; g.fillRect(10, H - 3, 3, 2); g.fillStyle = '#3a9a4a'; g.fillRect(16, H - 4, 3, 2); break; }
      case T.F_PUMP: box(20, '#b8382a', 0.45); g.fillStyle = '#e8e8e0'; g.fillRect(14, H - 8, 4, 3); g.fillStyle = '#222'; g.fillRect(20, H - 2, 3, 6); break;
      case T.F_CRATE: box(10, '#5b5a3a', 0.75); g.fillStyle = '#e8e070'; g.fillRect(12, H - 2, 6, 1); break;
      case T.F_DESK: box(9, '#5e4c3c', 0.8); g.fillStyle = '#2a2e30'; g.fillRect(12, H - 8, 7, 5); g.fillStyle = '#4a7ab0'; g.fillRect(13, H - 7, 5, 3); break;
      default: box(8, '#777', 0.7);
    }
    return c;
  });
}
/** 버려진 차량 잔해 (WRECK 타일) */
export function wreckSprite(v: number): HTMLCanvasElement {
  return cached(`wreck:${v % 6}`, () => {
    const H = 20, c = mk(TW + 8, TH + H), g = c.getContext('2d')!;
    const cols = ['#4a3a32', '#3a3e44', '#5a4a3a', '#32383a', '#4a2e28', '#3e3a30'];
    const col = cols[v % cols.length];
    g.fillStyle = 'rgba(0,0,0,.3)'; poly(g, [2, H + 8, 20, H + 17, 38, H + 8, 20, H - 1], 'rgba(0,0,0,.3)');
    prism(g, 7, shadeHex(col, 1.05), shadeHex(col, 0.65), shadeHex(col, 0.85), 1.05, 20, H + 7);
    prism(g, 5, shadeHex('#1e2226', 1.2), shadeHex('#1e2226', 0.8), shadeHex('#1e2226', 1), 0.55, 20, H);
    g.fillStyle = 'rgba(20,16,12,.6)'; g.fillRect(12, H - 4, 3, 2); g.fillRect(24, H + 1, 4, 2);
    return c;
  });
}
/** 떨어진 물건 (가방) */
export function dropSprite(): HTMLCanvasElement {
  return cached('drop', () => {
    const c = mk(TW, 24), g = c.getContext('2d')!;
    g.fillStyle = 'rgba(0,0,0,.3)'; g.beginPath(); g.ellipse(16, 19, 7, 3, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#5a5a3a'; g.fillRect(10, 9, 12, 10); g.fillStyle = '#6e6e48'; g.fillRect(10, 9, 12, 3); g.fillStyle = '#3a3a24'; g.fillRect(14, 6, 4, 3);
    return c;
  });
}
/** 연습용 표적 (허수아비 과녁) */
export function targetSprite(): HTMLCanvasElement {
  return cached('target', () => {
    const c = mk(TW, 44), g = c.getContext('2d')!;
    g.fillStyle = 'rgba(0,0,0,.3)'; g.beginPath(); g.ellipse(16, 40, 7, 3, 0, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#6a4a2a'; g.fillRect(15, 18, 2, 22); g.fillRect(8, 22, 16, 2);
    g.fillStyle = '#d8c89a'; g.fillRect(11, 14, 10, 14);
    g.fillStyle = '#c0302a'; g.beginPath(); g.arc(16, 20, 4, 0, Math.PI * 2); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(16, 20, 2, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#d8c89a'; g.beginPath(); g.arc(16, 10, 4, 0, Math.PI * 2); g.fill();
    return c;
  });
}
