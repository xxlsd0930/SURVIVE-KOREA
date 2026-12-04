// 게임 화면: 2.5D 캔버스 + HUD (지시서 26절 배치)
import { useEffect, useRef, useState } from 'react';
import { useStore, useSel, setState, getState, serverNow } from '../store';
import { net } from '../net';
import { session, leaveRoom } from '../session';
import { Engine, tileRGB, HOSTILE_NPC } from '../game/engine';
import { RegionSelect } from './RegionSelect';
import { data, regionXY, itemName, profName } from '../data';
import { WORLD_W, WORLD_H, OVERVIEW_SCALE } from '../../../shared/constants';
import { InventoryPanel, BoxPanel, CraftPanel, ItemCell, SKILL_NAME } from './Inventory';
import { act } from '../actions';
import { VEH, vehName } from '../game/vehicles';
import type { SkillId } from '../../../shared/protocol';
import { DisasterAlert, DisasterStatus, DisasterPanel, drawDisasters, pickDisaster, RISK_COLOR } from './Disasters';
import { PartyPanel, TradePanel, JusticePanel, PvpHud } from './Social';
import { IntroOverlay, BriefPanel, ObjectiveTracker, BossHud, EndingOverlay } from './Final';
import { drawFinalMapMarker } from '../game/final';
import type { MapPlayer } from '../../../shared/protocol';

const fmt = (sec: number) => { const s = Math.max(0, Math.floor(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const dayLabel = (d: number) => (d < 0.22 || d > 0.8 ? '밤' : d < 0.3 ? '새벽' : d < 0.7 ? '낮' : '저녁');

export function GameScreen() {
  // 화면 구성에 필요한 값만 구독 (스냅샷 10Hz 마다 HUD 전체가 다시 그려지지 않게)
  const s = useSel(st => ({
    gsVer: st.gsVer, screen: st.screen, death: st.death, alive: st.alive, respawnPicking: st.respawnPicking, mode: st.room?.mode, inVeh: !!st.self?.vehicle,
    invOpen: st.invOpen, hasBox: !!st.box, craftOpen: st.craftOpen, vehMenu: st.vehMenu, showMap: st.showMap, menuOpen: st.menuOpen, showDebug: st.showDebug,
    showParty: st.showParty, showJustice: st.showJustice, trading: !!st.social?.trade,
    intro: st.intro, outcome: !!st.outcome,
  }));
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!session.gs || !ref.current) return;
    const e = new Engine(ref.current, session.gs);
    session.engine = e;
    return () => { e.destroy(); if (session.engine === e) session.engine = null; };
  }, [s.gsVer]);
  const practice = s.mode === 'practice';
  return (
    <div style={{ position: 'absolute', inset: 0, background: '#000' }}>
      <canvas ref={ref} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} onContextMenu={e => e.preventDefault()} />
      {((s.screen === 'region' && !(s.death && !s.alive)) || s.respawnPicking) && <RegionSelect respawn={s.respawnPicking} />}
      {s.screen === 'region' && s.death && !s.alive && !s.respawnPicking && <DeathScreen />}
      {s.screen === 'game' && !s.respawnPicking && (
        <>
          <StatusPanel />
          <TopCenter practice={practice} />
          <Minimap />
          <GameChat />
          <QuickSlots />
          {s.inVeh ? <VehiclePanel /> : <EquipPanel />}
          <Prompt />
          {s.invOpen && <InventoryPanel />}
          {s.hasBox && <BoxPanel />}
          {s.craftOpen && <CraftPanel />}
          {s.vehMenu != null && <VehicleMenu id={s.vehMenu} />}
          <PvpHud />
          {s.showParty && <PartyPanel />}
          {s.showJustice && <JusticePanel />}
          {s.trading && <TradePanel />}
          {s.death && !s.alive && <DeathScreen />}
          <DisasterAlert />
          <ObjectiveTracker />
          <BossHud />
          <BriefPanel />
          {s.showMap && <FullMap />}
          {s.menuOpen && <EscMenu />}
          {s.showDebug && <DebugOverlay />}
        </>
      )}
      {s.intro && !s.outcome && <IntroOverlay />}
      <EndingOverlay />
      <Toast />
    </div>
  );
}

const STATUS_ICON: Record<string, [string, string]> = {
  hungry: ['🍚', '배고픔'], starving: ['🍚', '굶주림'], thirsty: ['💧', '목마름'], dehydrated: ['💧', '탈수'], exhausted: ['💨', '탈진'],
  bleeding: ['🩸', '출혈'], infected: ['☣', '감염'], cold: ['❄', '저체온'], hot: ['🔥', '고체온'], overweight: ['🎒', '과적'], tired: ['😪', '피로'],
};
const BAD = new Set(['starving', 'dehydrated', 'bleeding', 'infected', 'cold', 'hot']);
function Bar({ label, v, max, color, warn }: { label: string; v: number; max: number; color: string; warn?: boolean }) {
  const pct = Math.max(0, Math.min(100, (v / Math.max(1, max)) * 100));
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
      <span style={{ width: 52, color: warn ? '#ff8a6a' : undefined }}>{label}</span>
      <div style={{ flex: 1, height: 7, background: '#2a2d30', position: 'relative' }}><div style={{ width: `${pct}%`, height: 7, background: color, transition: 'width .2s' }} /></div>
      <span style={{ width: 28, textAlign: 'right', fontFamily: 'monospace', fontSize: 11, color: '#aaa' }}>{Math.round(v)}</span>
    </div>
  );
}
function StatusPanel() {
  const s = useStore();
  const st = s.stats, self = s.self;
  return (
    <div className="panel" style={{ position: 'absolute', left: 12, top: 12, padding: '10px 14px', width: 250, fontSize: 13, background: 'rgba(14,16,18,.82)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div style={{ fontSize: 15, fontWeight: 800, color: '#9cc8ff' }}>{s.profile?.name}</div>
        <div style={{ fontSize: 12, color: '#e0c890' }}>{self ? `${profName(self.prof)} Lv.${self.profLv}` : ''}</div>
      </div>
      <div style={{ fontSize: 16, fontWeight: 800 }}>{s.hud.place || '—'}</div>
      <div style={{ color: '#8b8b84', fontFamily: 'monospace', fontSize: 11 }}>X {s.hud.x.toFixed(1)} · Y {s.hud.y.toFixed(1)}</div>
      {s.hud.protect > 0 && <div data-testid="protect" style={{ color: '#9cc8ff', marginTop: 2, fontSize: 12 }}>🛡 출생 보호 {Math.ceil(s.hud.protect)}초 <span style={{ color: '#8b8b84' }}>{s.social?.flags.pvp ? '— 공격·피격 모두 불가' : ''}</span></div>}
      {s.mapPlayers.some(p => p.me && p.red) && <div style={{ color: '#ff4a3a', fontSize: 12, fontWeight: 700 }}>☠ 영구 악명 (빨간 닉네임)</div>}
      {st ? (
        <div style={{ marginTop: 8 }}>
          <Bar label="체력" v={st.hp} max={st.maxHp} color="#c8403a" warn={st.hp < st.maxHp * 0.3} />
          <Bar label="포만감" v={st.food} max={100} color="#c89a3a" warn={st.food < 25} />
          <Bar label="수분" v={st.water} max={100} color="#3a8ac8" warn={st.water < 25} />
          <Bar label="스태미나" v={st.stamina} max={st.maxStamina} color="#8ac83a" />
          <div style={{ display: 'flex', gap: 10, fontSize: 11, color: '#8b8b84', marginTop: 2 }}>
            <span title="체온">🌡 {st.temp.toFixed(1)}℃</span><span title="피로도">피로 {Math.round(st.fatigue)}</span>
            {st.bleed > 0 && <span style={{ color: '#ff6a5a' }}>출혈 {st.bleed.toFixed(1)}</span>}{st.infection > 0 && <span style={{ color: '#c08aff' }}>감염 {Math.round(st.infection)}</span>}
          </div>
        </div>
      ) : <div style={{ marginTop: 8, color: '#777' }}>생존 상태 수신 대기…</div>}
      {self && (self.status.length > 0 || self.buffs.length > 0) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 6 }}>
          {self.status.map(c => <span key={c} className="tag" style={{ borderColor: BAD.has(c) ? '#a03a2a' : '#5a4a2a', color: BAD.has(c) ? '#ff8a6a' : '#e0c890' }}>{STATUS_ICON[c]?.[0]} {STATUS_ICON[c]?.[1] || c}</span>)}
          {self.buffs.map(b => <span key={b.type + b.src} className="tag ok" title={itemName(b.src)}>✦ {itemName(b.src)} {Math.ceil(b.left)}s</span>)}
        </div>
      )}
    </div>
  );
}

function TopCenter({ practice }: { practice: boolean }) {
  // 선택자는 평평한 원시값만 돌려준다 (중첩 객체는 매번 새로 만들어져 무한 갱신이 된다)
  const hud = useSel(st => ({ sessLeft: st.hud.sessLeft, players: st.hud.players, day: dayLabel(st.hud.day), mp: st.mapPlayers.length }));
  return (
    <div style={{ position: 'absolute', left: '50%', top: 10, transform: 'translateX(-50%)', textAlign: 'center' }}>
      <div className="panel" style={{ padding: '6px 18px', display: 'flex', gap: 18, alignItems: 'center', background: 'rgba(14,16,18,.82)' }}>
        <span title="세션 남은 시간"><span style={{ color: '#8b8b84', fontSize: 12 }}>남은 시간 </span><b style={{ fontSize: 20, fontFamily: 'monospace', color: hud.sessLeft < 300 ? '#ff5a4a' : '#e9e4d2' }}>{fmt(hud.sessLeft)}</b></span>
        <span><span style={{ color: '#8b8b84', fontSize: 12 }}>생존자 </span><b>{hud.mp || hud.players}</b></span>
        <span style={{ fontSize: 13, color: '#c2a060' }}>{hud.day}</span>
        {practice && <span className="tag warn">연습 모드</span>}
      </div>
      <DisasterStatus />
    </div>
  );
}

const local: { c: HTMLCanvasElement | null; t: number; x: number; y: number } = { c: null, t: 0, x: 0, y: 0 };
function Minimap() {
  const place = useSel(st => st.hud.place);
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const c = ref.current, e = session.engine;
      if (c && e) {
        const g = c.getContext('2d')!;
        const S = c.width;
        const p = e.renderPos();
        const span = 360; // 타일
        const sc = S / span;
        g.fillStyle = '#0a1620'; g.fillRect(0, 0, S, S);
        g.imageSmoothingEnabled = false;
        // 불러온 청크는 타일 단위로(선명), 아직 없는 곳은 개요 지도로 채운다. 0.4초마다 다시 그림
        const now = performance.now();
        if (!local.c || now - local.t > 400 || Math.hypot(p.x - local.x, p.y - local.y) > 3) {
          local.c = local.c || document.createElement('canvas');
          local.c.width = S; local.c.height = S;
          const lg = local.c.getContext('2d', { willReadFrequently: true })!;
          const ov = e.overviewCanvas;
          lg.imageSmoothingEnabled = false;
          lg.fillStyle = '#0a1620'; lg.fillRect(0, 0, S, S);
          lg.drawImage(ov, (p.x - span / 2) / OVERVIEW_SCALE, (p.y - span / 2) / OVERVIEW_SCALE, span / OVERVIEW_SCALE, span / OVERVIEW_SCALE, 0, 0, S, S);
          const img = lg.getImageData(0, 0, S, S);
          const step = span / S;
          for (let py = 0; py < S; py++) for (let px = 0; px < S; px++) {
            const t = e.tileAt(Math.floor(p.x - span / 2 + px * step), Math.floor(p.y - span / 2 + py * step));
            if (t < 0) continue;
            const c = tileRGB(t), i = (py * S + px) * 4;
            img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2];
          }
          lg.putImageData(img, 0, 0);
          local.t = now; local.x = p.x; local.y = p.y;
        }
        g.drawImage(local.c, (local.x - p.x) * sc, (local.y - p.y) * sc);
        // Phase 4: 정확 좌표가 온 사람(파티원)만 점으로. 일반 생존자는 좌표가 오지 않는다. 수배자는 최근 확인 구역(점선 사각형)
        for (const mp of getState().mapPlayers) {
          if (mp.id === e.meId || mp.me) continue;
          if (mp.wz) {
            const zx = (mp.wz.x - mp.wz.r - p.x) * sc + S / 2, zy = (mp.wz.y - mp.wz.r - p.y) * sc + S / 2, zw = mp.wz.r * 2 * sc;
            if (zx + zw >= 0 && zy + zw >= 0 && zx <= S && zy <= S) { g.strokeStyle = '#ff4a3a'; g.setLineDash([3, 3]); g.strokeRect(zx, zy, zw, zw); g.setLineDash([]); }
          }
          if (mp.x == null || mp.y == null) continue;
          const x = (mp.x - p.x) * sc + S / 2, y = (mp.y - p.y) * sc + S / 2;
          if (x < 0 || y < 0 || x > S || y > S) continue;
          g.fillStyle = mp.pt ? '#7fd8ff' : '#6fbf5f'; g.fillRect(x - 2.5, y - 2.5, 5, 5);
        }
        // Phase 3 NPC: 적대 빨강·우호 하늘색 (시야 반경 안에서 받은 것만)
        for (const n of e.npcs.values()) {
          if (n.dead) continue;
          const x = (n.x - p.x) * sc + S / 2, y = (n.y - p.y) * sc + S / 2;
          if (x < 0 || y < 0 || x > S || y > S) continue;
          g.fillStyle = HOSTILE_NPC.has(n.s) ? (n.s === 'monster' ? '#c070ff' : '#e04a3a') : '#7fd0ff'; g.fillRect(x - 1.5, y - 1.5, 3, 3);
        }
        for (const o of e.others.values()) { g.fillStyle = o.nt ? '#ff4a3a' : o.pt ? '#7fd8ff' : '#6fbf5f'; g.fillRect((o.x - p.x) * sc + S / 2 - 2, (o.y - p.y) * sc + S / 2 - 2, 4, 4); }
        // 발견한 차량
        // 발견한 차량: 가까운 12대만 작은 마름모로 (미니맵이 점으로 뒤덮이지 않게)
        const near = [...e.discovered.values()].map(v => ({ v, d: Math.hypot(v.x - p.x, v.y - p.y) })).filter(o => o.d < span * 0.7).sort((a, b) => a.d - b.d).slice(0, 12);
        for (const { v } of near) {
          const x = (v.x - p.x) * sc + S / 2, y = (v.y - p.y) * sc + S / 2;
          if (x < 0 || y < 0 || x > S || y > S) continue;
          g.fillStyle = '#000'; g.beginPath(); g.moveTo(x, y - 3.5); g.lineTo(x + 3.5, y); g.lineTo(x, y + 3.5); g.lineTo(x - 3.5, y); g.closePath(); g.fill();
          g.fillStyle = v.s === 'boat' ? '#7fd0ff' : '#ff8a3a'; g.beginPath(); g.moveTo(x, y - 2.5); g.lineTo(x + 2.5, y); g.lineTo(x, y + 2.5); g.lineTo(x - 2.5, y); g.closePath(); g.fill();
        }
        // Phase 3 재난 범위·피해 칸
        drawDisasters(g, (x, y) => [(x - p.x) * sc + S / 2, (y - p.y) * sc + S / 2], sc, now, { labels: false, clip: [0, 0, S, S] });
        // 웨이포인트
        const wp = getState().waypoint;
        if (wp) {
          let x = (wp.x - p.x) * sc + S / 2, y = (wp.y - p.y) * sc + S / 2;
          const out = x < 4 || y < 4 || x > S - 4 || y > S - 4;
          x = Math.max(4, Math.min(S - 4, x)); y = Math.max(4, Math.min(S - 4, y));
          g.fillStyle = '#5ac8ff'; g.beginPath(); g.arc(x, y, out ? 3 : 4.5, 0, Math.PI * 2); g.fill();
        }
        g.fillStyle = '#4aa3ff'; g.beginPath(); g.arc(S / 2, S / 2, 4, 0, Math.PI * 2); g.fill();
        g.strokeStyle = '#fff'; g.lineWidth = 1; g.stroke();
        // 북쪽 표시 (월드 -y = 화면 오른쪽 위; 미니맵은 지도 방향 그대로)
        g.fillStyle = '#ddd'; g.font = 'bold 11px sans-serif'; g.fillText('N', S / 2 - 3, 12);
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div style={{ position: 'absolute', right: 12, top: 12 }}>
      <canvas ref={ref} width={200} height={200} style={{ width: 200, height: 200, border: '1px solid #444', borderRadius: 4, background: '#000' }} />
      <div style={{ fontSize: 13, fontWeight: 700, textAlign: 'right' }}>{place}</div>
      <NearbyInfo />
      <div style={{ fontSize: 11, color: '#8b8b84', textAlign: 'right' }}>M: 전국 지도 (클릭: 웨이포인트)</div>
    </div>
  );
}

function GameChat() {
  const s = useSel(st => ({ chatOpen: st.chatOpen, chat: st.chat }));
  const [text, setText] = useState('');
  const [ch, setCh] = useState<'all' | 'near'>('all');
  const inp = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (s.chatOpen) setTimeout(() => inp.current?.focus(), 0); }, [s.chatOpen]);
  useEffect(() => { if (box.current) box.current.scrollTop = box.current.scrollHeight; }, [s.chat.length]);
  const recent = s.chatOpen ? s.chat : s.chat.filter(c => Date.now() - c.at < 15000);
  const close = () => { setText(''); setState({ chatOpen: false }); inp.current?.blur(); };
  return (
    <div style={{ position: 'absolute', left: 12, bottom: 12, width: 380 }}>
      <div ref={box} style={{ maxHeight: 180, overflowY: s.chatOpen ? 'auto' : 'hidden', fontSize: 13, lineHeight: 1.45, padding: 6, background: s.chatOpen ? 'rgba(0,0,0,.55)' : 'transparent', textShadow: '0 1px 2px #000' }}>
        {recent.slice(-12).map(c => (
          <div key={c.id} style={{ color: c.kind === 'system' ? '#e0c890' : c.kind === 'alert' ? '#ff9a5a' : '#eee' }}>
            {c.ch === 'near' && <span style={{ color: '#8fd08f' }}>[근거리] </span>}
            {c.from ? <b style={{ color: '#9cc8ff' }}>{c.from}: </b> : null}{c.text}
          </div>
        ))}
      </div>
      {s.chatOpen ? (
        <div style={{ display: 'flex', gap: 4 }}>
          <button className="btn" style={{ padding: '6px 8px', fontSize: 12 }} onClick={() => setCh(ch === 'all' ? 'near' : 'all')}>{ch === 'all' ? '전체' : '근거리'}</button>
          <input ref={inp} className="field" value={text} maxLength={120} style={{ flex: 1, padding: '6px 8px' }}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Enter') { const t = text.trim(); if (t) net.send({ t: 'chat', ch, text: t }); close(); }
              if (e.key === 'Escape') close();
            }}
            placeholder="Enter: 전송 · Esc: 닫기" />
        </div>
      ) : <div style={{ fontSize: 11, color: '#777' }}>Enter: 채팅</div>}
    </div>
  );
}

function NearbyInfo() {
  const [, force] = useState(0);
  useEffect(() => { const iv = setInterval(() => force(x => x + 1), 1000); return () => clearInterval(iv); }, []);
  const e = session.engine;
  if (!e) return null;
  const fac = e.nearbyFacilities(3);
  const vcount = e.discovered.size;
  return (
    <div style={{ fontSize: 11, color: '#c9c5b6', textAlign: 'right', lineHeight: 1.5, textShadow: '0 1px 2px #000' }}>
      {fac.map(f => <div key={f.type}>{f.label} · {f.dir} {(f.dist * 0.19).toFixed(1)}km</div>)}
      {vcount > 0 && <div style={{ color: '#ff9a4a' }}>발견한 차량 {vcount}대 (미니맵 주황 마름모: 가까운 12대)</div>}
    </div>
  );
}

function QuickSlots() {
  const s = useSel(st => ({ self: st.self }));
  const self = s.self;
  const job = self?.job;
  return (
    <div style={{ position: 'absolute', left: '50%', bottom: 12, transform: 'translateX(-50%)', textAlign: 'center' }} onMouseDown={e => e.stopPropagation()}>
      {job && (
        <div style={{ marginBottom: 6, width: 300, marginLeft: 'auto', marginRight: 'auto' }}>
          <div style={{ fontSize: 12, color: '#e0c890', textShadow: '0 1px 2px #000' }}>{job.label}… {Math.ceil(job.left)}초 <span style={{ color: '#888', cursor: 'pointer' }} onClick={() => act({ k: 'cancelJob' })}>[취소]</span></div>
          <div style={{ height: 6, background: '#222', border: '1px solid #444' }}><div style={{ width: `${Math.min(100, (1 - job.left / Math.max(0.1, job.total)) * 100)}%`, height: 4, background: '#e0c890' }} /></div>
        </div>
      )}
      <div style={{ display: 'flex', gap: 4 }}>
        {[0, 1, 2, 3, 4, 5].map(q => {
          const uid = self?.quick[q];
          const it = uid != null ? self?.inv.find(i => i && i.uid === uid) || null : null;
          return (
            <div key={q} style={{ position: 'relative', cursor: 'pointer' }} onClick={() => session.engine?.useQuick(q)} title={it ? itemName(it.id) : '빈 퀵슬롯 (인벤토리에서 끌어다 놓기)'}>
              <ItemCell it={it} size={46} selected={self?.sel === q} />
              <span style={{ position: 'absolute', left: 3, top: 1, fontSize: 10, color: '#bbb', pointerEvents: 'none' }}>{q + 1}</span>
            </div>
          );
        })}
      </div>
      <div style={{ fontSize: 10, color: '#777', marginTop: 2 }}>Tab 인벤토리 · K 제작 · E 조사 · F 차량</div>
    </div>
  );
}

function EquipPanel() {
  const s = useSel(st => ({ self: st.self }));
  const self = s.self;
  if (!self) return null;
  const w = self.equip.weapon;
  const pct = Math.min(100, (self.weight / Math.max(1, self.maxWeight)) * 100);
  return (
    <div className="panel" style={{ position: 'absolute', right: 12, bottom: 12, padding: '10px 14px', width: 220, fontSize: 13, background: 'rgba(14,16,18,.82)' }}>
      <div style={{ color: '#8b8b84', fontSize: 11 }}>무기</div>
      <div>{w ? itemName(w.id) : '맨손'}{w?.d != null && <span style={{ color: w.d < 25 ? '#ff6a5a' : '#8b8b84', fontSize: 11 }}> · 내구도 {Math.round(w.d)}%</span>}</div>
      <div style={{ color: '#8b8b84', fontSize: 11, marginTop: 4 }}>방어구</div>
      <div style={{ fontSize: 12 }}>
        {self.equip.body ? `${itemName(self.equip.body.id)}${self.equip.body.d != null ? ` (${Math.round(self.equip.body.d)}%)` : ''}` : '—'}
        {self.equip.head ? ` · ${itemName(self.equip.head.id)}` : ''}{self.equip.bag ? ` · ${itemName(self.equip.bag.id)}` : ''}
      </div>
      <div style={{ color: '#8b8b84', fontSize: 11, marginTop: 4 }}>소지 무게 {self.weight.toFixed(1)} / {self.maxWeight.toFixed(0)}kg</div>
      <div style={{ height: 5, background: '#222' }}><div style={{ width: `${pct}%`, height: 5, background: pct > 90 ? '#d24a3a' : '#8a8a5c' }} /></div>
      <div style={{ color: '#8b8b84', fontSize: 11, marginTop: 4 }}>이동: 도보</div>
    </div>
  );
}

function VehiclePanel() {
  const s = useSel(st => ({ self: st.self, vehSpeed: Math.round(st.vehSpeed * 10) / 10 }));
  const v = s.self?.vehicle;
  if (!v) return null;
  const kmh = Math.abs(s.vehSpeed || v.speed) * 12; // 화면 체감용 표시값 (타일/초 × 12). 지도 압축 때문에 실제 km/h 아님
  return (
    <div className="panel" style={{ position: 'absolute', right: 12, bottom: 12, padding: '10px 14px', width: 240, fontSize: 13, background: 'rgba(14,16,18,.86)', borderColor: '#6a6a3a' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}><b>{vehName(v.type)}</b><span style={{ color: '#8b8b84', fontSize: 12 }}>{v.seat === 0 ? '운전석' : `승객 ${v.seat}번`}</span></div>
      <div style={{ fontSize: 26, fontWeight: 900, fontFamily: 'monospace' }}>{Math.round(kmh)}<span style={{ fontSize: 12, color: '#8b8b84' }}> km/h</span></div>
      <Bar label="연료" v={v.fuel} max={v.fuelMax} color="#e8a83a" warn={v.fuel < v.fuelMax * 0.15} />
      <Bar label="내구도" v={v.hp} max={v.hpMax} color="#8ac8e8" warn={v.hp < v.hpMax * 0.25} />
      <div style={{ fontSize: 12, marginTop: 4 }}>탑승 {v.occupants.length}/{v.seats}
        {v.occupants.map(o => <div key={o.id} style={{ color: '#c9c5b6' }}>{o.seat === 0 ? '🚗' : '·'} {o.name}{o.seat === 0 ? ' (운전)' : ''} <span style={{ color: o.hp < 30 ? '#ff6a5a' : '#777' }}>체력 {Math.round(o.hp)}</span></div>)}
      </div>
      <div style={{ fontSize: 10, color: '#777', marginTop: 4 }}>W/S 가속·후진 · A/D 회전 · Space 브레이크 · H 경적 · F 하차</div>
    </div>
  );
}

function Prompt() {
  const s = useSel(st => ({ prompt: st.prompt, invOpen: st.invOpen, craftOpen: st.craftOpen, vehMenu: st.vehMenu, alive: st.alive }));
  if (!s.prompt || s.invOpen || s.craftOpen || s.vehMenu != null || !s.alive) return null;
  return (
    <div style={{ position: 'absolute', left: '50%', bottom: 110, transform: 'translateX(-50%)', background: 'rgba(0,0,0,.65)', border: '1px solid #6a6a3a', padding: '5px 14px', fontSize: 14, color: '#f0e6c0', pointerEvents: 'none' }}>{s.prompt}</div>
  );
}

function VehicleMenu({ id }: { id: number }) {
  const s = useStore();
  const e = session.engine;
  const v = e?.vehicles.get(id);
  const inside = s.self?.vehicle?.id === id;
  const hasFuel = s.self?.inv.some(i => i && i.id === 'fuel_can');
  const hasPart = s.self?.inv.some(i => i && (i.id === 'car_part' || i.id === 'toolkit'));
  const info = v ? VEH[v.s] : null;
  const seats = s.self?.vehicle?.seats || info?.seats || 2;
  const occupied = new Set((s.self?.vehicle?.occupants || []).map(o => o.seat));
  const close = () => setState({ vehMenu: null });
  const b = (label: string, f: () => void, dis = false, hint = '') => (
    <button className="btn" disabled={dis} title={hint} style={{ padding: '7px 10px', fontSize: 13, textAlign: 'left' }} onClick={() => { f(); }}>{label}</button>
  );
  return (
    <div className="panel" onMouseDown={ev => ev.stopPropagation()} style={{ position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%,-50%)', width: 300, padding: 14, zIndex: 32, display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', alignItems: 'center' }}>
        <div style={{ flex: 1, fontSize: 17, fontWeight: 800 }}>{v ? vehName(v.s) : '차량'} 메뉴</div>
        <button className="btn" style={{ padding: '3px 8px', fontSize: 12 }} onClick={close}>닫기</button>
      </div>
      {v && <div style={{ fontSize: 12, color: '#8b8b84' }}>내구도 {Math.round(v.h)}%{v.f & 2 ? ' · 파손됨' : ''}{v.dr != null ? ' · 운전자 있음' : ''}</div>}
      {!inside && b('탑승 (F)', () => { act({ k: 'enterVehicle', vehicle: id }); close(); })}
      {inside && b('하차 (F)', () => { act({ k: 'exitVehicle' }); close(); })}
      {b(`연료 주입 ${hasFuel ? '(연료통 사용)' : '(주유기 근처 또는 연료통 필요)'}`, () => act({ k: 'refuel', vehicle: id }))}
      {b(`수리 ${hasPart ? '(차량 부품·수리도구)' : '(차량 부품/수리도구 필요)'}`, () => act({ k: 'repairVehicle', vehicle: id }))}
      {b('트렁크 열기', () => { act({ k: 'search', box: { t: 'v', id } }); close(); })}
      {inside && (
        <div style={{ marginTop: 4 }}>
          <div style={{ fontSize: 12, color: '#8b8b84', marginBottom: 4 }}>좌석 선택</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {Array.from({ length: seats }, (_, i) => (
              <button key={i} className={'btn' + (s.self?.vehicle?.seat === i ? ' primary' : '')} disabled={occupied.has(i) && s.self?.vehicle?.seat !== i} style={{ padding: '4px 8px', fontSize: 12 }} onClick={() => act({ k: 'switchSeat', seat: i })}>{i === 0 ? '운전석' : `${i}번`}</button>
            ))}
          </div>
        </div>
      )}
      {inside && b('경적 (H)', () => act({ k: 'horn' }, { quiet: true }))}
    </div>
  );
}

function DeathScreen() {
  const s = useStore();
  const [, force] = useState(0);
  useEffect(() => { const iv = setInterval(() => force(x => x + 1), 250); return () => clearInterval(iv); }, []);
  const d = s.death!;
  const left = Math.max(0, d.respawnAt - serverNow());
  const skills = Object.entries(d.info.skills || {}).filter(([, v]) => (v as number) > 1);
  return (
    <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(ellipse at center, rgba(60,0,0,.55), rgba(0,0,0,.88))', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 40 }}>
      <div className="panel" style={{ width: 440, padding: 26, textAlign: 'center', borderColor: '#7a2a20' }}>
        <div style={{ fontSize: 32, fontWeight: 900, color: '#e04a3a' }}>사망</div>
        <div style={{ fontSize: 16, margin: '10px 0' }}>{d.info.causeText}</div>
        <div style={{ color: '#c9c5b6', fontSize: 14, lineHeight: 1.7 }}>
          생존 시간 {fmt(d.info.survivedSec)} · 사망 지역 {d.info.region || '교외'}<br />
          {skills.length ? <>잃은 성장: {skills.map(([k, v]) => `${SKILL_NAME[k as SkillId] || k} Lv.${v}`).join(', ')}</> : '성장한 숙련도 없음'}
        </div>
        <div style={{ fontSize: 12, color: '#8b8b84', margin: '10px 0' }}>소지품과 장비는 사망 위치에 떨어졌습니다. 다시 태어나면 지역과 직업을 새로 고릅니다.</div>
        <button className="btn primary" disabled={left > 0} style={{ fontSize: 17, padding: '12px 22px' }} onClick={() => setState({ respawnPicking: true, invOpen: false, craftOpen: false, vehMenu: null })}>
          {left > 0 ? `재출생 대기 ${Math.ceil(left)}초` : '지역·직업 선택하고 다시 태어나기'}
        </button>
      </div>
    </div>
  );
}

function FullMap() {
  const s = useStore();
  const ref = useRef<HTMLCanvasElement>(null);
  const [selD, setSelD] = useState<number | null>(null);
  const selRef = useRef<number | null>(null);
  selRef.current = selD;
  useEffect(() => {
    let raf = 0;
    const draw = (now: number) => {
      const c = ref.current, e = session.engine;
      if (c && e) {
        const W = c.width = c.clientWidth, H = c.height = c.clientHeight;
        const g = c.getContext('2d')!;
        const sc = Math.min(W / WORLD_W, H / WORLD_H) * 0.96;
        const ox = (W - WORLD_W * sc) / 2, oy = (H - WORLD_H * sc) / 2;
        g.fillStyle = '#07121a'; g.fillRect(0, 0, W, H);
        g.imageSmoothingEnabled = true;
        g.drawImage(e.overviewCanvas, ox, oy, WORLD_W * sc, WORLD_H * sc);
        g.font = 'bold 13px "Noto Sans KR","Noto Sans CJK KR",sans-serif';
        for (const r of data.regions) {
          const p = regionXY(r);
          g.fillStyle = 'rgba(0,0,0,.7)'; g.fillText(r.name, ox + p.x * sc + 5, oy + p.y * sc + 1);
          const risk = getState().disasters?.risk?.[r.id] ?? 0;
          g.fillStyle = risk ? RISK_COLOR[Math.min(3, risk)] : r.id === 'seoul' ? '#ff6a5a' : '#eee'; g.fillText(r.name, ox + p.x * sc + 4, oy + p.y * sc);
        }
        drawDisasters(g, (x, y) => [ox + x * sc, oy + y * sc], sc, now, { labels: true, selected: selRef.current });
        g.font = '11px "Noto Sans KR","Noto Sans CJK KR",sans-serif';
        for (const [lo, la, name] of data.geo?.towns || []) {
          const x = ox + ((lo - 125.9) / 4) * WORLD_W * sc, y = oy + ((38.7 - la) / 5.7) * WORLD_H * sc;
          g.fillStyle = 'rgba(220,220,200,.6)'; g.fillText(name, x + 3, y);
        }
        for (const mp of s.mapPlayers) {
          const me = mp.id === e.meId || mp.me;
          if (mp.wz) { // 수배자: 최근 확인 구역 (정확 좌표 아님)
            const zx = ox + (mp.wz.x - mp.wz.r) * sc, zy = oy + (mp.wz.y - mp.wz.r) * sc, zw = mp.wz.r * 2 * sc;
            g.strokeStyle = '#ff4a3a'; g.lineWidth = 2; g.setLineDash([4, 3]); g.strokeRect(zx, zy, Math.max(6, zw), Math.max(6, zw)); g.setLineDash([]);
            g.fillStyle = '#ff6a5a'; g.fillText(`[수배] ${mp.n}`, zx + Math.max(6, zw) + 3, zy + 10);
          }
          if (mp.x == null || mp.y == null) continue; // 일반 생존자: 닉네임·도시만 (오른쪽 목록)
          const x = ox + mp.x * sc, y = oy + mp.y * sc;
          g.fillStyle = me ? '#4aa3ff' : mp.pt ? '#7fd8ff' : '#6fbf5f';
          g.beginPath(); g.arc(x, y, me ? 6 : 4, 0, Math.PI * 2); g.fill();
          g.fillStyle = mp.red ? '#ff4a3a' : '#fff'; g.fillText(mp.n, x + 7, y + 4);
        }
        const fi = getState().finalInfo;
        if (fi) drawFinalMapMarker(g, (x, y) => [ox + x * sc, oy + y * sc], sc, now, fi, getState().final);
        const wp = getState().waypoint;
        if (wp) { const x = ox + wp.x * sc, y = oy + wp.y * sc; g.strokeStyle = '#5ac8ff'; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 7 + Math.sin(now / 200) * 2, 0, Math.PI * 2); g.stroke(); g.fillStyle = '#5ac8ff'; g.fillText('목적지', x + 10, y + 4); }
        for (const v of e.discovered.values()) { g.fillStyle = '#e8c860'; g.fillRect(ox + v.x * sc - 2, oy + v.y * sc - 1.5, 4, 3); }
        if (!s.mapPlayers.some(m => m.id === e.meId)) {
          const p = e.renderPos();
          g.fillStyle = '#4aa3ff'; g.beginPath(); g.arc(ox + p.x * sc, oy + p.y * sc, 5 + Math.sin(now / 150), 0, Math.PI * 2); g.fill();
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [s.mapPlayers]);
  const setWp = (ev: any, clear: boolean) => {
    ev.preventDefault();
    if (clear) { setState({ waypoint: null }); return; }
    const c = ref.current!; const r = c.getBoundingClientRect();
    const W = c.clientWidth, H = c.clientHeight;
    const sc = Math.min(W / WORLD_W, H / WORLD_H) * 0.96;
    const ox = (W - WORLD_W * sc) / 2, oy = (H - WORLD_H * sc) / 2;
    const hit = pickDisaster((wx, wy) => [ox + wx * sc, oy + wy * sc], ev.clientX - r.left, ev.clientY - r.top);
    if (hit != null) { setSelD(hit); return; } // 재난 아이콘 클릭: 상세 보기
    const x = (ev.clientX - r.left - ox) / sc, y = (ev.clientY - r.top - oy) / sc;
    if (x < 0 || y < 0 || x > WORLD_W || y > WORLD_H) return;
    setState({ waypoint: { x, y } });
  };
  return (
    <div onMouseDown={e => e.stopPropagation()} style={{ position: 'absolute', inset: 40, background: 'rgba(5,8,10,.96)', border: '1px solid #444', display: 'flex', zIndex: 35 }}>
      <div style={{ flex: 1, position: 'relative', minWidth: 0 }}><canvas ref={ref} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', cursor: 'crosshair' }} onClick={e => setWp(e, false)} onContextMenu={e => setWp(e, true)} /></div>
      <div style={{ width: 300, padding: 16, borderLeft: '1px solid #333', fontSize: 13, overflowY: 'auto' }}>
        <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 10 }}>전국 생존자 지도</div>
        <div><span style={{ color: '#4aa3ff' }}>●</span> 나 · <span style={{ color: '#7fd8ff' }}>●</span> 파티원 · <span style={{ color: '#ff4a3a' }}>▭</span> 수배자 최근 확인 구역 · <span style={{ color: '#e8c860' }}>■</span> 발견한 차량 · <span style={{ color: '#5ac8ff' }}>○</span> 목적지</div>
        {s.mapComms && <div data-testid="map-comms" style={{ marginTop: 6, color: '#ff8a6a', fontWeight: 700 }}>통신망 마비 — 내 위치만 표시됩니다 (파티·생존자·수배 위치 끊김)</div>}
        <div style={{ marginTop: 6, fontSize: 12, color: '#c9c5b6' }}>지도 클릭: 웨이포인트 지정 · 우클릭: 해제 · 재난 아이콘 클릭: 상세</div>
        <div style={{ marginTop: 4, fontSize: 12, color: '#c9c5b6' }}>재난 칸: <span style={{ color: '#3c96e6' }}>■</span> 침수 <span style={{ color: '#ff641e' }}>■</span> 화재 <span style={{ color: '#ff2828' }}>■</span> 도로 차단 <span style={{ color: '#968264' }}>■</span> 손상 · 점선 원: 예고</div>
        <DisasterPanel selected={selD} onSelect={setSelD} />
        <div style={{ marginTop: 10, color: '#8b8b84', lineHeight: 1.6 }}>
          공개 범위: 파티원은 정확한 위치, 다른 생존자는 닉네임과 도시, 수배자는 최근 확인 구역(30초 갱신)만 표시됩니다.<br />
          구호물자·보스 위치: <span style={{ color: '#c2a060' }}>Phase 5 예정</span>
        </div>
        <div data-testid="map-list" style={{ marginTop: 12 }}>
          {s.mapPlayers.map(m => <MapRow key={m.id} m={m} />)}
        </div>
        <div style={{ marginTop: 10, fontSize: 11, color: '#8b8b84', maxWidth: 520 }}>{session.gs?.attribution}</div>
        <button className="btn" style={{ marginTop: 16 }} onClick={() => setState({ showMap: false })}>닫기 (M)</button>
      </div>
    </div>
  );
}

function MapRow({ m }: { m: MapPlayer }) {
  const now = serverNow();
  return (
    <div data-testid="map-row" style={{ color: m.red ? '#ff4a3a' : m.pt ? '#7fd8ff' : m.me ? '#4aa3ff' : undefined }}>
      {m.me ? '● ' : m.pt ? '◆ ' : ''}{m.n}
      <span style={{ color: '#8b8b84', fontSize: 12 }}>
        {m.me ? ' (나)' : m.pt ? (m.dead ? ' · 파티원 사망' : m.x == null ? ' · 파티원(접속 끊김)' : ' · 파티원') : m.wz ? ` · 수배 — 최근 확인 ${Math.max(0, Math.round(now - m.wz.at))}초 전` : m.city ? ` · ${m.city}` : ' · 지역 밖'}
      </span>
    </div>
  );
}

function EscMenu() {
  return (
    <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <div className="panel" style={{ padding: 22, width: 300, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div style={{ fontSize: 18, fontWeight: 800, marginBottom: 4 }}>메뉴</div>
        <div style={{ fontSize: 12, color: '#8b8b84', marginBottom: 6 }}>멀티플레이 게임이므로 메뉴를 열어도 시간은 멈추지 않습니다.</div>
        <button className="btn" onClick={() => setState({ menuOpen: false })}>계속하기</button>
        <button className="btn" onClick={() => setState({ menuOpen: false, showMap: true })}>전국 지도</button>
        <button className="btn danger" onClick={() => leaveRoom()}>방 나가기</button>
      </div>
    </div>
  );
}

function DebugOverlay() {
  const [, force] = useState(0);
  useEffect(() => { const iv = setInterval(() => force(x => x + 1), 250); return () => clearInterval(iv); }, []);
  const d = session.engine?.debugInfo();
  const ns = net.stats;
  const f1 = (v: number | undefined) => (v == null ? '-' : v.toFixed(1));
  const kb = (v: number) => (v / 1024).toFixed(1);
  // 모든 값은 실측: 클라이언트 프레임 기록(최근 600프레임), 서버 pong 의 틱 분포(최근 60초)·바이트 카운터
  return (
    <div data-testid="f3" style={{ position: 'absolute', left: 260, top: 12, fontFamily: 'monospace', fontSize: 12, background: 'rgba(0,0,0,.75)', padding: 8, color: '#9f9', lineHeight: 1.45, pointerEvents: 'none' }}>
      FPS {d?.fps} (평균 {f1(d?.fpsAvg)} · 1% low {f1(d?.low1)}) · 줌 {d?.zoom.toFixed(2)} · 내부해상도 ×{d?.rs}<br />
      프레임 {f1(d?.frameAvg)} / p95 {f1(d?.frameP95)} / p99 {f1(d?.frameP99)} / 최대 {f1(d?.frameMax)} ms · 그리기 CPU {f1(d?.drawAvg)} / p95 {f1(d?.drawP95)} ms<br />
      핑 {getState().ping}ms · 지터 {f1(ns.jitter)}ms · 스냅샷 간격 {f1(d?.snapAvg)} / p95 {f1(d?.snapP95)} / 최대 {f1(d?.snapMax)} ms<br />
      서버 틱 {ns.tk ? `${ns.tk.hz}Hz · 처리 ${ns.tk.avg.toFixed(2)} / p95 ${ns.tk.p95.toFixed(2)} / p99 ${ns.tk.p99.toFixed(2)} / 최대 ${ns.tk.max.toFixed(2)} ms` : '- (게임 중에만)'}<br />
      네트워크 수신 {kb(ns.boRate)} KB/s · 송신 {kb(ns.biRate)} KB/s (누적 {kb(ns.bo)} / {kb(ns.bi)} KB)<br />
      청크 {d?.chunks} · 지면 캐시 {d?.canvases}장 ({f1(d?.canvasMB)}MB) · 정적 캐시 {d?.staticChunks}청크/{d?.staticItems}개<br />
      렌더 오브젝트 {d?.renderObjs} · 잔해 {d?.wrecks} · 차량 {d?.vehicles} · 엔티티 {d?.objs} · 주변 플레이어 {d?.others}<br />
      예측 오차 {d?.err.toFixed(3)} 타일 · 미확인 입력 {d?.pending} · 속도배율 {d?.sm?.toFixed(2)} · 달리기 {d?.cr ? 'O' : 'X'}<br />
      {ns.p3?.p5BossMs != null && <>최종 목표: 단계 {getState().final?.stage ?? '-'} · 보스 {ns.p3.p5Phase ? `${ns.p3.p5Phase}단계` : '-'} · 처리 {ns.p3.p5BossMs.toFixed(2)}ms · 공격 {ns.p3.p5Attacks} · 예고 {ns.p3.p5Hazards} · 소환체 {ns.p3.p5Summons} · 구역 인원 {ns.p3.p5InZone} · 조작 중 {ns.p3.p5Devices} · 방어막 차단 {ns.p3.p5Blocked} · 휴전 차단 {ns.p3.p5Truce}<br /></>}
      {ns.p3 ? <>서버 P3: 활성 청크 {ns.p3.hotChunks}+{ns.p3.warmChunks} · 소음 {ns.p3.noises} · 활성 갱신 {ns.p3.activeMs.toFixed(2)}ms<br />
        재난 {ns.p3.disasters ?? '-'} (누적 {ns.p3.disastersTotal ?? '-'}, 연쇄 {ns.p3.chains ?? 0}/차단 {ns.p3.chainsBlocked ?? 0}) · 처리 {(ns.p3.disasterMs ?? 0).toFixed(2)}ms · 침수 {ns.p3.floodTiles ?? 0} · 화재 {ns.p3.fireTiles ?? 0} · 도로 차단 {ns.p3.roadBlocks ?? 0} · 영구 손상 {ns.p3.permTiles ?? 0}<br />
        NPC {ns.p3.npcs ?? '-'} (적대 {ns.p3.hostile ?? 0}·우호 {ns.p3.friendly ?? 0}) · 처리 {(ns.p3.npcMs ?? 0).toFixed(2)}ms · 판단 {ns.p3.npcThinks ?? 0}/틱 · 경로 {ns.p3.pathReq ?? 0}건 {(ns.p3.pathMs ?? 0).toFixed(2)}ms · 실패 {ns.p3.pathFail ?? 0} · 처치 {ns.p3.npcKilled ?? 0} · 화면 NPC {session.engine?.npcs.size ?? 0}</> : '서버 P3: -'}
    </div>
  );
}

function Toast() {
  const s = useSel(st => ({ toast: st.toast }));
  if (!s.toast) return null;
  return (
    <div style={{ position: 'absolute', left: '50%', top: 90, transform: 'translateX(-50%)', background: 'rgba(30,24,12,.92)', border: '1px solid #8a6a2a', color: '#f0d9a0', padding: '8px 16px', fontSize: 14, zIndex: 50, pointerEvents: 'none' }}>
      {s.toast.text}
    </div>
  );
}
export { Toast };
