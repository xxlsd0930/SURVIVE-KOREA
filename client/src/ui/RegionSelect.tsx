// 출생 지역 선택 — 대한민국 전체 지도 위에서 직접 고른다
import { useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { net } from '../net';
import { session, leaveRoom } from '../session';
import { data, regionXY, travelToSeoulSec, topHazards, levelName, itemName, PHASE1_DETAILED, RegionDef, ProfDef } from '../data';
import type { ProfessionId } from '../../../shared/protocol';
import { paletteFor, charAtlas, CHAR_W, CHAR_H } from '../game/art';
import { setState } from '../store';
import { WORLD_W, WORLD_H, lonToX, latToY } from '../../../shared/constants';

export function RegionSelect({ respawn = false }: { respawn?: boolean }) {
  const s = useStore();
  const [step, setStep] = useState<'region' | 'prof'>('region');
  const [prof, setProf] = useState<ProfessionId>('unemployed');
  const ref = useRef<HTMLCanvasElement>(null);
  const [sel, setSel] = useState<string>('namyangju');
  const [hover, setHover] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const region = data.regions.find(r => r.id === sel);

  useEffect(() => {
    const c = ref.current;
    if (!c) return; // 직업 선택 단계에서는 지도 캔버스가 없다
    const g = c.getContext('2d')!;
    let raf = 0;
    const draw = (now: number) => {
      const W = c.width = c.clientWidth, H = c.height = c.clientHeight;
      const sc = Math.min(W / WORLD_W, H / WORLD_H) * 0.98;
      const ox = (W - WORLD_W * sc) / 2, oy = (H - WORLD_H * sc) / 2;
      g.fillStyle = '#0a1620'; g.fillRect(0, 0, W, H);
      const ov = session.engine?.overviewCanvas;
      if (ov) { g.imageSmoothingEnabled = true; g.drawImage(ov, ox, oy, WORLD_W * sc, WORLD_H * sc); }
      else if (data.geo) {
        g.fillStyle = '#34402a';
        for (const p of data.geo.land) { g.beginPath(); p.pts.forEach(([lo, la], i) => { const x = ox + lonToX(lo) * sc, y = oy + latToY(la) * sc; i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.closePath(); g.fill(); }
      }
      // 도시 마커
      for (const r of data.regions) {
        const p = regionXY(r);
        const x = ox + p.x * sc, y = oy + p.y * sc;
        const detailed = PHASE1_DETAILED.has(r.id);
        const isSel = r.id === sel, isHover = r.id === hover;
        const rad = Math.max(4, r.radius * 2 * sc);
        g.strokeStyle = r.id === 'seoul' ? 'rgba(230,60,50,.9)' : detailed ? 'rgba(232,137,28,.9)' : 'rgba(200,200,180,.5)';
        g.lineWidth = isSel ? 3 : 1.5;
        g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.stroke();
        if (isSel) { g.strokeStyle = `rgba(255,220,120,${0.5 + 0.4 * Math.sin(now / 200)})`; g.beginPath(); g.arc(x, y, rad + 5, 0, Math.PI * 2); g.stroke(); }
        g.fillStyle = r.id === 'seoul' ? '#e33' : detailed ? '#e8891c' : '#ccc';
        g.beginPath(); g.arc(x, y, 3.5, 0, Math.PI * 2); g.fill();
      }
      // 라벨: 충돌 회피 배치 (선택·상세 지역 우선, 후보 위치 8곳 중 겹치지 않는 곳)
      const placed: [number, number, number, number][] = [];
      const order = [...data.regions].sort((a, b) => (Number(b.id === sel) - Number(a.id === sel)) || (Number(PHASE1_DETAILED.has(b.id)) - Number(PHASE1_DETAILED.has(a.id))) || b.radius - a.radius);
      for (const r of order) {
        const p = regionXY(r);
        const x = ox + p.x * sc, y = oy + p.y * sc;
        const detailed = PHASE1_DETAILED.has(r.id);
        const isSel = r.id === sel, isHover = r.id === hover;
        g.font = `${isSel || isHover ? 'bold ' : ''}${detailed ? 14 : 12}px "Noto Sans KR","Noto Sans CJK KR",sans-serif`;
        const cnt = s.regionCounts[r.id];
        const label = cnt ? `${r.name} 👤${cnt}` : r.name;
        const w = g.measureText(label).width, h = detailed ? 15 : 13;
        const cands: [number, number][] = [[6, -6], [6, 12], [-w - 6, -6], [-w - 6, 12], [-w / 2, -12], [-w / 2, 22], [10, 2], [-w - 10, 2]];
        let pos: [number, number] | null = null;
        for (const [dx, dy] of cands) {
          const bx = x + dx, by = y + dy - h + 3;
          if (!placed.some(([px, py, pw, ph]) => bx < px + pw && bx + w > px && by < py + ph && by + h > py)) { pos = [x + dx, y + dy]; placed.push([bx, by, w, h]); break; }
        }
        if (!pos) { if (!(isSel || isHover)) continue; pos = [x + 6, y - 6]; }
        if (pos[0] - x < -2 || Math.abs(pos[1] - y) > 14) { g.strokeStyle = 'rgba(220,220,200,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(pos[0] + (pos[0] < x ? w : 0), pos[1] - 4); g.stroke(); }
        g.fillStyle = 'rgba(0,0,0,.75)'; g.fillText(label, pos[0] + 1, pos[1] + 1);
        g.fillStyle = isSel ? '#ffe7a0' : r.id === 'seoul' ? '#ff9a8a' : detailed ? '#ffd090' : '#eee'; g.fillText(label, pos[0], pos[1]);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [sel, hover, s.regionCounts, step]);

  const pick = (e: any, click: boolean) => {
    const c = ref.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const W = c.clientWidth, H = c.clientHeight;
    const sc = Math.min(W / WORLD_W, H / WORLD_H) * 0.98;
    const ox = (W - WORLD_W * sc) / 2, oy = (H - WORLD_H * sc) / 2;
    let best: RegionDef | null = null, bd = 1e9;
    for (const r of data.regions) {
      const p = regionXY(r);
      const d = Math.hypot(ox + p.x * sc - mx, oy + p.y * sc - my);
      if (d < Math.max(14, r.radius * 2 * sc) && d < bd) { bd = d; best = r; }
    }
    if (click && best) setSel(best.id);
    if (!click) setHover(best?.id || null);
  };

  const spawn = () => { if (!region) return; setSent(true); net.send({ t: 'spawn', region: region.id, profession: prof }); setTimeout(() => setSent(false), 3000); };
  if (step === 'prof' && region) return <ProfessionSelect region={region} prof={prof} setProf={setProf} back={() => setStep('region')} spawn={spawn} sent={sent} respawn={respawn} />;
  const tt = region ? travelToSeoulSec(region) : 0;
  return (
    <div style={{ position: 'absolute', inset: 0, background: '#08090a', display: 'flex', zIndex: 45 }}>
      <div style={{ flex: 1, position: 'relative' }}>
        <canvas ref={ref} style={{ width: '100%', height: '100%', cursor: 'pointer', imageRendering: 'auto' }} onClick={e => pick(e, true)} onMouseMove={e => pick(e, false)} />
        <div style={{ position: 'absolute', left: 16, top: 12, fontSize: 22, fontWeight: 800 }}>{respawn ? '재출생 — 지역 선택' : '출생 지역 선택'} <span style={{ fontSize: 13, color: '#8b8b84', fontWeight: 400 }}>1/2 단계 · 다음: 직업</span></div>
        <div style={{ position: 'absolute', left: 16, top: 44, fontSize: 12, color: '#8b8b84' }}>{session.gs?.attribution ?? '게임용으로 압축한 근사 지도입니다 (실제 지리 데이터 아님)'}</div>
        {s.room?.mode === 'practice' && <div className="tag warn" style={{ position: 'absolute', left: 16, bottom: 16, fontSize: 13 }}>연습 모드</div>}
      </div>
      <div className="panel" style={{ width: 380, padding: 20, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
        {region ? (
          <>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
              <div style={{ fontSize: 30, fontWeight: 900 }}>{region.name}</div>
              {PHASE1_DETAILED.has(region.id) ? <span className="tag ok">Phase 1 상세 지역</span> : <span className="tag">기본 생성 지역</span>}
            </div>
            <p style={{ color: '#c9c5b6', fontSize: 14, lineHeight: 1.6 }}>{region.desc}</p>
            {region.id === 'seoul' && (
              <div style={{ background: '#3a1210', border: '1px solid #d23b2e', padding: 10, fontSize: 13, color: '#ffb0a0', marginBottom: 10 }}>
                ⚠ 서울은 전국 최고 위험 지역입니다. 기본 장비만으로는 생존이 매우 어렵습니다. 출생은 서울 외곽 지정 구역에서만 가능합니다.
              </div>
            )}
            <Row k="기본 생존 난이도" v={<Stars n={region.difficulty} />} />
            <Row k="현재 위험도" v={<span>{levelName(region.danger * 5)} <span className="tag soon">재난 반영 Phase 3 · 현재 기본값</span></span>} />
            <Row k="지역 특산품" v={itemName(region.specialty)} />
            <Row k="주요 재난" v={topHazards(region).join(', ') || '특이사항 없음'} />
            <Row k="식량·장비 확보 난이도" v={levelName(6 - region.resource)} />
            <Row k="차량 확보 난이도" v={levelName(region.vehicleDifficulty)} />
            <Row k="현재 생존자 수" v={`${s.regionCounts[region.id] || 0}명`} />
            <Row k="서울까지 예상 이동" v={region.id === 'seoul' ? '—' : `차량 약 ${Math.max(1, Math.round(tt / 60))}분 (추정)`} />
            <div style={{ flex: 1 }} />
            <button className="btn primary" disabled={s.conn !== 'open'} onClick={() => setStep('prof')} style={{ fontSize: 18, padding: 14, marginTop: 14 }}>
              {`${region.name} 선택 → 직업 고르기`}
            </button>
          </>
        ) : <div>지도에서 도시를 선택하세요.</div>}
        {respawn && <button className="btn" style={{ marginTop: 8 }} onClick={() => setState({ respawnPicking: false })}>← 사망 화면으로</button>}
        <button className="btn" style={{ marginTop: 8 }} onClick={() => leaveRoom()}>방 나가기</button>
      </div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: any }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '7px 0', borderBottom: '1px solid #26292c', fontSize: 14 }}>
      <span style={{ color: '#8b8b84' }}>{k}</span><span style={{ textAlign: 'right' }}>{v}</span>
    </div>
  );
}
function Stars({ n }: { n: number }) {
  return <span style={{ color: n >= 5 ? '#ff5a4a' : n >= 4 ? '#e8891c' : '#e0c890', letterSpacing: 2 }}>{'■'.repeat(n)}<span style={{ color: '#444' }}>{'■'.repeat(5 - n)}</span></span>;
}

function ProfPreview({ id, color }: { id: string; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const g = c.getContext('2d')!; g.imageSmoothingEnabled = false;
    let raf = 0;
    const draw = (now: number) => {
      g.clearRect(0, 0, c.width, c.height);
      g.fillStyle = color + '33'; g.fillRect(0, 0, c.width, c.height);
      const atlas = charAtlas(paletteFor(7, id, '', false));
      const fr = 1 + Math.floor(now / 160) % 4;
      g.drawImage(atlas, fr * CHAR_W, 2 * CHAR_H, CHAR_W, CHAR_H, (c.width - CHAR_W * 2) / 2, 4, CHAR_W * 2, CHAR_H * 2);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [id]);
  return <canvas ref={ref} width={64} height={76} style={{ width: 64, height: 76, imageRendering: 'pixelated' }} />;
}

function ProfessionSelect({ region, prof, setProf, back, spawn, sent, respawn }: { region: RegionDef; prof: ProfessionId; setProf: (p: ProfessionId) => void; back: () => void; spawn: () => void; sent: boolean; respawn: boolean }) {
  const list: ProfDef[] = data.professions.length ? data.professions : [];
  const cur = list.find(p => p.id === prof);
  return (
    <div style={{ position: 'absolute', inset: 0, background: '#08090a', zIndex: 45, display: 'flex', flexDirection: 'column', padding: 20 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
        <div style={{ fontSize: 24, fontWeight: 900 }}>{respawn ? '재출생 — ' : ''}직업 선택</div>
        <div style={{ color: '#8b8b84' }}>2/2 단계 · 출생 지역: <b style={{ color: '#e0c890' }}>{region.name}</b></div>
        <div style={{ flex: 1 }} />
        {!data.profFromServer && <span className="tag soon">직업 상세 수치는 서버 데이터 기준 (지금은 요약 표시)</span>}
      </div>
      <div style={{ color: '#8b8b84', fontSize: 13, margin: '6px 0 12px' }}>직업마다 장점이 다르지만 필수 직업은 없습니다. 시작 장비는 최소한이며, 성장한 능력은 사망하면 초기화됩니다.</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 10, flex: 1, overflowY: 'auto', alignContent: 'start' }}>
        {list.map(p => (
          <div key={p.id} onClick={() => setProf(p.id as ProfessionId)} className="panel"
            style={{ padding: 10, cursor: 'pointer', borderColor: p.id === prof ? '#e0c890' : '#34383c', boxShadow: p.id === prof ? '0 0 0 1px #e0c890' : 'none', background: p.id === prof ? 'rgba(60,54,30,.5)' : undefined }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <ProfPreview id={p.id} color={p.color} />
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 17, fontWeight: 800 }}>{p.name}</div>
                <div style={{ fontSize: 12, color: '#c9c5b6', lineHeight: 1.4 }}>{p.desc}</div>
              </div>
            </div>
            <div style={{ fontSize: 12, marginTop: 6, lineHeight: 1.5 }}>
              {p.perks.map((k, i) => <div key={i} style={{ color: '#8fd08f' }}>+ {k}</div>)}
              <div style={{ color: '#8b8b84', marginTop: 4 }}>시작 장비: {p.start.join(', ')}</div>
            </div>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
        <button className="btn" onClick={back}>← 지역 다시 고르기</button>
        <div style={{ flex: 1 }} />
        <button className="btn primary" disabled={sent || !cur} onClick={spawn} style={{ fontSize: 18, padding: '12px 26px' }}>{sent ? '출생 중…' : `${region.name}에서 ${cur?.name || ''}(으)로 태어나기`}</button>
      </div>
    </div>
  );
}
