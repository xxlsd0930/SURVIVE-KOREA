// MatchManager — 서버(방) 목록, 빠른 매칭, 생성/참가/퇴장, 정리.
import crypto from 'node:crypto';
import type { RoomInfo, RoomMode } from '../../shared/protocol';
import { Room } from './Room';
import type { Conn } from '../net/Conn';
import type { PersistenceManager } from '../persistence/PersistenceManager';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 혼동 문자(0,O,1,I) 제외
const MAX_ROOMS = Number(process.env.MAX_ROOMS) > 0 ? Number(process.env.MAX_ROOMS) : 12;
const EMPTY_TTL_MS = 2 * 60 * 1000;
const ENDED_TTL_MS = 60 * 1000;

export class MatchManager {
  rooms = new Map<string, Room>();
  private byCode = new Map<string, Room>();
  private cleanupTimer: NodeJS.Timeout;

  constructor(private db: PersistenceManager | null = null) {
    this.cleanupTimer = setInterval(() => this.cleanup(), 10_000);
  }

  list(): RoomInfo[] {
    return [...this.rooms.values()]
      .filter(r => r.isPublic && r.mode === 'multi' && r.phase !== 'ended')
      .map(r => r.info(false));
  }

  /** 대기 중인 공개 방에 참가, 없으면 새로 만든다 */
  quickMatch(conn: Conn): string | null {
    const cands = [...this.rooms.values()]
      .filter(r => r.isPublic && r.mode === 'multi' && (r.phase === 'lobby' || r.phase === 'generating') && r.slotsUsed() < r.max)
      .sort((a, b) => b.connectedCount() - a.connectedCount());
    if (cands.length) return this.join(conn, cands[0]);
    return this.create(conn, `${conn.profile!.name}의 서버`, 'multi', true);
  }

  create(conn: Conn, rawName: string, mode: RoomMode, isPublic: boolean): string | null {
    if (this.rooms.size >= MAX_ROOMS) return `서버가 가득 찼습니다 (최대 ${MAX_ROOMS}개). 잠시 후 다시 시도하세요.`;
    const name = rawName.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 30) || `${conn.profile!.name}의 서버`;
    const pub = mode === 'multi' ? isPublic : false;
    // 테스트·재현용 고정 시드 (SK_SEED=12345). 일반 실행에서는 설정하지 않으며 방마다 무작위 시드
    const fixedSeed = Number(process.env.SK_SEED);
    const room = new Room({ id: crypto.randomUUID().slice(0, 8), name, mode, isPublic: pub, code: this.newCode(), db: this.db, ...(Number.isInteger(fixedSeed) && fixedSeed > 0 ? { seed: fixedSeed } : {}) });
    this.rooms.set(room.id, room);
    this.byCode.set(room.code, room);
    room.start();
    console.log(`[match] 방 생성 ${room.id} "${room.name}" mode=${mode} public=${pub} code=${room.code} seed=${room.seed}`);
    return this.join(conn, room);
  }

  /** roomId 참가: 공개 방이거나 이미 소속된(재접속) 방만. 비공개 방은 code 필요 */
  joinById(conn: Conn, roomId: string): string | null {
    const room = this.rooms.get(roomId);
    if (!room) return '서버를 찾을 수 없습니다.';
    if (!room.isPublic && !room.hasGuest(conn.profile!.guestId)) return '비공개 서버입니다. 방 코드로 참가하세요.';
    return this.join(conn, room);
  }

  joinByCode(conn: Conn, code: string): string | null {
    const room = this.byCode.get(code.trim().toUpperCase());
    if (!room) return '방 코드가 올바르지 않습니다.';
    return this.join(conn, room);
  }

  private join(conn: Conn, room: Room): string | null {
    if (conn.room && conn.room !== room) conn.room.leave(conn);
    return room.attach(conn);
  }

  leave(conn: Conn) { conn.room?.leave(conn); conn.room = null; }
  disconnect(conn: Conn) { conn.room?.disconnect(conn); conn.room = null; }

  findResumeRoom(guestId: string): string | null {
    for (const r of this.rooms.values()) if (r.phase !== 'ended' && r.hasGuest(guestId)) return r.id;
    return null;
  }

  stats() {
    let players = 0, maxTick = 0;
    for (const r of this.rooms.values()) { players += r.connectedCount(); maxTick = Math.max(maxTick, r.lastTickMs); }
    // 방별 틱 분포 (lastTickMs 는 마지막 1틱 값 — 부하 판정에는 tick 분포를 쓴다)
    const tick = [...this.rooms.values()].filter(r => r.phase === 'playing').map(r => ({ room: r.id, players: r.connectedCount(), ...r.tickStats.summary(), p3: r.sim?.phase3Stats() ?? null }));
    return { rooms: this.rooms.size, players, maxTickMs: Math.round(maxTick * 100) / 100, lastTickMs: Math.round(maxTick * 100) / 100, tick };
  }

  private newCode(): string {
    for (;;) {
      let c = '';
      for (let i = 0; i < 6; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
      if (!this.byCode.has(c)) return c;
    }
  }

  private cleanup() {
    const now = Date.now();
    for (const r of this.rooms.values()) {
      const empty = r.connectedCount() === 0 && r.emptySince && now - r.emptySince > EMPTY_TTL_MS;
      const ended = r.phase === 'ended' && now - r.endedAt > ENDED_TTL_MS;
      if (empty || ended) {
        r.destroy();
        this.rooms.delete(r.id);
        this.byCode.delete(r.code);
        console.log(`[match] 방 정리 ${r.id} (${empty ? '빈 방' : '종료'})`);
      }
    }
  }

  shutdown() { clearInterval(this.cleanupTimer); for (const r of this.rooms.values()) r.destroy(); }
}
