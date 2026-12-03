// Room — 하나의 서버(매치). 단계: generating → lobby → countdown → playing → ended
import { TickStats } from './TickStats';
import crypto from 'node:crypto';
import type { LobbyPlayer, RoomInfo, RoomMode, RoomPhase, S2C, MapPlayer, Action, ProfessionId } from '../../shared/protocol';
import { TICK_HZ, SNAPSHOT_EVERY, DAY_LENGTH_SEC, SESSION_SEC, SPAWN_PROTECT_SEC, MAX_PLAYERS, WORLD_W, WORLD_H, CHUNK, OVERVIEW_SCALE, VIEW_RADIUS } from '../../shared/constants';
import { REGIONS, DISASTERS } from '../data';
import { World } from '../world/World';
import { Player, visibleEnts } from './PlayerManager';
import { GameSim } from '../game/GameSim';
import type { DebugMsg } from '../net/validate';
import { blockedAt, lineClear } from '../../shared/physics';
import { PLAYER_RADIUS } from '../../shared/constants';
import { cleanText } from '../net/validate';
import type { Conn } from '../net/Conn';
import { qaSpecialty, qaRegionBuildings, qaPath } from './qaHooks';
import { bodyCircles, VehiclePhysDef } from '../../shared/vehicle';

const envNum = (k: string, d: number) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : d; };
export const MIN_PLAYERS = envNum('MIN_PLAYERS', 2);
const COUNTDOWN_SEC = envNum('COUNTDOWN_SEC', 5);
const SESSION_LEN = envNum('SESSION_SEC', SESSION_SEC);
const MAP_EVERY_TICKS = TICK_HZ * 2;
/** 게임 시작 후 신규 난입 허용 시간(초). 기존 플레이어 재접속은 제한 없음 */
export const JOIN_CUTOFF_SEC = envNum('JOIN_CUTOFF_SEC', 300);
/** self/box 전송 주기 (틱) — 최대 5Hz */
const SELF_EVERY_TICKS = Math.max(1, Math.round(TICK_HZ / 5));
const NEAR_CHAT = 30;
/** Phase 3: 재난 시스템 (SK_DISASTERS=0 이면 끔 — 기존 회귀 테스트를 재난 없는 조건으로 돌릴 때) */
const DISASTERS_ON = process.env.SK_DISASTERS !== '0';
/** Phase 3: 재난 디렉터(랜덤 발생). SK_DIRECTOR=0 이면 강제 발생(개발 훅)만 */
const DIRECTOR_ON = process.env.SK_DIRECTOR !== '0';
/** Phase 3: NPC (SK_NPCS=0 끔) · 자연 발생 좀비 (SK_AMBIENT=0 끔 — 브라우저 점검처럼 강제 생성만 쓰고 싶을 때) */
const NPCS_ON = process.env.SK_NPCS !== '0';
const AMBIENT_ON = process.env.SK_AMBIENT !== '0';
/** 컨테이너 엔티티 스냅샷 반경 (VIEW_RADIUS 이하) */
const CONTAINER_VIEW = Math.min(VIEW_RADIUS, envNum('CONTAINER_VIEW', 24));

export interface RoomOpts { id: string; name: string; mode: RoomMode; isPublic: boolean; code: string; seed?: number }

export class Room {
  readonly id: string; readonly name: string; readonly mode: RoomMode; readonly isPublic: boolean; readonly code: string;
  readonly seed: number;
  readonly max: number; readonly minPlayers: number;
  phase: RoomPhase = 'generating';
  world: World | null = null;
  sim: GameSim | null = null;
  genProgress: string | null = '지도 생성 대기';
  players = new Map<number, Player>();
  private byGuest = new Map<string, Player>();
  private nextPlayerId = 1;
  hostId = 0;
  countdownEnd = 0;
  startedAt = 0;
  endedAt = 0;
  emptySince = Date.now();
  private tickN = 0;
  private resendSelf?: Set<number>;
  private timer: NodeJS.Timeout | null = null;
  lastTickMs = 0; // 성능 측정 (마지막 1틱 — 분포는 tickStats)
  readonly tickStats = new TickStats();

  constructor(opts: RoomOpts) {
    this.id = opts.id; this.name = opts.name; this.mode = opts.mode; this.isPublic = opts.isPublic; this.code = opts.code;
    this.seed = opts.seed ?? crypto.randomInt(1, 2 ** 31 - 1);
    this.max = opts.mode === 'practice' ? 1 : MAX_PLAYERS;
    this.minPlayers = opts.mode === 'practice' ? 1 : MIN_PLAYERS;
  }

  /** 지도 생성 시작 (워커 스레드) */
  start() {
    this.genProgress = '지도 생성 중';
    World.create(this.seed, (msg) => { this.genProgress = msg; this.broadcastLobby(); })
      .then((w) => {
        if (this.phase === 'ended') return;
        this.world = w;
        this.sim = new GameSim(w, { seed: this.seed, practice: this.mode === 'practice', now: () => this.elapsedSec(), disasters: DISASTERS_ON, director: DIRECTOR_ON, npcs: NPCS_ON, ambientNpcs: AMBIENT_ON });
        this.genProgress = null;
        this.phase = 'lobby';
        this.broadcastLobby();
        this.maybeAutoStart();
      })
      .catch((err) => {
        console.error(`[room ${this.id}] 지도 생성 실패`, err);
        this.genProgress = '지도 생성 실패';
        this.end('지도 생성 실패');
      });
    this.startLoop();
  }

  /**
   * 고정 20Hz 루프. setInterval 은 Windows 에서 50ms 요청이 57~59ms 로 늘어나 시뮬레이션(고정 dt)이 실제보다 ~15% 느려지고
   * 스냅샷이 117ms 간격이 된다(가상 6인 부하에서 실측, Phase 3 기능을 꺼도 같음). 목표 시각을 따라가며 밀린 틱은 최대 4개까지 따라잡는다.
   */
  private nextTickAt = 0;
  private startLoop() {
    const STEP = 1000 / TICK_HZ;
    this.nextTickAt = performance.now() + STEP;
    const loop = () => {
      if (!this.timer) return;
      let now = performance.now(), n = 0;
      while (now >= this.nextTickAt && n < 4) {
        this.tick(); n++;
        if (!this.timer) return; // tick 안에서 방이 끝남
        this.nextTickAt += STEP;
        now = performance.now();
      }
      if (now - this.nextTickAt > STEP * 4) this.nextTickAt = now + STEP; // 너무 밀림(서버 정지 등): 따라잡기 포기
      this.timer = setTimeout(loop, Math.max(0, this.nextTickAt - now));
    };
    this.timer = setTimeout(loop, STEP);
  }

  // ---------- 정보 ----------
  connectedCount() { let n = 0; for (const p of this.players.values()) if (p.connected) n++; return n; }
  info(forMember = false): RoomInfo {
    return { id: this.id, name: this.name, mode: this.mode, isPublic: this.isPublic, code: forMember ? this.code : undefined,
      players: this.connectedCount(), max: this.max, phase: this.phase, minPlayers: this.minPlayers, joinLeft: this.joinLeft() };
  }
  /** 신규 난입 가능 남은 초 (게임 전 null, 마감 후 0) */
  joinLeft(): number | null {
    if (this.phase !== 'playing') return this.phase === 'ended' ? 0 : null;
    return Math.max(0, Math.ceil(JOIN_CUTOFF_SEC - this.elapsedSec()));
  }
  hasGuest(guestId: string) { return this.byGuest.has(guestId); }
  elapsedSec() { return this.startedAt ? (Date.now() - this.startedAt) / 1000 : 0; }

  // ---------- 입장/퇴장 ----------
  /** 접속 연결. 반환: 오류 메시지 또는 null */
  attach(conn: Conn): string | null {
    const prof = conn.profile!;
    let p = this.byGuest.get(prof.guestId);
    if (!p) {
      if (this.phase === 'ended') return '이미 종료된 서버입니다.';
      if (this.mode === 'practice' && this.players.size >= 1) return '연습 모드 방에는 참가할 수 없습니다.';
      if (this.connectedCount() >= this.max) return '서버 인원이 가득 찼습니다.';
      if (this.phase === 'playing' && this.elapsedSec() > JOIN_CUTOFF_SEC) return `게임 시작 ${JOIN_CUTOFF_SEC % 60 === 0 ? `${JOIN_CUTOFF_SEC / 60}분` : `${JOIN_CUTOFF_SEC}초`}이 지나 새로 참가할 수 없습니다. (기존 참가자 재접속은 가능)`;
      p = new Player(this.nextPlayerId++, prof.guestId, prof.name);
      this.players.set(p.id, p);
      this.byGuest.set(prof.guestId, p);
      this.systemMsg(`${p.name} 님이 참가했습니다.`);
    } else {
      // 재접속: 기존 캐릭터 인계 (이전 연결이 남아 있으면 끊는다)
      if (p.conn && p.conn !== conn) { p.conn.room = null; p.conn.send({ t: 'error', msg: '다른 곳에서 접속하여 연결이 종료됩니다.', code: 'replaced' }); p.conn.close(4000, 'replaced'); }
      p.name = prof.name;
      if (p.connected === false) this.systemMsg(`${p.name} 님이 재접속했습니다.`);
    }
    p.conn = conn;
    p.connected = true;
    p.disconnectedAt = 0;
    p.sentChunks.clear(); // 새 연결은 청크를 처음부터 받는다
    p.inputs = [];
    p.dVer = -1; p.dAl = ''; p.dCver.clear(); // 재난 상태도 처음부터 (재접속 복원)
    if (this.sim && this.sim.hasCharacter(p.id)) {
      // 재접속: 캐릭터 복원 + 본인 상태 전체 재전송, 열린 상자는 닫힘
      this.sim.setConnected(p.id, true);
      p.syncFrom(this.sim);
      conn.send({ t: 'boxClosed', reason: '재접속' });
      p.lastSelfAt = 0;
      this.resendSelf = this.resendSelf ?? new Set();
      this.resendSelf.add(p.id);
    }
    conn.room = this;
    if (!this.hostId || !this.players.get(this.hostId)?.connected) this.hostId = p.id;
    this.emptySince = 0;
    this.broadcastLobby();
    if (this.phase === 'playing') this.sendGameStart(p);
    return null;
  }

  /** 연결 끊김 (재접속 가능: 캐릭터 보존) */
  disconnect(conn: Conn) {
    const p = this.playerOf(conn);
    if (!p) return;
    p.connected = false;
    p.conn = null;
    p.ready = false;
    p.disconnectedAt = Date.now();
    p.inputs = [];
    if (this.sim?.hasCharacter(p.id)) this.sim.setConnected(p.id, false);
    this.afterLeave(p, `${p.name} 님의 연결이 끊어졌습니다.`);
  }

  /** 자발적 퇴장 (로비 단계면 완전히 제거, 게임 중이면 캐릭터 보존 — 재참가 시 이어하기) */
  leave(conn: Conn) {
    const p = this.playerOf(conn);
    conn.room = null;
    if (!p) return;
    p.conn = null; p.connected = false; p.ready = false; p.inputs = [];
    if (this.phase === 'lobby' || this.phase === 'generating' || this.phase === 'countdown' || this.phase === 'ended') {
      this.players.delete(p.id);
      this.byGuest.delete(p.guestId);
    } else {
      p.disconnectedAt = Date.now();
      if (this.sim?.hasCharacter(p.id)) this.sim.setConnected(p.id, false); // 게임 중 퇴장 = 끊김과 같은 규칙 (재참가 시 이어하기)
    }
    this.afterLeave(p, `${p.name} 님이 나갔습니다.`);
  }

  private afterLeave(p: Player, text: string) {
    if (this.hostId === p.id) {
      const next = [...this.players.values()].find(q => q.connected);
      this.hostId = next ? next.id : 0;
    }
    if (this.connectedCount() === 0) this.emptySince = Date.now();
    if (this.phase === 'countdown' && this.connectedCount() < this.minPlayers) { this.phase = 'lobby'; this.countdownEnd = 0; this.systemMsg('인원이 부족하여 카운트다운이 취소되었습니다.'); }
    this.systemMsg(text);
    this.broadcastLobby();
  }

  playerOf(conn: Conn): Player | undefined {
    const g = conn.profile?.guestId;
    const p = g ? this.byGuest.get(g) : undefined;
    return p && p.conn === conn ? p : undefined;
  }

  rename(conn: Conn, name: string) {
    const p = this.playerOf(conn);
    if (p) { p.name = name; this.broadcastLobby(); }
  }

  // ---------- 로비 ----------
  setReady(conn: Conn, ready: boolean) {
    const p = this.playerOf(conn);
    if (!p || (this.phase !== 'lobby' && this.phase !== 'countdown' && this.phase !== 'generating')) return;
    p.ready = ready;
    if (!ready && this.phase === 'countdown' && this.mode !== 'practice') { this.phase = 'lobby'; this.countdownEnd = 0; this.systemMsg(`${p.name} 님이 준비를 취소하여 카운트다운이 중지되었습니다.`); }
    this.broadcastLobby();
    this.maybeAutoStart();
  }

  /** 방장 강제 시작 (인원 조건만 확인) */
  forceStart(conn: Conn) {
    const p = this.playerOf(conn);
    if (!p) return;
    if (p.id !== this.hostId) return conn.send({ t: 'error', msg: '방장만 시작할 수 있습니다.' });
    if (this.phase !== 'lobby') return conn.send({ t: 'error', msg: this.phase === 'generating' ? '지도 생성이 끝난 뒤 시작할 수 있습니다.' : '지금은 시작할 수 없습니다.' });
    if (this.connectedCount() < this.minPlayers) return conn.send({ t: 'error', msg: `최소 ${this.minPlayers}명이 필요합니다.` });
    this.beginCountdown();
  }

  private maybeAutoStart() {
    if (this.phase !== 'lobby') return;
    const conns = [...this.players.values()].filter(p => p.connected);
    if (conns.length < this.minPlayers) return;
    if (this.mode === 'practice' || conns.every(p => p.ready)) this.beginCountdown();
  }

  private beginCountdown() {
    this.phase = 'countdown';
    this.countdownEnd = Date.now() + COUNTDOWN_SEC * 1000;
    this.broadcastLobby();
  }

  private beginPlaying() {
    this.phase = 'playing';
    this.startedAt = Date.now();
    this.systemMsg('게임이 시작되었습니다. 출생 지역을 선택하세요.');
    this.broadcastLobby();
    for (const p of this.players.values()) if (p.connected) this.sendGameStart(p);
  }

  private sendGameStart(p: Player) {
    const w = this.world!;
    const ov = w.overview();
    const bp = w.buildingsPacked();
    const br = w.buildingRegionsPacked();
    p.conn?.send({
      t: 'gameStart', seed: this.seed, worldW: WORLD_W, worldH: WORLD_H, chunk: CHUNK,
      overview: ov.data, ow: ov.w, oh: ov.h, overviewScale: OVERVIEW_SCALE,
      buildings: bp.buildings, buildingTypes: bp.types,
      buildingRegions: br.regions, regionIds: br.ids, wrecks: w.wrecksPacked(),
      sessionSec: SESSION_LEN, elapsed: this.elapsedSec(), spawned: p.hasChar, // 캐릭터 보유(사망 대기 포함) 여부 — 사망 상태는 self/death 로 복원
      mapSource: w.gen.source === 'real' ? 'real' : 'procedural',
      attribution: w.gen.source === 'real'
        ? '지도: © OpenStreetMap contributors (ODbL) · Natural Earth (Public Domain) · 통계청 SGIS 행정경계(2020, 이용조건 확인 중) · 일부 지형·건물은 게임용 생성물'
        : '게임용으로 압축한 근사 지도입니다 (실제 지리 데이터 아님)',
    });
  }

  lobbyMsgFor(p: Player): S2C {
    const players: LobbyPlayer[] = [...this.players.values()].map(q => ({
      id: q.id, name: q.name, ready: q.ready, connected: q.connected, host: q.id === this.hostId,
      notoriety: null, // Phase 4 악명 시스템 전까지 null
      ping: q.conn ? Math.round(q.conn.rtt) : -1,
    }));
    return {
      t: 'lobby', room: this.info(true), you: p.id, players,
      countdown: this.phase === 'countdown' ? Math.max(0, Math.ceil((this.countdownEnd - Date.now()) / 1000)) : null,
      genProgress: this.phase === 'generating' ? this.genProgress : null,
    };
  }
  broadcastLobby() { for (const p of this.players.values()) if (p.conn) p.conn.send(this.lobbyMsgFor(p)); }

  // ---------- 게임 ----------
  spawn(conn: Conn, region: string, profession?: ProfessionId) {
    const p = this.playerOf(conn);
    if (!p || this.phase !== 'playing' || !this.world || !this.sim) return;
    if (!profession) return conn.send({ t: 'error', msg: '직업을 선택해야 출생할 수 있습니다.', code: 'no_profession' });
    if (!REGIONS.find(r => r.id === region)) return conn.send({ t: 'error', msg: '알 수 없는 지역입니다.' });
    if (p.spawned) return conn.send({ t: 'error', msg: '이미 출생했습니다.' });
    const can = this.sim.canSpawn(p.id);
    if (!can.ok) return conn.send({ t: 'error', msg: `재출생 대기 중입니다. ${Math.ceil(can.waitSec ?? 0)}초 남음`, code: 'respawn_wait' });
    const r = this.sim.spawn(p.id, p.name, region, profession);
    if (!r.ok) return conn.send({ t: 'error', msg: r.msg || '출생할 수 없습니다.' });
    p.inputs = [];
    p.region = region;
    p.protectUntil = Date.now() + SPAWN_PROTECT_SEC * 1000;
    p.sentChunks.clear();
    p.syncFrom(this.sim);
    const def = REGIONS.find(r => r.id === region)!;
    this.systemMsg(`${p.name} 님이 ${def.name}에서 태어났습니다.`);
  }

  /** 행동 의도 → GameSim → actResult */
  act(conn: Conn, rid: number, a: Action) {
    const p = this.playerOf(conn);
    if (!p || this.phase !== 'playing' || !this.sim) return conn.send({ t: 'actResult', rid, ok: false, msg: '게임 중이 아닙니다.' });
    if (!this.sim.hasCharacter(p.id)) return conn.send({ t: 'actResult', rid, ok: false, msg: '캐릭터가 없습니다.' });
    let r: { ok: boolean; msg?: string };
    try { r = this.sim.handleAction(p.id, a); } catch (e) { console.error(`[room ${this.id}] action error`, a, e); r = { ok: false, msg: '서버 오류' }; }
    conn.send({ t: 'actResult', rid, ok: r.ok, msg: r.msg });
    this.flushSelf(p, true); // 결과 직후 상태 반영
  }

  /** 테스트 전용 (SK_TEST_HOOKS=1, NetworkManager 에서만 호출). GameSim 공개 API 만 사용한다 */
  debug(conn: Conn, d: DebugMsg) {
    const p = this.playerOf(conn);
    if (!p || !this.sim) return;
    let res: unknown = { ok: false, msg: 'unknown op' };
    const num = (v: unknown, dflt: number) => (typeof v === 'number' && Number.isFinite(v) ? v : dflt);
    switch (d.op) {
      case 'damage': res = { ok: true, dealt: this.sim.damage(p.id, num(d.amount, 10), (typeof d.cause === 'string' ? d.cause : 'environment') as never) }; break;
      case 'kill': res = { ok: true, dealt: this.sim.damage(p.id, 1e6, 'environment' as never) }; break;
      case 'bleed': this.sim.addBleed(p.id, num(d.rate, 1)); res = { ok: true }; break;
      case 'infect': this.sim.addInfection(p.id, num(d.amount, 10)); res = { ok: true }; break;
      case 'stats': res = { ok: true, stats: this.sim.stats(), me: this.sim.me(p.id), p3: this.sim.phase3Stats() }; break;
      // ---- Phase 3 개발자 테스트 (강제 재난은 forced=true 로 표시되어 랜덤 발생과 구분된다) ----
      case 'disaster': {
        const mgr = this.sim.disasters;
        if (!mgr) { res = { ok: false, msg: 'disasters off' }; break; }
        const id = typeof d.id === 'string' ? d.id : 'earthquake';
        const here = d.here === true;
        const region = typeof d.region === 'string' ? d.region : here ? (this.world!.regionIdAt(p.x, p.y) ?? null) : null;
        const def = DISASTERS[id];
        if (!def) { res = { ok: false, msg: 'unknown disaster' }; break; }
        const pl = typeof d.x === 'number' && typeof d.y === 'number' ? [d.x, d.y] : here ? [p.x, p.y] : mgr.placeFor(def, region);
        const dd = mgr.create(id, { region, x: pl?.[0] as number | undefined, y: pl?.[1] as number | undefined, mag: num(d.mag, 2), warn: typeof d.warn === 'number' ? d.warn : undefined, dur: typeof d.dur === 'number' ? d.dur : undefined, forced: true });
        res = dd ? { ok: true, did: dd.id, x: Math.round(dd.x), y: Math.round(dd.y), r: Math.round(dd.r), startAt: dd.startAt, endAt: dd.endAt } : { ok: false };
        break;
      }
      case 'endDisaster': {
        const mgr = this.sim.disasters;
        if (!mgr) { res = { ok: false }; break; }
        const list = mgr.list.filter(x => !x.ended && (d.did === undefined || x.id === d.did));
        for (const x of list) mgr.end(x);
        res = { ok: true, ended: list.length };
        break;
      }
      case 'disasterInfo': res = { ok: true, stats: this.sim.disasters?.stats() ?? null, list: this.sim.disasters?.list.map(x => this.sim!.disasters!.view(x, false)) ?? [] }; break;
      // ---- Phase 3 NPC 개발 훅 ----
      case 'spawnNpc': {
        const npcs = this.sim.npcs;
        if (!npcs) { res = { ok: false, msg: 'npcs off' }; break; }
        const id = typeof d.id === 'string' ? d.id : 'zombie';
        const cnt = Math.max(1, Math.min(30, num(d.n, 1)));
        const dist = Math.max(1, Math.min(60, num(d.dist, 8)));
        const made: number[] = [];
        for (let k = 0; k < cnt * 6 && made.length < cnt; k++) {
          const a = (k / cnt) * Math.PI * 2 + k * 0.37, r = dist * (0.8 + 0.4 * ((k * 7) % 5) / 4);
          const n = npcs.spawn(id, Math.floor(p.x + Math.cos(a) * r) + 0.5, Math.floor(p.y + Math.sin(a) * r) + 0.5, { force: true });
          if (n) made.push(n.id);
        }
        res = { ok: made.length > 0, ids: made };
        break;
      }
      case 'npcInfo': {
        const npcs = this.sim.npcs;
        const list = npcs ? [...npcs.npcs.values()].filter(n => Math.hypot(n.x - p.x, n.y - p.y) < num(d.r, 40)).slice(0, 40).map(n => ({ id: n.id, t: n.def.id, x: Math.round(n.x * 10) / 10, y: Math.round(n.y * 10) / 10, hp: Math.round(n.hp), st: n.state, tg: n.target, dropped: n.dropped })) : [];
        res = { ok: !!npcs, stats: npcs?.stats2(), list };
        break;
      }
      case 'clearNpcs': { const npcs = this.sim.npcs; let k = 0; if (npcs) for (const n of [...npcs.npcs.values()]) if (!n.persistent) { npcs.npcs.delete(n.id); npcs.grid.remove(n); k++; } res = { ok: true, removed: k }; break; }
      case 'timeWarp': { const sec = num(d.sec, 0); if (sec > 0 && sec <= 1800) { this.startedAt -= sec * 1000; res = { ok: true, elapsed: this.elapsedSec() }; } else res = { ok: false }; break; }
      case 'tile': { const tx = num(d.x, p.x), ty = num(d.y, p.y); res = { ok: true, t: this.world!.get(tx, ty) }; break; }
      // ---- Phase 3.5 QA: 고정 시드 특산품 보장 상자·지역 소속 건물·서버 지도 기준 도보 경로 (이동은 실제 키 입력) ----
      case 'qaSpecialty': res = typeof d.region === 'string' ? qaSpecialty(this.world!, d.region) : { ok: false }; break;
      case 'qaRegionBuildings': res = typeof d.region === 'string' ? { ok: true, list: qaRegionBuildings(this.world!, d.region, Array.isArray(d.types) ? d.types.filter((t): t is string => typeof t === 'string') : ['market', 'mart']) } : { ok: false }; break;
      case 'qaPath': {
        const me = this.sim.me(p.id) as { x: number; y: number } | null;
        if (!me) { res = { ok: false, msg: 'no char' }; break; }
        const vs = (this.sim as unknown as { core: { vehicles: Map<number, { def: unknown; st: { x: number; y: number; a: number } }> } }).core.vehicles;
        const obstacles = [...vs.values()].filter(v => Math.hypot(v.st.x - me.x, v.st.y - me.y) < 400).flatMap(v => bodyCircles(v.def as VehiclePhysDef, v.st.x, v.st.y, v.st.a));
        res = qaPath(this.world!, me.x, me.y, { x: num(d.x, me.x), y: num(d.y, me.y), box: d.box === true }, Math.max(10, Math.min(120, num(d.margin, 40))), 900_000, obstacles);
        break;
      }
      case 'qaMe': {
        const core = (this.sim as unknown as { core: { chars: Map<number, { x: number; y: number; vehicle: number | null; alive: boolean }> } }).core;
        const ch = core.chars.get(p.id);
        res = ch ? { ok: true, x: ch.x, y: ch.y, vehicle: ch.vehicle, alive: ch.alive, region: this.world!.regionIdAt(ch.x, ch.y) } : { ok: false };
        break;
      }
      // 순간이동: 테스트에서 길찾기 없이 대상 옆에 서기 위함. GameSim 공개 API 에 없어서 내부 상태를 직접 바꾼다(테스트 전용).
      case 'tp': case 'tpBehindWall': {
        const tx = num(d.x, p.x), ty = num(d.y, p.y);
        const behind = d.op === 'tpBehindWall';
        const maxR = num(d.r, behind ? 2.1 : 2.0);
        const w = this.world!;
        const get = (x: number, y: number) => w.get(x, y);
        let best: [number, number] | null = null, bd = 1e9;
        for (let yy = Math.floor(ty - 4); yy <= ty + 4; yy++) for (let xx = Math.floor(tx - 4); xx <= tx + 4; xx++) {
          const cx = xx + 0.5, cy = yy + 0.5;
          const dd = Math.hypot(cx - tx, cy - ty);
          if (dd > maxR || dd < 0.6) continue;
          if (blockedAt(get, cx, cy, PLAYER_RADIUS, 'walk')) continue;
          const clear = lineClear(get, cx, cy, tx, ty);
          if (behind ? clear : !clear) continue;
          if (dd < bd) { bd = dd; best = [cx, cy]; }
        }
        const core = (this.sim as unknown as { core: { chars: Map<number, { x: number; y: number; vehicle: number | null }> } }).core;
        const ch = core.chars.get(p.id);
        if (!best || !ch || ch.vehicle !== null) { res = { ok: false, msg: 'no spot' }; break; }
        ch.x = best[0]; ch.y = best[1];
        p.inputs = [];
        p.syncFrom(this.sim);
        res = { ok: true, x: best[0], y: best[1] };
        break;
      }
    }
    conn.send({ t: 'msg', kind: 'system', text: `[debug] ${JSON.stringify(res)}` });
  }

  input(conn: Conn, cmd: { seq: number; mx: number; my: number; run: boolean; aim: number; thr?: number; steer?: number; brake?: boolean }) {
    const p = this.playerOf(conn);
    if (!p || this.phase !== 'playing') return;
    p.pushInput(cmd);
  }

  chunks(conn: Conn, keys: number[]) {
    const p = this.playerOf(conn);
    if (!p || !this.world || this.phase !== 'playing') return;
    p.handleChunkRequest(this.world, keys);
  }

  chat(conn: Conn, ch: 'all' | 'near', raw: string) {
    const p = this.playerOf(conn);
    if (!p) return;
    const now = Date.now();
    if (now - p.lastChatAt < 500) return conn.send({ t: 'error', msg: '채팅을 너무 빠르게 보내고 있습니다.', code: 'chat_rate' });
    const text = cleanText(raw);
    if (!text) return;
    p.lastChatAt = now;
    if (ch === 'all' && this.sim?.disasters?.flags.comms) return conn.send({ t: 'error', msg: '통신망 마비로 전체 채팅을 쓸 수 없습니다. (근거리 채팅은 가능)', code: 'comms' });
    const msg: S2C = { t: 'msg', kind: 'chat', text, from: p.name, ch };
    for (const q of this.players.values()) {
      if (!q.conn) continue;
      if (ch === 'near') {
        // 로비/출생 전에는 근거리 채팅을 전체로 취급하지 않는다: 출생한 사람끼리 30타일 이내만
        if (!p.hasChar || !q.hasChar || Math.hypot(q.x - p.x, q.y - p.y) > NEAR_CHAT) continue;
      }
      q.conn.send(msg);
    }
  }

  systemMsg(text: string) {
    for (const p of this.players.values()) p.conn?.send({ t: 'msg', kind: 'system', text });
  }

  // ---------- 루프 ----------
  private tick() {
    const t0 = performance.now();
    this.tickStats.begin(t0);
    this.tickN++;
    const now = Date.now();
    if (this.phase === 'countdown') {
      if (now >= this.countdownEnd) this.beginPlaying();
      else if (this.tickN % TICK_HZ === 0) this.broadcastLobby();
    }
    if (this.phase === 'playing' && this.world && this.sim) {
      const w = this.world, sim = this.sim;
      const dt = 1 / TICK_HZ;
      for (const p of this.players.values()) if (p.connected) p.step(sim);
      sim.tick(dt);
      for (const p of this.players.values()) p.syncFrom(sim);
      this.routeEvents();
      if (this.tickN % SELF_EVERY_TICKS === 0) for (const p of this.players.values()) this.flushSelf(p, false);
      if (this.sim?.disasters) this.sim.disasters.director.lastTickMs = this.lastTickMs;
      const dirty = w.takeDirtyChunks();
      if (dirty.length) for (const p of this.players.values()) p.resendDirty(w, dirty);
      if (this.tickN % SNAPSHOT_EVERY === 0) this.sendSnapshots(now);
      if (this.tickN % MAP_EVERY_TICKS === 0) this.sendMap();
      if (this.tickN % TICK_HZ === 5) this.sendDisasters();
      if (this.elapsedSec() >= SESSION_LEN) this.end('세션 시간 30분이 종료되었습니다. (승리·패배 판정은 Phase 5에서 구현 예정)');
    }
    this.lastTickMs = performance.now() - t0;
    if (this.phase === 'playing') this.tickStats.end(this.lastTickMs);
  }

  private sendSnapshots(now: number) {
    this.tickStats.snap(performance.now());
    const w = this.world!;
    const el = this.elapsedSec();
    const day = ((el + DAY_LENGTH_SEC * 0.3) % DAY_LENGTH_SEC) / DAY_LENGTH_SEC;
    const sessLeft = Math.max(0, Math.ceil(SESSION_LEN - el));
    for (const p of this.players.values()) {
      if (!p.conn) continue;
      const sim = this.sim!;
      const ents = visibleEnts(p, this.players.values(), sim);
      if (p.hasChar) {
        // 정적 컨테이너('c')는 가까운 것만 (대역폭 절약: 조사 가능 거리 2.2타일, 화면 표시용으로 24타일이면 충분)
        const c2 = CONTAINER_VIEW * CONTAINER_VIEW;
        for (const e of sim.worldEntsNear(p.x, p.y, VIEW_RADIUS)) {
          if (e.k === 'c' && (e.x - p.x) ** 2 + (e.y - p.y) ** 2 > c2) continue;
          ents.push(e);
        }
      }
      const msg: S2C = { t: 'snap', time: Math.round(el * 100) / 100, sessLeft, day: Math.round(day * 1000) / 1000, ack: p.ack, me: p.meSnap(w, sim, now), ents };
      p.conn.send(msg);
    }
  }

  /** 본인 상태(self)·열린 상자(box) 변경분 전송. force=true 면 주기 제한 무시 */
  private flushSelf(p: Player, force: boolean) {
    if (!p.conn || !this.sim) return;
    const full = this.resendSelf?.has(p.id) ?? false;
    if (full) this.resendSelf!.delete(p.id);
    const now = Date.now();
    if (!force && !full && now - p.lastSelfAt < 190) return;
    const s = full ? this.sim.selfNow(p.id) : this.sim.takeSelf(p.id);
    if (full) this.sim.takeSelf(p.id); // dirty 플래그 소비
    if (s) { p.conn.send({ t: 'self', s }); p.lastSelfAt = now; }
    const b = this.sim.takeBox(p.id);
    if (b === 'closed') p.conn.send({ t: 'boxClosed' });
    else if (b) p.conn.send({ t: 'box', v: b });
  }

  /** GameSim 이벤트 라우팅: pid / 'all' / 근거리 */
  private routeEvents() {
    const evs = this.sim!.drainEvents();
    for (const ev of evs) {
      if (ev.to === 'all') { for (const q of this.players.values()) q.conn?.send(ev.msg); continue; }
      if (typeof ev.to === 'number') { this.players.get(ev.to)?.conn?.send(ev.msg); continue; }
      const { x, y, r } = ev.to.near;
      const r2 = r * r;
      for (const q of this.players.values()) {
        if (!q.conn || !q.hasChar) continue;
        if ((q.x - x) ** 2 + (q.y - y) ** 2 <= r2) q.conn.send(ev.msg);
      }
    }
  }

  private sendMap() {
    const w = this.world!;
    const regionCounts: Record<string, number> = {};
    const list: MapPlayer[] = [];
    for (const p of this.players.values()) {
      if (!p.spawned || !p.connected) continue;
      const rid = w.regionIdAt(p.x, p.y);
      if (rid) regionCounts[rid] = (regionCounts[rid] || 0) + 1;
      // TODO(Phase4): 일반 생존자는 도시/구역 단위로만, 파티원은 정확 좌표, 악명자는 구역+최근 확인 시각
      list.push({ id: p.id, n: p.name, x: Math.round(p.x), y: Math.round(p.y) });
    }
    // Phase 3 통신망 마비: 지도상 다른 생존자 위치가 끊긴다 (본인 위치만)
    const comms = !!this.sim?.disasters?.flags.comms;
    for (const p of this.players.values()) {
      if (!p.conn) continue;
      p.conn.send({ t: 'map', players: comms ? list.filter(q => q.id === p.id).map(q => ({ ...q, me: true })) : list.map(q => (q.id === p.id ? { ...q, me: true } : q)), regionCounts: comms ? {} : regionCounts });
    }
  }

  /** Phase 3 재난 상태 전송: 바뀐 경우에만 (재난 버전·경보 대상 변화), 지도 칸은 바뀐 재난만 */
  private sendDisasters() {
    const mgr = this.sim?.disasters;
    if (!mgr) return;
    const time = Math.round(this.elapsedSec() * 100) / 100;
    const risk = mgr.director.regionRisk();
    for (const p of this.players.values()) {
      if (!p.conn) continue;
      const al = mgr.alertsFor(p.x, p.y, p.hasChar);
      const alKey = al.join(',');
      if (p.dVer === mgr.ver && p.dAl === alKey) continue;
      p.dVer = mgr.ver; p.dAl = alKey;
      const list = mgr.list.map(d => { const send = p.dCver.get(d.id) !== d.cver; if (send) p.dCver.set(d.id, d.cver); return mgr.view(d, send); });
      p.conn.send({ t: 'disasters', time, list, al, flags: { ...mgr.flags }, news: mgr.news.slice(-12), risk });
    }
  }

  end(reason: string) {
    if (this.phase === 'ended') return;
    this.phase = 'ended';
    this.endedAt = Date.now();
    for (const p of this.players.values()) p.conn?.send({ t: 'sessionEnd', reason });
    this.broadcastLobby();
  }

  destroy() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (const p of this.players.values()) if (p.conn) { p.conn.room = null; }
  }
}
