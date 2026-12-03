// 메인 화면 배경: 재앙으로 무너진 한국 도시 (코드로 그린 임시 에셋)
import { useEffect, useRef } from 'react';

interface Bld { x: number; w: number; h: number; broken: number; win: number[]; kind: 'apt' | 'shop' | 'tower'; sign?: string; signC?: string; num?: string }
interface Smoke { x: number; y: number; r: number; vy: number; a: number; life: number }

const SIGNS: [string, string][] = [['편의점', '#2fbf6a'], ['24시', '#e0e0e0'], ['약국', '#3fa0ff'], ['PC방', '#d040d0'], ['노래방', '#ff4a7a'], ['치킨', '#ffb020'], ['국밥', '#ff6a3a'], ['병원', '#ff4040'], ['부동산', '#40c0c0'], ['마트', '#ff8a20']];

export function MenuBackground() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const g = c.getContext('2d')!;
    let raf = 0;
    let W = 0, H = 0;
    let blds: Bld[] = [];
    let far: { x: number; w: number; h: number }[] = [];
    const smokes: Smoke[] = [];
    const rand = (a: number, b: number) => a + Math.random() * (b - a);
    const build = () => {
      W = c.width = c.clientWidth; H = c.height = c.clientHeight;
      blds = []; far = [];
      for (let x = -40; x < W + 40;) { const w = rand(40, 110); far.push({ x, w, h: rand(H * 0.25, H * 0.55) }); x += w + rand(0, 10); }
      for (let x = -30; x < W + 30;) {
        const kind = Math.random() < 0.6 ? 'apt' : Math.random() < 0.6 ? 'shop' : 'tower';
        const w = kind === 'apt' ? rand(90, 150) : kind === 'shop' ? rand(70, 120) : rand(50, 80);
        const h = kind === 'apt' ? rand(H * 0.3, H * 0.52) : kind === 'shop' ? rand(H * 0.12, H * 0.22) : rand(H * 0.45, H * 0.62);
        const win: number[] = [];
        for (let i = 0; i < 400; i++) win.push(Math.random());
        const sg = SIGNS[Math.floor(Math.random() * SIGNS.length)];
        blds.push({ x, w, h, broken: Math.random() < 0.35 ? rand(0.15, 0.5) : 0, win, kind, sign: kind !== 'tower' && Math.random() < 0.7 ? sg[0] : undefined, signC: sg[1], num: kind === 'apt' ? `${101 + Math.floor(Math.random() * 15)}동` : undefined });
        x += w + rand(4, 30);
      }
    };
    build();
    const onResize = () => build();
    window.addEventListener('resize', onResize);
    const ground = () => H * 0.82;

    const frame = (now: number) => {
      const t = now / 1000;
      // 하늘: 불길에 물든 밤하늘
      const sky = g.createLinearGradient(0, 0, 0, H);
      sky.addColorStop(0, '#07080b'); sky.addColorStop(0.55, '#1c1512'); sky.addColorStop(0.8, '#4a2412'); sky.addColorStop(1, '#120c0a');
      g.fillStyle = sky; g.fillRect(0, 0, W, H);
      // 먼 실루엣
      g.fillStyle = '#120f0e';
      for (const f of far) g.fillRect(f.x, ground() - f.h, f.w, f.h);
      // 화재 빛 번짐
      const glow = g.createRadialGradient(W * 0.68, ground(), 10, W * 0.68, ground(), W * 0.5);
      glow.addColorStop(0, `rgba(230,110,30,${0.32 + 0.06 * Math.sin(t * 3)})`); glow.addColorStop(1, 'rgba(230,110,30,0)');
      g.fillStyle = glow; g.fillRect(0, 0, W, H);
      // 건물
      for (const b of blds) {
        const top = ground() - b.h;
        g.fillStyle = b.kind === 'apt' ? '#1d1c1d' : b.kind === 'tower' ? '#18191c' : '#211d1b';
        g.beginPath();
        g.moveTo(b.x, ground());
        if (b.broken) {
          // 무너진 윗부분 (톱니)
          g.lineTo(b.x, top + b.h * b.broken * 0.5);
          const steps = 6;
          for (let i = 1; i <= steps; i++) g.lineTo(b.x + (b.w * i) / steps, top + b.h * b.broken * (i % 2 ? 0.9 : 0.2));
        } else { g.lineTo(b.x, top); g.lineTo(b.x + b.w, top); }
        g.lineTo(b.x + b.w, ground());
        g.closePath(); g.fill();
        // 창문
        if (b.kind !== 'shop') {
          let wi = 0;
          for (let wy = top + 14 + (b.broken ? b.h * b.broken : 0); wy < ground() - 18; wy += 14) {
            for (let wx = b.x + 8; wx < b.x + b.w - 10; wx += 13) {
              const r = b.win[wi++ % b.win.length];
              if (r < 0.06) { g.fillStyle = `rgba(230,170,80,${0.5 + 0.3 * Math.sin(t * 2 + r * 50)})`; g.fillRect(wx, wy, 6, 7); }
              else if (r < 0.1) { g.fillStyle = 'rgba(80,90,100,.35)'; g.fillRect(wx, wy, 6, 7); }
            }
          }
          if (b.num) { g.fillStyle = 'rgba(170,170,160,.35)'; g.font = 'bold 15px "Noto Sans KR","Noto Sans CJK KR",sans-serif'; g.fillText(b.num, b.x + 8, top + 22 + (b.broken ? b.h * b.broken : 0)); }
        }
        // 깜빡이는 한글 간판
        if (b.sign) {
          const sy = b.kind === 'shop' ? top + 10 : ground() - 44;
          const flick = Math.sin(t * 13 + b.x) > -0.6 || Math.sin(t * 2.1 + b.x * 0.3) > 0.2;
          g.font = 'bold 17px "Noto Sans KR","Noto Sans CJK KR",sans-serif';
          const tw = g.measureText(b.sign).width + 14;
          g.fillStyle = '#0c0c0c'; g.fillRect(b.x + 6, sy, tw, 24);
          if (flick) { g.shadowColor = b.signC!; g.shadowBlur = 12; g.fillStyle = b.signC!; } else { g.shadowBlur = 0; g.fillStyle = 'rgba(120,120,120,.4)'; }
          g.fillText(b.sign, b.x + 13, sy + 18);
          g.shadowBlur = 0;
        }
      }
      // 도로 + 버려진 차
      g.fillStyle = '#0d0d0e'; g.fillRect(0, ground(), W, H - ground());
      g.fillStyle = 'rgba(200,170,60,.25)';
      for (let x = (-(t * 0) % 80); x < W; x += 80) g.fillRect(x, ground() + (H - ground()) * 0.45, 40, 3);
      const cars = [0.12, 0.33, 0.55, 0.8];
      for (let i = 0; i < cars.length; i++) {
        const x = W * cars[i], y = ground() + (H - ground()) * (i % 2 ? 0.55 : 0.25);
        g.save(); g.translate(x, y); g.rotate((i % 2 ? 0.12 : -0.2));
        g.fillStyle = '#18181a'; g.fillRect(-44, -18, 88, 22); g.fillRect(-26, -32, 52, 16);
        g.fillStyle = '#060606'; g.beginPath(); g.arc(-26, 4, 9, 0, 7); g.arc(26, 4, 9, 0, 7); g.fill();
        if (i === 1 && Math.sin(t * 6) > 0) { g.fillStyle = 'rgba(255,140,40,.8)'; g.fillRect(40, -14, 4, 5); }
        g.restore();
      }
      // 연기
      if (smokes.length < 70 && Math.random() < 0.5) {
        const src = blds[Math.floor(Math.random() * blds.length)];
        if (src && (src.broken || Math.random() < 0.3)) smokes.push({ x: src.x + src.w * Math.random(), y: ground() - src.h * (1 - src.broken * 0.5), r: rand(10, 24), vy: rand(12, 26), a: rand(0.12, 0.25), life: 0 });
      }
      for (let i = smokes.length - 1; i >= 0; i--) {
        const s = smokes[i];
        s.life += 1 / 60; s.y -= s.vy / 60; s.x += Math.sin(s.life + s.r) * 0.3 + 0.25; s.r += 0.18;
        const a = s.a * Math.max(0, 1 - s.life / 9);
        if (a <= 0) { smokes.splice(i, 1); continue; }
        g.fillStyle = `rgba(60,55,52,${a})`; g.beginPath(); g.arc(s.x, s.y, s.r, 0, Math.PI * 2); g.fill();
      }
      // 재(불티)
      g.fillStyle = 'rgba(255,150,60,.7)';
      for (let i = 0; i < 40; i++) { const x = (i * 97 + t * (20 + i % 7) * 3) % W, y = H - ((i * 53 + t * (30 + i % 5) * 4) % H); g.fillRect(x, y, 2, 2); }
      // 비네트
      const vg = g.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.95);
      vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.75)');
      g.fillStyle = vg; g.fillRect(0, 0, W, H);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', onResize); };
  }, []);
  return <canvas ref={ref} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', imageRendering: 'auto' }} />;
}

const TICKER = [
  '[게임 내 가상 경보] 서울 도심 전역 통행 제한. 생존자는 외곽으로 우회하십시오.',
  '[게임 내 가상 경보] 부산 해안 지역 쓰나미 위험. 해안가 생존자는 즉시 고지대로 대피하십시오.',
  '[게임 내 가상 경보] 영동고속도로 일부 구간 산사태로 통행 불가.',
  '[게임 내 가상 경보] 편의점 도시락 재고 소진 임박. 침착하게 줄을 서 주십시오.',
  '[게임 내 가상 경보] 대구 분지 폭염 경보. 물을 충분히 섭취하십시오.',
  '※ 모든 경보와 뉴스는 게임 속 가상 상황입니다.',
];
export function AlertTicker() {
  return (
    <div style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 34, background: 'rgba(80,20,10,.85)', borderTop: '2px solid #e8891c', overflow: 'hidden', display: 'flex', alignItems: 'center' }}>
      <div style={{ background: '#e8891c', color: '#1a0a04', fontWeight: 800, padding: '0 12px', height: '100%', display: 'flex', alignItems: 'center', zIndex: 1, whiteSpace: 'nowrap' }}>긴급재난문자 (가상)</div>
      <div style={{ whiteSpace: 'nowrap', animation: 'skTicker 70s linear infinite', flexShrink: 0, color: '#ffd9b0', fontSize: 15 }}>
        {TICKER.join('　　◆　　')}
      </div>
      <style>{'@keyframes skTicker { from { transform: translateX(100vw) } to { transform: translateX(-100%) } }'}</style>
    </div>
  );
}
