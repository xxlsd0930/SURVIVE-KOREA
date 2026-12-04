// 2.5D 아이소메트릭 게임 엔진 (Phaser 대체, Canvas 2D)
// - 청크 요청/캐시, 지면 청크 프리렌더, 깊이 정렬 오브젝트, 벽 투명화(컷어웨이)
// - 서버 권한 이동 + 클라이언트 예측/재조정 (docs/ARCHITECTURE.md 5절, P2-4), 타 플레이어 100ms 지연 보간
// - Phase 2: 가구·컨테이너·드롭·표적·차량 엔티티, 상호작용(E/F), 운전 입력, 공격 모션, 효과
//
// 차량 예측 방침: 운전 중 내 차량은 예측하지 않고 서버 스냅샷을 짧은 지연(60ms)으로 보간한다.
// stepVehicle 은 결정적이지만 서버의 지형·연료·내구도 배율(mods)이 클라이언트로 오지 않아 예측하면
// 위치가 반복적으로 튀기 쉽다. 보간은 입력 지연(≈ RTT/2 + 60ms)만 생기고 튀지 않는다.
import { T, TILES, isRoadLike, isFurniture } from '../../../shared/tiles';
import { CHUNK, CHUNKS_X, CHUNKS_Y, WORLD_W, WORLD_H, PLAYER_RADIUS, TICK_HZ, MAP_SCALE } from '../../../shared/constants';
import { moveCircle, lineClear } from '../../../shared/physics';
import { footSpeed } from '../../../shared/movement';
import type { S2C, EntSnap } from '../../../shared/protocol';
import { TW, TH, HW, HH, toIso, fromIso, screenToWorldDir, worldAngleToDir8, hash2 } from './iso';
import {
  groundSprite, wallSprite, fenceSprite, barricadeSprite, cliffSprite, treeSprite, rockSprite, bushSprite, signSprite, charAtlas,
  CHAR_W, CHAR_H, WALL_H, WALL_LOW, BUILDING_STYLE, GROUND, paletteFor, furnitureSprite, wreckSprite, dropSprite, targetSprite, FURN_H, NPC_PAL,
} from './art';
import { drawVehicle, VEH, vehName, wreckCarSprite } from './vehicles';
import { net } from '../net';
import { setState, getState, toast, loadSettings } from '../store';
import { act, closeBox, useSoundFor } from '../actions';
import { sfx } from '../sfx';
import { data } from '../data';
import { WeatherFx, weatherAt } from './weather';
import { drawFinalGround, drawBossAura, finalTargets } from './final';

type GameStart = Extract<S2C, { t: 'gameStart' }>;
type Snap = Extract<S2C, { t: 'snap' }>;

interface ChunkData { t: Uint8Array; v: number }
interface Building { x: number; y: number; w: number; h: number; type: string; door: [number, number]; idx: number }
interface Sample { t: number; x: number; y: number; a: number; m: number }
interface Other { id: number; n: string; buf: Sample[]; x: number; y: number; a: number; m: number; animT: number; lastSeen: number; pr?: string; eq?: string; v?: number; st?: number; swingT: number; nt?: number; wd?: number; pt?: number }
/** Phase 3 NPC (서버 스냅샷 k:'n') */
interface NpcObj { id: number; s: string; buf: Sample[]; x: number; y: number; a: number; m: number; animT: number; lastSeen: number; h: number; dead: boolean; hitT: number; atkT: number }
export const HOSTILE_NPC = new Set(['zombie', 'runner', 'brute', 'raider', 'armed', 'rioter', 'monster', 'zero']);
interface Veh { id: number; s: string; buf: Sample[]; x: number; y: number; a: number; sp: number; h: number; f: number; dr?: number; oc: number[]; lastSeen: number }
interface WorldObj { id: number; k: 'c' | 'd' | 't'; x: number; y: number; s?: string; n?: string; f: number; h: number; lastSeen: number; hitT: number }
interface PendingInput { seq: number; mx: number; my: number; run: boolean }
/** 잔해 오브젝트 (gameStart.wrecks) */
interface Wreck { x: number; y: number; w: number; h: number; dir: number; cx: number; cy: number; v: number }
/**
 * 청크별 정적 오브젝트 캐시 항목 (Phase 2.5-C). 청크가 도착·변경될 때 한 번만 만든다.
 * 매 프레임 화면 안 타일 전체를 훑고 클로저를 만들던 방식을 대체한다.
 */
const enum SK { WALL, FURN, SPR, DECOR_TREE, DECOR_SMALL, SIGN, WATER, WRECK_TILE }
interface SItem { kind: SK; x: number; y: number; sx: number; sy: number; key: number; spr: HTMLCanvasElement | null; spr2: HTMLCanvasElement | null; dx: number; dy: number; bi: number; h: number; wl: boolean; wr: boolean; fade: number }
/** 프레임마다 재사용하는 그리기 레코드 (클로저·객체 생성 없음) */
const enum DK { SPR, WALL, FURN, SIGN, DROP, TARGET, VEH, CHAR, ME, WRECK, NPC }
interface DRec { k: number; kind: DK; it: SItem | null; ref: any; alpha: number; sx: number; sy: number; spr: CanvasImageSource | null }
interface Fx { x: number; y: number; text?: string; color: string; t0: number; dur: number; kind: string; item?: string }
/** Phase 5: 'dev' 제어 장치(id 0=A,1=B) · 'btn' 정상화 버튼 · 'p' 다른 생존자 치료 */
export interface Target { kind: 'c' | 'd' | 'v' | 'n' | 'dev' | 'btn' | 'p'; id: number; label: string; x: number; y: number; verb?: string }

const DT = 1 / TICK_HZ;
const SIGN_LABEL: Record<string, [string, string]> = {
  convenience: ['편의점', '#1f7a4a'], mart: ['마트', '#c0601e'], market: ['전통시장', '#a8321e'], hospital: ['병원', '#b02a2a'],
  police: ['경찰서', '#264f94'], gas: ['주유소', '#b8861a'], school: ['학교', '#5a6a3a'], lab: ['연구소', '#2a6a7a'],
  factory: ['공장', '#5a5a52'], warehouse: ['물류창고', '#5a5248'], terminal: ['공항', '#2a5a94'], port_wh: ['항만창고', '#7a4a2a'],
  military: ['군부대(가상)', '#3f4a2a'], control: ['재난통제센터(가상)', '#8a1f1f'], farmhouse: ['농가', '#6a5030'],
};
export const CONTAINER_NAME: Record<string, string> = {
  shelf: '진열대', fridge: '냉장고', counter: '계산대', bed: '침대', sofa: '소파', table: '식탁', cabinet: '약품 보관함', locker: '보관함',
  workbench: '공구함', stall: '판매대', pump: '주유기', crate: '장비 상자', desk: '책상',
};
const FURN_KEY: Record<number, string> = {
  [T.F_SHELF]: 'shelf', [T.F_FRIDGE]: 'fridge', [T.F_COUNTER]: 'counter', [T.F_BED]: 'bed', [T.F_SOFA]: 'sofa', [T.F_TABLE]: 'table', [T.F_CABINET]: 'cabinet',
  [T.F_LOCKER]: 'locker', [T.F_WORKBENCH]: 'workbench', [T.F_STALL]: 'stall', [T.F_PUMP]: 'pump', [T.F_CRATE]: 'crate', [T.F_DESK]: 'desk',
};
const REACH_BOX = 2.2; // 서버 검증 거리(P2-5)와 같게
const REACH_VEH = 3.2;

export class Engine {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  gs: GameStart;
  chunks = new Map<number, ChunkData>();
  chunkCanvas = new Map<number, HTMLCanvasElement>(); // LRU (Map 순서)
  pending = new Map<number, number>(); // key → 요청 시각
  overview: Uint8Array;
  overviewCanvas: HTMLCanvasElement;
  buildings: Building[] = [];
  buildingsByChunk = new Map<number, number[]>();
  wallOwner = new Map<number, number>(); // 타일 idx → 건물 index 캐시

  // 내 캐릭터
  meId = -1;
  spawned = false;
  alive = true;
  pred = { x: 0, y: 0 };
  srv = { x: 0, y: 0 };
  offset = { x: 0, y: 0 }; // 재조정 오차 보간
  pendingInputs: PendingInput[] = [];
  seq = 0;
  lastAck = 0;
  myMove = 0; myAngle = 0; myAnimT = 0;
  predErr = 0;
  sm = 1; cr = true; // 서버가 준 속도 배율 / 달리기 가능
  myVeh: number | null = null;
  swingT = -10;

  others = new Map<number, Other>();
  /** Phase 3 NPC (스냅샷 시야 반경 안) */
  npcs = new Map<number, NpcObj>();
  vehicles = new Map<number, Veh>();
  objs = new Map<string, WorldObj>(); // 'c:12', 'd:3', 't:5'
  discovered = new Map<number, { x: number; y: number; s: string }>(); // 발견한 차량 (미니맵)
  fx: Fx[] = [];
  target: Target | null = null;
  cam = { x: 0, y: 0 };
  zoom = 2;
  keys = new Set<string>();
  mouse = { x: 0, y: 0 };
  aim = 0;
  day = 0.5;
  lastSnapAt = 0;
  snapCount = 0;
  fps = 0; private frames = 0; private fpsT = 0;
  // ---- Phase 2.5-C 성능·카메라 ----
  /** 프레임 간격·그리기 CPU 시간 기록 (최근 600프레임) — F3 모니터에서 평균·p95·p99·1% low 계산 */
  private ft = new Float32Array(600); private ftN = 0; private ftI = 0;
  private dt = new Float32Array(600); private dtN = 0; private dtI = 0;
  private lastDrawAt = 0;
  renderObjs = 0; chunkBuilds = 0; staticBuilds = 0;
  private staticByChunk = new Map<number, SItem[]>();
  private wrecksByChunk = new Map<number, Wreck[]>();
  wreckCount = 0;
  private recs: DRec[] = []; private recN = 0;
  zoomTarget = 2;
  rs = 1; // 내부 해상도 배율 (설정 renderScale)
  get ez() { return this.zoom * this.rs; }
  private predPrev = { x: 0, y: 0 }; private predAt = 0;
  private look = { x: 0, y: 0 };
  private lastView = { x: 0, y: 0 }; private viewSpeed = 0;
  private nightKey = ''; private snapGaps = new Float32Array(100); private snapN = 0; private snapI = 0;
  /** 상호작용 후보 순환(Q) 오프셋, 후보 목록 */
  private cycle = 0; candidates: Target[] = []; targetWhy: string | null = null;
  private raf = 0; private inputTimer: any = 0; private chunkTimer: any = 0;
  private offs: (() => void)[] = [];
  private dark: HTMLCanvasElement;
  private lastFrame = performance.now();
  private lastPrompt: string | null = null;
  destroyed = false;

  constructor(canvas: HTMLCanvasElement, gs: GameStart) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.gs = gs;
    this.zoom = this.zoomTarget = loadSettings().zoom;
    this.dark = document.createElement('canvas');
    this.overview = b64ToBytes(gs.overview);
    this.overviewCanvas = renderOverview(this.overview, gs.ow, gs.oh);
    const B = gs.buildings;
    for (let i = 0, k = 0; i + 6 < B.length + 1; i += 7, k++) {
      const b: Building = { x: B[i], y: B[i + 1], w: B[i + 2], h: B[i + 3], type: gs.buildingTypes[B[i + 4]] || '_default', door: [B[i + 5], B[i + 6]], idx: k };
      this.buildings.push(b);
      const c0x = Math.floor(b.x / CHUNK), c1x = Math.floor((b.x + b.w - 1) / CHUNK), c0y = Math.floor(b.y / CHUNK), c1y = Math.floor((b.y + b.h - 1) / CHUNK);
      for (let cy = c0y; cy <= c1y; cy++) for (let cx = c0x; cx <= c1x; cx++) {
        const key = cx + cy * CHUNKS_X;
        if (!this.buildingsByChunk.has(key)) this.buildingsByChunk.set(key, []);
        this.buildingsByChunk.get(key)!.push(k);
      }
    }
    // 잔해: 1대 = 렌더 오브젝트 1개. 충돌은 서버 WRECK 타일(같은 칸)
    const Wk = gs.wrecks || [];
    for (let i = 0; i + 4 < Wk.length; i += 5) {
      const wr: Wreck = { x: Wk[i], y: Wk[i + 1], w: Wk[i + 2], h: Wk[i + 3], dir: Wk[i + 4], cx: Wk[i] + Wk[i + 2] / 2, cy: Wk[i + 1] + Wk[i + 3] / 2, v: hash2(Wk[i], Wk[i + 1]) };
      const key = Math.floor(wr.cx / CHUNK) + Math.floor(wr.cy / CHUNK) * CHUNKS_X;
      let a = this.wrecksByChunk.get(key); if (!a) this.wrecksByChunk.set(key, (a = [])); a.push(wr);
      this.wreckCount++;
    }
    this.spawned = gs.spawned;
    this.offs.push(net.on('chunk', (m) => this.onChunk(m)));
    this.offs.push(net.on('snap', (m) => this.onSnap(m)));
    this.offs.push(net.on('fx', (m) => this.onFx(m)));
    this.bindInput();
    this.inputTimer = setInterval(() => this.inputTick(), 1000 / TICK_HZ);
    this.chunkTimer = setInterval(() => this.requestChunks(), 200);
    this.resize();
    this.raf = requestAnimationFrame(this.frame);
    (window as any).__SK_engine = this;
  }

  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    clearInterval(this.inputTimer);
    clearInterval(this.chunkTimer);
    this.offs.forEach(f => f());
    this.unbind();
    sfx.engine(0, false);
  }

  // ---------------- 타일 접근 ----------------
  private lastKey = -1; private lastChunk: ChunkData | undefined;
  tileAt = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= WORLD_W || y >= WORLD_H) return T.DEEP;
    const key = (x >> 5) + (y >> 5) * CHUNKS_X;
    let c: ChunkData | undefined;
    if (key === this.lastKey) c = this.lastChunk; else { c = this.chunks.get(key); this.lastKey = key; this.lastChunk = c; }
    if (!c) return -1; // 미로드
    return c.t[(y & 31) * CHUNK + (x & 31)];
  };
  /**
   * 예측용 타일. 미로드 청크는 막힘(ROCK)으로 취급한다 (Phase 2.5-C 검토 결과):
   * 예전처럼 통과 가능(GRASS)으로 두면 청크가 늦게 오는 동안 예측 위치가 벽·물 속으로 들어갔다가
   * 서버 위치로 되돌아가며 튄다. 막힘으로 두면 예측이 잠시 멈추고 서버 스냅샷이 위치를 맞춘다(튀지 않음).
   * 내 주변 청크는 출생 직후 가장 먼저 요청되므로 실제 플레이에서 멈춤은 거의 생기지 않는다.
   */
  private predGet = (x: number, y: number) => { const t = this.tileAt(x, y); return t < 0 ? T.ROCK : t; };

  // ---------------- 네트워크 ----------------
  private onChunk(m: Extract<S2C, { t: 'chunk' }>) {
    this.pending.delete(m.k);
    // Phase 3: 버전이 더 오래된 청크는 무시 (재난 지형 변경을 옛 상태가 덮어쓰지 않게)
    const prev = this.chunks.get(m.k);
    if (prev && prev.v > m.v) return;
    this.chunks.set(m.k, { t: b64ToBytes(m.d), v: m.v });
    if (this.lastKey === m.k) this.lastKey = -1;
    const cx = m.k % CHUNKS_X, cy = Math.floor(m.k / CHUNKS_X);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const k = (cx + dx) + (cy + dy) * CHUNKS_X; this.chunkCanvas.delete(k); this.staticByChunk.delete(k); }
    // 청크 데이터 상한: 멀리 떨어진 청크부터 버린다 (1청크 = 1KB, 상한 1500 ≈ 1.5MB). 다시 오면 재요청
    if (this.chunks.size > Engine.CHUNK_DATA_MAX) {
      const p = this.viewPos();
      const far = [...this.chunks.keys()].map(k => [k, Math.hypot(((k % CHUNKS_X) + 0.5) * CHUNK - p.x, (Math.floor(k / CHUNKS_X) + 0.5) * CHUNK - p.y)] as [number, number]).sort((a, b) => b[1] - a[1]);
      for (let i = 0; i < far.length && this.chunks.size > Engine.CHUNK_DATA_MAX * 0.9; i++) { const k = far[i][0]; this.chunks.delete(k); this.staticByChunk.delete(k); this.chunkCanvas.delete(k); }
      this.lastKey = -1;
    }
  }
  static CHUNK_DATA_MAX = 1500;
  /** 지면 프리렌더 캔버스 상한 (1장 ≈ 1024x514x4 = 2.1MB). 줌 1 화면이 약 20장을 쓴다 */
  static CHUNK_CANVAS_MAX = 40;

  private onSnap(m: Snap) {
    const now = performance.now();
    if (this.lastSnapAt) { this.snapGaps[this.snapI] = now - this.lastSnapAt; this.snapI = (this.snapI + 1) % 100; this.snapN = Math.min(100, this.snapN + 1); }
    this.lastSnapAt = now;
    this.snapCount++;
    this.day = m.day;
    this.meId = m.me.id;
    const wasSpawned = this.spawned;
    this.spawned = m.me.spawned;
    const wasVeh = this.myVeh;
    this.myVeh = m.me.veh ?? null;
    if (typeof m.me.sm === 'number') this.sm = m.me.sm;
    if (typeof m.me.cr === 'boolean') this.cr = m.me.cr;
    const wasAlive = this.alive;
    this.alive = m.me.alive !== false;
    this.srv.x = m.me.x; this.srv.y = m.me.y;
    const resync = (!wasSpawned && this.spawned) || (wasVeh != null && this.myVeh == null) || (!wasAlive && this.alive);
    if (resync) {
      this.pred.x = m.me.x; this.pred.y = m.me.y; this.offset.x = this.offset.y = 0; this.pendingInputs = [];
      this.predPrev.x = m.me.x; this.predPrev.y = m.me.y;
      if (!wasSpawned || (!wasAlive && this.alive)) { this.cam.x = m.me.x; this.cam.y = m.me.y; this.look.x = this.look.y = 0; }
    }
    if (this.myVeh != null && wasVeh == null) { this.pendingInputs = []; sfx.play('enter'); }
    if (this.myVeh == null && wasVeh != null) sfx.play('exit');
    if (this.spawned && this.myVeh == null && this.alive) {
      this.lastAck = m.ack;
      this.pendingInputs = this.pendingInputs.filter(p => p.seq > m.ack);
      let x = m.me.x, y = m.me.y;
      for (const p of this.pendingInputs) ({ x, y } = this.applyMove(x, y, p));
      const ex = this.pred.x - x, ey = this.pred.y - y;
      this.predErr = Math.hypot(ex, ey);
      if (this.predErr > 3) { this.offset.x = 0; this.offset.y = 0; this.predPrev.x = x; this.predPrev.y = y; }
      else { this.offset.x += ex; this.offset.y += ey; this.predPrev.x -= ex; this.predPrev.y -= ey; }
      this.pred.x = x; this.pred.y = y;
    } else if (this.myVeh != null || !this.alive) {
      this.lastAck = m.ack; this.pendingInputs = [];
      this.pred.x = m.me.x; this.pred.y = m.me.y; this.offset.x = this.offset.y = 0;
      this.predPrev.x = m.me.x; this.predPrev.y = m.me.y;
    }
    // 엔티티
    const seenP = new Set<number>(), seenV = new Set<number>(), seenO = new Set<string>();
    for (const e of m.ents as EntSnap[]) {
      if (e.k === 'p') {
        if (e.i === this.meId) continue;
        seenP.add(e.i);
        let o = this.others.get(e.i);
        if (!o) { o = { id: e.i, n: e.n || '', buf: [], x: e.x, y: e.y, a: e.a || 0, m: e.m || 0, animT: 0, lastSeen: now, swingT: -10 }; this.others.set(e.i, o); }
        o.n = e.n || o.n; o.lastSeen = now; o.pr = e.pr; o.eq = e.eq; o.v = e.v; o.st = e.st; o.nt = e.nt; o.wd = e.wd; o.pt = e.pt;
        o.buf.push({ t: now, x: e.x, y: e.y, a: e.a || 0, m: e.m || 0 });
        if (o.buf.length > 30) o.buf.splice(0, o.buf.length - 30);
      } else if (e.k === 'n') {
        let o = this.npcs.get(e.i);
        if (!o) { o = { id: e.i, s: e.s || 'zombie', buf: [], x: e.x, y: e.y, a: e.a || 0, m: 0, animT: 0, lastSeen: now, h: 100, dead: false, hitT: -10, atkT: -10 }; this.npcs.set(e.i, o); }
        if (e.h != null && e.h < o.h) o.hitT = now / 1000;
        o.s = e.s || o.s; o.h = e.h ?? o.h; o.dead = e.st === 1; o.lastSeen = now;
        o.buf.push({ t: now, x: e.x, y: e.y, a: e.a || 0, m: e.m || 0 });
        if (o.buf.length > 30) o.buf.splice(0, o.buf.length - 30);
      } else if (e.k === 'v') {
        seenV.add(e.i);
        let v = this.vehicles.get(e.i);
        if (!v) { v = { id: e.i, s: e.s || 'sedan', buf: [], x: e.x, y: e.y, a: e.a || 0, sp: 0, h: 100, f: 0, oc: [], lastSeen: now }; this.vehicles.set(e.i, v); }
        v.s = e.s || v.s; v.sp = e.sp || 0; v.h = e.h ?? v.h; v.f = e.f || 0; v.dr = e.dr; v.oc = e.oc || []; v.lastSeen = now;
        v.buf.push({ t: now, x: e.x, y: e.y, a: e.a || 0, m: 0 });
        if (v.buf.length > 30) v.buf.splice(0, v.buf.length - 30);
        this.discovered.set(e.i, { x: e.x, y: e.y, s: v.s });
      } else {
        const key = `${e.k}:${e.i}`;
        seenO.add(key);
        let o = this.objs.get(key);
        if (!o) { o = { id: e.i, k: e.k as 'c' | 'd' | 't', x: e.x, y: e.y, f: 0, h: 100, lastSeen: now, hitT: -10 }; this.objs.set(key, o); }
        if (e.k === 't' && e.h != null && e.h < o.h) o.hitT = now / 1000;
        o.x = e.x; o.y = e.y; o.s = e.s; o.n = e.n; o.f = e.f || 0; o.h = e.h ?? o.h; o.lastSeen = now;
      }
    }
    for (const [id, o] of this.others) if (!seenP.has(id) && now - o.lastSeen > 1500) this.others.delete(id);
    for (const [id, v] of this.vehicles) if (!seenV.has(id) && now - v.lastSeen > 1500) this.vehicles.delete(id);
    for (const [id, o] of this.npcs) if (now - o.lastSeen > 1500) this.npcs.delete(id);
    for (const [k, o] of this.objs) if (!seenO.has(k) && now - o.lastSeen > 1500) this.objs.delete(k);
    // HUD
    const st = getState();
    const myV = this.myVeh != null ? this.vehicles.get(this.myVeh) : null;
    setState({
      hud: { place: m.me.region || '', x: m.me.x, y: m.me.y, sessLeft: m.sessLeft, time: m.time, day: m.day, protect: m.me.protect, players: st.mapPlayers.length || this.others.size + 1 },
      spawned: this.spawned,
      stats: m.me.st || null,
      alive: this.alive,
      vehSpeed: myV ? myV.sp : 0,
      serverClock: { t: m.time, at: now },
      ...(this.spawned && st.screen === 'region' && !st.respawnPicking ? { screen: 'game' as const } : {}),
      ...(!this.spawned && st.screen === 'game' ? { screen: 'region' as const } : {}),
    });
  }

  private onFx(m: Extract<S2C, { t: 'fx' }>) {
    const now = performance.now() / 1000;
    const COL: Record<string, string> = { loot: '#e8e0a0', eat: '#a8e08a', drink: '#8ac8f0', heal: '#8af0a8', special: '#ffd860', levelup: '#ffd860', craft: '#e0c890', repair: '#a8c8e8', refuel: '#e8a860', hit: '#ff7a5a', crash: '#ff5a4a', horn: '#ffe070', death: '#ff5a4a', lightning: '#e8f0ff', npcHit: '#ffd0a0', npcDie: '#c8c8c8' };
    let text = m.text;
    if (!text) {
      if (m.kind === 'loot' && m.item) text = `+ ${data.itemNames[m.item] || m.item}${m.amount && m.amount > 1 ? ` ×${m.amount}` : ''}`;
      else if ((m.kind === 'hit' || m.kind === 'npcHit') && m.amount) text = `-${Math.round(m.amount)}`;
      else if (m.kind === 'heal' && m.amount) text = `+${Math.round(m.amount)}`;
      else if (m.kind === 'levelup') text = '레벨 업!';
    }
    if ((m.kind === 'bite' || m.kind === 'swing' || m.kind === 'shot') && m.id != null) { const n = this.npcs.get(m.id); if (n) n.atkT = now; }
    if (m.kind === 'shot' && m.amount != null) this.fx.push({ x: m.x, y: m.y, color: '#ffe8a0', t0: now, dur: 0.12, kind: 'tracer', item: String(m.amount) });
    if (m.kind === 'lightning') {
      const me = this.renderPos();
      const d = Math.hypot(m.x - me.x, m.y - me.y);
      if (d < 70) { this.weather.lightning(d < 25); sfx.play('thunder', d < 25 ? 1 : 0.5); }
    }
    if (m.kind === 'swing' && m.id != null && m.id !== this.meId) { const o = this.others.get(m.id); if (o) o.swingT = now; }
    if (m.kind === 'hit') for (const o of this.objs.values()) if (o.k === 't' && Math.hypot(o.x - m.x, o.y - m.y) < 1.2) o.hitT = now;
    if (m.kind === 'special' && m.item && !text) text = data.itemNames[m.item];
    if (text || m.kind === 'crash' || m.kind === 'hit') this.fx.push({ x: m.x, y: m.y, text, color: COL[m.kind] || '#eee', t0: now, dur: m.kind === 'special' ? 3.2 : 1.6, kind: m.kind, item: m.item });
    if (m.kind === 'crash' && (m.id === this.meId || this.myVeh != null) && loadSettingsCached().shake) this.shake = 0.35;
    if (this.fx.length > 40) this.fx.splice(0, this.fx.length - 40);
  }
  shake = 0;
  /** Phase 3 재난 날씨 연출 (클라이언트 전용) */
  private weather = new WeatherFx();
  private weatherT = 0;

  private applyMove(x: number, y: number, p: PendingInput) {
    const tile = this.predGet(Math.floor(x), Math.floor(y));
    const sp = footSpeed(p.run, this.cr, this.sm, tile);
    const r = moveCircle(this.predGet, x, y, p.mx * sp * DT, p.my * sp * DT, PLAYER_RADIUS, 'walk');
    return { x: r.x, y: r.y };
  }

  private modalOpen() { const s = getState(); return s.chatOpen || s.menuOpen || s.showMap || s.respawnPicking || s.intro !== null || !!s.outcome; }

  private inputTick() {
    if (!this.spawned) return;
    const st = getState();
    // Phase 5: 접속 안내 중·승패 확정 후(월드 정지)에는 이동 입력을 보내지 않는다
    const typing = st.chatOpen || st.menuOpen || st.respawnPicking || st.intro !== null || !!st.outcome;
    const k = (c: string) => !typing && this.keys.has(c);
    // 조준 각도: 마우스 → 월드
    const p = this.renderPos();
    const ps = this.worldToScreen(p.x, p.y);
    const w = fromIso((this.mouse.x - ps.x) / this.ez, (this.mouse.y - (ps.y - 14 * this.ez)) / this.ez);
    this.aim = Math.atan2(w.y, w.x);
    const aim = Math.round(this.aim * 1000) / 1000;
    if (!this.alive) { net.send({ t: 'input', seq: ++this.seq, mx: 0, my: 0, run: false, aim }); return; }
    if (this.myVeh != null) {
      // 운전 입력 (운전석이 아니면 서버가 무시)
      const thr = (k('KeyW') || k('ArrowUp') ? 1 : 0) - (k('KeyS') || k('ArrowDown') ? 1 : 0);
      const steer = (k('KeyD') || k('ArrowRight') ? 1 : 0) - (k('KeyA') || k('ArrowLeft') ? 1 : 0);
      const brake = k('Space');
      net.send({ t: 'input', seq: ++this.seq, mx: 0, my: 0, run: false, aim, thr, steer, brake });
      this.myMove = 0;
      return;
    }
    let sx = 0, sy = 0;
    if (k('KeyW') || k('ArrowUp')) sy -= 1;
    if (k('KeyS') || k('ArrowDown')) sy += 1;
    if (k('KeyA') || k('ArrowLeft')) sx -= 1;
    if (k('KeyD') || k('ArrowRight')) sx += 1;
    const [mx, my] = screenToWorldDir(sx, sy);
    const run = k('ShiftLeft') || k('ShiftRight');
    const inp: PendingInput = { seq: ++this.seq, mx, my, run };
    net.send({ t: 'input', seq: inp.seq, mx, my, run, aim });
    this.pendingInputs.push(inp);
    if (this.pendingInputs.length > 120) this.pendingInputs.splice(0, this.pendingInputs.length - 120);
    const np = this.applyMove(this.pred.x, this.pred.y, inp);
    // 화면 표시는 직전 예측 위치 → 새 예측 위치를 한 틱(50ms) 동안 보간한다 (20Hz 계단식 이동 떨림 제거)
    const vp = this.viewPos();
    this.predPrev.x = vp.x - this.offset.x; this.predPrev.y = vp.y - this.offset.y; this.predAt = performance.now();
    this.pred.x = np.x; this.pred.y = np.y;
    const moving = mx !== 0 || my !== 0;
    this.myMove = moving ? (run && this.cr ? 2 : 1) : 0;
    this.myAngle = moving ? Math.atan2(my, mx) : this.aim;
  }

  private requestChunks() {
    const p0 = this.spawned ? this.renderPos() : this.cam;
    // 진행 방향 미리 받기: 차량은 속도×1.5초, 도보 달리기는 속도×1초 앞을 중심으로 요청한다
    let lx = 0, ly = 0;
    const mv = this.myVeh != null ? this.vehicles.get(this.myVeh) : null;
    if (mv) { const lead = Math.min(40, Math.abs(mv.sp) * 1.5); lx = Math.cos(mv.a) * lead * Math.sign(mv.sp || 1); ly = Math.sin(mv.a) * lead * Math.sign(mv.sp || 1); }
    else if (this.viewSpeed > 0.5) { lx = Math.cos(this.myAngle) * this.viewSpeed; ly = Math.sin(this.myAngle) * this.viewSpeed; }
    const p = { x: p0.x + lx, y: p0.y + ly };
    const vw = this.canvas.width / this.ez, vh = this.canvas.height / this.ez;
    const rx = (vw / HW + vh / HH) / 2 + CHUNK;
    const cx0 = Math.max(0, Math.floor((p.x - rx) / CHUNK)), cx1 = Math.min(CHUNKS_X - 1, Math.floor((p.x + rx) / CHUNK));
    const cy0 = Math.max(0, Math.floor((p.y - rx) / CHUNK)), cy1 = Math.min(CHUNKS_Y - 1, Math.floor((p.y + rx) / CHUNK));
    const now = performance.now();
    const want: [number, number][] = [];
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
      const k = cx + cy * CHUNKS_X;
      if (this.chunks.has(k)) continue;
      const pt = this.pending.get(k);
      if (pt && now - pt < 3000) continue;
      const d = Math.hypot((cx + 0.5) * CHUNK - p0.x, (cy + 0.5) * CHUNK - p0.y);
      want.push([k, d]);
    }
    want.sort((a, b) => a[1] - b[1]);
    const keys = want.slice(0, 24).map(w => w[0]);
    if (keys.length) { for (const k of keys) this.pending.set(k, now); net.send({ t: 'chunks', keys }); }
  }

  // ---------------- 상호작용 ----------------
  /**
   * 상호작용 대상 (Phase 2.5-A): 서버 checkReach 와 같은 조건(거리 ≤ 2.2, lineClear 벽 차단)으로 후보를 고른다.
   * - 조사 가능(미조사 > 조사됨 > 빈 상자) → 거리 순. Q 로 후보를 순환.
   * - 닿지 않는 가장 가까운 상자가 있으면 그 이유(너무 멂 / 벽 너머)를 targetWhy 로 알려 준다.
   */
  private findTarget(): Target | null {
    this.targetWhy = null;
    if (!this.spawned || !this.alive || this.myVeh != null || getState().outcome) { this.candidates = []; return null; } // Phase 5: 승패 확정 후(월드 정지)에는 상호작용 없음
    const p = this.renderPos();
    const get = (x: number, y: number) => { const t = this.tileAt(x, y); return t < 0 ? T.WALL : t; };
    const cands: { t: Target; score: number }[] = [];
    let near: { d: number; why: string } | null = null;
    for (const o of this.objs.values()) {
      if (o.k === 't') continue;
      const d = Math.hypot(o.x - p.x, o.y - p.y);
      if (d > REACH_BOX + 1.5) continue;
      const clear = lineClear(get, p.x, p.y, o.x, o.y);
      if (d > REACH_BOX || !clear) {
        if (o.k === 'c' && !(o.f & 2) && (!near || d < near.d)) near = { d, why: !clear ? '상자가 벽 너머에 있습니다 — 입구 쪽으로 돌아가세요' : '조금 더 가까이 가야 합니다' };
        continue;
      }
      const name = o.k === 'd' ? (o.n || '떨어진 물건') : (CONTAINER_NAME[o.s || ''] || FURN_KEY_NAME(this.tileAt(Math.floor(o.x), Math.floor(o.y))) || '상자');
      const state = (o.f & 2) ? 2 : (o.f & 1) ? 1 : 0; // 0 미조사, 1 조사됨(내용 있음), 2 비었음
      const label = state === 2 ? `${name} · 비었음` : state === 1 ? `${name} · 조사함` : name;
      cands.push({ t: { kind: o.k as 'c' | 'd', id: o.id, label, x: o.x, y: o.y }, score: state * 10 + d });
    }
    // Phase 3 우호 NPC (의료진·구조대원·상인·시민·생존자): 서버 talk 검증과 같은 거리·벽 조건
    for (const o of this.npcs.values()) {
      if (o.dead || HOSTILE_NPC.has(o.s)) continue;
      const d = Math.hypot(o.x - p.x, o.y - p.y);
      if (d > REACH_BOX || !lineClear(get, p.x, p.y, o.x, o.y)) continue;
      const what = o.s === 'medic' ? '치료 받기' : o.s === 'rescuer' ? '구호품 받기' : '말 걸기';
      cands.push({ t: { kind: 'n', id: o.id, label: `${data.npcNames[o.s] || o.s} · ${what}`, x: o.x, y: o.y }, score: -1 + d });
    }
    // Phase 5: 제어 장치·정상화 버튼 (서버 판정과 같은 거리·벽 조건) — 가장 우선
    for (const f of finalTargets(p.x, p.y, (x, y) => lineClear(get, p.x, p.y, x, y))) cands.push({ t: { kind: f.kind, id: f.id, label: f.label, x: f.x, y: f.y, verb: f.verb }, score: -3 + f.d });
    // Phase 5: 다른 생존자 치료 — 의료품이 있을 때만, 상자보다 뒤 (서버가 의료품을 고른다)
    const hasMed = (getState().self?.inv ?? []).some(s => s && data.items[s.id]?.cat === 'med');
    if (hasMed) for (const o of this.others.values()) {
      if (o.st === 1 || o.v != null) continue;
      const d = Math.hypot(o.x - p.x, o.y - p.y);
      if (d > REACH_BOX || !lineClear(get, p.x, p.y, o.x, o.y)) continue;
      cands.push({ t: { kind: 'p', id: o.id, label: `${o.n}`, x: o.x, y: o.y, verb: '치료하기' }, score: 40 + d });
    }
    cands.sort((a, b) => a.score - b.score);
    this.candidates = cands.map(c => c.t);
    if (this.candidates.length) {
      const i = this.cycle % this.candidates.length;
      return this.candidates[i];
    }
    if (near) this.targetWhy = near.why;
    let best: Target | null = null, bd = 1e9;
    for (const v of this.vehicles.values()) {
      const d = this.distToVehicle(v, p.x, p.y);
      if (d > REACH_VEH || d >= bd) continue;
      bd = d;
      best = { kind: 'v', id: v.id, label: vehName(v.s), x: v.x, y: v.y };
    }
    return best;
  }
  /** 겹친 상자들 사이에서 다음 후보로 */
  cycleTarget() { if (this.candidates.length > 1) { this.cycle = (this.cycle + 1) % this.candidates.length; this.target = this.findTarget(); } }
  distToVehicle(v: { x: number; y: number; a: number; s: string }, x: number, y: number) {
    const info = VEH[v.s] || VEH.sedan;
    const L = info.len * MAP_SCALE / 2, Wd = info.wid * MAP_SCALE / 2;
    const fx = Math.cos(v.a), fy = Math.sin(v.a);
    const dx = x - v.x, dy = y - v.y;
    const lf = dx * fx + dy * fy, lr = -dx * fy + dy * fx;
    const ox = Math.max(0, Math.abs(lf) - L), oy = Math.max(0, Math.abs(lr) - Wd);
    return Math.hypot(ox, oy);
  }
  private nearestVehicle(maxD: number): Veh | null {
    const p = this.renderPos();
    let best: Veh | null = null, bd = maxD;
    // 탈 수 있는 차량(파손 아님 · 빈 좌석)을 우선. 파손 차량은 거리에 3타일 벌점
    for (const v of this.vehicles.values()) { const d = this.distToVehicle(v, p.x, p.y) + ((v.f & 2) ? 3 : 0); if (d <= bd) { bd = d; best = v; } }
    return best;
  }
  interact() {
    const st = getState();
    if (this.myVeh != null) { setState({ vehMenu: st.vehMenu === this.myVeh ? null : this.myVeh }); return; }
    const t = this.target;
    if (!t) { toast(this.targetWhy || '주변에 조사할 것이 없습니다'); return; }
    if (t.kind === 'v') { setState({ vehMenu: st.vehMenu === t.id ? null : t.id }); return; }
    if (t.kind === 'n') { act({ k: 'talk', npc: t.id }); return; }
    if (t.kind === 'dev') { act({ k: 'device', id: t.id === 0 ? 'A' : 'B' }); return; }
    if (t.kind === 'btn') { act({ k: 'button' }); return; }
    if (t.kind === 'p') { act({ k: 'treat', target: t.id }); return; }
    sfx.play('open', 0.6);
    act({ k: 'search', box: { t: t.kind, id: t.id } });
  }
  toggleVehicle() {
    if (this.myVeh != null) { act({ k: 'exitVehicle' }); return; }
    const v = this.nearestVehicle(REACH_VEH);
    if (!v) { toast('탑승할 차량이 근처에 없습니다'); return; }
    act({ k: 'enterVehicle', vehicle: v.id });
  }

  // ---------------- 입력 ----------------
  private onKeyDown = (e: KeyboardEvent) => {
    const st = getState();
    if (st.chatOpen) return; // 채팅 입력 중에는 React 입력창이 처리
    if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
    if (e.code === 'Tab' || e.code === 'F3' || e.code === 'Space') e.preventDefault();
    if (e.repeat) { this.keys.add(e.code); return; }
    this.keys.add(e.code);
    if (st.respawnPicking) return;
    switch (e.code) {
      case 'Enter': setState({ chatOpen: true }); e.preventDefault(); break;
      case 'KeyM': setState({ showMap: !st.showMap }); break;
      case 'Escape':
        if (st.box) closeBox();
        else if (st.invOpen || st.craftOpen || st.vehMenu != null) setState({ invOpen: false, craftOpen: false, vehMenu: null });
        else if (st.showParty || st.showJustice) setState({ showParty: false, showJustice: false });
        else if (st.showMap) setState({ showMap: false });
        else setState({ menuOpen: !st.menuOpen });
        break;
      case 'F3': setState({ showDebug: !st.showDebug }); break;
      case 'Tab': if (st.invOpen && st.box) closeBox(); setState({ invOpen: !st.invOpen, craftOpen: false }); break;
      case 'KeyK': setState({ craftOpen: !st.craftOpen, invOpen: false }); break;
      case 'KeyE': if (this.alive) this.interact(); break;
      case 'KeyQ': if (this.alive) this.cycleTarget(); break;
      case 'KeyF': if (this.alive) this.toggleVehicle(); break;
      case 'KeyH': if (this.myVeh != null) act({ k: 'horn' }, { quiet: true }); else toast('경적은 차량에 탑승했을 때만 쓸 수 있습니다'); break;
      case 'KeyR': toast('탄약은 공격할 때 자동으로 장전됩니다'); break;
      case 'KeyC': { const open = !st.showJustice; setState({ showJustice: open, showParty: false }); if (open) net.send({ t: 'justice', op: 'view' }); break; }
      case 'KeyP': setState({ showParty: !st.showParty, showJustice: false }); break;
      case 'KeyJ': if (st.finalInfo) setState({ showBrief: !st.showBrief, intro: null }); break;
      case 'Digit1': case 'Digit2': case 'Digit3': case 'Digit4': case 'Digit5': case 'Digit6': this.useQuick(+e.code.slice(5) - 1); break;
    }
  };
  /** 퀵슬롯: 선택. 음식·음료·의료품·특산품이면 바로 사용 */
  useQuick(q: number) {
    const s = getState().self;
    if (!s || !this.alive) return;
    const uid = s.quick[q];
    act({ k: 'selectQuick', q }, { quiet: true });
    if (uid == null) return;
    const it = s.inv.find(i => i && i.uid === uid) || null;
    const cat = it ? data.items[it.id]?.cat : null;
    if (it && (cat === 'food' || cat === 'drink' || cat === 'med' || cat === 'special')) act({ k: 'use', uid }).then(r => { if (r.ok) useSoundFor(it.id); });
  }
  private onKeyUp = (e: KeyboardEvent) => { this.keys.delete(e.code); };
  private onMouseMove = (e: MouseEvent) => { const r = this.canvas.getBoundingClientRect(); this.mouse.x = (e.clientX - r.left) * (this.canvas.width / r.width); this.mouse.y = (e.clientY - r.top) * (this.canvas.height / r.height); };
  private onWheel = (e: WheelEvent) => { if (getState().showMap) return; this.zoomTarget = Math.max(1, Math.min(3, this.zoomTarget * (e.deltaY < 0 ? 1.12 : 1 / 1.12))); };
  private onMouseDown = (e: MouseEvent) => {
    // 캔버스에서만 수신 → HUD/인벤토리 위 클릭은 여기로 오지 않는다
    if (e.button !== 0) return;
    const st = getState();
    if (!this.spawned || !this.alive || this.modalOpen() || st.invOpen || st.craftOpen || st.vehMenu != null || st.box) return;
    if (this.myVeh != null) return;
    const now = performance.now() / 1000;
    if (now - this.swingT < 0.3) return;
    this.swingT = now;
    sfx.play('swing', 0.7);
    act({ k: 'attack', aim: Math.round(this.aim * 1000) / 1000 }, { quiet: true });
  };
  private onBlur = () => this.keys.clear();
  private onResize = () => this.resize();
  private bindInput() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('resize', this.onResize);
    this.canvas.addEventListener('mousemove', this.onMouseMove);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: true });
    this.canvas.addEventListener('mousedown', this.onMouseDown);
  }
  private unbind() {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('resize', this.onResize);
    this.canvas.removeEventListener('mousemove', this.onMouseMove);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
  }
  resize() {
    this.rs = Math.max(0.5, Math.min(1, loadSettings().renderScale || 1));
    this.canvas.width = Math.floor((this.canvas.clientWidth || window.innerWidth) * this.rs);
    this.canvas.height = Math.floor((this.canvas.clientHeight || window.innerHeight) * this.rs);
    this.canvas.style.imageRendering = this.rs < 1 ? 'pixelated' : '';
    this.dark.width = this.canvas.width; this.dark.height = this.canvas.height;
    this.nightKey = '';
  }

  // ---------------- 좌표 ----------------
  renderPos() {
    if (this.myVeh != null) { const v = this.vehicles.get(this.myVeh); if (v) return { x: v.x, y: v.y }; }
    return { x: this.pred.x + this.offset.x, y: this.pred.y + this.offset.y };
  }
  /** 화면 표시 위치: 내 캐릭터는 예측 위치를 틱 사이 보간 (게임 판정에는 renderPos 를 쓴다) */
  viewPos() {
    if (this.myVeh != null) { const v = this.vehicles.get(this.myVeh); if (v) return { x: v.x, y: v.y }; }
    if (!this.predAt) return { x: this.pred.x + this.offset.x, y: this.pred.y + this.offset.y };
    const f = Math.min(1, (performance.now() - this.predAt) / (1000 / TICK_HZ));
    return { x: this.predPrev.x + (this.pred.x - this.predPrev.x) * f + this.offset.x, y: this.predPrev.y + (this.pred.y - this.predPrev.y) * f + this.offset.y };
  }
  worldToScreen(x: number, y: number) {
    const a = toIso(x, y), c = toIso(this.cam.x, this.cam.y);
    return { x: (a.sx - c.sx) * this.ez + this.canvas.width / 2, y: (a.sy - c.sy) * this.ez + this.canvas.height / 2 };
  }

  // ---------------- 지면 청크 프리렌더 ----------------
  static CH_OX = CHUNK * HW;
  private buildChunkCanvas(key: number): HTMLCanvasElement | null {
    const cd = this.chunks.get(key);
    if (!cd) return null;
    const c = document.createElement('canvas');
    c.width = CHUNK * TW; c.height = CHUNK * TH + 2;
    const g = c.getContext('2d')!;
    g.imageSmoothingEnabled = false;
    const bx = (key % CHUNKS_X) * CHUNK, by = Math.floor(key / CHUNKS_X) * CHUNK;
    const get = (x: number, y: number) => this.tileAt(x, y);
    for (let ly = 0; ly < CHUNK; ly++) for (let lx = 0; lx < CHUNK; lx++) {
      const x = bx + lx, y = by + ly;
      const t = cd.t[ly * CHUNK + lx];
      const h = hash2(x, y);
      const gx = (lx - ly) * HW + Engine.CH_OX - HW, gy = (lx + ly) * HH;
      let gt = t;
      if (t === T.WALL) gt = T.FLOOR; else if (t === T.ROCK) gt = T.MOUNTAIN; else if (t === T.FENCE || t === T.BARRICADE || t === T.F_PUMP) gt = T.CONCRETE;
      else if (t === T.DOOR) gt = T.FLOOR; else if (isFurniture(t)) gt = T.FLOOR; else if (t === T.WRECK || t === T.CARWRECK) gt = T.ROAD;
      g.drawImage(groundSprite(gt, h), gx, gy);
      if (t === T.DOOR) { g.fillStyle = 'rgba(40,28,18,.6)'; diamond(g, gx, gy, 0.6); }
      const rt = t === T.WRECK || t === T.CARWRECK ? T.ROAD : t;
      if (isRoadLike(rt)) {
        const edge = (nt: number) => nt >= 0 && !isRoadLike(nt) && nt !== T.WRECK && nt !== T.CARWRECK;
        g.strokeStyle = rt === T.HIGHWAY || rt === T.BRIDGE ? 'rgba(220,215,190,.55)' : 'rgba(190,190,180,.35)';
        g.lineWidth = 1;
        g.beginPath();
        if (edge(get(x, y - 1))) { g.moveTo(gx + 16, gy + 0.5); g.lineTo(gx + 32, gy + 8.5); }
        if (edge(get(x - 1, y))) { g.moveTo(gx + 16, gy + 0.5); g.lineTo(gx, gy + 8.5); }
        if (edge(get(x + 1, y))) { g.moveTo(gx + 32, gy + 7.5); g.lineTo(gx + 16, gy + 15.5); }
        if (edge(get(x, y + 1))) { g.moveTo(gx, gy + 7.5); g.lineTo(gx + 16, gy + 15.5); }
        g.stroke();
        if (rt === T.HIGHWAY) {
          const dl = runLen(get, x, y, -1, 0), dr = runLen(get, x, y, 1, 0), du = runLen(get, x, y, 0, -1), dd = runLen(get, x, y, 0, 1);
          const centerX = Math.abs(dl - dr) <= 0 && dl + dr >= 3, centerY = Math.abs(du - dd) <= 0 && du + dd >= 3;
          if ((centerX || centerY) && ((x + y) & 3) < 2) { g.fillStyle = 'rgba(214,170,40,.8)'; g.fillRect(gx + 14, gy + 7, 4, 2); }
        }
        if (rt === T.BRIDGE) {
          g.fillStyle = 'rgba(150,150,150,.8)';
          if (!isRoadLike(get(x, y - 1)) && get(x, y - 1) >= 0) g.fillRect(gx + 16, gy, 16, 1);
          if (!isRoadLike(get(x, y + 1)) && get(x, y + 1) >= 0) g.fillRect(gx, gy + 15, 16, 1);
        }
        if (rt === T.ROAD) drawCrosswalk(g, get, x, y, gx, gy);
      }
      if ((t === T.WATER || t === T.DEEP) && (TILES[get(x, y - 1)]?.walk || TILES[get(x - 1, y)]?.walk)) { g.fillStyle = 'rgba(200,220,230,.18)'; g.fillRect(gx + 8, gy + 3, 16, 2); }
    }
    return c;
  }

  // ---------------- 렌더링 ----------------
  private frame = (now: number) => {
    if (this.destroyed) return;
    const set = loadSettingsCached();
    // FPS 상한 (설정). 0 = 모니터 주사율
    if (set.fpsCap > 0 && this.lastDrawAt && now - this.lastDrawAt < 1000 / set.fpsCap - 1) { this.raf = requestAnimationFrame(this.frame); return; }
    if (this.lastDrawAt) { this.ft[this.ftI] = now - this.lastDrawAt; this.ftI = (this.ftI + 1) % 600; this.ftN = Math.min(600, this.ftN + 1); }
    this.lastDrawAt = now;
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.frames++;
    if (now - this.fpsT > 1000) { this.fps = this.frames; this.frames = 0; this.fpsT = now; }
    const k = Math.exp(-dt / 0.1);
    this.offset.x *= k; this.offset.y *= k;
    this.updateOthers(now, dt);
    // 줌 보간
    if (Math.abs(this.zoomTarget - this.zoom) > 0.001) this.zoom += (this.zoomTarget - this.zoom) * (1 - Math.exp(-dt / 0.08)); else this.zoom = this.zoomTarget;
    const p = this.viewPos();
    // 실제 이동 속도(타일/초) — 걷기 애니메이션 속도를 맞추는 데 쓴다
    if (dt > 0) { const sp = Math.hypot(p.x - this.lastView.x, p.y - this.lastView.y) / dt; this.viewSpeed += (Math.min(sp, 30) - this.viewSpeed) * Math.min(1, dt * 12); }
    this.lastView.x = p.x; this.lastView.y = p.y;
    if (this.spawned) {
      // 운전 중 진행 방향 앞쪽을 더 보여 준다 (속도 비례, 최대 6타일, 부드럽게)
      const mv = this.myVeh != null ? this.vehicles.get(this.myVeh) : null;
      const lead = mv ? Math.max(-2, Math.min(6, mv.sp * 0.35)) : 0;
      const tx = mv ? Math.cos(mv.a) * lead : 0, ty = mv ? Math.sin(mv.a) * lead : 0;
      const lk = 1 - Math.exp(-dt / 0.6);
      this.look.x += (tx - this.look.x) * lk; this.look.y += (ty - this.look.y) * lk;
      const tc = set.camSmooth === 'off' ? 0 : (set.camSmooth === 'strong' ? 2 : 1) * (this.myVeh != null ? 0.06 : 0.07);
      const ck = tc <= 0 ? 1 : 1 - Math.exp(-dt / tc);
      this.cam.x += (p.x + this.look.x - this.cam.x) * ck; this.cam.y += (p.y + this.look.y - this.cam.y) * ck;
    }
    // 걷기 애니메이션: 실제 이동 속도에 맞춘다 (걷기 2.6타일/초 = 초당 7프레임)
    this.myAnimT += dt * (this.myMove ? Math.max(4, this.viewSpeed * (7 / 2.6)) : 0);
    // 상호작용 대상 & 프롬프트
    this.target = this.findTarget();
    let prompt: string | null = null;
    const job = getState().self?.job;
    if (this.myVeh != null) prompt = 'F — 하차 · E — 차량 메뉴 · H — 경적';
    else if (job) prompt = `${job.label} 중… 움직이면 취소됩니다`;
    else if (this.target) prompt = this.target.kind === 'v' ? `F — ${this.target.label} 탑승 · E — 차량 메뉴` : `E — ${this.target.verb ?? '조사하기'} (${this.target.label})${this.candidates.length > 1 ? ` · Q — 다음 대상 (${(this.cycle % this.candidates.length) + 1}/${this.candidates.length})` : ''}`;
    else if (this.targetWhy) prompt = this.targetWhy;
    if (prompt !== this.lastPrompt) { this.lastPrompt = prompt; setState({ prompt }); }
    // 엔진음
    const myV = this.myVeh != null ? this.vehicles.get(this.myVeh) : null;
    sfx.engine(myV ? myV.sp : 0, !!myV && myV.dr != null && !(myV.f & 2));
    this.shake = Math.max(0, this.shake - dt);
    const t0 = performance.now();
    this.draw(now);
    this.dt[this.dtI] = performance.now() - t0; this.dtI = (this.dtI + 1) % 600; this.dtN = Math.min(600, this.dtN + 1);
    this.raf = requestAnimationFrame(this.frame);
  };

  private updateOthers(now: number, dt: number) {
    const interp = (buf: Sample[], delay: number, o: { x: number; y: number; a: number; m?: number }) => {
      const rt = now - delay;
      while (buf.length >= 3 && buf[1].t <= rt) buf.shift();
      if (buf.length >= 2 && buf[0].t <= rt) {
        const f = Math.min(1, (rt - buf[0].t) / Math.max(1, buf[1].t - buf[0].t));
        o.x = buf[0].x + (buf[1].x - buf[0].x) * f; o.y = buf[0].y + (buf[1].y - buf[0].y) * f;
        let da = buf[1].a - buf[0].a; while (da > Math.PI) da -= Math.PI * 2; while (da < -Math.PI) da += Math.PI * 2;
        o.a = buf[0].a + da * f; if (o.m !== undefined) o.m = buf[1].m;
      } else if (buf.length) { const l = buf[buf.length - 1]; o.x = l.x; o.y = l.y; o.a = l.a; if (o.m !== undefined) o.m = l.m; }
    };
    for (const o of this.others.values()) { interp(o.buf, 100, o); o.animT += dt * (o.m === 2 ? 11 : o.m === 1 ? 7 : 0); }
    for (const v of this.vehicles.values()) interp(v.buf, v.id === this.myVeh ? 60 : 100, v);
    for (const o of this.npcs.values()) { interp(o.buf, 100, o); o.animT += dt * (o.m === 2 ? 11 : o.m === 1 ? 7 : 0); }
  }

  /** 청크 정적 오브젝트 목록 (벽·가구·암벽·울타리·바리케이드·나무·장식·간판·물결) — 청크 도착/변경 시 1회 */
  private buildStatic(key: number): SItem[] | null {
    const cd = this.chunks.get(key);
    if (!cd) return null;
    this.staticBuilds++;
    const bx = (key % CHUNKS_X) * CHUNK, by = Math.floor(key / CHUNKS_X) * CHUNK;
    const out: SItem[] = [];
    const hasWreckObjs = this.wreckCount > 0;
    const mk = (kind: SK, x: number, y: number, spr: HTMLCanvasElement | null, dx: number, dy: number, h: number, kOff = 0, fade = 1): SItem =>
      ({ kind, x, y, sx: (x - y) * HW, sy: (x + y) * HH, key: x + y + 1 + kOff, spr, spr2: null, dx, dy, bi: -1, h, wl: false, wr: false, fade });
    for (let ly = 0; ly < CHUNK; ly++) for (let lx = 0; lx < CHUNK; lx++) {
      const x = bx + lx, y = by + ly;
      const tile = cd.t[ly * CHUNK + lx];
      const h = hash2(x, y);
      if (tile === T.WATER || tile === T.DEEP || tile === T.FLOOD || tile === T.SHALLOW) { if ((h % 9) === 0) out.push(mk(SK.WATER, x, y, null, 0, 0, h)); continue; }
      if (tile === T.WALL) {
        const it = mk(SK.WALL, x, y, null, 0, 0, h);
        it.bi = this.buildingAt(x, y);
        it.wl = this.tileAt(x, y + 1) !== T.WALL && (h & 1) === 0; it.wr = this.tileAt(x + 1, y) !== T.WALL && (h & 2) === 0;
        out.push(it);
      } else if (isFurniture(tile)) {
        out.push(mk(SK.FURN, x, y, furnitureSprite(tile, h), -HW, -FURN_H, h, -0.2));
      } else if (tile === T.CARWRECK) {
        // Phase 3 교통망 마비 사고 차량 (동적 타일 — 잔해 오브젝트 목록에 없으므로 항상 타일 스프라이트)
        const spr = wreckSprite(h); out.push(mk(SK.WRECK_TILE, x, y, spr, -spr.width / 2, -(spr.height - TH), h, 0, 0.5));
      } else if (tile === T.WRECK) {
        if (!hasWreckObjs) { const spr = wreckSprite(h); out.push(mk(SK.WRECK_TILE, x, y, spr, -spr.width / 2, -(spr.height - TH), h, 0, 0.5)); }
      } else if (tile === T.ROCK) {
        const spr = cliffSprite(h % 6); out.push(mk(SK.SPR, x, y, spr, -HW, -(spr.height - TH), h, 0, 0.35));
      } else if (tile === T.FENCE) {
        const spr = fenceSprite(); out.push(mk(SK.SPR, x, y, spr, -HW, -(spr.height - TH), h, 0, 1));
      } else if (tile === T.BARRICADE) {
        const spr = barricadeSprite(); out.push(mk(SK.SPR, x, y, spr, -HW, -(spr.height - TH), h, 0, 0.5));
      } else if (tile === T.FOREST && (h % 3) === 0) {
        out.push(mk(SK.DECOR_TREE, x, y, treeSprite(h % 8), -HW, HH - 48, h, 0, 0.3));
      } else if (tile === T.MOUNTAIN && (h % 5) === 0) {
        const isTree = (h % 10) === 0;
        out.push(mk(isTree ? SK.DECOR_TREE : SK.DECOR_SMALL, x, y, isTree ? treeSprite(3 + 4 * (h % 2)) : rockSprite(h % 4), -HW, HH - (isTree ? 48 : 22), h, 0, 0.35));
      } else if (tile === T.GRASS && (h % 37) === 0) {
        const isTree = (h % 74) === 0;
        out.push(mk(isTree ? SK.DECOR_TREE : SK.DECOR_SMALL, x, y, isTree ? treeSprite(h % 3) : bushSprite(h % 2), -HW, HH - (isTree ? 48 : 18), h, 0, isTree ? 0.3 : 1));
      } else if (tile === T.DOOR) {
        const bi = this.buildingAt(x, y);
        if (bi >= 0) {
          const b = this.buildings[bi];
          const lab = b.type === 'apartment' ? [`${101 + (b.idx % 12)}동`, '#4a4a46'] as [string, string] : b.type === 'house' ? null : SIGN_LABEL[b.type];
          if (lab) { const spr = signSprite(lab[0], lab[1]); const it = mk(SK.SIGN, x, y, spr, -spr.width / 6, -WALL_H + 2, h, 0.01, 0.35); it.bi = bi; out.push(it); }
        }
      }
    }
    return out;
  }

  private rec(k: number, kind: DK, it: SItem | null, ref: any, alpha: number, sx: number, sy: number, spr: CanvasImageSource | null) {
    let r = this.recs[this.recN];
    if (!r) { r = { k: 0, kind: DK.SPR, it: null, ref: null, alpha: 1, sx: 0, sy: 0, spr: null }; this.recs[this.recN] = r; }
    r.k = k; r.kind = kind; r.it = it; r.ref = ref; r.alpha = alpha; r.sx = sx; r.sy = sy; r.spr = spr;
    this.recN++;
  }

  private draw(now: number) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height, z = this.ez;
    const t = now / 1000;
    const set = loadSettingsCached();
    const low = set.gfx === 'low', med = set.gfx === 'medium';
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#07090b';
    ctx.fillRect(0, 0, W, H);
    const camIso = toIso(this.cam.x, this.cam.y);
    const sh = this.shake > 0 ? this.shake * 10 : 0;
    // 화면 좌표를 정수 픽셀에 맞춰 스프라이트 떨림(서브픽셀 번짐)을 막는다
    const ox = Math.round(W / 2 - camIso.sx * z + (sh ? (Math.random() - 0.5) * sh : 0)), oy = Math.round(H / 2 - camIso.sy * z + (sh ? (Math.random() - 0.5) * sh : 0));
    ctx.setTransform(z, 0, 0, z, ox, oy);
    const vx0 = -ox / z, vy0 = -oy / z, vx1 = vx0 + W / z, vy1 = vy0 + H / z;
    // 1) 지면 청크
    const c0 = fromIso(vx0, vy0), c1 = fromIso(vx1, vy0), c2 = fromIso(vx0, vy1 + 60), c3 = fromIso(vx1, vy1 + 60);
    const wx0 = Math.floor(Math.min(c0.x, c1.x, c2.x, c3.x)) - 1, wx1 = Math.ceil(Math.max(c0.x, c1.x, c2.x, c3.x)) + 1;
    const wy0 = Math.floor(Math.min(c0.y, c1.y, c2.y, c3.y)) - 1, wy1 = Math.ceil(Math.max(c0.y, c1.y, c2.y, c3.y)) + 1;
    const cx0 = Math.max(0, wx0 >> 5), cx1 = Math.min(CHUNKS_X - 1, wx1 >> 5), cy0 = Math.max(0, wy0 >> 5), cy1 = Math.min(CHUNKS_Y - 1, wy1 >> 5);
    // 지면 프리렌더는 프레임당 시간 예산(4ms) 안에서만 만든다 — 한 프레임에 몰려 끊기는 것(1% low 저하) 방지
    const buildUntil = performance.now() + 4;
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
      const key = cx + cy * CHUNKS_X;
      const o = toIso(cx * CHUNK, cy * CHUNK);
      const dx = o.sx - Engine.CH_OX, dy = o.sy;
      if (dx > vx1 || dx + CHUNK * TW < vx0 || dy > vy1 || dy + CHUNK * TH < vy0) continue;
      let cc = this.chunkCanvas.get(key);
      if (!cc && this.chunks.has(key) && performance.now() < buildUntil) { cc = this.buildChunkCanvas(key) || undefined; if (cc) { this.chunkCanvas.set(key, cc); this.chunkBuilds++; } }
      if (cc) { this.chunkCanvas.delete(key); this.chunkCanvas.set(key, cc); ctx.drawImage(cc, dx, dy); }
    }
    while (this.chunkCanvas.size > Engine.CHUNK_CANVAS_MAX) this.chunkCanvas.delete(this.chunkCanvas.keys().next().value!);

    // 상호작용 대상 바닥 강조
    if (this.target && this.target.kind !== 'v') {
      const s = toIso(Math.floor(this.target.x), Math.floor(this.target.y));
      ctx.strokeStyle = `rgba(255,220,120,${0.55 + 0.35 * Math.sin(t * 6)})`; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(s.sx, s.sy - 1); ctx.lineTo(s.sx + HW + 1, s.sy + HH); ctx.lineTo(s.sx, s.sy + TH + 1); ctx.lineTo(s.sx - HW - 1, s.sy + HH); ctx.closePath(); ctx.stroke();
    }
    // 웨이포인트 (지면 표시)
    const wp = getState().waypoint;
    if (wp) { const s = toIso(wp.x, wp.y); ctx.strokeStyle = 'rgba(80,200,255,.8)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.ellipse(s.sx, s.sy, 8 + Math.sin(t * 3) * 2, 4 + Math.sin(t * 3), 0, 0, Math.PI * 2); ctx.stroke(); }
    // Phase 5: 최종 구역 경계·장치·버튼·보스 공격 예고 (지면, 그래픽 설정과 무관하게 항상)
    drawFinalGround(ctx, t, { x0: vx0, y0: vy0, x1: vx1, y1: vy1 });

    // 2) 높이 오브젝트 + 캐릭터 깊이 정렬 (청크 정적 캐시 + 재사용 레코드)
    const me = this.viewPos();
    const meKey = me.x + me.y;
    const meTX = Math.floor(me.x), meTY = Math.floor(me.y);
    const myTile = this.tileAt(meTX, meTY);
    const inside = myTile === T.FLOOR || myTile === T.DOOR || myTile === T.CONTROL;
    const myBuilding = inside ? this.buildingAt(meTX, meTY) : -1;
    const meSA = me.x - me.y;
    const night = this.nightAmount();
    this.recN = 0;
    const containerAt = new Map<number, WorldObj>();
    for (const o of this.objs.values()) if (o.k === 'c') containerAt.set(Math.floor(o.y) * WORLD_W + Math.floor(o.x), o);
    const X0 = vx0 - 40, X1 = vx1 + 40, Y0 = vy0 - 10, Y1 = vy1 + 70;
    let staticBuilt = 0;
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
      const key = cx + cy * CHUNKS_X;
      let list = this.staticByChunk.get(key);
      if (!list && this.chunks.has(key) && (staticBuilt < 2 || Math.abs(cx - (meTX >> 5)) + Math.abs(cy - (meTY >> 5)) <= 1)) {
        const l = this.buildStatic(key); if (l) { this.staticByChunk.set(key, l); list = l; staticBuilt++; }
      }
      if (list) for (const it of list) {
        if (it.sx < X0 || it.sx > X1 || it.sy < Y0 || it.sy > Y1) continue;
        const k = it.key;
        const front = k > meKey + 0.5 && Math.abs((it.x - it.y) - meSA) < 7 && k - meKey < 10;
        switch (it.kind) {
          case SK.WATER:
            if (low || (med && (it.h & 1))) break;
            this.rec(k, DK.SPR, it, null, -1, 0, 0, null); break;
          case SK.WALL: {
            const cut = (it.bi >= 0 && it.bi === myBuilding && k > meKey) || front;
            // 벽 스프라이트(보통/낮춤)는 항목에 한 번만 받아 둔다 (매 프레임 캐시 키 문자열 생성 방지)
            let spr = cut ? it.spr2 : it.spr;
            if (!spr) {
              spr = wallSprite(it.bi >= 0 ? this.buildings[it.bi].type : '_default', cut ? WALL_LOW : WALL_H, it.h % 27, it.wl && !cut, it.wr && !cut);
              if (cut) it.spr2 = spr; else it.spr = spr;
            }
            this.rec(k, DK.SPR, it, null, 1, it.sx - HW, it.sy - (spr.height - TH), spr); break;
          }
          case SK.FURN: {
            const c = containerAt.get(it.y * WORLD_W + it.x) || null;
            const cut = front || (myBuilding >= 0 && k > meKey && this.buildingAt(it.x, it.y) === myBuilding && k - meKey < 4);
            this.rec(k - 0.2, DK.FURN, it, c, cut ? 0.45 : 1, it.sx + it.dx, it.sy + it.dy, it.spr); break;
          }
          case SK.SIGN:
            if (z < 1.4) break;
            this.rec(k, DK.SIGN, it, null, (it.bi === myBuilding || front) ? 0.35 : 1, it.sx + it.dx, it.sy + it.dy, it.spr); break;
          case SK.DECOR_SMALL:
            if (low) break;
            this.rec(k, DK.SPR, it, null, front ? it.fade : 1, it.sx + it.dx, it.sy + it.dy, it.spr); break;
          case SK.DECOR_TREE:
            if (low && (it.h % 2)) break;
            this.rec(k, DK.SPR, it, null, front ? it.fade : 1, it.sx + it.dx, it.sy + it.dy, it.spr); break;
          default:
            this.rec(k, DK.SPR, it, null, front ? it.fade : 1, it.sx + it.dx, it.sy + it.dy, it.spr);
        }
      }
      // 잔해 오브젝트 (중심 칸 기준으로 이 청크에 속한 것)
      const wl = this.wrecksByChunk.get(key);
      if (wl) for (const wr of wl) {
        const ws = toIso(wr.cx, wr.cy);
        if (ws.sx < X0 - 40 || ws.sx > X1 + 40 || ws.sy < Y0 || ws.sy > Y1) continue;
        const spr = wreckCarSprite(wr.dir, wr.v);
        // 깊이: 잔해가 차지하는 칸 중 가장 앞(아래)쪽 칸 기준 — 길쭉한 물체가 캐릭터를 잘못 가리는 것 방지
        const k = wr.x + wr.y + wr.w + wr.h - 1;
        const front = k > meKey + 0.5 && Math.abs((wr.cx - wr.cy) - meSA) < 7 && k - meKey < 10;
        this.rec(k, DK.WRECK, null, wr, front ? 0.5 : 1, ws.sx - spr.ax, ws.sy - spr.ay, spr.c);
      }
    }
    // 드롭·표적
    for (const o of this.objs.values()) {
      if (o.k === 'c') continue;
      const s = toIso(o.x, o.y);
      this.rec(o.x + o.y, o.k === 'd' ? DK.DROP : DK.TARGET, null, o, 1, s.sx, s.sy, null);
    }
    // 차량
    for (const v of this.vehicles.values()) {
      const s = toIso(v.x, v.y);
      if (s.sx < vx0 - 60 || s.sx > vx1 + 60 || s.sy < vy0 - 40 || s.sy > vy1 + 40) continue;
      const frontV = v.x + v.y > meKey + 1 && Math.abs((v.x - v.y) - meSA) < 5 && v.x + v.y - meKey < 6 && v.id !== this.myVeh;
      this.rec(v.x + v.y + 0.3, DK.VEH, null, v, frontV ? 0.55 : 1, s.sx, s.sy, null);
    }
    for (const o of this.others.values()) {
      if (o.v != null && o.st !== 1) continue; // 차량 탑승 중이면 차량이 대신 그려진다
      this.rec(o.x + o.y + 0.001, DK.CHAR, null, o, 1, 0, 0, null);
    }
    for (const o of this.npcs.values()) {
      const s = toIso(o.x, o.y);
      if (s.sx < vx0 - 40 || s.sx > vx1 + 40 || s.sy < vy0 - 60 || s.sy > vy1 + 40) continue;
      this.rec(o.x + o.y + 0.0015, DK.NPC, null, o, 1, s.sx, s.sy, null);
    }
    if (this.spawned && this.myVeh == null) this.rec(meKey + 0.002, DK.ME, null, null, 1, 0, 0, null);
    const n = this.recN;
    // 재사용 배열: 이번 프레임에 안 쓴 뒤쪽 항목은 맨 뒤로 정렬되게 하고, 너무 크면 줄인다
    if (this.recs.length > n * 2 + 256) this.recs.length = n;
    for (let i = n; i < this.recs.length; i++) this.recs[i].k = Infinity;
    const view = this.recs;
    view.sort(byK);
    this.renderObjs = n;
    const myPal = this.spawned ? paletteFor(this.meId, getState().self?.prof || undefined, myEq(), true) : null;
    for (let i = 0; i < n; i++) {
      const r = view[i];
      switch (r.kind) {
        case DK.SPR:
          if (r.alpha < 0) { // 물결
            const it = r.it!; const ph = (t * 0.8 + (it.h % 100) / 100) % 1;
            ctx.fillStyle = `rgba(170,205,220,${0.25 * Math.sin(ph * Math.PI)})`; ctx.fillRect(it.sx - 6 + ph * 8, it.sy + 7, 6, 1);
            break;
          }
          if (r.alpha !== 1) ctx.globalAlpha = r.alpha;
          ctx.drawImage(r.spr!, r.sx, r.sy);
          if (r.alpha !== 1) ctx.globalAlpha = 1;
          break;
        case DK.WRECK:
          if (r.alpha !== 1) ctx.globalAlpha = r.alpha;
          ctx.drawImage(r.spr!, r.sx, r.sy);
          if (r.alpha !== 1) ctx.globalAlpha = 1;
          break;
        case DK.SIGN: {
          const spr = r.spr as HTMLCanvasElement;
          if (r.alpha !== 1) ctx.globalAlpha = r.alpha;
          ctx.drawImage(spr, r.sx, r.sy, spr.width / 3, spr.height / 3);
          ctx.globalAlpha = 1;
          break;
        }
        case DK.FURN: {
          const it = r.it!, c = r.ref as WorldObj | null, spr = r.spr as HTMLCanvasElement;
          if (r.alpha !== 1) ctx.globalAlpha = r.alpha;
          ctx.drawImage(spr, r.sx, r.sy);
          ctx.globalAlpha = 1;
          if (c) {
            // 조사 가능한 컨테이너 표시: 노란 점(미조사) / 연한 점(조사함) / 회색 점(비었음), 대상이면 외곽 강조
            const isT = !!(this.target && this.target.kind === 'c' && this.target.id === c.id);
            const empty = (c.f & 2) !== 0;
            if (isT) { ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.25 + 0.15 * Math.sin(t * 6); ctx.drawImage(spr, r.sx, r.sy); ctx.restore(); }
            ctx.fillStyle = empty ? 'rgba(120,120,120,.8)' : (c.f & 1) ? 'rgba(200,180,110,.9)' : 'rgba(255,220,90,.95)';
            ctx.fillRect(it.sx - 1.5, it.sy - 20 - (isT ? Math.abs(Math.sin(t * 5)) * 2 : 0), 3, 3);
          }
          break;
        }
        case DK.DROP: {
          const o = r.ref as WorldObj, spr = dropSprite();
          const isT = !!(this.target && this.target.kind === 'd' && this.target.id === o.id);
          ctx.globalAlpha = (o.f & 2) ? 0.5 : 1; ctx.drawImage(spr, r.sx - HW, r.sy - 19); ctx.globalAlpha = 1;
          if (isT) { ctx.strokeStyle = 'rgba(255,220,120,.9)'; ctx.strokeRect(r.sx - 7, r.sy - 11, 14, 11); }
          break;
        }
        case DK.TARGET: {
          const o = r.ref as WorldObj, spr = targetSprite();
          const hit = t - o.hitT < 0.25;
          ctx.save(); if (hit) { ctx.translate(r.sx, r.sy); ctx.rotate(Math.sin(t * 40) * 0.08); ctx.translate(-r.sx, -r.sy); }
          ctx.drawImage(spr, r.sx - HW, r.sy - 40); ctx.restore();
          ctx.fillStyle = '#300'; ctx.fillRect(r.sx - 8, r.sy - 44, 16, 2); ctx.fillStyle = '#e04a3a'; ctx.fillRect(r.sx - 8, r.sy - 44, 16 * Math.max(0, o.h) / 100, 2);
          break;
        }
        case DK.VEH: {
          const v = r.ref as Veh;
          drawVehicle(ctx, v.s, v.x, v.y, v.a, v.f, t, r.alpha, night);
          // 오토바이·탑승자 표시: 운전자 머리
          if (v.s === 'motorbike' && v.dr != null) {
            const o = v.dr === this.meId ? null : this.others.get(v.dr);
            const pal = paletteFor(v.dr, v.dr === this.meId ? getState().self?.prof || undefined : o?.pr, v.dr === this.meId ? myEq() : o?.eq, v.dr === this.meId);
            const atlas = charAtlas(pal); const dir = worldAngleToDir8(v.a);
            ctx.drawImage(atlas, 0, dir * CHAR_H, CHAR_W, CHAR_H - 10, Math.round(r.sx - CHAR_W / 2), Math.round(r.sy - CHAR_H - 2), CHAR_W, CHAR_H - 10);
          }
          if (this.target && this.target.kind === 'v' && this.target.id === v.id) {
            ctx.fillStyle = `rgba(255,220,120,${0.6 + 0.3 * Math.sin(t * 6)})`; ctx.font = 'bold 7px "Noto Sans KR",sans-serif'; ctx.textAlign = 'center';
            ctx.fillText('▼', r.sx, r.sy - 22);
          }
          break;
        }
        case DK.CHAR: {
          const o = r.ref as Other;
          this.drawChar(ctx, t, o.x, o.y, o.a, o.m, o.animT, paletteFor(o.id, o.pr, o.eq, false), o.eq, o.swingT, o.st === 1, set.shadows);
          break;
        }
        case DK.NPC: {
          const o = r.ref as NpcObj;
          const pal = NPC_PAL[o.s] || NPC_PAL.zombie;
          const big = o.s === 'zero' ? 2.4 : o.s === 'monster' ? 1.6 : o.s === 'brute' ? 1.25 : 1;
          if (o.s === 'zero') drawBossAura(ctx, t, r.sx, r.sy, big);
          const hitShake = t - o.hitT < 0.2 ? Math.sin(t * 60) * 1.2 : 0;
          if (big !== 1 || hitShake) { ctx.save(); ctx.translate(r.sx + hitShake, r.sy); ctx.scale(big, big); ctx.translate(-r.sx, -r.sy); }
          this.drawChar(ctx, t, o.x, o.y, o.a, o.dead ? 0 : o.m, o.animT, pal, o.s === 'armed' ? 'rifle||helmet|' : o.s === 'raider' ? 'pipe|||' : o.s === 'rioter' ? 'bat|||' : '', o.atkT, o.dead, set.shadows);
          if (big !== 1 || hitShake) ctx.restore();
          if (!o.dead && o.h < 100 && HOSTILE_NPC.has(o.s) && o.s !== 'zero') { ctx.fillStyle = '#300'; ctx.fillRect(r.sx - 8, r.sy - CHAR_H * big - 4, 16, 2); ctx.fillStyle = o.s === 'monster' ? '#b060ff' : '#e04a3a'; ctx.fillRect(r.sx - 8, r.sy - CHAR_H * big - 4, 16 * Math.max(0, o.h) / 100, 2); }
          break;
        }
        case DK.ME:
          this.drawChar(ctx, t, me.x, me.y, this.myAngle, this.alive ? this.myMove : 0, this.myAnimT, myPal, myEq(), this.swingT, !this.alive, set.shadows);
          break;
      }
    }

    // 떠오르는 효과 문구
    ctx.textAlign = 'center';
    this.fx = this.fx.filter(f => t - f.t0 < f.dur);
    for (const f of this.fx) {
      const s = toIso(f.x, f.y);
      const p = (t - f.t0) / f.dur;
      if (f.kind === 'crash') { ctx.strokeStyle = `rgba(255,200,120,${1 - p})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(s.sx, s.sy - 6, 6 + p * 18, 0, Math.PI * 2); ctx.stroke(); }
      if (f.kind === 'tracer') { const ang = Number(f.item) || 0; const e2 = toIso(f.x + Math.cos(ang) * 10, f.y + Math.sin(ang) * 10); ctx.strokeStyle = `rgba(255,232,160,${0.8 * (1 - p)})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(s.sx, s.sy - 14); ctx.lineTo(e2.sx, e2.sy - 14); ctx.stroke(); continue; }
      if (f.kind === 'npcHit') { ctx.fillStyle = `rgba(150,40,30,${1 - p})`; for (let i = 0; i < 5; i++) { const a = i * 1.3 + f.t0; ctx.fillRect(s.sx + Math.cos(a) * p * 10, s.sy - 16 + Math.sin(a) * p * 6, 1.5, 1.5); } }
      if (f.kind === 'hit') { ctx.fillStyle = `rgba(255,90,60,${1 - p})`; for (let i = 0; i < 5; i++) { const a = i * 1.3 + f.t0; ctx.fillRect(s.sx + Math.cos(a) * p * 10, s.sy - 16 + Math.sin(a) * p * 6, 1.5, 1.5); } }
      if (f.kind === 'special' || f.kind === 'levelup') { ctx.fillStyle = `rgba(255,216,96,${0.5 * (1 - p)})`; for (let i = 0; i < 8; i++) { const a = i * 0.785 + t * 2; ctx.fillRect(s.sx + Math.cos(a) * (6 + p * 12), s.sy - 18 + Math.sin(a) * (3 + p * 6) - p * 8, 1.5, 1.5); } }
      if (!f.text) continue;
      ctx.globalAlpha = Math.min(1, (1 - p) * 2);
      ctx.font = `bold ${f.kind === 'special' ? 7 : 6}px "Noto Sans KR","Noto Sans CJK KR",sans-serif`;
      const y = s.sy - 34 - p * 14;
      if (f.kind === 'special') {
        const w = ctx.measureText(f.text).width + 8;
        ctx.fillStyle = 'rgba(30,24,12,.85)'; ctx.fillRect(s.sx - w / 2, y - 7, w, 10);
      }
      ctx.fillStyle = '#000'; ctx.fillText(f.text, s.sx + 0.5, y + 0.5);
      ctx.fillStyle = f.color; ctx.fillText(f.text, s.sx, y);
      ctx.globalAlpha = 1;
    }

    // 3) 화면 공간: 밤 + 시야, 이름표, 웨이포인트 화살표
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.drawNight(me, getState().disasters?.flags.blackout ? Math.min(0.95, night * 1.25 + (night > 0.05 ? 0.1 : 0)) : night, set.lighting);
    {
      // 재난 날씨: 내 위치 기준 합성 (입자는 화면 공간)
      const wdt = this.weatherT ? Math.min(0.1, t - this.weatherT) : 0.016; this.weatherT = t;
      const wx = weatherAt(me.x, me.y, this.spawned);
      if (wx.shake > 0 && wx.quakeT < 6 && set.shake) this.shake = Math.max(this.shake, 0.12 * wx.shake * (1 - wx.quakeT / 6));
      this.weather.draw(ctx, W, H, wdt, wx, set.gfx, this.rs);
    }
    if (set.showNames) {
      const fs = Math.round(12 * this.rs);
      ctx.font = `bold ${fs}px "Noto Sans KR","Noto Sans CJK KR","Malgun Gothic",sans-serif`;
      ctx.textAlign = 'center';
      const label = (x: number, y: number, name: string, color: string, lift = 0) => {
        const s = this.worldToScreen(x, y);
        const ty = s.y - (CHAR_H + 6 + lift) * z;
        const w = ctx.measureText(name).width + 8 * this.rs;
        ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(s.x - w / 2, ty - fs + 1, w, fs + 3);
        ctx.fillStyle = color; ctx.fillText(name, s.x, ty);
      };
      // Phase 4: 계정 영구 악명 = 빨간 닉네임, 수배 중 = [수배], 파티원 = 하늘색
      const pcol = (o: Other) => (o.nt ? '#ff4a3a' : o.pt ? '#7fd8ff' : '#d8f0c8');
      const pname = (o: Other) => `${o.wd ? '[수배] ' : ''}${o.pt ? '◆' : ''}${o.n}`;
      for (const o of this.others.values()) {
        if (o.v != null && o.st !== 1) { const v = this.vehicles.get(o.v); if (v) label(v.x, v.y, pname(o), pcol(o), 4 + 10 * (v.oc.indexOf(o.id) + 1)); continue; }
        label(o.x, o.y, o.st === 1 ? `${o.n} (사망)` : pname(o), o.st === 1 ? '#c88' : pcol(o));
      }
      // NPC 이름표: 우호 NPC는 항상, 적대 NPC는 가까울 때만 (화면이 이름으로 뒤덮이지 않게)
      for (const o of this.npcs.values()) {
        if (o.dead) continue;
        const hostile = HOSTILE_NPC.has(o.s);
        if (hostile && Math.hypot(o.x - me.x, o.y - me.y) > 9) continue;
        label(o.x, o.y, data.npcNames[o.s] || o.s, hostile ? '#ff9a8a' : '#a8e0ff', o.s === 'zero' ? 34 : o.s === 'monster' ? 14 : o.s === 'brute' ? 5 : 0);
      }
      if (this.spawned) { const meRed = getState().mapPlayers.some(p => p.me && p.red); label(me.x, me.y, getState().profile?.name || '나', meRed ? '#ff4a3a' : '#9cc8ff', this.myVeh != null ? 4 : 0); }
    }
    if (wp && this.spawned) this.drawWaypointArrow(wp, me);
  }

  private drawChar(ctx: CanvasRenderingContext2D, t: number, x: number, y: number, ang: number, move: number, animT: number, pal: any, eq: string | undefined, swingT: number, dead: boolean, shadows: boolean) {
    const s = toIso(x, y);
    const dir = worldAngleToDir8(ang);
    if (dead) {
      ctx.save(); ctx.globalAlpha = 0.85; ctx.translate(s.sx, s.sy - 4); ctx.rotate(Math.PI / 2);
      ctx.drawImage(charAtlas(pal), 0, 2 * CHAR_H, CHAR_W, CHAR_H, -CHAR_H / 2, -CHAR_W / 2, CHAR_W, CHAR_H);
      ctx.restore();
      ctx.fillStyle = 'rgba(120,20,20,.45)'; ctx.beginPath(); ctx.ellipse(s.sx + 2, s.sy, 9, 4, 0, 0, Math.PI * 2); ctx.fill();
      return;
    }
    const fr = move === 0 ? 0 : (move === 2 ? 5 : 1) + (Math.floor(animT) % 4);
    if (shadows) { ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(s.sx, s.sy, 6, 3, 0, 0, Math.PI * 2); ctx.fill(); }
    ctx.drawImage(charAtlas(pal), fr * CHAR_W, dir * CHAR_H, CHAR_W, CHAR_H, Math.round(s.sx - CHAR_W / 2), Math.round(s.sy - CHAR_H + 1), CHAR_W, CHAR_H);
    // 손에 든 무기 + 휘두르기 모션
    const weapon = (eq || '').split('|')[0];
    const sw = t - swingT;
    if (weapon || sw < 0.25) {
      const facing = Math.atan2((Math.sin(ang) + Math.cos(ang)) * HH, (Math.cos(ang) - Math.sin(ang)) * HW); // 화면상 방향
      const arc = sw < 0.25 ? (-1 + sw / 0.125) * 1.1 : 0.5;
      const a2 = facing + arc;
      const len = weapon === 'rifle' || weapon === 'shotgun' ? 13 : weapon === 'pistol' ? 7 : weapon === 'knife' ? 7 : weapon ? 11 : 5;
      const hx = s.sx + Math.cos(facing + 1.2) * 4, hy = s.sy - 15 + Math.sin(facing + 1.2) * 2;
      ctx.strokeStyle = WEAPON_COLOR[weapon] || '#c8b8a0'; ctx.lineWidth = weapon === 'bat' || weapon === 'nailbat' ? 2.5 : 1.6;
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx + Math.cos(a2) * len, hy + Math.sin(a2) * len * 0.8); ctx.stroke();
      if (sw < 0.18) { ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(hx, hy, len, facing - 1.1, a2); ctx.stroke(); }
    }
  }

  private drawWaypointArrow(wp: { x: number; y: number }, me: { x: number; y: number }) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height;
    const s = this.worldToScreen(wp.x, wp.y);
    const dist = Math.hypot(wp.x - me.x, wp.y - me.y);
    const km = (dist * 0.19).toFixed(1);
    ctx.font = 'bold 12px "Noto Sans KR",sans-serif'; ctx.textAlign = 'center';
    if (s.x > 30 && s.x < W - 30 && s.y > 30 && s.y < H - 30) { ctx.fillStyle = '#5ac8ff'; ctx.fillText(`목적지 ${km}km`, s.x, s.y - 18); return; }
    const cx = W / 2, cy = H / 2, ang = Math.atan2(s.y - cy, s.x - cx);
    const r = Math.min(W, H) / 2 - 50;
    const ax = cx + Math.cos(ang) * r, ay = cy + Math.sin(ang) * r;
    ctx.save(); ctx.translate(ax, ay); ctx.rotate(ang);
    ctx.fillStyle = 'rgba(90,200,255,.9)'; ctx.beginPath(); ctx.moveTo(14, 0); ctx.lineTo(-8, -9); ctx.lineTo(-8, 9); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#5ac8ff'; ctx.fillText(`${km}km`, ax, ay + 24);
  }

  nightAmount() { const light = 0.5 - 0.5 * Math.cos(this.day * Math.PI * 2); return Math.max(0, 0.82 - light * 1.4); }
  /**
   * 밤 어둠 + 손전등 시야. 어둠 레이어는 어둠 정도·시야 위치(2px 단위)·반경이 바뀔 때만 다시 그린다.
   * lighting 'low' 는 그라데이션 대신 단순 원 — 어둠 자체(게임 규칙상의 시야 제한)는 같다.
   */
  private drawNight(me: { x: number; y: number }, darkA: number, lighting: 'high' | 'low' = 'high') {
    if (darkA <= 0.02) return;
    const W = this.dark.width, H = this.dark.height;
    const hasLight = this.spawned && !!getState().self?.inv.some(i => i && i.id === 'flashlight');
    const s = this.spawned ? this.worldToScreen(me.x, me.y) : { x: 0, y: 0 };
    const r = (hasLight ? 220 : 150) * this.ez;
    const key = `${Math.round(darkA * 100)}|${this.spawned ? 1 : 0}|${Math.round(s.x / 2)}|${Math.round(s.y / 2)}|${Math.round(r)}|${lighting}|${W}x${H}`;
    if (key !== this.nightKey) {
      this.nightKey = key;
      const g = this.dark.getContext('2d')!;
      g.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, W, H);
      g.fillStyle = `rgba(4,8,20,${darkA})`;
      g.fillRect(0, 0, W, H);
      if (this.spawned) {
        g.globalCompositeOperation = 'destination-out';
        if (lighting === 'high') {
          const grad = g.createRadialGradient(s.x, s.y - 10 * this.ez, r * 0.15, s.x, s.y - 10 * this.ez, r);
          grad.addColorStop(0, 'rgba(0,0,0,1)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
          g.fillStyle = grad;
          g.beginPath(); g.arc(s.x, s.y - 10 * this.ez, r, 0, Math.PI * 2); g.fill();
        } else {
          g.fillStyle = 'rgba(0,0,0,.6)'; g.beginPath(); g.arc(s.x, s.y - 10 * this.ez, r * 0.75, 0, Math.PI * 2); g.fill();
          g.fillStyle = 'rgba(0,0,0,1)'; g.beginPath(); g.arc(s.x, s.y - 10 * this.ez, r * 0.45, 0, Math.PI * 2); g.fill();
        }
        g.globalCompositeOperation = 'source-over';
      }
    }
    this.ctx.drawImage(this.dark, 0, 0);
  }

  buildingAt(x: number, y: number): number {
    const ti = y * WORLD_W + x;
    const c = this.wallOwner.get(ti);
    if (c !== undefined) return c;
    const list = this.buildingsByChunk.get((x >> 5) + (y >> 5) * CHUNKS_X) || [];
    let res = -1;
    for (const bi of list) { const b = this.buildings[bi]; if (x >= b.x && y >= b.y && x < b.x + b.w && y < b.y + b.h) { res = bi; break; } }
    if (this.wallOwner.size > 200000) this.wallOwner.clear();
    this.wallOwner.set(ti, res);
    return res;
  }

  /** 가까운 주요 시설 (HUD 우상단) */
  nearbyFacilities(max = 3): { type: string; label: string; dist: number; dir: string }[] {
    const p = this.renderPos();
    const want = new Set(['hospital', 'convenience', 'mart', 'police', 'gas', 'market']);
    const out: { type: string; label: string; dist: number; dir: string }[] = [];
    const seen = new Set<string>();
    const list = this.buildings.filter(b => want.has(b.type)).map(b => ({ b, d: Math.hypot(b.door[0] - p.x, b.door[1] - p.y) })).sort((a, b) => a.d - b.d);
    for (const { b, d } of list) {
      if (d > 400 || seen.has(b.type)) continue;
      seen.add(b.type);
      out.push({ type: b.type, label: SIGN_LABEL[b.type]?.[0] || b.type, dist: d, dir: compassDir(b.door[0] - p.x, b.door[1] - p.y) });
      if (out.length >= max) break;
    }
    return out;
  }

  /** F3 모니터용 실제 측정값 (추정값 없음) */
  debugInfo() {
    const pct = (arr: Float32Array, n: number) => {
      if (!n) return { avg: 0, p95: 0, p99: 0, max: 0, low1: 0 };
      const a = Array.from(arr.subarray(0, n)).sort((x, y) => x - y);
      const avg = a.reduce((s, v) => s + v, 0) / n;
      const worst = a.slice(Math.floor(n * 0.99)); const wAvg = worst.reduce((s, v) => s + v, 0) / Math.max(1, worst.length);
      return { avg, p95: a[Math.min(n - 1, Math.floor(n * 0.95))], p99: a[Math.min(n - 1, Math.floor(n * 0.99))], max: a[n - 1], low1: wAvg > 0 ? 1000 / wAvg : 0 };
    };
    const f = pct(this.ft, this.ftN), d = pct(this.dt, this.dtN), sg = pct(this.snapGaps, this.snapN);
    let staticItems = 0; for (const l of this.staticByChunk.values()) staticItems += l.length;
    return {
      fps: this.fps, fpsAvg: f.avg > 0 ? 1000 / f.avg : 0, low1: f.low1, frameAvg: f.avg, frameP95: f.p95, frameP99: f.p99, frameMax: f.max,
      drawAvg: d.avg, drawP95: d.p95, drawP99: d.p99,
      snapAvg: sg.avg, snapP95: sg.p95, snapMax: sg.max,
      chunks: this.chunks.size, canvases: this.chunkCanvas.size, canvasMB: this.chunkCanvas.size * CHUNK * TW * (CHUNK * TH + 2) * 4 / 1048576,
      staticChunks: this.staticByChunk.size, staticItems, renderObjs: this.renderObjs, wrecks: this.wreckCount, chunkBuilds: this.chunkBuilds, staticBuilds: this.staticBuilds,
      pending: this.pendingInputs.length, err: this.predErr, others: this.others.size, zoom: this.zoom, rs: this.rs, vehicles: this.vehicles.size, objs: this.objs.size, sm: this.sm, cr: this.cr,
    };
  }
}

// ---------------- 유틸 ----------------
const byK = (a: { k: number }, b: { k: number }) => a.k - b.k;
const WEAPON_COLOR: Record<string, string> = { pipe: '#9a9a96', bat: '#b08850', nailbat: '#a07848', knife: '#d0d4d8', baton: '#2a2a2a', axe: '#c0302a', pistol: '#333', shotgun: '#5a4a2a', rifle: '#3a4a2a', molotov: '#4a7a3a' };
function myEq(): string {
  const s = getState().self;
  if (!s) return '';
  return `${s.equip.weapon?.id || ''}|${s.equip.body?.id || ''}|${s.equip.head?.id || ''}|${s.equip.bag ? 1 : 0}`;
}
function FURN_KEY_NAME(tile: number): string { const k = FURN_KEY[tile]; return k ? CONTAINER_NAME[k] : ''; }
export function compassDir(dx: number, dy: number): string {
  // 월드 지도 방향 (위 = 북)
  const a = Math.atan2(-dy, dx) * 180 / Math.PI;
  const dirs = ['동', '북동', '북', '북서', '서', '남서', '남', '남동'];
  return dirs[((Math.round(a / 45) % 8) + 8) % 8];
}

let settingsCache = loadSettings(), settingsAt = 0;
function loadSettingsCached() { const n = performance.now(); if (n - settingsAt > 1000) { settingsCache = loadSettings(); settingsAt = n; } return settingsCache; }

export function b64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * 개요 지도 렌더 (미니맵·전국 지도·출생 선택 공용).
 * 가독성: 타일을 몇 개 부류로 묶어 전용 팔레트를 쓰고, 도로·물을 제외한 지면 부류는 3x3 최빈값으로 잡티를 줄인다.
 */
const OV_CLASS = { SEA: 0, SHALLOW: 1, RIVER: 2, GREEN: 3, FOREST: 4, MOUNT: 5, ROCK: 6, FARM: 7, SAND: 8, URBAN: 9, BUILD: 10, ROAD: 11, HWY: 12, OTHER: 13 } as const;
const OV_COLOR = ['#0b1e2b', '#174055', '#2e6f9a', '#3d5232', '#2a4126', '#5e5a4a', '#7d786c', '#6b6638', '#a39a70', '#6f7275', '#a7a397', '#8f8c84', '#b89a52', '#55554e'];
function ovClass(t: number): number {
  switch (t) {
    case T.DEEP: return OV_CLASS.SEA; case T.WATER: return OV_CLASS.SHALLOW; case T.FLOOD: case T.SHALLOW: return OV_CLASS.RIVER;
    case T.GRASS: case T.BURNT: return OV_CLASS.GREEN; case T.FOREST: return OV_CLASS.FOREST; case T.MOUNTAIN: return OV_CLASS.MOUNT; case T.ROCK: return OV_CLASS.ROCK;
    case T.FARM: return OV_CLASS.FARM; case T.SAND: return OV_CLASS.SAND;
    case T.CONCRETE: case T.RUNWAY: case T.PIER: case T.CONTROL: case T.FENCE: case T.BARRICADE: return OV_CLASS.URBAN;
    case T.FLOOR: case T.WALL: case T.DOOR: return OV_CLASS.BUILD;
    case T.ROAD: case T.ALLEY: case T.STEEP: case T.LANE: case T.WRECK: case T.CARWRECK: return OV_CLASS.ROAD;
    case T.HIGHWAY: case T.BRIDGE: case T.TUNNEL: return OV_CLASS.HWY;
    default: return isFurniture(t) ? OV_CLASS.BUILD : OV_CLASS.OTHER;
  }
}
const OV_RGB = OV_COLOR.map(hx => [parseInt(hx.slice(1, 3), 16), parseInt(hx.slice(3, 5), 16), parseInt(hx.slice(5, 7), 16)]);
/** 미니맵(타일 단위 고해상도)용 타일 색 */
export function tileRGB(t: number): number[] { return OV_RGB[ovClass(t)]; }
export function renderOverview(data: Uint8Array, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  const img = g.createImageData(w, h);
  const cls = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) cls[i] = ovClass(data[i]);
  // 강(얕은 물이 육지에 둘러싸임) 구분
  const out = new Uint8Array(cls);
  const cnt = new Uint8Array(16);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, k = cls[i];
    if (k === OV_CLASS.ROAD || k === OV_CLASS.HWY || k === OV_CLASS.SEA) continue;
    cnt.fill(0);
    let land = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      const q = cls[yy * w + xx];
      if (q === OV_CLASS.ROAD || q === OV_CLASS.HWY) continue;
      cnt[q]++; if (q !== OV_CLASS.SEA && q !== OV_CLASS.SHALLOW) land++;
    }
    if (k === OV_CLASS.SHALLOW) { if (land >= 5) out[i] = OV_CLASS.RIVER; continue; }
    let best = k, bc = cnt[k];
    for (let q = 0; q < 16; q++) if (cnt[q] > bc + 1 && q !== OV_CLASS.SEA && q !== OV_CLASS.SHALLOW) { best = q; bc = cnt[q]; }
    out[i] = best;
  }
  const pal = OV_COLOR.map(hx => [parseInt(hx.slice(1, 3), 16), parseInt(hx.slice(3, 5), 16), parseInt(hx.slice(5, 7), 16)]);
  for (let i = 0; i < w * h; i++) {
    const col = pal[out[i]];
    img.data[i * 4] = col[0]; img.data[i * 4 + 1] = col[1]; img.data[i * 4 + 2] = col[2]; img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

function diamond(g: CanvasRenderingContext2D, x: number, y: number, s: number) {
  g.beginPath();
  g.moveTo(x + 16, y + 8 - 8 * s); g.lineTo(x + 16 + 16 * s, y + 8); g.lineTo(x + 16, y + 8 + 8 * s); g.lineTo(x + 16 - 16 * s, y + 8);
  g.closePath(); g.fill();
}

function runLen(get: (x: number, y: number) => number, x: number, y: number, dx: number, dy: number) {
  let n = 0;
  for (let k = 1; k <= 6; k++) { const t = get(x + dx * k, y + dy * k); if (t !== T.HIGHWAY && t !== -1) break; n++; }
  return n;
}

/** 같은 축으로 이어진 도로 길이 (양방향 합 + 1, 최대 max) */
function roadSpan(get: (x: number, y: number) => number, x: number, y: number, dx: number, dy: number, max = 10) {
  let n = 1;
  for (const s of [1, -1]) for (let k = 1; k <= max; k++) { const t = get(x + dx * k * s, y + dy * k * s); if (t < 0 || !(isRoadLike(t) || t === T.WRECK)) break; n++; }
  return n;
}
/**
 * 횡단보도: 도시 교차로 바로 앞 한 줄에만 그린다.
 * - 폭이 좁은(≤5) 직선 도로 타일이면서
 * - 진행 방향으로 2칸 앞이 교차로(양 축 모두 넓음)이고 1칸 앞은 아직 직선 도로일 때
 * 줄무늬는 도로 진행 방향과 평행하게 그린다.
 */
function drawCrosswalk(g: CanvasRenderingContext2D, get: (x: number, y: number) => number, x: number, y: number, gx: number, gy: number) {
  const spanX = roadSpan(get, x, y, 1, 0), spanY = roadSpan(get, x, y, 0, 1);
  const isInter = (xx: number, yy: number) => { const t = get(xx, yy); return t >= 0 && isRoadLike(t) && roadSpan(get, xx, yy, 1, 0) > 6 && roadSpan(get, xx, yy, 0, 1) > 6; };
  const straight = (xx: number, yy: number) => { const t = get(xx, yy); return t >= 0 && isRoadLike(t) && !isInter(xx, yy); };
  g.strokeStyle = 'rgba(232,232,222,.6)'; g.lineWidth = 2;
  // 세로(월드 y 방향) 도로: 폭은 x축
  if (spanX <= 5 && spanY > 8) {
    for (const s of [1, -1]) if (isInter(x, y + 2 * s) && straight(x, y + s) && !isInter(x, y)) {
      // y축과 평행한 줄 (윗꼭짓점→왼쪽 꼭짓점 방향)
      g.beginPath();
      for (const f of [0.22, 0.72]) { g.moveTo(gx + 16 + 16 * f, gy + 8 * f); g.lineTo(gx + 16 * f, gy + 8 + 8 * f); }
      g.stroke(); return;
    }
  }
  if (spanY <= 5 && spanX > 8) {
    for (const s of [1, -1]) if (isInter(x + 2 * s, y) && straight(x + s, y) && !isInter(x, y)) {
      g.beginPath();
      for (const f of [0.22, 0.72]) { g.moveTo(gx + 16 - 16 * f, gy + 8 * f); g.lineTo(gx + 32 - 16 * f, gy + 8 + 8 * f); }
      g.stroke(); return;
    }
  }
}

export { BUILDING_STYLE, GROUND };
