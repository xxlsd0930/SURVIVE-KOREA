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

net.on('gameStart', (m: GameStart) => {
  session.gs = m;
  session.overviewCanvas = null;
  setState({ gsVer: getState().gsVer + 1, inGame: true, spawned: m.spawned, screen: m.spawned ? 'game' : 'region', showMap: false, menuOpen: false, chatOpen: false, sessionEndReason: null });
});

export function leaveRoom() {
  net.send({ t: 'leaveRoom' });
  if (session.engine) { session.engine.destroy(); session.engine = null; }
  session.gs = null;
  setState({ inGame: false, spawned: false, room: null, screen: 'menu', lobbyPlayers: [], countdown: null, showMap: false, menuOpen: false, chatOpen: false, chat: [] });
  net.send({ t: 'listRooms' });
}

export function isPractice() { return getState().room?.mode === 'practice'; }
