// Phase 3 재난 UI — 긴급재난문자(가상), 진행 중 재난 목록, 뉴스, 재난 지도 그리기.
// 모든 판정(대상 지역·단계·피해)은 서버가 한다. 여기서는 받은 상태를 표시만 한다.
// 경보는 모두 게임 내 가상 경보로 표시하며 실제 기관 명칭·실제 정치·군사 정보·실제 위치 정보를 쓰지 않는다.
import { useEffect, useState } from 'react';
import { useSel, getState } from '../store';
import { sfx } from '../sfx';
import { disasterNow } from '../game/weather';
import { PHASE_NAME, MAP_CELL, CELL_KIND, DisasterView } from '../../../shared/disaster';
import { WORLD_W } from '../../../shared/constants';

export const DISASTER_ICON: Record<string, string> = {
  earthquake: '〰', tsunami: '🌊', typhoon: '🌀', flood: '💧', landslide: '⛰', wildfire: '🔥', heatwave: '☀', blizzard: '❄', sinkhole: '⊘',
  lightning: '⚡', drought: '🏜', ashfall: '🌋', zombie: '☣', coup: '⛔', riot: '✊', raiders: '⚔', blackout: '🔌', comms: '📵',
  epidemic: '🦠', industrial: '🏭', famine: '🍞', traffic: '🚧', monster: '👁',
};
export const RISK_COLOR = ['#e9e4d2', '#f0d060', '#ff9a3c', '#ff4a3a'];
const CELL_COLOR: Record<number, string> = { [CELL_KIND.flood]: 'rgba(60,150,230,', [CELL_KIND.fire]: 'rgba(255,100,30,', [CELL_KIND.block]: 'rgba(255,40,40,', [CELL_KIND.damage]: 'rgba(150,130,100,' };
const fmt = (sec: number) => { const s = Math.max(0, Math.ceil(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function timeText(d: DisasterView, t: number) {
  if (d.phase === 'ended' || t >= d.endAt) return '종료';
  if (t < d.startAt) return `${Math.ceil(d.startAt - t)}초 후 발생`;
  return `남은 ${fmt(d.endAt - t)}`;
}
function phaseNow(d: DisasterView, t: number) {
  if (d.phase === 'ended' || t >= d.endAt) return PHASE_NAME.ended;
  if (t < d.startAt) return PHASE_NAME.warn;
  if (t >= d.weakenAt) return PHASE_NAME.weaken;
  if (t >= d.spreadAt) return PHASE_NAME.spread;
  return PHASE_NAME.active;
}

// ---------------------------------------------------------------- 긴급재난문자
interface AlertCard { key: string; d: DisasterView; stage: 'warn' | 'start'; at: number }
const shown = new Set<string>();
let lastTime = 0;

/** 경보 대상(al)에 새로 들어온 재난: 예고 1회 + 발생 1회. 사이렌·재난문자는 큰 경보음, 뉴스속보는 짧은 알림음 */
export function DisasterAlert() {
  const ds = useSel(st => st.disasters);
  const [queue, setQueue] = useState<AlertCard[]>([]);
  const [, tick] = useState(0);
  useEffect(() => { const iv = setInterval(() => tick(x => x + 1), 500); return () => clearInterval(iv); }, []);
  useEffect(() => {
    if (!ds) return;
    if (ds.time < lastTime - 5) shown.clear(); // 새 세션
    lastTime = ds.time;
    const add: AlertCard[] = [];
    for (const d of ds.list) {
      if (!ds.al.includes(d.id) || d.phase === 'ended') continue;
      const stage = d.phase === 'warn' ? 'warn' : 'start';
      const key = `${d.id}:${stage}`;
      if (shown.has(key)) continue;
      shown.add(key);
      if (stage === 'start') shown.add(`${d.id}:warn`);
      add.push({ key, d, stage, at: performance.now() });
    }
    if (add.length) {
      const loud = add.some(a => a.d.alert.type !== '뉴스속보' && (a.stage === 'warn' || a.d.mag >= 2));
      sfx.play(loud ? 'alert' : 'alertSoft');
      setQueue(q => [...q.filter(c => !add.some(a => a.d.id === c.d.id)), ...add].slice(-4));
    }
  }, [ds]);
  useEffect(() => {
    const iv = setInterval(() => setQueue(q => q.filter(c => performance.now() - c.at < 14000)), 1000);
    return () => clearInterval(iv);
  }, []);
  if (!queue.length) return null;
  const c = queue[queue.length - 1];
  const live = ds?.list.find(x => x.id === c.d.id) ?? c.d;
  const t = disasterNow();
  const head = c.d.alert.type === '사이렌' ? '위급 경보' : c.d.alert.type === '뉴스속보' ? '뉴스 속보' : '긴급재난문자';
  const col = c.d.alert.type === '사이렌' ? '#c0281e' : c.d.alert.type === '뉴스속보' ? '#3a5a8a' : '#b8551a';
  return (
    <div data-testid="disaster-alert" onMouseDown={e => e.stopPropagation()} style={{ position: 'absolute', left: '50%', top: 150, transform: 'translateX(-50%)', width: 460, zIndex: 30, background: 'rgba(18,14,12,.95)', border: `2px solid ${col}`, borderRadius: 6, boxShadow: '0 4px 18px rgba(0,0,0,.6)' }}>
      <div style={{ background: col, color: '#fff', padding: '5px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontWeight: 800 }}>
        <span>{DISASTER_ICON[c.d.type] ?? '!'} {head}{c.stage === 'start' ? ' — 발생' : ' — 예고'}</span>
        <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.9 }}>게임 내 가상 경보{queue.length > 1 ? ` · ${queue.length}건` : ''}</span>
      </div>
      <div style={{ padding: '10px 12px', fontSize: 14, lineHeight: 1.5, color: '#f2ece0' }}>
        <div>{c.d.alert.text}</div>
        {c.d.alert.action && <div style={{ marginTop: 6, color: '#f0d9a0', fontSize: 13 }}>▶ {c.d.alert.action}</div>}
        <div style={{ marginTop: 6, fontSize: 12, color: '#a9a39a', display: 'flex', justifyContent: 'space-between' }}>
          <span>{live.global ? '전국' : live.regionName} · 규모 {live.mag} · {phaseNow(live, t)}{live.depth ? ' · 연쇄 재난' : ''}</span>
          <span style={{ color: t < live.startAt ? '#ffb060' : '#a9a39a', fontWeight: 700 }}>{timeText(live, t)}</span>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 10px 8px' }}>
        <button className="btn" style={{ padding: '2px 12px', fontSize: 12 }} onClick={() => setQueue(q => q.filter(x => x.key !== c.key))}>확인</button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- 진행 중 재난 + 뉴스 (상단 중앙 아래)
export function DisasterStatus() {
  const ds = useSel(st => st.disasters);
  const [, tick] = useState(0);
  useEffect(() => { const iv = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(iv); }, []);
  if (!ds) return <div style={{ fontSize: 11, color: '#8b8b84', marginTop: 4 }}>재난 정보 수신 대기</div>;
  const t = disasterNow();
  const mine = ds.list.filter(d => d.phase !== 'ended' && ds.al.includes(d.id)).slice(0, 4);
  const others = ds.list.filter(d => d.phase !== 'ended' && !ds.al.includes(d.id)).length;
  const flags = [ds.flags.blackout && '정전', ds.flags.comms && '통신망 마비', ds.flags.ash && '화산재', ds.flags.famine && '식량 부족'].filter(Boolean) as string[];
  const news = ds.news[ds.news.length - 1];
  return (
    <div data-testid="disaster-status" style={{ marginTop: 4, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, pointerEvents: 'none' }}>
      {mine.map(d => (
        <div key={d.id} style={{ fontSize: 12, background: 'rgba(14,16,18,.78)', padding: '2px 10px', borderLeft: `3px solid ${d.color}`, color: '#eee' }}>
          {DISASTER_ICON[d.type]} <b>{d.name}</b> {d.global ? '전국' : d.regionName} · {phaseNow(d, t)} · <span style={{ color: t < d.startAt ? '#ffb060' : '#c9c5b6' }}>{timeText(d, t)}</span>
        </div>
      ))}
      {(others > 0 || flags.length > 0) && (
        <div style={{ fontSize: 11, color: '#c9c5b6' }}>
          {flags.map(f => <span key={f} className="tag warn" style={{ marginRight: 4 }}>{f}</span>)}
          {others > 0 && <span>다른 지역 재난 {others}건 (M: 재난 지도)</span>}
        </div>
      )}
      {news && t - news.at < 90 && <div style={{ fontSize: 11, color: '#a9c0d8', maxWidth: 520, textAlign: 'center' }}>📻 {news.text}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- 지도 그리기 (전국 지도·미니맵 공용)
/** map(x,y) → 화면 좌표, sc: 타일당 픽셀. 전국 재난은 원을 그리지 않는다 */
export function drawDisasters(g: CanvasRenderingContext2D, map: (x: number, y: number) => [number, number], sc: number, nowMs: number, opts: { labels: boolean; selected?: number | null; clip?: [number, number, number, number] }) {
  const ds = getState().disasters;
  if (!ds) return;
  const t = disasterNow();
  const CX = Math.ceil(WORLD_W / MAP_CELL);
  const cs = Math.max(1, MAP_CELL * sc);
  for (const d of ds.list) {
    if (d.global || d.phase === 'ended') continue;
    const [x, y] = map(d.x, d.y);
    const r = d.r * sc;
    if (opts.clip) { const [a, b, c, e] = opts.clip; if (x + r < a || y + r < b || x - r > c || y - r > e) continue; }
    const warn = t < d.startAt;
    // 실제 피해 칸 (침수·화재·차단·손상)
    if (d.cells && !warn) {
      for (const v of d.cells) {
        const cell = v >> 2, kind = v & 3;
        const cx = cell % CX, cy = (cell - cx) / CX;
        const [px, py] = map(cx * MAP_CELL, cy * MAP_CELL);
        g.fillStyle = CELL_COLOR[kind] + (kind === CELL_KIND.block ? '0.95)' : '0.6)');
        if (kind === CELL_KIND.block) { const s = Math.max(3, cs * 0.6); g.fillRect(px + cs / 2 - s / 2, py + cs / 2 - s / 2, s, s); }
        else g.fillRect(px, py, Math.max(1.5, cs), Math.max(1.5, cs));
      }
    }
    // 영향 범위
    g.save();
    g.globalAlpha = warn ? 0.5 + 0.35 * Math.sin(nowMs / 220) : 0.9;
    g.strokeStyle = d.restrict ? '#ff3030' : d.color; g.lineWidth = d.id === opts.selected ? 3 : 1.6;
    if (warn) g.setLineDash([6, 5]);
    g.beginPath(); g.arc(x, y, Math.max(4, r), 0, Math.PI * 2); g.stroke();
    g.setLineDash([]);
    g.globalAlpha = warn ? 0.06 : 0.12; g.fillStyle = d.color; g.fill();
    g.restore();
    if (opts.labels) {
      g.font = '15px "Noto Sans KR","Noto Sans CJK KR",sans-serif';
      g.textAlign = 'center';
      g.fillStyle = '#000'; g.fillText(DISASTER_ICON[d.type] ?? '!', x + 1, y + 6);
      g.fillStyle = '#fff'; g.fillText(DISASTER_ICON[d.type] ?? '!', x, y + 5);
      g.font = 'bold 11px "Noto Sans KR","Noto Sans CJK KR",sans-serif';
      const lab = `${d.name}${warn ? ' (예고)' : ''}`;
      g.fillStyle = 'rgba(0,0,0,.75)'; g.fillText(lab, x + 1, y + 20);
      g.fillStyle = warn ? '#ffb060' : '#ffe8d0'; g.fillText(lab, x, y + 19);
      g.textAlign = 'left';
    }
  }
}

/** 지도 클릭 위치에서 가장 가까운 재난 아이콘 (반경 px 안) */
export function pickDisaster(map: (x: number, y: number) => [number, number], px: number, py: number, rad = 16): number | null {
  const ds = getState().disasters;
  if (!ds) return null;
  let best: number | null = null, bd = rad;
  for (const d of ds.list) {
    if (d.global || d.phase === 'ended') continue;
    const [x, y] = map(d.x, d.y);
    const dd = Math.hypot(x - px, y - py);
    if (dd < bd) { bd = dd; best = d.id; }
  }
  return best;
}

/** 전국 지도 옆 패널: 재난 목록·상세·뉴스 */
export function DisasterPanel({ selected, onSelect }: { selected: number | null; onSelect: (id: number | null) => void }) {
  const ds = useSel(st => st.disasters);
  const [, tick] = useState(0);
  useEffect(() => { const iv = setInterval(() => tick(x => x + 1), 1000); return () => clearInterval(iv); }, []);
  if (!ds) return <div style={{ color: '#8b8b84' }}>재난 정보 없음</div>;
  const t = disasterNow();
  const list = ds.list.filter(d => d.phase !== 'ended' || t - d.endAt < 60);
  const sel = list.find(d => d.id === selected) ?? null;
  return (
    <div data-testid="disaster-panel">
      <div style={{ fontWeight: 800, margin: '12px 0 4px' }}>재난 현황 ({list.filter(d => d.phase !== 'ended').length})</div>
      {ds.flags.comms && <div style={{ color: '#ffb060', fontSize: 12 }}>📵 통신망 마비: 다른 생존자 위치가 표시되지 않습니다.</div>}
      {!list.length && <div style={{ color: '#8b8b84', fontSize: 12 }}>진행 중인 재난이 없습니다.</div>}
      {list.map(d => (
        <div key={d.id} onClick={() => onSelect(d.id === selected ? null : d.id)} style={{ cursor: 'pointer', fontSize: 12, padding: '2px 4px', borderLeft: `3px solid ${d.color}`, marginBottom: 2, background: d.id === selected ? 'rgba(255,255,255,.08)' : undefined, opacity: d.phase === 'ended' ? 0.5 : 1 }}>
          {DISASTER_ICON[d.type]} {d.name} · {d.global ? '전국' : d.regionName} · {phaseNow(d, t)}{ds.al.includes(d.id) ? ' ⚠' : ''}
        </div>
      ))}
      {sel && (
        <div data-testid="disaster-detail" style={{ marginTop: 8, padding: 8, background: 'rgba(255,255,255,.05)', fontSize: 12, lineHeight: 1.6 }}>
          <div style={{ fontWeight: 800, fontSize: 14 }}>{DISASTER_ICON[sel.type]} {sel.name} <span style={{ color: '#8b8b84', fontWeight: 400 }}>({sel.kind === 'natural' ? '자연재난' : '재앙'})</span></div>
          <div>{sel.global ? '전국' : `${sel.regionName} · 반경 약 ${sel.r}타일`} · 규모 {sel.mag}</div>
          <div>단계: {phaseNow(sel, t)} · {timeText(sel, t)}</div>
          {sel.depth > 0 && <div>연쇄 재난 (원인 #{sel.parent})</div>}
          {(sel.stats.flood + sel.stats.fire + sel.stats.blocked + sel.stats.collapsed) > 0 && (
            <div>피해: {[sel.stats.flood && `침수 ${sel.stats.flood}칸`, sel.stats.fire && `화재 ${sel.stats.fire}칸`, sel.stats.blocked && `도로 차단 ${sel.stats.blocked}칸`, sel.stats.collapsed && `붕괴 ${sel.stats.collapsed}동`].filter(Boolean).join(' · ')}</div>
          )}
          {sel.restrict && <div style={{ color: '#ff7060' }}>통행 제한 구역 (가상 무장 세력)</div>}
          <div style={{ color: '#f0d9a0', marginTop: 4 }}>▶ {sel.alert.action}</div>
          {sel.forced && <div style={{ color: '#8b8b84' }}>[개발 테스트로 발생시킨 재난]</div>}
        </div>
      )}
      <div style={{ fontWeight: 800, margin: '12px 0 4px' }}>뉴스</div>
      <div style={{ fontSize: 11, color: '#a9c0d8', lineHeight: 1.5, maxHeight: 160, overflow: 'auto' }}>
        {[...ds.news].reverse().slice(0, 8).map(n => <div key={n.id}>{fmt(n.at)} {n.text}</div>)}
        {!ds.news.length && <span style={{ color: '#8b8b84' }}>-</span>}
      </div>
      <div style={{ marginTop: 8, fontSize: 11, color: '#8b8b84' }}>경보·뉴스는 모두 게임 내 가상 정보입니다. 지역 이름 색: 위험도 (<span style={{ color: RISK_COLOR[1] }}>주의</span>·<span style={{ color: RISK_COLOR[2] }}>경계</span>·<span style={{ color: RISK_COLOR[3] }}>심각</span>)</div>
    </div>
  );
}
