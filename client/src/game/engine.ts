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
import { moveCircle } from '../../../shared/physics';
import { footSpeed } from '../../../shared/movement';
import type { S2C, EntSnap } from '../../../shared/protocol';
import { TW, TH, HW, HH, toIso, fromIso, screenToWorldDir, worldAngleToDir8, hash2 } from './iso';
import {
  groundSprite, wallSprite, fenceSprite, barricadeSprite, cliffSprite, treeSprite, rockSprite, bushSprite, signSprite, charAtlas,
  CHAR_W, CHAR_H, WALL_H, WALL_LOW, BUILDING_STYLE, GROUND, paletteFor, furnitureSprite, wreckSprite, dropSprite, targetSprite, FURN_H,
} from './art';
import { drawVehicle, VEH, vehName } from './vehicles';
import { net } from '../net';
import { setState, getState, toast, loadSettings } from '../store';
import { act, closeBox, useSoundFor } from '../actions';
import { sfx } from '../sfx';
import { data } from '../data';

type GameStart = Extract<S2C, { t: 'gameStart' }>;
type Snap = Extract<S2C, { t: 'snap' }>;

interface ChunkData { t: Uint8Array; v: number }
interface Building { x: number; y: number; w: number; h: number; type: string; door: [number, number]; idx: number }
interface Sample { t: number; x: number; y: number; a: number; m: number }
interface Other { id: number; n: string; buf: Sample[]; x: number; y: number; a: number; m: number; animT: number; lastSeen: number; pr?: string; eq?: string; v?: number; st?: number; swingT: number }
interface Veh { id: number; s: string; buf: Sample[]; x: number; y: number; a: number; sp: number; h: number; f: number; dr?: number; oc: number[]; lastSeen: number }
interface WorldObj { id: number; k: 'c' | 'd' | 't'; x: number; y: number; s?: string; n?: string; f: number; h: number; lastSeen: number; hitT: number }
interface PendingInput { seq: number; mx: number; my: number; run: boolean }
interface Fx { x: number; y: number; text?: string; color: string; t0: number; dur: number; kind: string; item?: string }
export interface Target { kind: 'c' | 'd' | 'v'; id: number; label: string; x: number; y: number }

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
    this.zoom = loadSettings().zoom;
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
  /** 예측용: 미로드 청크는 통과 가능으로 취급 (서버가 최종 판정) */
  private predGet = (x: number, y: number) => { const t = this.tileAt(x, y); return t < 0 ? T.GRASS : t; };

  // ---------------- 네트워크 ----------------
  private onChunk(m: Extract<S2C, { t: 'chunk' }>) {
    this.pending.delete(m.k);
    this.chunks.set(m.k, { t: b64ToBytes(m.d), v: m.v });
    if (this.lastKey === m.k) this.lastKey = -1;
    const cx = m.k % CHUNKS_X, cy = Math.floor(m.k / CHUNKS_X);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) this.chunkCanvas.delete((cx + dx) + (cy + dy) * CHUNKS_X);
  }

  private onSnap(m: Snap) {
    const now = performance.now();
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
      if (!wasSpawned || (!wasAlive && this.alive)) { this.cam.x = m.me.x; this.cam.y = m.me.y; }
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
      if (this.predErr > 3) { this.offset.x = 0; this.offset.y = 0; }
      else { this.offset.x += ex; this.offset.y += ey; }
      this.pred.x = x; this.pred.y = y;
    } else if (this.myVeh != null || !this.alive) {
      this.lastAck = m.ack; this.pendingInputs = [];
      this.pred.x = m.me.x; this.pred.y = m.me.y; this.offset.x = this.offset.y = 0;
    }
    // 엔티티
    const seenP = new Set<number>(), seenV = new Set<number>(), seenO = new Set<string>();
    for (const e of m.ents as EntSnap[]) {
      if (e.k === 'p') {
        if (e.i === this.meId) continue;
        seenP.add(e.i);
        let o = this.others.get(e.i);
        if (!o) { o = { id: e.i, n: e.n || '', buf: [], x: e.x, y: e.y, a: e.a || 0, m: e.m || 0, animT: 0, lastSeen: now, swingT: -10 }; this.others.set(e.i, o); }
        o.n = e.n || o.n; o.lastSeen = now; o.pr = e.pr; o.eq = e.eq; o.v = e.v; o.st = e.st;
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
    const COL: Record<string, string> = { loot: '#e8e0a0', eat: '#a8e08a', drink: '#8ac8f0', heal: '#8af0a8', special: '#ffd860', levelup: '#ffd860', craft: '#e0c890', repair: '#a8c8e8', refuel: '#e8a860', hit: '#ff7a5a', crash: '#ff5a4a', horn: '#ffe070', death: '#ff5a4a' };
    let text = m.text;
    if (!text) {
      if (m.kind === 'loot' && m.item) text = `+ ${data.itemNames[m.item] || m.item}${m.amount && m.amount > 1 ? ` ×${m.amount}` : ''}`;
      else if (m.kind === 'hit' && m.amount) text = `-${Math.round(m.amount)}`;
      else if (m.kind === 'heal' && m.amount) text = `+${Math.round(m.amount)}`;
      else if (m.kind === 'levelup') text = '레벨 업!';
    }
    if (m.kind === 'swing' && m.id != null && m.id !== this.meId) { const o = this.others.get(m.id); if (o) o.swingT = now; }
    if (m.kind === 'hit') for (const o of this.objs.values()) if (o.k === 't' && Math.hypot(o.x - m.x, o.y - m.y) < 1.2) o.hitT = now;
    if (m.kind === 'special' && m.item && !text) text = data.itemNames[m.item];
    if (text || m.kind === 'crash' || m.kind === 'hit') this.fx.push({ x: m.x, y: m.y, text, color: COL[m.kind] || '#eee', t0: now, dur: m.kind === 'special' ? 3.2 : 1.6, kind: m.kind, item: m.item });
    if (m.kind === 'crash' && (m.id === this.meId || this.myVeh != null)) this.shake = 0.35;
    if (this.fx.length > 40) this.fx.splice(0, this.fx.length - 40);
  }
  shake = 0;

  private applyMove(x: number, y: number, p: PendingInput) {
    const tile = this.predGet(Math.floor(x), Math.floor(y));
    const sp = footSpeed(p.run, this.cr, this.sm, tile);
    const r = moveCircle(this.predGet, x, y, p.mx * sp * DT, p.my * sp * DT, PLAYER_RADIUS, 'walk');
    return { x: r.x, y: r.y };
  }

  private modalOpen() { const s = getState(); return s.chatOpen || s.menuOpen || s.showMap || s.respawnPicking; }

  private inputTick() {
    if (!this.spawned) return;
    const st = getState();
    const typing = st.chatOpen || st.menuOpen || st.respawnPicking;
    const k = (c: string) => !typing && this.keys.has(c);
    // 조준 각도: 마우스 → 월드
    const p = this.renderPos();
    const ps = this.worldToScreen(p.x, p.y);
    const w = fromIso((this.mouse.x - ps.x) / this.zoom, (this.mouse.y - (ps.y - 14 * this.zoom)) / this.zoom);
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
    this.pred.x = np.x; this.pred.y = np.y;
    const moving = mx !== 0 || my !== 0;
    this.myMove = moving ? (run && this.cr ? 2 : 1) : 0;
    this.myAngle = moving ? Math.atan2(my, mx) : this.aim;
  }

  private requestChunks() {
    const p = this.spawned ? this.renderPos() : this.cam;
    const vw = this.canvas.width / this.zoom, vh = this.canvas.height / this.zoom;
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
      const d = Math.hypot((cx + 0.5) * CHUNK - p.x, (cy + 0.5) * CHUNK - p.y);
      want.push([k, d]);
    }
    want.sort((a, b) => a[1] - b[1]);
    const keys = want.slice(0, 24).map(w => w[0]);
    if (keys.length) { for (const k of keys) this.pending.set(k, now); net.send({ t: 'chunks', keys }); }
  }

  // ---------------- 상호작용 ----------------
  /** 가장 가까운 상호작용 대상 (상자·드롭 우선, 그다음 차량) */
  private findTarget(): Target | null {
    if (!this.spawned || !this.alive || this.myVeh != null) return null;
    const p = this.renderPos();
    let best: Target | null = null, bd = 1e9;
    for (const o of this.objs.values()) {
      if (o.k === 't') continue;
      const d = Math.hypot(o.x - p.x, o.y - p.y);
      if (d > REACH_BOX || d >= bd) continue;
      bd = d;
      const name = o.k === 'd' ? (o.n || '떨어진 물건') : (CONTAINER_NAME[o.s || ''] || FURN_KEY_NAME(this.tileAt(Math.floor(o.x), Math.floor(o.y))) || '상자');
      best = { kind: o.k as 'c' | 'd', id: o.id, label: name, x: o.x, y: o.y };
    }
    if (best) return best;
    for (const v of this.vehicles.values()) {
      const d = this.distToVehicle(v, p.x, p.y);
      if (d > REACH_VEH || d >= bd) continue;
      bd = d;
      best = { kind: 'v', id: v.id, label: vehName(v.s), x: v.x, y: v.y };
    }
    return best;
  }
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
    if (!t) { toast('주변에 조사할 것이 없습니다'); return; }
    if (t.kind === 'v') { setState({ vehMenu: st.vehMenu === t.id ? null : t.id }); return; }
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
        else if (st.showMap) setState({ showMap: false });
        else setState({ menuOpen: !st.menuOpen });
        break;
      case 'F3': setState({ showDebug: !st.showDebug }); break;
      case 'Tab': if (st.invOpen && st.box) closeBox(); setState({ invOpen: !st.invOpen, craftOpen: false }); break;
      case 'KeyK': setState({ craftOpen: !st.craftOpen, invOpen: false }); break;
      case 'KeyE': if (this.alive) this.interact(); break;
      case 'KeyF': if (this.alive) this.toggleVehicle(); break;
      case 'KeyH': if (this.myVeh != null) act({ k: 'horn' }, { quiet: true }); else toast('경적은 차량에 탑승했을 때만 쓸 수 있습니다'); break;
      case 'KeyR': toast('탄약은 공격할 때 자동으로 장전됩니다'); break;
      case 'KeyC': toast('범죄자 목록 — Phase 4 예정'); break;
      case 'KeyP': toast('파티 메뉴 — Phase 4 예정'); break;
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
  private onWheel = (e: WheelEvent) => { if (getState().showMap) return; this.zoom = Math.max(1, Math.min(3, this.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12))); };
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
    this.canvas.width = Math.floor(this.canvas.clientWidth) || window.innerWidth;
    this.canvas.height = Math.floor(this.canvas.clientHeight) || window.innerHeight;
    this.dark.width = this.canvas.width; this.dark.height = this.canvas.height;
  }

  // ---------------- 좌표 ----------------
  renderPos() {
    if (this.myVeh != null) { const v = this.vehicles.get(this.myVeh); if (v) return { x: v.x, y: v.y }; }
    return { x: this.pred.x + this.offset.x, y: this.pred.y + this.offset.y };
  }
  worldToScreen(x: number, y: number) {
    const a = toIso(x, y), c = toIso(this.cam.x, this.cam.y);
    return { x: (a.sx - c.sx) * this.zoom + this.canvas.width / 2, y: (a.sy - c.sy) * this.zoom + this.canvas.height / 2 };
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
      else if (t === T.DOOR) gt = T.FLOOR; else if (isFurniture(t)) gt = T.FLOOR; else if (t === T.WRECK) gt = T.ROAD;
      g.drawImage(groundSprite(gt, h), gx, gy);
      if (t === T.DOOR) { g.fillStyle = 'rgba(40,28,18,.6)'; diamond(g, gx, gy, 0.6); }
      const rt = t === T.WRECK ? T.ROAD : t;
      if (isRoadLike(rt)) {
        const edge = (nt: number) => nt >= 0 && !isRoadLike(nt) && nt !== T.WRECK;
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
    const dt = Math.min(0.1, (now - this.lastFrame) / 1000);
    this.lastFrame = now;
    this.frames++;
    if (now - this.fpsT > 1000) { this.fps = this.frames; this.frames = 0; this.fpsT = now; }
    const k = Math.exp(-dt / 0.1);
    this.offset.x *= k; this.offset.y *= k;
    this.updateOthers(now, dt);
    const p = this.renderPos();
    if (this.spawned) {
      const ck = 1 - Math.exp(-dt / (this.myVeh != null ? 0.05 : 0.08));
      this.cam.x += (p.x - this.cam.x) * ck; this.cam.y += (p.y - this.cam.y) * ck;
    }
    this.myAnimT += dt * (this.myMove === 2 ? 11 : this.myMove === 1 ? 7 : 0);
    // 상호작용 대상 & 프롬프트
    this.target = this.findTarget();
    let prompt: string | null = null;
    if (this.myVeh != null) prompt = 'F — 하차 · E — 차량 메뉴 · H — 경적';
    else if (this.target) prompt = this.target.kind === 'v' ? `F — ${this.target.label} 탑승 · E — 차량 메뉴` : `E — 조사하기 (${this.target.label})`;
    if (prompt !== this.lastPrompt) { this.lastPrompt = prompt; setState({ prompt }); }
    // 엔진음
    const myV = this.myVeh != null ? this.vehicles.get(this.myVeh) : null;
    sfx.engine(myV ? myV.sp : 0, !!myV && myV.dr != null && !(myV.f & 2));
    this.shake = Math.max(0, this.shake - dt);
    this.draw(now);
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
  }

  private draw(now: number) {
    const ctx = this.ctx, W = this.canvas.width, H = this.canvas.height, z = this.zoom;
    const t = now / 1000;
    ctx.imageSmoothingEnabled = false;
    ctx.fillStyle = '#07090b';
    ctx.fillRect(0, 0, W, H);
    const camIso = toIso(this.cam.x, this.cam.y);
    const sh = this.shake > 0 ? this.shake * 10 : 0;
    const ox = W / 2 - camIso.sx * z + (sh ? (Math.random() - 0.5) * sh : 0), oy = H / 2 - camIso.sy * z + (sh ? (Math.random() - 0.5) * sh : 0);
    ctx.setTransform(z, 0, 0, z, ox, oy);
    const vx0 = -ox / z, vy0 = -oy / z, vx1 = vx0 + W / z, vy1 = vy0 + H / z;
    // 1) 지면 청크
    const corners = [fromIso(vx0, vy0), fromIso(vx1, vy0), fromIso(vx0, vy1 + 60), fromIso(vx1, vy1 + 60)];
    const wx0 = Math.floor(Math.min(...corners.map(c => c.x))) - 1, wx1 = Math.ceil(Math.max(...corners.map(c => c.x))) + 1;
    const wy0 = Math.floor(Math.min(...corners.map(c => c.y))) - 1, wy1 = Math.ceil(Math.max(...corners.map(c => c.y))) + 1;
    const cx0 = Math.max(0, wx0 >> 5), cx1 = Math.min(CHUNKS_X - 1, wx1 >> 5), cy0 = Math.max(0, wy0 >> 5), cy1 = Math.min(CHUNKS_Y - 1, wy1 >> 5);
    let built = 0;
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
      const key = cx + cy * CHUNKS_X;
      const o = toIso(cx * CHUNK, cy * CHUNK);
      const dx = o.sx - Engine.CH_OX, dy = o.sy;
      if (dx > vx1 || dx + CHUNK * TW < vx0 || dy > vy1 || dy + CHUNK * TH < vy0) continue;
      let cc = this.chunkCanvas.get(key);
      if (!cc && built < 3 && this.chunks.has(key)) { cc = this.buildChunkCanvas(key) || undefined; if (cc) { this.chunkCanvas.set(key, cc); built++; } }
      if (cc) { this.chunkCanvas.delete(key); this.chunkCanvas.set(key, cc); ctx.drawImage(cc, dx, dy); }
    }
    while (this.chunkCanvas.size > 48) this.chunkCanvas.delete(this.chunkCanvas.keys().next().value!);

    // 상호작용 대상 바닥 강조
    if (this.target && this.target.kind !== 'v') {
      const s = toIso(Math.floor(this.target.x), Math.floor(this.target.y));
      ctx.strokeStyle = `rgba(255,220,120,${0.55 + 0.35 * Math.sin(t * 6)})`; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(s.sx, s.sy - 1); ctx.lineTo(s.sx + HW + 1, s.sy + HH); ctx.lineTo(s.sx, s.sy + TH + 1); ctx.lineTo(s.sx - HW - 1, s.sy + HH); ctx.closePath(); ctx.stroke();
    }
    // 웨이포인트 (지면 표시)
    const wp = getState().waypoint;
    if (wp) { const s = toIso(wp.x, wp.y); ctx.strokeStyle = 'rgba(80,200,255,.8)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.ellipse(s.sx, s.sy, 8 + Math.sin(t * 3) * 2, 4 + Math.sin(t * 3), 0, 0, Math.PI * 2); ctx.stroke(); }

    // 2) 높이 오브젝트 + 캐릭터 깊이 정렬
    const me = this.renderPos();
    const meKey = me.x + me.y;
    const meTX = Math.floor(me.x), meTY = Math.floor(me.y);
    const myTile = this.tileAt(meTX, meTY);
    const inside = myTile === T.FLOOR || myTile === T.DOOR || myTile === T.CONTROL;
    const myBuilding = inside ? this.buildingAt(meTX, meTY) : -1;
    const items: { k: number; f: () => void }[] = [];
    const meSA = me.x - me.y;
    const night = this.nightAmount();
    const containerAt = new Map<number, WorldObj>();
    for (const o of this.objs.values()) if (o.k === 'c') containerAt.set(Math.floor(o.y) * WORLD_W + Math.floor(o.x), o);
    for (let y = wy0; y <= wy1; y++) for (let x = wx0; x <= wx1; x++) {
      const tile = this.tileAt(x, y);
      if (tile < 0) continue;
      const sx = (x - y) * HW, sy = (x + y) * HH;
      if (sx < vx0 - 40 || sx > vx1 + 40 || sy < vy0 - 10 || sy > vy1 + 70) continue;
      const h = hash2(x, y);
      if ((tile === T.WATER || tile === T.DEEP || tile === T.FLOOD) && (h % 9) === 0) {
        const ph = (t * 0.8 + (h % 100) / 100) % 1;
        ctx.fillStyle = `rgba(170,205,220,${0.25 * Math.sin(ph * Math.PI)})`;
        ctx.fillRect(sx - 6 + ph * 8, sy + 7, 6, 1);
        continue;
      }
      const key = x + y + 1;
      const front = key > meKey + 0.5 && Math.abs((x - y) - meSA) < 7 && key - meKey < 10;
      if (tile === T.WALL) {
        const bi = this.buildingAt(x, y);
        const b = bi >= 0 ? this.buildings[bi] : null;
        const cut = (bi >= 0 && bi === myBuilding && key > meKey) || front;
        const winL = this.tileAt(x, y + 1) !== T.WALL && (h & 1) === 0, winR = this.tileAt(x + 1, y) !== T.WALL && (h & 2) === 0;
        const spr = wallSprite(b?.type || '_default', cut ? WALL_LOW : WALL_H, h % 27, winL && !cut, winR && !cut);
        items.push({ k: key, f: () => { ctx.drawImage(spr, sx - HW, sy - (spr.height - TH)); } });
      } else if (isFurniture(tile)) {
        const spr = furnitureSprite(tile, h);
        const c = containerAt.get(y * WORLD_W + x);
        const isT = !!(this.target && c && this.target.kind === 'c' && this.target.id === c.id);
        const empty = c ? (c.f & 2) !== 0 : false;
        const cut = front || (myBuilding >= 0 && key > meKey && this.buildingAt(x, y) === myBuilding && key - meKey < 4);
        items.push({ k: key - 0.2, f: () => {
          if (cut) ctx.globalAlpha = 0.45;
          ctx.drawImage(spr, sx - HW, sy - FURN_H);
          ctx.globalAlpha = 1;
          if (c) {
            // 조사 가능한 컨테이너 표시: 노란 점(미조사) / 회색 점(비었음), 대상이면 외곽 강조
            if (isT) { ctx.save(); ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = 0.25 + 0.15 * Math.sin(t * 6); ctx.drawImage(spr, sx - HW, sy - FURN_H); ctx.restore(); }
            ctx.fillStyle = empty ? 'rgba(120,120,120,.8)' : (c.f & 1) ? 'rgba(200,180,110,.9)' : 'rgba(255,220,90,.95)';
            ctx.fillRect(sx - 1.5, sy - 20 - (isT ? Math.abs(Math.sin(t * 5)) * 2 : 0), 3, 3);
          }
        } });
      } else if (tile === T.WRECK) {
        const spr = wreckSprite(h);
        items.push({ k: key, f: () => { if (front) ctx.globalAlpha = 0.5; ctx.drawImage(spr, sx - spr.width / 2, sy - (spr.height - TH)); ctx.globalAlpha = 1; } });
      } else if (tile === T.ROCK) {
        const spr = cliffSprite(h % 6);
        items.push({ k: key, f: () => { if (front) ctx.globalAlpha = 0.35; ctx.drawImage(spr, sx - HW, sy - (spr.height - TH)); ctx.globalAlpha = 1; } });
      } else if (tile === T.FENCE) {
        const spr = fenceSprite();
        items.push({ k: key, f: () => ctx.drawImage(spr, sx - HW, sy - (spr.height - TH)) });
      } else if (tile === T.BARRICADE) {
        const spr = barricadeSprite();
        items.push({ k: key, f: () => { if (front) ctx.globalAlpha = 0.5; ctx.drawImage(spr, sx - HW, sy - (spr.height - TH)); ctx.globalAlpha = 1; } });
      } else if (tile === T.FOREST && (h % 3) === 0) {
        const spr = treeSprite(h % 8);
        items.push({ k: key, f: () => { if (front) ctx.globalAlpha = 0.3; ctx.drawImage(spr, sx - HW, sy + HH - 48); ctx.globalAlpha = 1; } });
      } else if (tile === T.MOUNTAIN && (h % 5) === 0) {
        const isTree = (h % 10) === 0;
        const spr = isTree ? treeSprite(3 + 4 * (h % 2)) : rockSprite(h % 4);
        items.push({ k: key, f: () => { if (front) ctx.globalAlpha = 0.35; ctx.drawImage(spr, sx - HW, sy + HH - (isTree ? 48 : 22)); ctx.globalAlpha = 1; } });
      } else if (tile === T.GRASS && (h % 37) === 0) {
        const isTree = (h % 74) === 0;
        const spr = isTree ? treeSprite(h % 3) : bushSprite(h % 2);
        items.push({ k: key, f: () => { if (front && isTree) ctx.globalAlpha = 0.3; ctx.drawImage(spr, sx - HW, sy + HH - (isTree ? 48 : 18)); ctx.globalAlpha = 1; } });
      } else if (tile === T.DOOR) {
        const bi = this.buildingAt(x, y);
        if (bi >= 0 && z >= 1.4) {
          const b = this.buildings[bi];
          const lab = b.type === 'apartment' ? [`${101 + (b.idx % 12)}동`, '#4a4a46'] as [string, string] : b.type === 'house' ? null : SIGN_LABEL[b.type];
          if (lab) {
            const spr = signSprite(lab[0], lab[1]);
            const cut = (bi === myBuilding) || front;
            items.push({ k: key + 0.01, f: () => { if (cut) ctx.globalAlpha = 0.35; ctx.drawImage(spr, sx - spr.width / 6, sy - WALL_H + 2, spr.width / 3, spr.height / 3); ctx.globalAlpha = 1; } });
          }
        }
      }
    }
    // 드롭·표적
    for (const o of this.objs.values()) {
      if (o.k === 'c') continue;
      const s = toIso(o.x, o.y);
      if (o.k === 'd') {
        const spr = dropSprite();
        const isT = !!(this.target && this.target.kind === 'd' && this.target.id === o.id);
        items.push({ k: o.x + o.y, f: () => { ctx.globalAlpha = (o.f & 2) ? 0.5 : 1; ctx.drawImage(spr, s.sx - HW, s.sy - 19); ctx.globalAlpha = 1; if (isT) { ctx.strokeStyle = 'rgba(255,220,120,.9)'; ctx.strokeRect(s.sx - 7, s.sy - 11, 14, 11); } } });
      } else {
        const spr = targetSprite();
        const hit = t - o.hitT < 0.25;
        items.push({ k: o.x + o.y, f: () => {
          ctx.save(); if (hit) { ctx.translate(s.sx, s.sy); ctx.rotate(Math.sin(t * 40) * 0.08); ctx.translate(-s.sx, -s.sy); }
          ctx.drawImage(spr, s.sx - HW, s.sy - 40); ctx.restore();
          ctx.fillStyle = '#300'; ctx.fillRect(s.sx - 8, s.sy - 44, 16, 2); ctx.fillStyle = '#e04a3a'; ctx.fillRect(s.sx - 8, s.sy - 44, 16 * Math.max(0, o.h) / 100, 2);
        } });
      }
    }
    // 차량
    for (const v of this.vehicles.values()) {
      const s = toIso(v.x, v.y);
      if (s.sx < vx0 - 60 || s.sx > vx1 + 60 || s.sy < vy0 - 40 || s.sy > vy1 + 40) continue;
      const frontV = v.x + v.y > meKey + 1 && Math.abs((v.x - v.y) - meSA) < 5 && v.x + v.y - meKey < 6 && v.id !== this.myVeh;
      items.push({ k: v.x + v.y + 0.3, f: () => {
        drawVehicle(ctx, v.s, v.x, v.y, v.a, v.f, t, frontV ? 0.55 : 1, night);
        // 오토바이·탑승자 표시: 운전자 머리
        if (v.s === 'motorbike' && v.dr != null) {
          const o = v.dr === this.meId ? null : this.others.get(v.dr);
          const pal = paletteFor(v.dr, v.dr === this.meId ? getState().self?.prof || undefined : o?.pr, v.dr === this.meId ? myEq() : o?.eq, v.dr === this.meId);
          const atlas = charAtlas(pal); const dir = worldAngleToDir8(v.a);
          ctx.drawImage(atlas, 0, dir * CHAR_H, CHAR_W, CHAR_H - 10, Math.round(s.sx - CHAR_W / 2), Math.round(s.sy - CHAR_H - 2), CHAR_W, CHAR_H - 10);
        }
        if (this.target && this.target.kind === 'v' && this.target.id === v.id) {
          ctx.fillStyle = `rgba(255,220,120,${0.6 + 0.3 * Math.sin(t * 6)})`; ctx.font = 'bold 7px "Noto Sans KR",sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('▼', s.sx, s.sy - 22);
        }
      } });
    }
    // 캐릭터
    const drawChar = (x: number, y: number, ang: number, move: number, animT: number, pal: any, eq: string | undefined, swingT: number, dead: boolean) => {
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
      ctx.fillStyle = 'rgba(0,0,0,.35)';
      ctx.beginPath(); ctx.ellipse(s.sx, s.sy, 6, 3, 0, 0, Math.PI * 2); ctx.fill();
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
    };
    for (const o of this.others.values()) {
      if (o.v != null && o.st !== 1) continue; // 차량 탑승 중이면 차량이 대신 그려진다
      const pal = paletteFor(o.id, o.pr, o.eq, false);
      items.push({ k: o.x + o.y + 0.001, f: () => drawChar(o.x, o.y, o.a, o.m, o.animT, pal, o.eq, o.swingT, o.st === 1) });
    }
    if (this.spawned && this.myVeh == null) {
      const pal = paletteFor(this.meId, getState().self?.prof || undefined, myEq(), true);
      items.push({ k: meKey + 0.002, f: () => drawChar(me.x, me.y, this.myAngle, this.alive ? this.myMove : 0, this.myAnimT, pal, myEq(), this.swingT, !this.alive) });
    }
    items.sort((a, b) => a.k - b.k);
    for (const it of items) it.f();

    // 떠오르는 효과 문구
    ctx.textAlign = 'center';
    this.fx = this.fx.filter(f => t - f.t0 < f.dur);
    for (const f of this.fx) {
      const s = toIso(f.x, f.y);
      const p = (t - f.t0) / f.dur;
      if (f.kind === 'crash') { ctx.strokeStyle = `rgba(255,200,120,${1 - p})`; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(s.sx, s.sy - 6, 6 + p * 18, 0, Math.PI * 2); ctx.stroke(); }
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
    this.drawNight(me, night);
    const showNames = loadSettingsCached().showNames;
    if (showNames) {
      ctx.font = `bold 12px "Noto Sans KR","Noto Sans CJK KR","Malgun Gothic",sans-serif`;
      ctx.textAlign = 'center';
      const label = (x: number, y: number, name: string, color: string, lift = 0) => {
        const s = this.worldToScreen(x, y);
        const ty = s.y - (CHAR_H + 6 + lift) * z;
        const w = ctx.measureText(name).width + 8;
        ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(s.x - w / 2, ty - 11, w, 15);
        ctx.fillStyle = color; ctx.fillText(name, s.x, ty);
      };
      for (const o of this.others.values()) {
        if (o.v != null && o.st !== 1) { const v = this.vehicles.get(o.v); if (v) label(v.x, v.y, o.n, '#d8f0c8', 4 + 10 * (v.oc.indexOf(o.id) + 1)); continue; }
        label(o.x, o.y, o.st === 1 ? `${o.n} (사망)` : o.n, o.st === 1 ? '#c88' : '#d8f0c8');
      }
      if (this.spawned) label(me.x, me.y, getState().profile?.name || '나', '#9cc8ff', this.myVeh != null ? 4 : 0);
    }
    if (wp && this.spawned) this.drawWaypointArrow(wp, me);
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
  private drawNight(me: { x: number; y: number }, darkA: number) {
    if (darkA <= 0.02) return;
    const g = this.dark.getContext('2d')!;
    const W = this.dark.width, H = this.dark.height;
    g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, W, H);
    g.fillStyle = `rgba(4,8,20,${darkA})`;
    g.fillRect(0, 0, W, H);
    if (this.spawned) {
      const hasLight = !!getState().self?.inv.some(i => i && i.id === 'flashlight');
      const s = this.worldToScreen(me.x, me.y);
      const r = (hasLight ? 220 : 150) * this.zoom;
      const grad = g.createRadialGradient(s.x, s.y - 10 * this.zoom, r * 0.15, s.x, s.y - 10 * this.zoom, r);
      grad.addColorStop(0, 'rgba(0,0,0,1)'); grad.addColorStop(1, 'rgba(0,0,0,0)');
      g.globalCompositeOperation = 'destination-out';
      g.fillStyle = grad;
      g.beginPath(); g.arc(s.x, s.y - 10 * this.zoom, r, 0, Math.PI * 2); g.fill();
      g.globalCompositeOperation = 'source-over';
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

  debugInfo() {
    return { fps: this.fps, chunks: this.chunks.size, canvases: this.chunkCanvas.size, pending: this.pendingInputs.length, err: this.predErr, others: this.others.size, zoom: this.zoom, vehicles: this.vehicles.size, objs: this.objs.size, sm: this.sm, cr: this.cr };
  }
}

// ---------------- 유틸 ----------------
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
    case T.DEEP: return OV_CLASS.SEA; case T.WATER: return OV_CLASS.SHALLOW; case T.FLOOD: return OV_CLASS.RIVER;
    case T.GRASS: case T.BURNT: return OV_CLASS.GREEN; case T.FOREST: return OV_CLASS.FOREST; case T.MOUNTAIN: return OV_CLASS.MOUNT; case T.ROCK: return OV_CLASS.ROCK;
    case T.FARM: return OV_CLASS.FARM; case T.SAND: return OV_CLASS.SAND;
    case T.CONCRETE: case T.RUNWAY: case T.PIER: case T.CONTROL: case T.FENCE: case T.BARRICADE: return OV_CLASS.URBAN;
    case T.FLOOR: case T.WALL: case T.DOOR: return OV_CLASS.BUILD;
    case T.ROAD: case T.ALLEY: case T.STEEP: case T.LANE: case T.WRECK: return OV_CLASS.ROAD;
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
