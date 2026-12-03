// 차량 아이소메트릭 렌더링 — 임시 에셋(코드 생성)
// 차체를 월드 좌표의 회전된 직육면체로 만들고 화면에 투영해 그린다 → 어떤 방향이든 자연스럽게 회전한다.
import { MAP_SCALE } from '../../../shared/constants';
import { toIso } from './iso';

export interface VehInfo { name: string; len: number; wid: number; color: string; seats: number }
/** data/vehicles.json 과 같은 값(기준 단위). 서버가 /data/vehicles.json 을 공개하지 않아 클라이언트에 사본을 둔다 */
export const VEH: Record<string, VehInfo> = {
  compact: { name: '경차', len: 1.5, wid: 0.85, color: '#7b8a8b', seats: 2 },
  sedan: { name: '승용차', len: 1.9, wid: 0.95, color: '#5b6770', seats: 4 },
  suv: { name: 'SUV', len: 2.0, wid: 1.05, color: '#3f4a3c', seats: 5 },
  motorbike: { name: '오토바이', len: 1.1, wid: 0.45, color: '#8a3b2a', seats: 2 },
  truck: { name: '화물트럭', len: 2.8, wid: 1.2, color: '#6a5a3a', seats: 3 },
  police: { name: '경찰차', len: 1.9, wid: 0.95, color: '#d9dde0', seats: 4 },
  ambulance: { name: '구급차', len: 2.3, wid: 1.1, color: '#e8e4d8', seats: 4 },
  military: { name: '군용 차량', len: 2.4, wid: 1.2, color: '#4b5236', seats: 6 },
  boat: { name: '소형 선박', len: 2.6, wid: 1.2, color: '#c4b79a', seats: 6 },
};
export const vehName = (t: string | undefined) => (t && VEH[t]?.name) || t || '차량';

type P = [number, number];
const rgb = (h: string) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const shade = (h: string, f: number) => { const c = rgb(h); return `rgb(${Math.min(255, c[0] * f) | 0},${Math.min(255, c[1] * f) | 0},${Math.min(255, c[2] * f) | 0})`; };

/** 월드 다각형(바닥) → 높이 base~base+h 프리즘 그리기 */
function prism(ctx: CanvasRenderingContext2D, pts: P[], base: number, h: number, color: string, topColor?: string) {
  const sp = pts.map(([x, y]) => { const s = toIso(x, y); return [s.sx, s.sy - base] as P; });
  const n = pts.length;
  // 옆면: 바깥 법선이 카메라(+x,+y) 쪽이면 보인다
  const faces: { d: number; f: () => void }[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    // 다각형은 시계 방향(월드 y 아래) 가정: 바깥 법선 = (ey, -ex)
    const nx = ey, ny = -ex;
    if (nx + ny <= 0) continue;
    const light = 0.62 + 0.3 * (nx > ny ? 1 : 0); // 오른쪽(+x)면 밝게
    const sa = sp[i], sb = sp[(i + 1) % n];
    faces.push({
      d: a[0] + a[1] + b[0] + b[1],
      f: () => {
        ctx.fillStyle = shade(color, light);
        ctx.beginPath(); ctx.moveTo(sa[0], sa[1]); ctx.lineTo(sb[0], sb[1]); ctx.lineTo(sb[0], sb[1] - h); ctx.lineTo(sa[0], sa[1] - h); ctx.closePath(); ctx.fill();
      },
    });
  }
  faces.sort((p, q) => p.d - q.d).forEach(f => f.f());
  ctx.fillStyle = topColor || shade(color, 1.12);
  ctx.beginPath(); sp.forEach(([x, y], i) => (i ? ctx.lineTo(x, y - h) : ctx.moveTo(x, y - h))); ctx.closePath(); ctx.fill();
  return sp.map(([x, y]) => [x, y - h] as P);
}

function rect(cx: number, cy: number, a: number, fl: number, bl: number, hw: number): P[] {
  // fl: 앞쪽 길이, bl: 뒤쪽 길이 (중심 기준), hw: 반폭. 시계 방향
  const fx = Math.cos(a), fy = Math.sin(a), rx = -fy, ry = fx;
  const p = (f: number, r: number): P => [cx + fx * f + rx * r, cy + fy * f + ry * r];
  return [p(fl, -hw), p(fl, hw), p(-bl, hw), p(-bl, -hw)];
}

/**
 * 차량 그리기 (현재 변환: 기준 픽셀 좌표계 = toIso 단위)
 * @param flags 1 운전자 있음, 2 파손, 4 경적
 */
export function drawVehicle(ctx: CanvasRenderingContext2D, type: string, x: number, y: number, a: number, flags: number, t: number, alpha = 1, night = 0) {
  const info = VEH[type] || VEH.sedan;
  const L = info.len * MAP_SCALE, W = info.wid * MAP_SCALE;
  const broken = (flags & 2) !== 0;
  const col = broken ? '#2e2724' : info.color;
  ctx.save();
  ctx.globalAlpha = alpha;
  // 그림자
  const sh = rect(x + 0.15, y + 0.15, a, L / 2, L / 2, W / 2).map(([px, py]) => toIso(px, py));
  ctx.fillStyle = 'rgba(0,0,0,.35)';
  ctx.beginPath(); sh.forEach((s, i) => (i ? ctx.lineTo(s.sx, s.sy) : ctx.moveTo(s.sx, s.sy))); ctx.closePath(); ctx.fill();

  if (type === 'boat') {
    const fx = Math.cos(a), fy = Math.sin(a), rx = -fy, ry = fx;
    const p = (f: number, r: number): P => [x + fx * f + rx * r, y + fy * f + ry * r];
    const hull: P[] = [p(L / 2, 0), p(L * 0.2, W / 2), p(-L / 2, W / 2), p(-L / 2, -W / 2), p(L * 0.2, -W / 2)];
    // 물결 자국
    ctx.strokeStyle = 'rgba(200,225,235,.35)'; ctx.lineWidth = 1;
    const bow = toIso(...p(L / 2, 0));
    ctx.beginPath(); ctx.arc(bow.sx, bow.sy, 4 + Math.sin(t * 4) * 1.5, 0, Math.PI * 2); ctx.stroke();
    prism(ctx, hull, -1, 6, col, '#8a7a5a');
    prism(ctx, rect(x - fx * L * 0.12, y - fy * L * 0.12, a, L * 0.15, L * 0.2, W * 0.32), 5, 8, '#e8e4d8', '#c0302a');
    ctx.restore();
    return;
  }
  if (type === 'motorbike') {
    prism(ctx, rect(x, y, a, L / 2, L / 2, W / 2), 2, 4, col);
    prism(ctx, rect(x, y, a, L * 0.15, L * 0.15, W * 0.35), 6, 2, '#222');
    // 바퀴
    const fx = Math.cos(a), fy = Math.sin(a);
    for (const f of [L * 0.4, -L * 0.4]) { const s = toIso(x + fx * f, y + fy * f); ctx.fillStyle = '#151515'; ctx.beginPath(); ctx.ellipse(s.sx, s.sy - 2, 3, 2.2, 0, 0, Math.PI * 2); ctx.fill(); }
    ctx.restore();
    return;
  }
  const bodyH = type === 'truck' || type === 'military' || type === 'ambulance' ? 9 : type === 'suv' ? 8 : 6;
  const fx = Math.cos(a), fy = Math.sin(a);
  // 바퀴 (차체보다 먼저 — 카메라 반대쪽 바퀴는 차체에 가려진다)
  const wheels: [number, number][] = [];
  for (const f of [L * 0.32, -L * 0.32]) for (const r of [-W * 0.5, W * 0.5]) wheels.push([x + fx * f - fy * r, y + fy * f + fx * r]);
  wheels.sort((p, q) => p[0] + p[1] - q[0] - q[1]);
  for (const [wx, wy] of wheels) { const s = toIso(wx, wy); ctx.fillStyle = '#111'; ctx.beginPath(); ctx.ellipse(s.sx, s.sy - 1.5, 2.6, 2, 0, 0, Math.PI * 2); ctx.fill(); ctx.fillStyle = '#555'; ctx.fillRect(s.sx - 0.6, s.sy - 2.1, 1.2, 1.2); }
  // 차체
  prism(ctx, rect(x, y, a, L / 2, L / 2, W / 2), 1.5, bodyH, col);
  if (type === 'truck') {
    // 앞 캐빈 + 뒤 화물칸
    prism(ctx, rect(x + fx * L * 0.33, y + fy * L * 0.33, a, L * 0.17, L * 0.12, W * 0.48), 1.5 + bodyH, 6, shade(col, 1.1), '#2a3a44');
    prism(ctx, rect(x - fx * L * 0.12, y - fy * L * 0.12, a, L * 0.3, L * 0.38, W * 0.5), 1.5 + bodyH, 9, '#8a8478');
  } else if (type === 'ambulance') {
    const top = prism(ctx, rect(x - fx * L * 0.05, y - fy * L * 0.05, a, L * 0.35, L * 0.45, W * 0.48), 1.5 + bodyH, 7, '#eeeae0');
    // 지붕 빨간 십자
    const c = toIso(x - fx * L * 0.1, y - fy * L * 0.1);
    ctx.fillStyle = '#c0302a'; ctx.fillRect(c.sx - 4, c.sy - bodyH - 9.5, 8, 2.5); ctx.fillRect(c.sx - 1.25, c.sy - bodyH - 12, 2.5, 7.5);
    void top;
    lightBar(ctx, x + fx * L * 0.3, y + fy * L * 0.3, bodyH + 9, t, ['#c0302a', '#c0302a']);
  } else {
    const cabinCol = type === 'military' ? '#3e4530' : shade(col, 1.05);
    const cabinH = type === 'military' ? 6 : 5;
    const cabinBack = type === 'compact' ? 0.3 : 0.28, cabinFront = type === 'compact' ? 0.25 : 0.18;
    prism(ctx, rect(x - fx * L * 0.05, y - fy * L * 0.05, a, L * cabinFront, L * cabinBack, W * 0.42), 1.5 + bodyH, cabinH, cabinCol, type === 'military' ? '#4a5236' : shade(col, 1.2));
    // 앞유리 (캐빈 앞면 위쪽에 짙은 띠)
    // 앞유리: 캐빈 앞쪽 가장자리를 따라 회전하는 띠
    const cf = L * cabinFront - L * 0.05, hw = W * 0.4;
    const w1 = toIso(x + fx * cf - fy * -hw, y + fy * cf + fx * -hw), w2 = toIso(x + fx * cf - fy * hw, y + fy * cf + fx * hw);
    const zt = 1.5 + bodyH + cabinH - 0.5, zb = 1.5 + bodyH + 1;
    ctx.fillStyle = 'rgba(25,40,52,.9)';
    if (fx + fy > -0.2) { ctx.beginPath(); ctx.moveTo(w1.sx, w1.sy - zb); ctx.lineTo(w2.sx, w2.sy - zb); ctx.lineTo(w2.sx, w2.sy - zt); ctx.lineTo(w1.sx, w1.sy - zt); ctx.closePath(); ctx.fill(); }
    // 후미등 (뒷면이 카메라를 향할 때만)
    if (fx + fy < 0.2) for (const r of [-W * 0.38, W * 0.38]) { const s2 = toIso(x - fx * L / 2 - fy * r, y - fy * L / 2 + fx * r); ctx.fillStyle = broken ? '#3a2020' : '#b02a22'; ctx.fillRect(s2.sx - 1, s2.sy - 4, 2, 1.6); }
    if (type === 'police') {
      lightBar(ctx, x - fx * L * 0.05, y - fy * L * 0.05, bodyH + cabinH + 1.5, t, ['#d0302a', '#2a5ad0']);
      const s = toIso(x, y); ctx.fillStyle = '#1c2a4a'; ctx.fillRect(s.sx - 5, s.sy - 3, 10, 1.5); // 측면 띠
    }
    if (type === 'military') { const s = toIso(x + fx * L * 0.2, y + fy * L * 0.2); ctx.fillStyle = '#2e3420'; ctx.fillRect(s.sx - 3, s.sy - bodyH, 3, 2); ctx.fillRect(s.sx + 2, s.sy - bodyH - 2, 2, 2); }
  }
  // 전조등 (밤이나 운전 중)
  if (!broken && ((flags & 1) || night > 0.4)) {
    for (const r of [-W * 0.32, W * 0.32]) {
      const hx = x + fx * L / 2 - fy * r, hy = y + fy * L / 2 + fx * r;
      const s = toIso(hx, hy);
      ctx.fillStyle = '#f8e8a0'; ctx.fillRect(s.sx - 1, s.sy - 4, 2, 2);
      if (night > 0.4) { ctx.fillStyle = 'rgba(255,240,180,.12)'; ctx.beginPath(); const e = toIso(hx + fx * 6, hy + fy * 6); ctx.moveTo(s.sx, s.sy - 3); ctx.lineTo(e.sx - 8, e.sy); ctx.lineTo(e.sx + 8, e.sy); ctx.closePath(); ctx.fill(); }
    }
  }
  if (broken) { // 연기
    const s = toIso(x, y);
    for (let k = 0; k < 3; k++) { const ph = (t * 0.6 + k / 3) % 1; ctx.fillStyle = `rgba(60,60,60,${0.4 * (1 - ph)})`; ctx.beginPath(); ctx.arc(s.sx + Math.sin(k + t) * 3, s.sy - 12 - ph * 18, 3 + ph * 5, 0, Math.PI * 2); ctx.fill(); }
  }
  if (flags & 4) { const s = toIso(x, y); ctx.fillStyle = '#ffe070'; ctx.font = 'bold 9px sans-serif'; ctx.fillText('빵!', s.sx + 6, s.sy - 22); }
  ctx.restore();
}

function lightBar(ctx: CanvasRenderingContext2D, x: number, y: number, h: number, t: number, cols: [string, string]) {
  const s = toIso(x, y);
  const on = Math.floor(t * 4) % 2;
  ctx.fillStyle = on ? cols[0] : '#3a1a1a'; ctx.fillRect(s.sx - 4, s.sy - h - 2, 3.5, 2);
  ctx.fillStyle = on ? '#1a1a3a' : cols[1]; ctx.fillRect(s.sx + 0.5, s.sy - h - 2, 3.5, 2);
}

// ---- Phase 2.5: 버려진 차량 잔해 (서버 gameStart.wrecks 의 1대 = 렌더 오브젝트 1개) ----
const WRECK_TYPES = ['sedan', 'suv', 'compact', 'sedan', 'truck', 'sedan'];
const wreckCache = new Map<string, { c: HTMLCanvasElement; ax: number; ay: number }>();
/**
 * 잔해 스프라이트(방향·변형별 1회 렌더 후 재사용). 앵커 (ax, ay) = 잔해 중심의 지면 위치.
 * dir 0 = 월드 x축 방향, 1 = y축 방향. 차량 그리기 함수를 그대로 써서 일반 차량과 같은 모양(파손 색)이다.
 */
export function wreckCarSprite(dir: number, variant: number): { c: HTMLCanvasElement; ax: number; ay: number } {
  const type = WRECK_TYPES[variant % WRECK_TYPES.length];
  const tilt = ((variant >> 3) % 5 - 2) * 0.07; // 비스듬히 세워진 정도 (충돌 칸은 그대로 2x4)
  const key = `${dir}:${variant % 30}`;
  let s = wreckCache.get(key);
  if (s) return s;
  const c = document.createElement('canvas');
  c.width = 112; c.height = 76;
  const g = c.getContext('2d')!;
  const ax = 56, ay = 48;
  g.translate(ax, ay);
  drawVehicle(g, type === 'truck' && dir === 1 ? 'sedan' : type, 0, 0, (dir ? Math.PI / 2 : 0) + tilt + (variant & 1 ? Math.PI : 0), 2, 0, 1, 0);
  // 그을음·녹 얼룩
  g.globalCompositeOperation = 'source-atop';
  g.fillStyle = 'rgba(40,24,14,.35)';
  for (let i = 0; i < 4; i++) { const px = ((variant * 37 + i * 53) % 40) - 20, py = ((variant * 17 + i * 29) % 16) - 14; g.fillRect(px, py, 6, 3); }
  s = { c, ax, ay };
  wreckCache.set(key, s);
  return s;
}
