// PlayerManager — 플레이어 상태, 입력 처리(서버 권한 이동), 청크 전송, 스냅샷 생성.
// Phase 2: 위치·이동의 주인은 GameSim. 여기서는 입력 큐·청크 구독·스냅샷 조립만 한다.
import { TICK_HZ, VIEW_RADIUS, CHUNK, CHUNKS_X, keyToChunk } from '../../shared/constants';
import type { EntSnap, MeSnap } from '../../shared/protocol';
import type { GameSim, SimInput } from '../game/GameSim';
import type { Conn } from '../net/Conn';
import type { World } from '../world/World';

export type InputCmd = SimInput;

/** 입력 큐 최대 길이 (ARCHITECTURE 5절: 6개 이상이면 오래된 것부터 버림) */
export const MAX_INPUT_QUEUE = 6;
/** 플레이어 위치 기준 청크 요청 허용 거리 (청크 단위, 체비쇼프) */
export const MAX_CHUNK_DIST = 12;

export class Player {
  conn: Conn | null = null;
  connected = false;
  ready = false;
  spawned = false;
  x = 0; y = 0; a = 0; m: 0 | 1 | 2 = 0;
  region: string | null = null;
  inputs: InputCmd[] = [];
  ack = 0;
  protectUntil = 0;
  sentChunks = new Map<number, number>(); // key → 보낸 버전
  /** Phase 3: 청크별 마지막 전송 시각 — 클라이언트가 메모리 상한으로 버린 청크를 다시 요청하면 (2초 간격 제한) 재전송 */
  private sentAt = new Map<number, number>();
  lastChatAt = 0;
  disconnectedAt = 0;
  droppedInputs = 0;
  idleTicks = 0;
  hasChar = false; // GameSim 에 캐릭터 존재 (사망 대기 포함)
  alive = false;
  lastSelfAt = 0;
  // ---- Phase 3 재난 동기화 (새 연결이면 Room.attach 가 초기화) ----
  dVer = -1; dAl = ''; dCver = new Map<number, number>();

  constructor(public id: number, public guestId: string, public name: string) {}

  pushInput(cmd: InputCmd) {
    this.inputs.push(cmd);
    while (this.inputs.length > MAX_INPUT_QUEUE) { this.inputs.shift(); this.droppedInputs++; }
  }

  /** 틱마다 입력 1개 처리 → GameSim 에 위임 (ack 은 처리한 seq) */
  step(sim: GameSim) {
    const cmd = this.inputs.shift();
    if (!cmd) { this.idleTicks++; if (this.idleTicks > 2 && this.spawned) sim.applyInput(this.id, IDLE, 1 / TICK_HZ); return; }
    this.idleTicks = 0;
    this.ack = cmd.seq;
    if (!sim.hasCharacter(this.id)) return;
    let { mx, my } = cmd;
    const len = Math.hypot(mx, my);
    if (len > 1) { mx /= len; my /= len; } // 속도 조작 방지 (GameSim 도 재확인)
    sim.applyInput(this.id, { ...cmd, mx, my }, 1 / TICK_HZ);
  }

  /** GameSim 상태로 캐시(위치·출생 여부) 갱신 — 지도·채팅·출생점 회피용 */
  syncFrom(sim: GameSim) {
    const me = sim.me(this.id);
    if (!me) { this.spawned = false; this.hasChar = false; this.alive = false; return; }
    this.x = me.x; this.y = me.y;
    this.spawned = me.alive !== false;
    this.hasChar = true;
    this.alive = me.alive !== false;
  }

  meSnap(world: World, sim: GameSim, _now: number): MeSnap {
    const m = sim.me(this.id);
    const base: MeSnap = {
      id: this.id, spawned: this.spawned, x: this.x, y: this.y,
      region: this.hasChar ? world.placeName(this.x, this.y) : null,
      // Phase 4: 출생 보호는 방 서버 시간(GameSim) 기준 — PvP 판정과 HUD 가 같은 값을 쓴다
      protect: Math.ceil(sim.protectLeft(this.id)),
    };
    if (m) Object.assign(base, { alive: m.alive, st: m.st, sm: m.sm, cr: m.cr, veh: m.veh ?? null });
    return base;
  }

  /** 청크 요청 처리 — 범위·거리 검사 후 아직 안 보낸(혹은 바뀐) 청크만 전송 */
  handleChunkRequest(world: World, keys: number[]) {
    if (!this.conn || !this.hasChar) return;
    const pcx = Math.floor(this.x / CHUNK), pcy = Math.floor(this.y / CHUNK);
    for (const k of keys) {
      const [cx, cy] = keyToChunk(k);
      if (Math.max(Math.abs(cx - pcx), Math.abs(cy - pcy)) > MAX_CHUNK_DIST) continue;
      const v = world.chunkVersion(k);
      const now = Date.now();
      if (this.sentChunks.get(k) === v && now - (this.sentAt.get(k) ?? 0) < 2000) continue;
      this.sentChunks.set(k, v); this.sentAt.set(k, now);
      this.conn.send({ t: 'chunk', k, d: world.encodeChunk(k), v });
    }
  }

  /** 지형이 바뀐 청크 중 이미 받은 것만 재전송 */
  resendDirty(world: World, dirty: number[]) {
    if (!this.conn) return;
    for (const k of dirty) {
      if (!this.sentChunks.has(k)) continue;
      const v = world.chunkVersion(k);
      if (this.sentChunks.get(k) === v) continue; // 같은 틱 안의 중복 dirty
      this.sentChunks.set(k, v); this.sentAt.set(k, Date.now());
      this.conn.send({ t: 'chunk', k, d: world.encodeChunk(k), v });
    }
  }
}

/** VIEW_RADIUS 안의 다른 (접속 중·캐릭터 보유) 플레이어 외형 — GameSim.playerView + 닉네임 */
export function visibleEnts(self: Player, players: Iterable<Player>, sim: GameSim): EntSnap[] {
  const out: EntSnap[] = [];
  if (!self.hasChar) return out;
  const r2 = VIEW_RADIUS * VIEW_RADIUS;
  for (const p of players) {
    if (p === self || !p.hasChar || !p.connected) continue;
    const dx = p.x - self.x, dy = p.y - self.y;
    if (dx * dx + dy * dy > r2) continue;
    const v = sim.playerView(p.id);
    if (v) out.push({ ...v, n: p.name } as EntSnap);
  }
  return out;
}

const IDLE: SimInput = { seq: 0, mx: 0, my: 0, run: false, aim: 0 };
void CHUNKS_X;
