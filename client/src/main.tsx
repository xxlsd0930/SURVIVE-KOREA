// 클라이언트 진입점
import { createRoot } from 'react-dom/client';
import { useEffect } from 'react';
import { useStore, useSel, getState, setState } from './store';
import { net, loadProfile } from './net';
import { loadData } from './data';
import { session } from './session';
import './actions';
import { walkTo, followPath, nearestContainerSpot } from './testhooks';
import { MainMenu, NameEntry, ServerBrowser, Friends, HowTo, SettingsPage, Credits, Ended } from './ui/Menus';
import { Lobby } from './ui/Lobby';
import { GameScreen, Toast } from './ui/GameScreen';

function App() {
  const s = useSel(st => ({ inGame: st.inGame, screen: st.screen, dataVer: st.dataVer }));
  useEffect(() => { loadData().then(() => setState({ dataVer: getState().dataVer + 1 })); }, []);
  if (s.inGame && (s.screen === 'region' || s.screen === 'game')) return <GameScreen />;
  let page: any;
  switch (s.screen) {
    case 'name': page = <NameEntry />; break;
    case 'browser': page = <ServerBrowser />; break;
    case 'friends': page = <Friends />; break;
    case 'lobby': page = <Lobby />; break;
    case 'howto': page = <HowTo />; break;
    case 'settings': page = <SettingsPage />; break;
    case 'credits': page = <Credits />; break;
    case 'ended': page = <Ended />; break;
    default: page = <MainMenu />;
  }
  return <>{page}<Toast /></>;
}

// 부팅
const prof = loadProfile();
if (!prof.name) setState({ screen: 'name' });
net.connect(prof.name || '생존자');

// QA/테스트 훅 (Playwright 등에서 읽기용)
(window as any).__SK = {
  get state() { return getState(); },
  get screen() { return getState().screen; },
  get connected() { return getState().conn === 'open'; },
  get me() { const e = session.engine; if (!e) return null; const p = e.renderPos(); return { id: e.meId, x: p.x, y: p.y, srvX: e.srv.x, srvY: e.srv.y, spawned: e.spawned }; },
  get lastSnapAt() { return session.engine?.lastSnapAt || 0; },
  get snapCount() { return session.engine?.snapCount || 0; },
  get others() { const e = session.engine; return e ? [...e.others.values()].map(o => ({ id: o.id, n: o.n, x: o.x, y: o.y })) : []; },
  get debug() { return session.engine?.debugInfo() || null; },
  // Phase 2
  get self() { return getState().self; },
  get box() { return getState().box; },
  get stats() { return getState().stats; },
  get vehicle() { return getState().self?.vehicle || null; },
  get hud() { const s = getState(); return { ...s.hud, prompt: s.prompt, alive: s.alive, death: s.death, vehSpeed: s.vehSpeed, waypoint: s.waypoint }; },
  get target() { return session.engine?.target || null; },
  get vehicles() { const e = session.engine; return e ? [...e.vehicles.values()].map(v => ({ id: v.id, s: v.s, x: v.x, y: v.y, a: v.a, sp: v.sp, h: v.h, f: v.f, dr: v.dr, oc: v.oc })) : []; },
  get objs() { const e = session.engine; return e ? [...e.objs.values()].map(o => ({ id: o.id, k: o.k, x: o.x, y: o.y, s: o.s, f: o.f, h: o.h })) : []; },
  // Phase 3
  get npcs() { const e = session.engine; return e ? [...e.npcs.values()].map(o => ({ id: o.id, s: o.s, x: o.x, y: o.y, h: o.h, dead: o.dead })) : []; },
  /** 월드 좌표 → 페이지(CSS) 좌표 (실제 마우스 클릭 테스트용) */
  screenOf(x: number, y: number) { const e = session.engine; if (!e) return null; const s = e.worldToScreen(x, y); const c = e.canvas; const r = c.getBoundingClientRect(); const k = r.width / c.width; return { x: r.left + s.x * k, y: r.top + s.y * k }; },
  walkTo, followPath, nearestContainerSpot,
  net,
};

createRoot(document.getElementById('root')!).render(<App />);
