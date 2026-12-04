// 네트워크 프로토콜 (JSON over WebSocket) — Phase 1 + Phase 2 + Phase 3.
import type { DisasterView, NewsItem } from './disaster';
// 서버 권한 구조: 클라이언트는 "입력"과 "행동 의도"만 보내고, 위치·생존 상태·아이템·경험치·차량 상태는 서버가 결정한다.
// 이후 Phase(재난/악명/보스)는 이 파일에 메시지를 추가하는 방식으로 확장한다.

export type RoomMode = 'multi' | 'friends' | 'practice';
export type RoomPhase = 'generating' | 'lobby' | 'countdown' | 'playing' | 'ended';

export interface Profile { guestId: string; guestKey: string; name: string }

export interface RoomInfo {
  id: string; name: string; mode: RoomMode; isPublic: boolean;
  code?: string; // 비공개/친구 방 코드 (방 참가자에게만 전달)
  players: number; max: number; phase: RoomPhase; minPlayers: number;
  /** 게임 시작 후 신규 난입이 가능한 남은 초 (null = 제한 없음/게임 전). 기존 플레이어 재접속은 별도 */
  joinLeft?: number | null;
}

export interface LobbyPlayer {
  id: number; name: string; ready: boolean; connected: boolean; host: boolean;
  /** Phase 4: 계정 영구 악명이면 'red' (빨간 닉네임), 아니면 null */
  notoriety: 'red' | null;
  /** Phase 4: 이 방에서 현재 수배 중 */
  wanted?: boolean;
  ping: number;
}

// =====================================================================
// Phase 2 공통 타입
// =====================================================================

export type ProfessionId = 'soldier' | 'police' | 'doctor' | 'mechanic' | 'firefighter' | 'athlete' | 'farmer' | 'courier' | 'engineer' | 'unemployed';
/** 숙련도 7종 (Lv 1~5). Phase 3 이후 행동이 추가되면 여기에 늘린다 */
export type SkillId = 'endurance' | 'survival' | 'crafting' | 'driving' | 'mechanics' | 'medicine' | 'combat';

/** 아이템 스택. uid는 서버가 발급하는 고유 번호 — 모든 아이템 조작은 uid로 지정해 중복·복제를 막는다 */
export interface ItemStack { uid: number; id: string; q: number; d?: number /* 내구도 0~100 */ }

/** 피해 원인 (Phase 3 재난·NPC, Phase 4 PvP가 같은 경로를 쓴다) */
export type DamageCause =
  | 'starvation' | 'dehydration' | 'bleeding' | 'infection' | 'hypothermia' | 'hyperthermia' // 생존 상태 악화
  | 'vehicle_crash' | 'drowning' | 'environment' // 차량·환경
  | 'npc' | 'player' | 'disaster'; // Phase 3·4

/** 생존 상태 8종 (정수 반올림 값). food/water: 100=정상, 0=위험. fatigue/infection: 높을수록 위험 */
export interface Stats {
  hp: number; maxHp: number; food: number; water: number; stamina: number; maxStamina: number;
  temp: number; // 체온(℃, 소수 1자리)
  fatigue: number; bleed: number; infection: number;
}

export interface BuffView { type: string; left: number; v: number; src: string /* 아이템 id */ }
export interface SkillView { lv: number; xp: number; next: number /* 다음 레벨까지 필요 xp, 최대 레벨이면 0 */ }

export interface VehicleSelf {
  id: number; type: string; seat: number; // 0 = 운전석
  speed: number; fuel: number; fuelMax: number; hp: number; hpMax: number;
  occupants: { id: number; name: string; seat: number; hp: number }[];
  seats: number;
}

export interface DeathInfo {
  cause: DamageCause; causeText: string; survivedSec: number; region: string | null;
  /** 성장했던 숙련도 요약 (초기화 전 값) */
  skills: Partial<Record<SkillId, number>>;
}

/** 본인에게만 보내는 상태 (변경 시에만, 최대 5Hz) */
export interface SelfState {
  prof: ProfessionId | null; profLv: number; // 직업 + 종합 레벨(숙련도 평균 기반, UI 표시용)
  skills: Record<SkillId, SkillView>;
  inv: (ItemStack | null)[]; // 슬롯 배열 (길이 = slots)
  slots: number; weight: number; maxWeight: number;
  equip: { weapon: ItemStack | null; body: ItemStack | null; head: ItemStack | null; bag: ItemStack | null };
  quick: (number | null)[]; // 길이 6, 아이템 uid 참조
  sel: number; // 선택된 퀵슬롯 0~5
  buffs: BuffView[];
  status: string[]; // 상태 이상 코드: hungry, starving, thirsty, dehydrated, exhausted, bleeding, infected, cold, hot, overweight, tired
  alive: boolean; respawnAt: number | null; // 서버 시간(초)
  death: DeathInfo | null;
  vehicle: VehicleSelf | null;
  job: { kind: 'craft' | 'search' | 'repair' | 'refuel' | 'device' | 'button'; label: string; left: number; total: number } | null; // 진행 중 작업 (Phase 5: 제어 장치·정상화 버튼 유지)
  waypoint?: { x: number; y: number } | null; // (클라이언트 전용으로 써도 됨)
}

/** 컨테이너/트렁크/떨어진 물건 참조 */
export interface BoxRef { t: 'c' | 'v' | 'd'; id: number }
export interface BoxView { box: BoxRef; name: string; items: ItemStack[]; weight: number; maxWeight: number | null }

// =====================================================================
// 스냅샷
// =====================================================================

/**
 * 스냅샷 엔티티. k로 종류를 구분하고 필요한 필드만 채운다.
 * - 'p' 플레이어: a, m, n, pr(직업), eq(외형 "무기|몸|머리|가방"), v(탑승 차량 id), st(0 생존, 1 사망)
 * - 'v' 차량: a, s(차량 타입), sp(속도), h(내구도 %), f(플래그: 1 운전자 있음, 2 파손, 4 경적), dr(운전자 id), oc(탑승자 id 배열)
 * - 'c' 파밍 컨테이너: s(가구/컨테이너 종류), f(1 조사됨, 2 비었음)
 * - 'd' 떨어진 물건(사망 드롭 포함): n(표시 이름), f(2 비었음)
 * - 't' 연습용 표적: h(체력 %)
 */
export interface EntSnap {
  i: number; k: 'p' | 'v' | 'c' | 'd' | 't' | 'n'; // n: Phase 3 NPC (s = NPC 종류 id, h = 체력 %, m = 0 정지/1 걷기/2 뛰기·공격, st = 1 쓰러짐)
  x: number; y: number;
  a?: number; m?: 0 | 1 | 2; n?: string;
  pr?: ProfessionId; eq?: string; v?: number; st?: 0 | 1;
  s?: string; sp?: number; h?: number; f?: number; dr?: number; oc?: number[];
  /** Phase 4 플레이어: nt=1 계정 영구 악명(빨간 닉네임), wd=1 현재 수배, pt=1 내 파티원 */
  nt?: 1; wd?: 1; pt?: 1;
}

export interface MeSnap {
  id: number; spawned: boolean; x: number; y: number;
  region: string | null; // 현재 위치 지명 (지역명/소도시/교외)
  protect: number; // 출생 보호 남은 초 — Phase 4: 방 서버 시간 기준, 이 동안 PvP 공격·피격 모두 차단
  // ---- Phase 2 ----
  alive?: boolean;
  st?: Stats;
  sm?: number; // 도보 속도 배율 (shared/movement.ts footSpeed 의 sm)
  cr?: boolean; // 달리기 가능
  veh?: number | null; // 탑승 차량 id
}

/**
 * 전국 지도·미니맵 플레이어 (Phase 4 공개 규칙 — 서버가 수신자별로 만든다).
 *  - 본인: 정확 좌표(me). 같은 파티의 살아 있는 접속자: 정확 좌표(pt). 사망한 파티원: dead=1, 좌표 없음.
 *  - 일반 생존자: 닉네임과 도시(city)만 — x/y 없음.
 *  - 공개 수배자: 닉네임 + 최근 확인 구역(wz: 격자 칸 중심·반경·확인 시각) — 정확 좌표 아님.
 *  - 통신망 마비: 본인만.
 */
export interface MapPlayer {
  id: number; n: string; x?: number; y?: number; me?: boolean;
  pt?: 1; dead?: 1; city?: string | null; red?: 1;
  wz?: { x: number; y: number; r: number; at: number };
}

/** Phase 4 파티·거래·정당방위 상태 (본인에게만, 바뀔 때) */
export interface SocialState {
  party: { id: number; leader: number; members: { id: number; name: string; alive: boolean; connected: boolean; red: boolean }[] } | null;
  invites: { from: number; name: string; left: number }[];
  tradeReqs: { from: number; name: string; left: number }[];
  trade: {
    id: number; other: { id: number; name: string }; ver: number; myOk: boolean; theirOk: boolean; left: number;
    mine: ItemStack[]; theirs: ItemStack[];
  } | null;
  /** 정당방위: mine = 내가 반격할 수 있는 상대, against = 나에게 반격할 수 있는 상대 */
  rights: { mine: { id: number; name: string; left: number }[]; against: { id: number; name: string; left: number }[] };
  /** 출생 보호 남은 초 (방 서버 시간) */
  protect: number;
  /** 같은 방 플레이어 목록 (파티 초대·거래 대상 선택용 — 좌표 없음) */
  roster: { id: number; name: string; red: boolean; party: boolean; connected: boolean; near: boolean }[];
  flags: { pvp: boolean; party: boolean; trade: boolean; justice: boolean };
  /** 이 상태를 만든 방 서버 시각 */
  time: number;
}

/** Phase 4 C 화면: 본인 악명·범죄 기록, 공개 수배 요약, 계약 상태 */
export interface JusticeState {
  me: { notorious: boolean; illegalKills: number; illegalHits: number; npcCollisions: number; points: number; wanted: boolean;
    crimes: { kind: 'illegal_hit' | 'illegal_kill' | 'npc_collision'; victim: string | null; place: string | null; at: number }[];
    payouts: { contractId: number; target: string | null; amount: number; at: number }[] };
  wanted: { contractId: number; id: number | null; name: string; city: string | null; wz: { x: number; y: number; r: number; at: number } | null; reward: number; left: number; accepted: boolean; mine: boolean }[];
  contracts: { contractId: number; target: string; status: 'open' | 'paid' | 'expired' | 'cancelled'; reward: number; reason: string | null }[];
  comms: boolean; enabled: boolean; time: number;
}

// =====================================================================
// client -> server
// =====================================================================

/**
 * 행동 의도. 모든 행동은 {t:'act', rid, a} 로 보내고 서버는 {t:'actResult', rid, ok, msg} 로 답한다.
 * 클라이언트는 actResult/self/box 를 받은 뒤에만 UI 상태를 바꾼다 (낙관적 갱신 금지).
 */
export type Action =
  // 파밍
  | { k: 'search'; box: BoxRef } // 컨테이너 조사(열기). 첫 조사는 짧은 진행 시간
  | { k: 'closeBox' }
  | { k: 'take'; box: BoxRef; uid: number; q?: number; slot?: number }
  | { k: 'takeAll'; box: BoxRef }
  | { k: 'put'; box: BoxRef; uid: number; q?: number }
  // 인벤토리
  | { k: 'use'; uid: number }
  | { k: 'drop'; uid: number; q?: number }
  | { k: 'split'; uid: number; q: number }
  | { k: 'move'; uid: number; slot: number } // 빈 슬롯이면 이동, 같은 아이템이면 합치기, 다른 아이템이면 교환
  | { k: 'equip'; uid: number }
  | { k: 'unequip'; part: 'weapon' | 'body' | 'head' | 'bag' }
  | { k: 'setQuick'; q: number; uid: number | null }
  | { k: 'selectQuick'; q: number }
  // 제작·수리
  | { k: 'craft'; recipe: string }
  | { k: 'cancelJob' }
  // 차량
  | { k: 'enterVehicle'; vehicle: number; seat?: number }
  | { k: 'exitVehicle' }
  | { k: 'switchSeat'; seat: number }
  | { k: 'refuel'; vehicle: number } // 연료통 또는 근처 주유기
  | { k: 'repairVehicle'; vehicle: number } // 차량 부품/수리도구
  | { k: 'horn' }
  // 전투 (Phase 2: 연습용 표적만. 플레이어 공격은 Phase 4)
  | { k: 'attack'; aim: number }
  // Phase 3: 우호 NPC 상호작용 (의료진 치료·구조대원 구호품·상인·시민)
  | { k: 'talk'; npc: number }
  // Phase 5: 통제센터 제어 장치 A·B 조작(유지), 세상 정상화 버튼(유지), 다른 생존자 치료(가방의 의료품을 서버가 골라 사용)
  | { k: 'device'; id: 'A' | 'B' }
  | { k: 'button' }
  | { k: 'treat'; target: number };

export type C2S =
  | { t: 'hello'; name: string; guestId?: string; guestKey?: string; recover?: boolean }
  | { t: 'setName'; name: string }
  | { t: 'listRooms' }
  | { t: 'quickMatch' }
  | { t: 'createRoom'; name: string; mode: RoomMode; isPublic: boolean }
  | { t: 'joinRoom'; roomId?: string; code?: string }
  | { t: 'leaveRoom' }
  | { t: 'setReady'; ready: boolean }
  | { t: 'startGame' } // 방장 전용: 최소 인원 충족 시 카운트다운 시작
  | { t: 'spawn'; region: string; profession?: ProfessionId } // Phase 2: 직업 필수(없으면 서버가 거부)
  /**
   * 20Hz 입력. 도보: mx,my(월드 벡터), run. 운전석: thr(-1~1 가속/후진), steer(-1~1), brake.
   * 서버는 플레이어 상태에 맞는 필드만 사용한다.
   */
  | { t: 'input'; seq: number; mx: number; my: number; run: boolean; aim: number; thr?: number; steer?: number; brake?: boolean }
  | { t: 'act'; rid: number; a: Action }
  | { t: 'chat'; ch: 'all' | 'near'; text: string }
  | { t: 'chunks'; keys: number[] }
  | { t: 'ping'; c: number }
  // ---- Phase 4 (서버가 같은 방·거리·벽·생존·인원을 판정) ----
  | { t: 'party'; op: 'invite' | 'accept' | 'decline' | 'leave' | 'kick'; id?: number }
  | { t: 'trade'; op: 'request' | 'accept' | 'decline' | 'offer' | 'confirm' | 'cancel'; id?: number; items?: { uid: number; q: number }[]; ver?: number }
  | { t: 'justice'; op: 'view' | 'accept'; contract?: number };

// =====================================================================
// server -> client
// =====================================================================

export type FxKind = 'loot' | 'eat' | 'drink' | 'heal' | 'special' | 'horn' | 'crash' | 'hit' | 'levelup' | 'craft' | 'repair' | 'refuel' | 'death' | 'enter' | 'exit' | 'swing'
  | 'lightning' | 'shot' | 'npcHit' | 'npcDie' | 'bite'
  | 'shield' | 'bossDie' | 'deviceOk' | 'normalize' | 'treat'; // Phase 5

export type S2C =
  | { t: 'welcome'; profile: Profile; resumeRoom: string | null }
  | { t: 'rooms'; rooms: RoomInfo[] }
  | { t: 'lobby'; room: RoomInfo; you: number; players: LobbyPlayer[]; countdown: number | null; genProgress: string | null }
  | {
      t: 'gameStart'; seed: number; worldW: number; worldH: number; chunk: number;
      overview: string; ow: number; oh: number; overviewScale: number;
      /** 건물 메타: [x, y, w, h, typeIndex, doorX, doorY] 평탄화 배열 */
      buildings: number[]; buildingTypes: string[];
      /** Phase 2.5 (추가 필드, 없으면 무시): 건물 순서대로 소속 지역 ID 인덱스(-1 = 지역 밖), regionIds 는 그 인덱스 표 */
      buildingRegions?: number[]; regionIds?: string[];
      /** Phase 2.5: 버려진 차량 잔해 — [x, y, w, h, dir(0=가로 1=세로)] 평탄화. 1대 = 렌더 오브젝트 1개, 충돌은 같은 칸의 WRECK 타일 */
      wrecks?: number[];
      sessionSec: number; elapsed: number; spawned: boolean;
      /** Phase 5: 이번 세션 고유 ID(오프닝 뉴스·목표 안내를 세션당 1회만 띄우는 기준), 최종 목표 고정 정보(통제센터 위치·구역 — 다른 생존자 위치 없음) */
      sessionId?: string; final?: FinalInfo | null;
      /** 지도 출처: 'procedural'(손입력 근사 + 절차 생성) | 'real'(OSM·NE·SGIS 전처리 기반) */
      mapSource: 'procedural' | 'real'; attribution: string;
    }
  | {
      t: 'snap'; time: number; sessLeft: number; day: number; ack: number;
      me: MeSnap; ents: EntSnap[];
    }
  | { t: 'self'; s: SelfState }
  | { t: 'box'; v: BoxView }
  | { t: 'boxClosed'; reason?: string }
  | { t: 'actResult'; rid: number; ok: boolean; msg?: string }
  | { t: 'fx'; kind: FxKind; x: number; y: number; id?: number; item?: string; text?: string; amount?: number }
  | { t: 'death'; info: DeathInfo; respawnAt: number }
  | { t: 'map'; players: MapPlayer[]; regionCounts: Record<string, number>; comms?: boolean } // 전국 생존자 지도/출생 선택용 (2초 주기 + Phase 4 권한 변경 즉시)
  | { t: 'social'; s: SocialState }
  | { t: 'justice'; s: JusticeState }
  | { t: 'socialResult'; op: string; ok: boolean; msg?: string }
  | { t: 'chunk'; k: number; d: string; v: number }
  | { t: 'msg'; kind: 'system' | 'chat' | 'alert' | 'toast'; text: string; from?: string; ch?: string }
  | { t: 'error'; msg: string; code?: string }
  | { t: 'sessionEnd'; reason: string; results?: boolean }
  /** Phase 5 최종 목표 상태 (바뀔 때, 최대 4Hz). hz(보스 공격 예고·영역)는 통제센터 근처 수신자에게만 */
  | { t: 'final'; s: FinalState }
  /** Phase 5 승패 확정 (정확히 1회 확정, 재접속 시 같은 결과 재전송) */
  | { t: 'outcome'; r: MatchResult }
  /**
   * Phase 3 재난 상태 (전국 요약, 바뀐 경우 최대 1Hz). list 는 진행 중 + 최근 종료 재난. cells 는 바뀐 재난에만 포함.
   * al: 이 플레이어가 경보 대상인 재난 id (서버가 위치로 판정). flags: 전국 효과. news: 최근 뉴스(실제 사건 기반).
   */
  | { t: 'disasters'; time: number; list: DisasterView[]; al: number[]; flags: { blackout: boolean; comms: boolean; ash: boolean; famine: boolean }; news: NewsItem[]; risk?: Record<string, number> }
  /** tk: 방 서버 틱 실측(최근 60초) — hz, 처리시간 avg/p95/p99/max(ms), snap=스냅샷 간격 평균(ms). bo/bi: 이 연결 누적 송신/수신 바이트 */
  | { t: 'pong'; c: number; s: number; tk?: { hz: number; avg: number; p95: number; p99: number; max: number; snap: number }; bo?: number; bi?: number;
      /** Phase 3 서버 실측 (활성 청크·NPC·재난 처리 시간 등, GameSim.phase3Stats) */
      p3?: Record<string, number> };

// =====================================================================
// Phase 5 — 최종 보스·통제센터·정상화 버튼·승패
// =====================================================================

export type FinalStage = 'SURVIVAL' | 'FINAL_ACTIVE' | 'BOSS_DEFEATED' | 'NORMALIZATION_READY' | 'VICTORY' | 'DEFEAT' | 'RESULTS';
export type FinalMode = 'normal' | 'small' | 'practice';

/** 고정 시설 정보 (gameStart) — 서울 중앙 재난 통제센터(가상) */
export interface FinalInfo {
  cx: number; cy: number;
  /** 휴전 구역(통제센터 단지) [x0,y0,x1,y1] */
  zone: [number, number, number, number];
  /** 보스 전투 공간(중앙 건물 내부) */
  inner: [number, number, number, number];
  devices: { id: 'A' | 'B'; x: number; y: number }[];
  button: { x: number; y: number };
  gates: { x: number; y: number }[];
  bossAt: number; sessionSec: number; mode: FinalMode;
  holdSec: number; buttonHold: number; syncWindow: number; weakenSec: number; deviceReach: number; buttonReach: number;
}

/** 보스 공격 예고·영역. 시각은 서버 시간(초). 클라이언트는 이 값으로 예고·효과를 그리고, 피해는 서버가 판정한다 */
export interface HazardView {
  id: number; k: 'quake' | 'charge' | 'summon' | 'infect' | 'fire';
  x: number; y: number; r?: number; a?: number; len?: number; w?: number;
  warnAt: number; hitAt: number; endAt: number;
}

export interface FinalState {
  stage: FinalStage; time: number; bossAt: number; sessionSec: number; mode: FinalMode; truce: boolean;
  boss: {
    id: number; hp: number; max: number; phase: 1 | 2 | 3; shield: 'on' | 'weak' | 'broken'; weakLeft: number; suppressLeft: number;
    invuln: boolean; dead: boolean; attack: string | null; x: number; y: number;
  } | null;
  devices: { id: 'A' | 'B'; state: 'locked' | 'idle' | 'holding' | 'armed' | 'cooldown'; holder: string | null; progress: number; left: number }[];
  button: { state: 'LOCKED' | 'READY' | 'ACTIVATING' | 'ACTIVATED'; holders: { name: string; progress: number }[]; by: string | null };
  /** 전투 참가 인원(보스 전투 공간 안 생존자), 휴전 구역 안 생존자, 살아 있는 소환체 수 */
  participants: number; inZone: number; summons: number;
  hz?: HazardView[];
  ver: number;
}

export interface ContribView {
  bossDmg: number; summonKills: number; hostileKills: number; deviceOps: number; heal: number; cure: number; tradeShares: number; passengerKm: number;
  survivalSec: number; km: number; regions: number; disasters: number; loot: number; deaths: number; respawns: number; bossTimeSec: number; button: boolean;
  illegalKills: number;
}

export interface MatchResult {
  sessionId: string; outcome: 'victory' | 'defeat'; reason: string; mode: FinalMode;
  /** 개발 테스트(테스트 훅·시간 설정 변경) 또는 연습 모드 — 일반 전적·업적에 반영되지 않음 */
  test: boolean; practice: boolean;
  durationSec: number; participants: number; survivors: number;
  bossDefeated: boolean; bossHpPct: number | null; buttonBy: string | null;
  disasters: number; npcKills: number;
  players: { id: number; name: string; winner: boolean; alive: boolean; red: boolean; score: number; contrib: ContribView; awards: string[]; achievements: string[] }[];
  awards: { id: string; title: string; name: string; value: string }[];
  /** 영구 저장 상태 — 실제 결과 그대로 ('ok' 저장됨 / 'dup' 이미 저장된 세션 / 'failed' 실패 / 'skipped' 저장소 없음) */
  saved: 'ok' | 'dup' | 'failed' | 'skipped' | 'pending'; saveMsg: string | null; saveMs: number | null;
  /** 받는 사람 본인 기록 (서버가 수신자별로 채움) */
  me?: { id: number; notorious: boolean; illegalKills: number; illegalHits: number; bountyPoints: number; wins: number; games: number } | null;
}
