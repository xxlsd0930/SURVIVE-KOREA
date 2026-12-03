// Phase 3 재난 날씨 표현 (클라이언트 전용 연출). 서버가 보낸 재난 상태(위치·반경·진행 시각·vis 요약)만 사용하고,
// 진행 단계·강도·가장자리 완화는 서버와 같은 공용 식(shared/disaster)으로 계산한다. 피해 판정에는 쓰지 않는다.
import { getState } from '../store';
import { intensityAt, zoneFactor, DisasterView } from '../../../shared/disaster';

export interface Weather { rain: number; snow: number; ash: number; fog: number; heat: number; dark: number; shake: number; quakeT: number }
const NONE: Weather = { rain: 0, snow: 0, ash: 0, fog: 0, heat: 0, dark: 0, shake: 0, quakeT: 99 };

/** 서버 경과 시간 추정 (마지막 disasters 메시지 시각 + 받은 뒤 흐른 시간) */
export function disasterNow(): number {
  const d = getState().disasters;
  if (!d) return 0;
  return d.time + (performance.now() - d.recvAt) / 1000;
}

/** 위치 (x,y)의 날씨 합성 (강도 × 가장자리 완화, 전국 재난은 1) */
export function weatherAt(x: number, y: number, hasPos = true): Weather {
  const ds = getState().disasters;
  if (!ds || !ds.list.length) return NONE;
  const t = disasterNow();
  const out: Weather = { ...NONE };
  for (const d of ds.list) {
    if (d.phase === 'ended' || t < d.startAt) continue;
    const k = intensityAt(d, t) * (d.global ? 1 : hasPos ? zoneFactor(d.x, d.y, d.r, x, y) : 0);
    if (k <= 0) continue;
    const v = d.vis;
    out.rain = Math.max(out.rain, v.rain * k);
    out.snow = Math.max(out.snow, v.snow * k);
    out.ash = Math.max(out.ash, v.ash * k);
    out.fog = Math.max(out.fog, Math.min(1, v.fog * 1.4) * k);
    out.heat = Math.max(out.heat, v.heat * k);
    out.dark = Math.max(out.dark, v.dark * k);
    if (v.shake > 0) { out.shake = Math.max(out.shake, v.shake * k); out.quakeT = Math.min(out.quakeT, t - d.startAt); }
  }
  return out;
}

export function activeAt(d: DisasterView, t: number) { return d.phase !== 'ended' && t >= d.startAt && t < d.endAt; }

interface P { x: number; y: number; v: number; s: number }

/** 화면 공간 입자 (비·눈·재) + 안개·더위 색조 + 낙뢰 섬광 */
export class WeatherFx {
  private rain: P[] = []; private snow: P[] = []; private ash: P[] = [];
  private flash = 0;
  lightning(near: boolean) { this.flash = Math.max(this.flash, near ? 0.75 : 0.25); }

  private fill(arr: P[], n: number, W: number, H: number) {
    while (arr.length < n) arr.push({ x: Math.random() * W, y: Math.random() * H, v: 0.6 + Math.random() * 0.8, s: Math.random() });
    if (arr.length > n) arr.length = n;
  }

  draw(g: CanvasRenderingContext2D, W: number, H: number, dt: number, w: Weather, quality: 'high' | 'medium' | 'low', rs: number) {
    const q = quality === 'low' ? 0.35 : quality === 'medium' ? 0.65 : 1;
    const area = (W * H) / (1280 * 720);
    // 더위: 따뜻한 색조
    if (w.heat > 0.02) { g.fillStyle = `rgba(255,140,40,${0.1 * w.heat})`; g.fillRect(0, 0, W, H); }
    // 화산재·정전 어둠
    if (w.ash > 0.02) { g.fillStyle = `rgba(70,64,58,${0.32 * w.ash})`; g.fillRect(0, 0, W, H); }
    if (w.dark > 0.02) { g.fillStyle = `rgba(0,0,8,${0.18 * w.dark})`; g.fillRect(0, 0, W, H); }
    // 비
    const nr = Math.round(420 * w.rain * q * area);
    this.fill(this.rain, nr, W, H);
    if (nr) {
      g.strokeStyle = `rgba(170,190,220,${0.25 + 0.25 * w.rain})`; g.lineWidth = Math.max(1, rs);
      g.beginPath();
      for (const p of this.rain) {
        p.y += (900 * p.v) * dt * rs; p.x -= 160 * p.v * dt * rs;
        if (p.y > H) { p.y -= H + 20; p.x = Math.random() * (W + 200); }
        if (p.x < -20) p.x += W + 40;
        g.moveTo(p.x, p.y); g.lineTo(p.x + 5 * rs, p.y - 18 * rs * p.v);
      }
      g.stroke();
    }
    // 눈
    const ns = Math.round(260 * w.snow * q * area);
    this.fill(this.snow, ns, W, H);
    if (ns) {
      g.fillStyle = 'rgba(240,244,250,.85)';
      for (const p of this.snow) {
        p.y += 60 * p.v * dt * rs; p.x += Math.sin(performance.now() / 700 + p.s * 9) * 20 * dt * rs - 15 * dt * rs;
        if (p.y > H) { p.y -= H; p.x = Math.random() * W; }
        if (p.x < 0) p.x += W;
        const r = (1 + p.s * 1.6) * rs; g.fillRect(p.x, p.y, r, r);
      }
    }
    // 재
    const na = Math.round(200 * w.ash * q * area);
    this.fill(this.ash, na, W, H);
    if (na) {
      g.fillStyle = 'rgba(150,145,138,.8)';
      for (const p of this.ash) {
        p.y += 35 * p.v * dt * rs; p.x += Math.sin(performance.now() / 1100 + p.s * 7) * 12 * dt * rs;
        if (p.y > H) { p.y -= H; p.x = Math.random() * W; }
        const r = (1 + p.s) * rs; g.fillRect(p.x, p.y, r, r);
      }
    }
    // 안개(시야 감소): 가운데는 옅고 가장자리는 짙게
    if (w.fog > 0.02) {
      const gr = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * (0.45 - 0.3 * w.fog), W / 2, H / 2, Math.max(W, H) * 0.7);
      gr.addColorStop(0, `rgba(180,184,188,${0.08 * w.fog})`);
      gr.addColorStop(1, `rgba(170,174,178,${0.75 * w.fog})`);
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    }
    if (this.flash > 0.01) { g.fillStyle = `rgba(235,240,255,${this.flash})`; g.fillRect(0, 0, W, H); this.flash *= Math.pow(0.02, dt); }
  }
}
