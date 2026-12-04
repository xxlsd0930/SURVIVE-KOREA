// 아주 작은 전역 상태 저장소 (React useSyncExternalStore 로 구독)
import type { DisasterView, NewsItem } from '../../shared/disaster';
import { useSyncExternalStore, useRef } from 'react';
import type { Profile, RoomInfo, LobbyPlayer, MapPlayer, SelfState, BoxView, Stats, DeathInfo, SocialState, JusticeState, FinalState, FinalInfo, MatchResult } from '../../shared/protocol';

export type Screen = 'name' | 'menu' | 'browser' | 'friends' | 'lobby' | 'region' | 'game' | 'howto' | 'settings' | 'credits' | 'ended';

export interface ChatLine { id: number; kind: string; text: string; from?: string; ch?: string; at: number }

export interface AppState {
  screen: Screen;
  conn: 'connecting' | 'open' | 'closed';
  ping: number;
  profile: Profile | null;
  resumeRoom: string | null;
  rooms: RoomInfo[];
  room: RoomInfo | null;
  you: number;
  lobbyPlayers: LobbyPlayer[];
  countdown: number | null;
  genProgress: string | null;
  inGame: boolean; // gameStart 수신 후
  spawned: boolean;
  regionCounts: Record<string, number>;
  mapPlayers: MapPlayer[];
  /** Phase 3 재난 상태 (서버 'disasters' 메시지, cells 는 바뀐 재난에만 와서 이전 값을 유지) */
  disasters: { time: number; recvAt: number; list: DisasterView[]; al: number[]; flags: { blackout: boolean; comms: boolean; ash: boolean; famine: boolean }; news: NewsItem[]; risk: Record<string, number> } | null;
  chat: ChatLine[];
  toast: { text: string; at: number } | null;
  error: string | null;
  sessionEndReason: string | null;
  // HUD용 (스냅샷에서 10Hz 갱신)
  hud: { place: string; x: number; y: number; sessLeft: number; time: number; day: number; protect: number; players: number };
  showMap: boolean;
  showDebug: boolean;
  chatOpen: boolean;
  menuOpen: boolean;
  // ---- Phase 2 ----
  self: SelfState | null; // 본인 전체 상태 (서버 'self')
  box: BoxView | null; // 열린 상자/트렁크/드롭
  stats: Stats | null; // 스냅샷 생존 상태 (10Hz)
  alive: boolean;
  death: { info: DeathInfo; respawnAt: number } | null;
  respawnPicking: boolean; // 사망 후 지역·직업 재선택 중
  invOpen: boolean;
  craftOpen: boolean;
  vehMenu: number | null; // 차량 상호작용 메뉴 대상 차량 id
  waypoint: { x: number; y: number } | null;
  prompt: string | null; // "E — 조사하기" 등
  vehSpeed: number;
  serverClock: { t: number; at: number }; // 서버 시간 동기화 (snap.time, 수신 시각)
  dataVer: number; // 정적 데이터(/data) 로드 완료 표시 — 선택자 구독 갱신용
  gsVer: number; // gameStart 수신 횟수 (재접속 포함) — 게임 화면이 엔진을 새로 만드는 기준
  // ---- Phase 4 ----
  social: SocialState | null; // 파티·거래·정당방위·출생 보호 (서버 'social')
  socialAt: number; // 수신 시각(performance.now) — 남은 초 보간
  justice: JusticeState | null; // C 화면
  showParty: boolean; // P
  showJustice: boolean; // C
  mapComms: boolean; // 서버 지도 메시지의 통신망 마비 표시
  // ---- Phase 5 ----
  sessionId: string | null;
  finalInfo: FinalInfo | null; // 통제센터 고정 시설 (gameStart)
  final: FinalState | null; // 최종 목표 상태 (서버 'final')
  outcome: MatchResult | null; // 승패 확정 결과 (서버 'outcome' — 재접속 시 같은 값 재전송)
  /** 접속 안내 순서: 오프닝 뉴스 → 경고 → 목표 안내 (세션당 1회, 건너뛰기 가능). null = 닫힘 */
  intro: 'news' | 'warn' | 'brief' | null;
  showBrief: boolean; // J 목표 안내 다시 보기
  endingDone: boolean; // 엔딩 연출을 보았거나 건너뜀 → 결과 화면
}

let state: AppState = {
  screen: 'menu', conn: 'connecting', ping: 0, profile: null, resumeRoom: null, rooms: [], room: null, you: -1,
  lobbyPlayers: [], countdown: null, genProgress: null, inGame: false, spawned: false, regionCounts: {}, mapPlayers: [], disasters: null,
  chat: [], toast: null, error: null, sessionEndReason: null,
  hud: { place: '', x: 0, y: 0, sessLeft: 0, time: 0, day: 0.5, protect: 0, players: 0 },
  showMap: false, showDebug: false, chatOpen: false, menuOpen: false,
  self: null, box: null, stats: null, alive: true, death: null, respawnPicking: false, invOpen: false, craftOpen: false, vehMenu: null,
  waypoint: null, prompt: null, vehSpeed: 0, serverClock: { t: 0, at: 0 }, dataVer: 0, gsVer: 0,
  social: null, socialAt: 0, justice: null, showParty: false, showJustice: false, mapComms: false,
  sessionId: null, finalInfo: null, final: null, outcome: null, intro: null, showBrief: false, endingDone: false,
};
/** 현재 서버 시간(초) 추정 */
export function serverNow(): number { const c = state.serverClock; return c.t + (performance.now() - c.at) / 1000; }
const subs = new Set<() => void>();

export const getState = () => state;
export function setState(patch: Partial<AppState>) {
  state = { ...state, ...patch };
  subs.forEach(f => f());
}
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
export function useStore(): AppState {
  return useSyncExternalStore(subscribe, () => state);
}
/** 얕은 비교 (원시값, 또는 키별 Object.is) */
function shallowEq(a: any, b: any): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!Object.is(a[k], b[k])) return false;
  return true;
}
/**
 * Phase 2.5-C: 선택자 구독. 스냅샷(10Hz)마다 전체 상태가 바뀌어도 고른 값이 같으면 다시 그리지 않는다.
 * 예) const { screen, inGame } = useSel(s => ({ screen: s.screen, inGame: s.inGame }))
 */
export function useSel<T>(sel: (s: AppState) => T): T {
  const ref = useRef<{ v: T } | null>(null);
  const get = () => {
    const v = sel(state);
    if (ref.current && shallowEq(ref.current.v, v)) return ref.current.v;
    ref.current = { v };
    return v;
  };
  return useSyncExternalStore(subscribe, get);
}

let chatId = 1;
export function pushChat(line: Omit<ChatLine, 'id' | 'at'>) {
  const chat = [...state.chat, { ...line, id: chatId++, at: Date.now() }].slice(-60);
  setState({ chat });
}
let toastTimer: any = null;
export function toast(text: string) {
  setState({ toast: { text, at: Date.now() } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), 2600);
}

// 로컬 설정
/**
 * 그래픽 설정은 화면 표현만 바꾼다 — 이동·충돌·시야 판정·밤 어둠의 유무 등 게임 규칙에는 영향이 없다.
 *  gfx: 장식(풀·바위·나무 장식, 물결) 밀도 / fpsCap: 0 = 모니터 주사율 / renderScale: 내부 해상도 배율(0.5~1)
 *  lighting: 'high' 부드러운 손전등 원, 'low' 단순 원(어둠 자체는 동일) / shadows: 캐릭터 그림자
 *  shake: 충돌 화면 흔들림 / camSmooth: 카메라 따라가기 부드러움
 */
export interface Settings {
  zoom: number; showNames: boolean; volume: number;
  /** Phase 3: 재난 경보음 음량 (효과음과 별도) */
  alertVolume: number;
  gfx: 'high' | 'medium' | 'low'; fpsCap: number; renderScale: number; lighting: 'high' | 'low'; shadows: boolean; shake: boolean; camSmooth: 'off' | 'normal' | 'strong';
}
export const DEFAULT_SETTINGS: Settings = { zoom: 2, showNames: true, volume: 0.6, alertVolume: 0.7, gfx: 'high', fpsCap: 0, renderScale: 1, lighting: 'high', shadows: true, shake: true, camSmooth: 'normal' };
export function loadSettings(): Settings {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('sk.settings') || '{}') }; } catch { return { ...DEFAULT_SETTINGS }; }
}
export function saveSettings(s: Settings) { try { localStorage.setItem('sk.settings', JSON.stringify(s)); } catch { /* 저장 불가 환경 */ } }
