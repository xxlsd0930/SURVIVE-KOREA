// Phase 5 월드 표시 — 최종 구역(휴전) 경계, 제어 장치 A·B, 정상화 버튼, 보스 공격 예고(텔레그래프), 보스 방어막.
// 모든 값은 서버가 보낸 상태(gameStart.final, 'final' 메시지)만 쓴다. 피해 판정은 서버 — 여기서는 그리기만.
// 예고는 그래픽 설정(gfx·lighting)과 관계없이 항상 그린다 (모양 + 기호 + 색 — 색만으로 구분하지 않음).
import { toIso, HW, HH } from './iso';
import { getState, serverNow } from '../store';
import type { FinalState, FinalInfo, HazardView } from '../../../shared/protocol';

type Ctx = CanvasRenderingContext2D;
const K = Math.SQRT2;

/** 월드 원(반지름 r 타일) → 아이소 타원 */
function isoEllipse(ctx: Ctx, x: number, y: number, r: number) {
  const s = toIso(x, y);
  ctx.beginPath(); ctx.ellipse(s.sx, s.sy, r * HW * K, r * HH * K, 0, 0, Math.PI * 2);
}
function isoPoly(ctx: Ctx, pts: [number, number][]) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => { const s = toIso(x, y); if (i) ctx.lineTo(s.sx, s.sy); else ctx.moveTo(s.sx, s.sy); });
  ctx.closePath();
}
function glyph(ctx: Ctx, x: number, y: number, text: string, color: string, size = 9) {
  const s = toIso(x, y);
  ctx.font = `bold ${size}px "Noto Sans KR","Noto Sans CJK KR",sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(0,0,0,.75)'; ctx.fillText(text, s.sx + 0.6, s.sy + 3.6);
  ctx.fillStyle = color; ctx.fillText(text, s.sx, s.sy + 3);
}

const HZ_STYLE: Record<HazardView['k'], { fill: string; line: string; icon: string; name: string }> = {
  quake: { fill: '255,70,50', line: '#ff5a3a', icon: '◎', name: '충격파' },
  charge: { fill: '255,150,40', line: '#ffa030', icon: '➤', name: '돌진' },
  summon: { fill: '170,90,255', line: '#b070ff', icon: '✶', name: '소환' },
  infect: { fill: '90,220,90', line: '#6fe06f', icon: '☣', name: '감염 지대' },
  fire: { fill: '255,120,30', line: '#ff8a2a', icon: '▲', name: '화염 지대' },
};

/** 지면 단계 (캐릭터보다 먼저) — 구역 경계·장치·버튼 받침·공격 예고 */
export function drawFinalGround(ctx: Ctx, t: number, view: { x0: number; y0: number; x1: number; y1: number }) {
  const st = getState();
  const fi = st.finalInfo, fs = st.final;
  if (!fi) return;
  const [zx0, zy0, zx1, zy1] = fi.zone;
  // 화면 밖이면 생략 (구역 전체가 보이는 범위 밖)
  const c = toIso(fi.cx, fi.cy);
  if (c.sx < view.x0 - 2000 || c.sx > view.x1 + 2000 || c.sy < view.y0 - 1200 || c.sy > view.y1 + 1200) return;
  const truce = !!fs?.truce;
  // 1) 휴전 구역(통제센터 단지) 경계 — 개방 전: 회색 점선, 개방 후: 하늘색 점선 + 문구
  ctx.save();
  ctx.setLineDash(truce ? [6, 4] : [3, 5]);
  ctx.lineWidth = truce ? 1.6 : 1;
  ctx.strokeStyle = truce ? `rgba(120,210,255,${0.65 + 0.2 * Math.sin(t * 2)})` : 'rgba(200,200,190,.35)';
  isoPoly(ctx, [[zx0, zy0], [zx1, zy0], [zx1, zy1], [zx0, zy1]]);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.restore();
  for (const g of fi.gates) glyph(ctx, g.x, g.y, truce ? '휴전 구역 ▣' : '통제센터 (17분 개방)', truce ? '#9fe0ff' : '#bdb9a8', 8);

  // 2) 공격 예고 (서버 시각 기준). 예고 단계: 테두리 + 안쪽이 시간에 맞춰 차오름, 판정 순간: 밝은 섬광, 지대: 지속 채움
  const now = serverNow();
  for (const h of fs?.hz ?? []) drawHazard(ctx, t, now, h);

  // 3) 제어 장치 받침 + 정상화 버튼 받침
  const dv = new Map((fs?.devices ?? []).map(d => [d.id, d]));
  for (const d of fi.devices) {
    const s = dv.get(d.id);
    const state = s?.state ?? 'locked';
    const col = state === 'holding' ? '#ffd84a' : state === 'armed' ? '#6fe06f' : state === 'cooldown' ? '#8a8a8a' : state === 'idle' ? '#5ac8ff' : '#4a4a4a';
    ctx.strokeStyle = col; ctx.lineWidth = 1.4;
    isoEllipse(ctx, d.x, d.y, fi.deviceReach); ctx.globalAlpha = state === 'locked' ? 0.25 : 0.55; ctx.stroke(); ctx.globalAlpha = 1;
    drawConsole(ctx, t, d.x, d.y, col, d.id, state === 'holding' ? s!.progress : state === 'armed' ? 1 : 0);
  }
  const b = fi.button, bs = fs?.button.state ?? 'LOCKED';
  const bcol = bs === 'LOCKED' ? '#5a4a4a' : bs === 'ACTIVATED' ? '#6fe06f' : '#ff3a2a';
  if (bs === 'READY' || bs === 'ACTIVATING') { ctx.strokeStyle = `rgba(255,70,50,${0.5 + 0.4 * Math.sin(t * 5)})`; ctx.lineWidth = 2; isoEllipse(ctx, b.x, b.y, fi.buttonReach); ctx.stroke(); }
  drawButton(ctx, t, b.x, b.y, bcol, bs === 'ACTIVATING' ? Math.max(0, ...(fs?.button.holders ?? []).map(h => h.progress)) : bs === 'ACTIVATED' ? 1 : 0, bs !== 'LOCKED');
}

function drawHazard(ctx: Ctx, t: number, now: number, h: HazardView) {
  const S = HZ_STYLE[h.k];
  const warn = now < h.hitAt;
  const p = warn ? Math.max(0, Math.min(1, (now - h.warnAt) / Math.max(0.05, h.hitAt - h.warnAt))) : 1;
  const flash = !warn && now - h.hitAt < 0.25;
  ctx.save();
  if (h.k === 'charge') {
    const a = h.a ?? 0, len = h.len ?? 6, w = (h.w ?? 1) / 2 + 0.4;
    const fx = Math.cos(a), fy = Math.sin(a), nx = -fy, ny = fx;
    const pts = (L: number): [number, number][] => [[h.x + nx * w, h.y + ny * w], [h.x + fx * L + nx * w, h.y + fy * L + ny * w], [h.x + fx * L - nx * w, h.y + fy * L - ny * w], [h.x - nx * w, h.y - ny * w]];
    ctx.fillStyle = `rgba(${S.fill},${flash ? 0.55 : 0.18})`; isoPoly(ctx, pts(len)); ctx.fill();
    if (warn) { ctx.fillStyle = `rgba(${S.fill},0.35)`; isoPoly(ctx, pts(len * p)); ctx.fill(); }
    ctx.strokeStyle = S.line; ctx.lineWidth = 1.5; ctx.setLineDash(warn ? [5, 3] : []); isoPoly(ctx, pts(len)); ctx.stroke();
    // 방향 화살표 기호
    for (let k = 1; k <= 3; k++) glyph(ctx, h.x + fx * (len * k / 4), h.y + fy * (len * k / 4), S.icon, S.line, 9);
  } else {
    const r = h.r ?? 3;
    const zone = h.k === 'infect' || h.k === 'fire';
    if (warn) {
      ctx.fillStyle = `rgba(${S.fill},0.14)`; isoEllipse(ctx, h.x, h.y, r); ctx.fill();
      ctx.fillStyle = `rgba(${S.fill},0.32)`; isoEllipse(ctx, h.x, h.y, r * p); ctx.fill();
      ctx.strokeStyle = S.line; ctx.lineWidth = 1.6; ctx.setLineDash([5, 3]); isoEllipse(ctx, h.x, h.y, r); ctx.stroke();
    } else if (zone && now < h.endAt) {
      const left = Math.max(0, h.endAt - now);
      ctx.fillStyle = `rgba(${S.fill},${0.28 + 0.08 * Math.sin(t * 4)})`; isoEllipse(ctx, h.x, h.y, r); ctx.fill();
      ctx.strokeStyle = S.line; ctx.lineWidth = 1.4; isoEllipse(ctx, h.x, h.y, r); ctx.stroke();
      // 지대 안 입자 (효과 — 판정과 무관)
      ctx.fillStyle = h.k === 'fire' ? 'rgba(255,200,80,.8)' : 'rgba(170,255,140,.7)';
      for (let i = 0; i < 10; i++) {
        const a = i * 2.4 + h.id, rr = r * (0.2 + ((i * 37) % 70) / 100);
        const s = toIso(h.x + Math.cos(a) * rr, h.y + Math.sin(a) * rr);
        const lift = ((t * 12 + i * 5) % 14);
        ctx.fillRect(s.sx, s.sy - lift, 1.5, 1.5);
      }
      glyph(ctx, h.x, h.y, `${S.icon} ${Math.ceil(left)}`, S.line, 8);
    } else if (flash) {
      ctx.fillStyle = `rgba(${S.fill},0.55)`; isoEllipse(ctx, h.x, h.y, r); ctx.fill();
    }
    if (warn) glyph(ctx, h.x, h.y, `⚠ ${S.icon} ${S.name} ${(h.hitAt - now).toFixed(1)}`, S.line, 9);
  }
  ctx.restore();
}

/** 제어 장치 (받침 + 화면 + 진행 막대) */
function drawConsole(ctx: Ctx, t: number, x: number, y: number, col: string, id: string, prog: number) {
  const s = toIso(x, y);
  ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(s.sx, s.sy + 1, 9, 4, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#2a3036'; ctx.fillRect(s.sx - 7, s.sy - 16, 14, 16);
  ctx.fillStyle = '#3c454e'; ctx.fillRect(s.sx - 7, s.sy - 18, 14, 3);
  ctx.fillStyle = col; ctx.globalAlpha = 0.75 + 0.25 * Math.sin(t * 4); ctx.fillRect(s.sx - 5, s.sy - 14, 10, 6); ctx.globalAlpha = 1;
  if (prog > 0) { ctx.fillStyle = '#111'; ctx.fillRect(s.sx - 8, s.sy - 23, 16, 3); ctx.fillStyle = col; ctx.fillRect(s.sx - 8, s.sy - 23, 16 * Math.min(1, prog), 3); }
  ctx.font = 'bold 8px sans-serif'; ctx.textAlign = 'center'; ctx.fillStyle = '#fff'; ctx.fillText(id, s.sx, s.sy - 4);
}
/** 정상화 버튼 (받침 + 붉은 버튼) */
function drawButton(ctx: Ctx, t: number, x: number, y: number, col: string, prog: number, lit: boolean) {
  const s = toIso(x, y);
  ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(s.sx, s.sy + 1, 11, 5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#3a3a3e'; ctx.fillRect(s.sx - 6, s.sy - 10, 12, 10);
  ctx.fillStyle = '#55555c'; ctx.beginPath(); ctx.ellipse(s.sx, s.sy - 10, 7, 3.5, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = col; ctx.beginPath(); ctx.ellipse(s.sx, s.sy - 12, 4.5, 2.4, 0, 0, Math.PI * 2); ctx.fill();
  if (lit) { ctx.fillStyle = `rgba(255,90,70,${0.25 + 0.2 * Math.sin(t * 5)})`; ctx.beginPath(); ctx.ellipse(s.sx, s.sy - 12, 9, 5, 0, 0, Math.PI * 2); ctx.fill(); }
  if (prog > 0) { ctx.fillStyle = '#111'; ctx.fillRect(s.sx - 10, s.sy - 20, 20, 3); ctx.fillStyle = '#ffd84a'; ctx.fillRect(s.sx - 10, s.sy - 20, 20 * Math.min(1, prog), 3); }
}

/** 보스 방어막·단계 표현 (캐릭터 뒤 지면 + 위 오라). sx,sy = 보스 발밑 화면 좌표(아이소) */
export function drawBossAura(ctx: Ctx, t: number, sx: number, sy: number, big: number) {
  const b = getState().final?.boss;
  if (!b || b.dead) return;
  const h = 30 * big;
  if (b.shield === 'on' || b.invuln) {
    ctx.strokeStyle = b.invuln ? `rgba(255,255,255,${0.6 + 0.3 * Math.sin(t * 12)})` : `rgba(110,190,255,${0.55 + 0.25 * Math.sin(t * 3)})`;
    ctx.lineWidth = 2; ctx.beginPath(); ctx.ellipse(sx, sy - h / 2, 14 * big * 0.75, h * 0.62, 0, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(110,190,255,.08)'; ctx.fill();
  } else if (b.shield === 'weak') {
    ctx.strokeStyle = `rgba(110,190,255,${0.25 + 0.25 * Math.sin(t * 9)})`; ctx.setLineDash([3, 4]); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.ellipse(sx, sy - h / 2, 14 * big * 0.75, h * 0.62, 0, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
  }
  if (b.phase === 3) { ctx.fillStyle = `rgba(255,60,30,${0.18 + 0.1 * Math.sin(t * 7)})`; ctx.beginPath(); ctx.ellipse(sx, sy, 16 * big * 0.6, 7 * big * 0.6, 0, 0, Math.PI * 2); ctx.fill(); }
  else if (b.phase === 2) { ctx.fillStyle = 'rgba(120,220,90,.14)'; ctx.beginPath(); ctx.ellipse(sx, sy, 14 * big * 0.6, 6 * big * 0.6, 0, 0, Math.PI * 2); ctx.fill(); }
}

/** 지도(전체·미니맵): 통제센터 표시 (고정 시설 — 다른 생존자 위치 아님) */
export function drawFinalMapMarker(g: Ctx, tx: (x: number, y: number) => [number, number], sc: number, now: number, fi: FinalInfo, fs: FinalState | null) {
  const [x0, y0] = tx(fi.zone[0], fi.zone[1]), [x1, y1] = tx(fi.zone[2], fi.zone[3]);
  const active = !!fs && fs.stage !== 'SURVIVAL';
  g.strokeStyle = active ? '#ff4a3a' : '#e8c860'; g.lineWidth = 2;
  if (active) g.setLineDash([4, 3]);
  g.strokeRect(x0, y0, Math.max(5, x1 - x0), Math.max(5, y1 - y0)); g.setLineDash([]);
  const [cx, cy] = tx(fi.cx, fi.cy);
  g.fillStyle = active ? `rgba(255,60,40,${0.6 + 0.4 * Math.sin(now / 200)})` : '#e8c860';
  g.beginPath(); g.moveTo(cx, cy - 7); g.lineTo(cx + 6, cy + 4); g.lineTo(cx - 6, cy + 4); g.closePath(); g.fill();
  g.font = 'bold 12px "Noto Sans KR","Noto Sans CJK KR",sans-serif';
  const label = !fs || fs.stage === 'SURVIVAL' ? '서울 중앙 재난 통제센터 (최종 목표)' : fs.stage === 'FINAL_ACTIVE' ? '재앙의 근원 출현 — 통제센터' : '정상화 버튼 — 통제센터';
  g.fillStyle = 'rgba(0,0,0,.75)'; g.fillText(label, cx + 9, cy + 5); g.fillStyle = active ? '#ff8a7a' : '#f0d890'; g.fillText(label, cx + 8, cy + 4);
  void sc;
}

/** 지금 상호작용 가능한 Phase 5 대상 (서버 판정과 같은 거리·벽 조건) */
export function finalTargets(px: number, py: number, clear: (x: number, y: number) => boolean): { kind: 'dev' | 'btn'; id: number; label: string; verb: string; x: number; y: number; d: number }[] {
  const st = getState();
  const fi = st.finalInfo, fs = st.final;
  if (!fi) return [];
  const out: { kind: 'dev' | 'btn'; id: number; label: string; verb: string; x: number; y: number; d: number }[] = [];
  fi.devices.forEach((d, i) => {
    const dist = Math.hypot(d.x - px, d.y - py);
    if (dist > fi.deviceReach || !clear(d.x, d.y)) return;
    const s = fs?.devices.find(q => q.id === d.id);
    const why = !s || s.state === 'locked' ? '잠김' : s.state === 'holding' ? `${s.holder} 조작 중` : s.state === 'armed' ? `준비 완료 ${Math.ceil(s.left)}초 — 다른 장치를 조작하세요` : s.state === 'cooldown' ? `재충전 ${Math.ceil(s.left)}초` : `${fi.holdSec}초 유지`;
    out.push({ kind: 'dev', id: i, label: `제어 장치 ${d.id} · ${why}`, verb: '조작하기', x: d.x, y: d.y, d: dist });
  });
  const b = fi.button, bd = Math.hypot(b.x - px, b.y - py);
  if (bd <= fi.buttonReach && clear(b.x, b.y)) {
    const s = fs?.button.state ?? 'LOCKED';
    out.push({ kind: 'btn', id: 0, label: `세상 정상화 버튼 · ${s === 'LOCKED' ? '잠김 (보스 처치 후)' : s === 'ACTIVATED' ? '작동됨' : `${fi.buttonHold}초 유지`}`, verb: '작동하기', x: b.x, y: b.y, d: bd });
  }
  return out;
}
