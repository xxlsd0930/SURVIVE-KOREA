// 현재 게임 세션 (gameStart 수신 ~ 방 나가기)
import type { S2C } from '../../shared/protocol';
import { net } from './net';
import { setState, getState } from './store';
import type { Engine } from './game/engine';

type GameStart = Extract<S2C, { t: 'gameStart' }>;

export const session = {
  gs: null as GameStart | null,
  engine: null as Engine | null,
  overviewCanvas: null as HTMLCanvasElement | null,
};

/** Phase 5: 접속 안내(오프닝 뉴스 → 경고 → 목표)는 세션(sessionId)당 한 번 — 재접속하면 다시 띄우지 않는다 (J 로 목표 안내 다시 보기) */
const introKey = (sid: string) => `sk.intro.${sid}`;
export function introSeen(sid: string | null) { if (!sid) return true; try { return localStorage.getItem(introKey(sid)) === '1'; } catch { return false; } }
export function markIntroSeen() { const sid = getState().sessionId; if (!sid) return; try { localStorage.setItem(introKey(sid), '1'); } catch { /* 저장 불가 환경 — 이번 연결 동안만 */ } }

net.on('gameStart', (m: GameStart) => {
  session.gs = m;
  session.overviewCanvas = null;
  const st = getState();
  const sid = m.sessionId ?? null;
  const same = sid !== null && sid === st.sessionId;
  setState({
    gsVer: st.gsVer + 1, inGame: true, spawned: m.spawned, screen: m.spawned ? 'game' : 'region', showMap: false, menuOpen: false, chatOpen: false, sessionEndReason: null,
    sessionId: sid, finalInfo: m.final ?? null,
    ...(same ? {} : { final: null, outcome: null, endingDone: false, showBrief: false }),
    // 이미 본(또는 건너뛴) 세션이면 띄우지 않는다. 같은 세션 재접속 중 아직 보던 단계가 있으면 그 단계부터
    intro: m.final && !introSeen(sid) ? (same && st.intro ? st.intro : 'news') : null,
  });
});

export function leaveRoom() {
  net.send({ t: 'leaveRoom' });
  if (session.engine) { session.engine.destroy(); session.engine = null; }
  session.gs = null;
  setState({ inGame: false, spawned: false, room: null, screen: 'menu', lobbyPlayers: [], countdown: null, showMap: false, menuOpen: false, chatOpen: false, chat: [],
    sessionId: null, finalInfo: null, final: null, outcome: null, intro: null, showBrief: false, endingDone: false });
  net.send({ t: 'listRooms' });
}

export function isPractice() { return getState().room?.mode === 'practice'; }
