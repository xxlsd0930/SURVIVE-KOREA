// GameSim 공용 상태·헬퍼. 각 System 모듈은 이 SimCore 를 받아 동작한다.
import type { World } from '../world/World';
import type { ItemStack, BoxRef, SkillId, S2C, DamageCause, DeathInfo, ProfessionId } from '../../shared/protocol';
import type { VehicleState, VehicleControl } from '../../shared/vehicle';
import type { VehicleDef } from '../data';
import type { ProfessionDef } from './config';
import { BAL } from './config';
import { ActiveArea, NoiseSystem } from './ActiveArea';
import { DAY_LENGTH_SEC } from '../../shared/constants';
import { NEUTRAL_MODS, ZoneMods } from '../../shared/disaster';

/** GameSim 이 쓰는 World 의 부분 (테스트용 가짜 월드도 이 모양이면 된다) */
export type SimWorld = Pick<World, 'get' | 'gen' | 'regionIdAt' | 'placeName' | 'spawnPoint'> & { set?: World['set'] };

// 엔티티 ID 공간 (스냅샷·BoxRef 에서 전역 고유)
export const ID_VEHICLE = 1_000_000;
export const ID_CONTAINER = 2_000_000;
export const ID_DROP = 3_000_000;
export const ID_TARGET = 4_000_000;

export interface Buff { type: string; left: number; v: number; src: string }
export interface Job {
  kind: 'craft' | 'search' | 'repair' | 'refuel'; label: string; left: number; total: number;
  sx: number; sy: number; // 시작 위치 (움직이면 취소)
  done: () => void;
}

export interface Character {
  pid: number; name: string; prof: ProfessionDef; alive: boolean; connected: boolean;
  x: number; y: number; a: number; m: 0 | 1 | 2;
  hp: number; food: number; water: number; stamina: number; temp: number; fatigue: number; bleed: number; infection: number;
  runLock: boolean; canRun: boolean; sm: number; running: boolean; moving: boolean; indoor: boolean; gotInput: boolean;
  inv: (ItemStack | null)[];
  equip: { weapon: ItemStack | null; body: ItemStack | null; head: ItemStack | null; bag: ItemStack | null };
  quick: (number | null)[]; sel: number;
  skills: Record<SkillId, { lv: number; xp: number }>;
  buffs: Buff[];
  recent: Map<string, { n: number; t: number }>;
  vehicle: number | null; seat: number;
  ctl: VehicleControl;
  openBox: BoxRef | null; boxVer: number; boxClosedPending: boolean;
  job: Job | null;
  lastHitAt: number; spawnedAt: number; protectUntil: number; region: string | null;
  respawnAt: number | null; death: DeathInfo | null;
  status: string[];
  dirty: boolean; lastSelfAt: number; lastVehSelfAt: number;
  acc: { run: number; walk: number; drive: number };
  attackReadyAt: number;
}

export interface ContainerEnt { id: number; idx: number; x: number; y: number; btype: string; region: string | null; furn: number | null; kind: string; name: string; items: ItemStack[] | null; searched: boolean; ver: number;
  /** Phase 2.5: 지역 특산품 보장 컨테이너(지도 생성 시 지역마다 1개 지정). 첫 조사 때 특산품이 반드시 들어 있다 — 방 안에서 한 번만 생성·공유 */
  specialty?: boolean;
  /** Phase 3: 재난(붕괴·화재)으로 손상 — 첫 조사 시 내용물 감소 (특산품 보장은 유지) */
  damaged?: boolean }
export interface DropEnt { id: number; x: number; y: number; name: string; items: ItemStack[]; ver: number; expireAt: number }
export interface TargetEnt { id: number; x: number; y: number; hp: number; maxHp: number; lastHit: number }
export interface VehicleEnt {
  id: number; def: VehicleDef; st: VehicleState; fuel: number; hp: number; hpMax: number;
  seats: (number | null)[]; trunk: ItemStack[]; ver: number; hornAt: number;
}

export interface SimEvent { to: number | 'all' | { near: { x: number; y: number; r: number } }; msg: S2C }

export interface Environment {
  /** 외기 온도(℃). Phase 3 재난(폭염·폭설)이 덮어쓴다 */
  ambientAt(x: number, y: number): number;
  /** 차량 접지력(1=정상). Phase 3 폭설·태풍 */
  gripAt(x: number, y: number): number;
  /** 주유기 사용 가능 여부 (Phase 3 정전) */
  pumpsWork(): boolean;
  /** Phase 3: (x,y)의 재난 구역 효과 (없으면 중립값) */
  zone(x: number, y: number): ZoneMods;
  /** Phase 3: 새로 조사하는 상자의 아이템 가중치 배율 (가뭄·식량 부족) */
  lootMul(x: number, y: number, itemId: string): number;
}

export class SimCore {
  readonly world: SimWorld;
  readonly seed: number;
  readonly practice: boolean;
  readonly now: () => number;
  chars = new Map<number, Character>();
  containers: ContainerEnt[] = [];
  drops = new Map<number, DropEnt>();
  targets: TargetEnt[] = [];
  /** Phase 3 NPC 관리자 (GameSim 이 opts.npcs 일 때 연결) */
  npcs: import('../npc/NpcManager').NpcManager | null = null;
  vehicles = new Map<number, VehicleEnt>();
  pumpStock = new Map<number, number>();
  events: { to: SimEvent['to']; msg: S2C }[] = [];
  env: Environment = { ambientAt: () => BAL.survival.ambientDefault, gripAt: () => 1, pumpsWork: () => true, zone: () => NEUTRAL_MODS as ZoneMods, lootMul: () => 1 };
  private uidSeq = 1;
  dropSeq = 0;
  containersOpened = 0;
  containerGrid = new Map<number, number[]>(); // 32x32 셀 → 컨테이너 인덱스
  // ---- Phase 3 ----
  /** 활성 청크 (플레이어 주변만 상세 연산) */
  active = new ActiveArea();
  /** 게임 내 소음 이벤트 (NPC 청각) */
  noise = new NoiseSystem();
  /** 서버 성능 실측 (F3·/api/health) — 마지막 측정 구간 값 */
  perf = { activeMs: 0, npcMs: 0, npcThinks: 0, pathReq: 0, pathMs: 0, disasterMs: 0, mutatedTiles: 0 };

  constructor(world: SimWorld, seed: number, practice: boolean, now: () => number) {
    this.world = world; this.seed = seed; this.practice = practice; this.now = now;
  }

  get = (x: number, y: number) => this.world.get(x, y);
  /** 하루 중 위치 0~1 (0.5 = 정오). Room 스냅샷의 day 와 같은 식 */
  dayFrac() { return ((this.now() + DAY_LENGTH_SEC * 0.3) % DAY_LENGTH_SEC) / DAY_LENGTH_SEC; }
  /** 밤 여부 (NPC 야간 속도·시야) */
  isNight() { const d = this.dayFrac(); return d < 0.22 || d > 0.8; }
  uid() { return this.uidSeq++; }

  emit(to: SimEvent['to'], msg: S2C) { this.events.push({ to, msg }); }
  toast(pid: number, text: string) { this.emit(pid, { t: 'msg', kind: 'toast', text }); }
  fx(x: number, y: number, kind: any, extra: Record<string, any> = {}) {
    this.emit({ near: { x, y, r: 32 } }, { t: 'fx', kind, x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, ...extra });
  }
  markDirty(c: Character) { c.dirty = true; }
}

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const r1 = (v: number) => Math.round(v * 10) / 10;
export const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** 피해 원인 한국어 */
export const CAUSE_TEXT: Record<DamageCause, string> = {
  starvation: '굶주림', dehydration: '탈수', bleeding: '과다 출혈', infection: '감염', hypothermia: '저체온증', hyperthermia: '열사병',
  vehicle_crash: '차량 사고', drowning: '익사', environment: '환경 피해', npc: '적대 NPC의 공격', player: '다른 생존자의 공격', disaster: '재난',
};

export type { ProfessionId };
