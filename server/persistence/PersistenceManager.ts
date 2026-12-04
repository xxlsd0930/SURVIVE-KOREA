// PersistenceManager — 영구 저장소 (node:sqlite).
// Phase 1: 게스트 계정(guestId, guestKey, name).
// Phase 4: 버전형 마이그레이션(PRAGMA user_version + schema_migrations 기록), 계정 영구 악명, 범죄 원장, 수배·현상금 계약·수락·지급.
// 계정 키는 guestId 뿐이다 (닉네임·방 내부 플레이어 번호는 키가 아님). guestKey 는 본인 확인에만 쓰며 공개 응답·목록·로그에 넣지 않는다.
// 한계: 게스트 계정은 브라우저 localStorage 의 guestId/guestKey 로 식별된다. 다른 브라우저에서는 복구 코드(guestId.guestKey)로 같은 계정을 이어 쓴다.
//       자격 증명을 잃고 새로 만든 계정은 이전 계정과 자동으로 연결되지 않는다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Profile } from '../../shared/protocol';

// node:sqlite 는 실험 기능이라 require 시 경고가 출력된다. (실행 시 --no-warnings 권장)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');

const NAME_RE = /^[가-힣ㄱ-ㅎㅏ-ㅣA-Za-z0-9_]{2,12}$/;

/** 닉네임 검증. 유효하면 정리된 이름, 아니면 null */
export function validName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const n = raw.trim();
  return NAME_RE.test(n) ? n : null;
}

/** 스키마 마이그레이션. 순서대로 한 번씩, 각각 트랜잭션 안에서 적용한다. 이미 적용된 버전은 건너뛴다 (재실행 안전) */
export const MIGRATIONS: { v: number; name: string; sql: string }[] = [
  {
    v: 1, name: 'profiles',
    sql: `CREATE TABLE IF NOT EXISTS profiles (
        guest_id   TEXT PRIMARY KEY,
        guest_key  TEXT NOT NULL,
        name       TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_seen  INTEGER NOT NULL
      );`,
  },
  {
    v: 2, name: 'phase4 justice: 악명·범죄 원장·수배·현상금',
    sql: `
      CREATE TABLE account_justice (
        account_id         TEXT PRIMARY KEY REFERENCES profiles(guest_id),
        notorious          INTEGER NOT NULL DEFAULT 0 CHECK (notorious IN (0, 1)),
        notorious_at       INTEGER,
        notorious_incident TEXT,
        illegal_kills      INTEGER NOT NULL DEFAULT 0,
        illegal_hits       INTEGER NOT NULL DEFAULT 0,
        npc_collisions     INTEGER NOT NULL DEFAULT 0,
        bounty_points      INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE crimes (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        incident_id   TEXT NOT NULL UNIQUE,
        room_id       TEXT NOT NULL,
        kind          TEXT NOT NULL CHECK (kind IN ('illegal_hit', 'illegal_kill', 'npc_collision')),
        offender      TEXT NOT NULL,
        victim        TEXT,
        offender_life INTEGER,
        victim_life   INTEGER,
        cause         TEXT NOT NULL,
        basis         TEXT NOT NULL,
        damage        REAL,
        place         TEXT,
        game_time     REAL,
        at            INTEGER NOT NULL
      );
      CREATE INDEX crimes_offender ON crimes (offender, at);
      CREATE TABLE wanted (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        room_id     TEXT NOT NULL,
        account_id  TEXT NOT NULL,
        incident_id TEXT NOT NULL UNIQUE,
        started_at  INTEGER NOT NULL,
        expires_at  INTEGER NOT NULL,
        ended_at    INTEGER,
        end_reason  TEXT
      );
      CREATE UNIQUE INDEX wanted_active ON wanted (room_id, account_id) WHERE ended_at IS NULL;
      CREATE TABLE contracts (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        wanted_id  INTEGER NOT NULL UNIQUE REFERENCES wanted(id),
        room_id    TEXT NOT NULL,
        target     TEXT NOT NULL,
        reward     INTEGER NOT NULL,
        status     TEXT NOT NULL CHECK (status IN ('open', 'paid', 'expired', 'cancelled')),
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        closed_at  INTEGER,
        close_reason TEXT
      );
      CREATE TABLE contract_accepts (
        contract_id INTEGER NOT NULL REFERENCES contracts(id),
        hunter      TEXT NOT NULL,
        accepted_at INTEGER NOT NULL,
        PRIMARY KEY (contract_id, hunter)
      );
      CREATE TABLE payouts (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        contract_id INTEGER NOT NULL UNIQUE REFERENCES contracts(id),
        incident_id TEXT NOT NULL UNIQUE,
        hunter      TEXT NOT NULL,
        target      TEXT NOT NULL,
        amount      INTEGER NOT NULL,
        status      TEXT NOT NULL CHECK (status IN ('credited')),
        at          INTEGER NOT NULL
      );
      CREATE INDEX payouts_pair ON payouts (hunter, target, at);
    `,
  },
  {
    v: 3, name: 'phase5 결과: 세션 결과·참가자 기록·계정 전적·업적',
    sql: `
      CREATE TABLE match_results (
        session_id    TEXT PRIMARY KEY,
        room_id       TEXT NOT NULL,
        mode          TEXT NOT NULL,
        outcome       TEXT NOT NULL CHECK (outcome IN ('victory', 'defeat')),
        reason        TEXT,
        test          INTEGER NOT NULL DEFAULT 0 CHECK (test IN (0, 1)),
        practice      INTEGER NOT NULL DEFAULT 0 CHECK (practice IN (0, 1)),
        started_at    INTEGER,
        ended_at      INTEGER NOT NULL,
        duration_sec  REAL,
        participants  INTEGER NOT NULL DEFAULT 0,
        survivors     INTEGER NOT NULL DEFAULT 0,
        boss_defeated INTEGER NOT NULL DEFAULT 0,
        boss_hp_pct   REAL,
        button_by     TEXT,
        disasters     INTEGER,
        npc_kills     INTEGER,
        summary       TEXT
      );
      CREATE TABLE match_players (
        session_id TEXT NOT NULL REFERENCES match_results(session_id),
        account_id TEXT NOT NULL,
        name       TEXT,
        winner     INTEGER NOT NULL CHECK (winner IN (0, 1)),
        alive      INTEGER NOT NULL,
        notorious  INTEGER NOT NULL DEFAULT 0,
        score      INTEGER,
        boss_dmg   REAL,
        device_ops INTEGER,
        heal       REAL,
        deaths     INTEGER,
        button     INTEGER NOT NULL DEFAULT 0,
        contrib    TEXT,
        awards     TEXT,
        PRIMARY KEY (session_id, account_id)
      );
      CREATE INDEX match_players_account ON match_players (account_id);
      CREATE TABLE account_stats (
        account_id TEXT PRIMARY KEY,
        games      INTEGER NOT NULL DEFAULT 0,
        wins       INTEGER NOT NULL DEFAULT 0,
        losses     INTEGER NOT NULL DEFAULT 0,
        boss_kills INTEGER NOT NULL DEFAULT 0,
        buttons    INTEGER NOT NULL DEFAULT 0,
        test_games INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER
      );
      CREATE TABLE achievements (
        account_id TEXT NOT NULL,
        ach_id     TEXT NOT NULL,
        session_id TEXT NOT NULL,
        at         INTEGER NOT NULL,
        PRIMARY KEY (account_id, ach_id)
      );
    `,
  },
];
export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].v;

export type CrimeKind = 'illegal_hit' | 'illegal_kill' | 'npc_collision';
export interface CrimeRow {
  incidentId: string; roomId: string; kind: CrimeKind; offender: string; victim: string | null;
  offenderLife: number | null; victimLife: number | null; cause: string; basis: string; damage: number | null; place: string | null; gameTime: number | null; at: number;
}
export interface JusticeView { notorious: boolean; notoriousAt: number | null; illegalKills: number; illegalHits: number; npcCollisions: number; points: number }
export interface ContractRow { id: number; wantedId: number; roomId: string; target: string; reward: number; status: string; createdAt: number; expiresAt: number; closedAt: number | null; closeReason: string | null }

/** 트랜잭션 장애 주입 (테스트 전용) — 지급/결과 기록 INSERT 직후 예외를 던져 롤백을 검증한다 */
export const faults = { payoutAfterInsert: false, matchAfterInsert: false };

/** Phase 5 세션 결과 저장 입력 */
export interface MatchSave {
  sessionId: string; roomId: string; mode: string; outcome: 'victory' | 'defeat'; reason: string; test: boolean; practice: boolean;
  startedAt: number; endedAt: number; durationSec: number; participants: number; survivors: number; bossDefeated: boolean; bossHpPct: number | null;
  buttonBy: string | null; disasters: number; npcKills: number; summary: string;
  players: { account: string; name: string; winner: boolean; alive: boolean; notorious: boolean; score: number; bossDmg: number; deviceOps: number; heal: number; deaths: number;
    button: boolean; bossKill: boolean; contrib: string; awards: string; achievements: string[] }[];
}
export interface AccountRecord { games: number; wins: number; losses: number; bossKills: number; buttons: number; testGames: number }

export class PersistenceManager {
  private db: InstanceType<typeof DatabaseSync>;
  /** 이번 시작에서 적용한 마이그레이션 버전 목록 */
  readonly applied: number[] = [];

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;'); // 저널 모드는 기본값(DELETE) 유지 — 파일 하나만 복사하면 백업·복원된다
    this.migrate();
  }

  // ---------------------------------------------------------------- 마이그레이션
  schemaVersion(): number { return (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version; }

  private migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL);');
    let cur = this.schemaVersion();
    // Phase 1~3.5 DB(user_version 0)에 profiles 가 이미 있으면 v1 은 IF NOT EXISTS 로 그대로 통과한다
    for (const m of MIGRATIONS) {
      if (m.v <= cur) continue;
      this.tx(() => {
        this.db.exec(m.sql);
        this.db.prepare('INSERT OR REPLACE INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(m.v, m.name, Date.now());
        this.db.exec(`PRAGMA user_version = ${m.v}`);
      });
      this.applied.push(m.v);
      cur = m.v;
    }
  }

  /** 트랜잭션 (BEGIN IMMEDIATE — 쓰기 잠금 선점). 예외 시 롤백 후 다시 던진다 */
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); this.db.exec('COMMIT'); return r; } catch (e) { try { this.db.exec('ROLLBACK'); } catch { /* 이미 롤백 */ } throw e; }
  }

  // ---------------------------------------------------------------- 계정
  /** hello 처리: id+key 가 맞으면 기존 프로필, 아니면 새로 발급. recover=true 면 불일치 시 새로 만들지 않고 null */
  hello(name: string, guestId?: string, guestKey?: string, recover = false): Profile | null {
    const now = Date.now();
    if (guestId && guestKey) {
      const row = this.db.prepare('SELECT guest_id, guest_key, name FROM profiles WHERE guest_id = ?').get(guestId) as
        | { guest_id: string; guest_key: string; name: string } | undefined;
      if (row && timingSafeEq(row.guest_key, guestKey)) {
        const nm = recover ? row.name : name; // 복구는 계정의 기존 닉네임을 유지
        this.db.prepare('UPDATE profiles SET name = ?, last_seen = ? WHERE guest_id = ?').run(nm, now, guestId);
        return { guestId: row.guest_id, guestKey: row.guest_key, name: nm };
      }
    }
    if (recover) return null;
    const id = crypto.randomUUID();
    const key = crypto.randomBytes(24).toString('base64url');
    this.db.prepare('INSERT INTO profiles (guest_id, guest_key, name, created_at, last_seen) VALUES (?, ?, ?, ?, ?)').run(id, key, name, now, now);
    return { guestId: id, guestKey: key, name };
  }

  /** 복구 시 기존 닉네임 (이름 칸이 비어 있을 때 사용) */
  nameOf(guestId: string): string | null {
    const r = this.db.prepare('SELECT name FROM profiles WHERE guest_id = ?').get(guestId) as { name: string } | undefined;
    return r?.name ?? null;
  }

  setName(guestId: string, name: string) {
    this.db.prepare('UPDATE profiles SET name = ?, last_seen = ? WHERE guest_id = ?').run(name, Date.now(), guestId);
  }

  profileCount(): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM profiles').get() as { c: number }).c;
  }

  // ---------------------------------------------------------------- 악명·범죄
  private ensureJustice(account: string) {
    this.db.prepare('INSERT OR IGNORE INTO account_justice (account_id) VALUES (?)').run(account);
  }

  justice(account: string): JusticeView {
    const r = this.db.prepare('SELECT notorious, notorious_at, illegal_kills, illegal_hits, npc_collisions, bounty_points FROM account_justice WHERE account_id = ?').get(account) as
      | { notorious: number; notorious_at: number | null; illegal_kills: number; illegal_hits: number; npc_collisions: number; bounty_points: number } | undefined;
    if (!r) return { notorious: false, notoriousAt: null, illegalKills: 0, illegalHits: 0, npcCollisions: 0, points: 0 };
    return { notorious: r.notorious === 1, notoriousAt: r.notorious_at, illegalKills: r.illegal_kills, illegalHits: r.illegal_hits, npcCollisions: r.npc_collisions, points: r.bounty_points };
  }

  isNotorious(account: string): boolean {
    const r = this.db.prepare('SELECT notorious FROM account_justice WHERE account_id = ?').get(account) as { notorious: number } | undefined;
    return r?.notorious === 1;
  }

  /**
   * 범죄 기록 (사건 ID 고유 — 같은 사건 재기록은 무시). 불법 살해면 같은 트랜잭션에서 영구 악명 플래그를 세운다.
   * 반환: inserted(새 기록), firstNotorious(이번 기록으로 처음 악명이 됨)
   */
  recordCrime(c: CrimeRow): { inserted: boolean; firstNotorious: boolean } {
    return this.tx(() => {
      const ins = this.db.prepare(`INSERT OR IGNORE INTO crimes (incident_id, room_id, kind, offender, victim, offender_life, victim_life, cause, basis, damage, place, game_time, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(c.incidentId, c.roomId, c.kind, c.offender, c.victim, c.offenderLife, c.victimLife, c.cause, c.basis, c.damage, c.place, c.gameTime, c.at);
      if (Number(ins.changes) === 0) return { inserted: false, firstNotorious: false };
      this.ensureJustice(c.offender);
      const col = c.kind === 'illegal_kill' ? 'illegal_kills' : c.kind === 'illegal_hit' ? 'illegal_hits' : 'npc_collisions';
      this.db.prepare(`UPDATE account_justice SET ${col} = ${col} + 1 WHERE account_id = ?`).run(c.offender);
      let first = false;
      if (c.kind === 'illegal_kill') {
        const u = this.db.prepare('UPDATE account_justice SET notorious = 1, notorious_at = ?, notorious_incident = ? WHERE account_id = ? AND notorious = 0').run(c.at, c.incidentId, c.offender);
        first = Number(u.changes) > 0;
      }
      return { inserted: true, firstNotorious: first };
    });
  }

  crimesOf(account: string, limit = 20): { incidentId: string; kind: CrimeKind; victimName: string | null; cause: string; basis: string; place: string | null; at: number }[] {
    const rows = this.db.prepare(`SELECT c.incident_id, c.kind, p.name AS vname, c.cause, c.basis, c.place, c.at FROM crimes c LEFT JOIN profiles p ON p.guest_id = c.victim
      WHERE c.offender = ? ORDER BY c.at DESC, c.id DESC LIMIT ?`).all(account, limit) as { incident_id: string; kind: CrimeKind; vname: string | null; cause: string; basis: string; place: string | null; at: number }[];
    return rows.map(r => ({ incidentId: r.incident_id, kind: r.kind, victimName: r.vname, cause: r.cause, basis: r.basis, place: r.place, at: r.at }));
  }

  crimeCount(): number { return (this.db.prepare('SELECT COUNT(*) AS c FROM crimes').get() as { c: number }).c; }

  // ---------------------------------------------------------------- 수배·계약
  /**
   * 수배 발행 또는 연장 (불법 살해 1건마다). 같은 방·계정의 진행 중 수배가 있으면 만료를 늘리고 계약 보상을 더한다.
   * 서버 발행 계약은 수배 1건당 정확히 1개 (wanted_id UNIQUE).
   */
  openWanted(roomId: string, account: string, incidentId: string, now: number, durMs: number, reward: number, contractMs: number): { wantedId: number; contractId: number; extended: boolean } {
    return this.tx(() => {
      const cur = this.db.prepare('SELECT id FROM wanted WHERE room_id = ? AND account_id = ? AND ended_at IS NULL').get(roomId, account) as { id: number } | undefined;
      if (cur) {
        this.db.prepare('UPDATE wanted SET expires_at = MAX(expires_at, ?) WHERE id = ?').run(now + durMs, cur.id);
        this.db.prepare("UPDATE contracts SET reward = reward + ?, expires_at = MAX(expires_at, ?) WHERE wanted_id = ? AND status = 'open'").run(reward, now + contractMs, cur.id);
        const ct = this.db.prepare('SELECT id FROM contracts WHERE wanted_id = ?').get(cur.id) as { id: number };
        return { wantedId: cur.id, contractId: ct.id, extended: true };
      }
      const w = this.db.prepare('INSERT INTO wanted (room_id, account_id, incident_id, started_at, expires_at) VALUES (?, ?, ?, ?, ?)').run(roomId, account, incidentId, now, now + durMs);
      const wantedId = Number(w.lastInsertRowid);
      const ct = this.db.prepare("INSERT INTO contracts (wanted_id, room_id, target, reward, status, created_at, expires_at) VALUES (?, ?, ?, ?, 'open', ?, ?)").run(wantedId, roomId, account, reward, now, now + contractMs);
      return { wantedId, contractId: Number(ct.lastInsertRowid), extended: false };
    });
  }

  /** 수배 종료 + 열린 계약 종료 (사망·만료·방 종료·서버 재시작). 반환: 종료한 수배 수 */
  endWanted(roomId: string, account: string, reason: string, now: number, contractStatus: 'expired' | 'cancelled' = 'cancelled'): number {
    return this.tx(() => {
      const ws = this.db.prepare('SELECT id FROM wanted WHERE room_id = ? AND account_id = ? AND ended_at IS NULL').all(roomId, account) as { id: number }[];
      for (const w of ws) {
        this.db.prepare('UPDATE wanted SET ended_at = ?, end_reason = ? WHERE id = ?').run(now, reason, w.id);
        this.db.prepare("UPDATE contracts SET status = ?, closed_at = ?, close_reason = ? WHERE wanted_id = ? AND status = 'open'").run(contractStatus, now, reason, w.id);
      }
      return ws.length;
    });
  }

  /** 방 전체의 진행 중 수배·계약 종료 (방 종료) */
  endRoom(roomId: string, reason: string, now: number): number {
    return this.tx(() => {
      const n = Number(this.db.prepare('UPDATE wanted SET ended_at = ?, end_reason = ? WHERE room_id = ? AND ended_at IS NULL').run(now, reason, roomId).changes);
      this.db.prepare("UPDATE contracts SET status = 'cancelled', closed_at = ?, close_reason = ? WHERE room_id = ? AND status = 'open'").run(now, reason, roomId);
      return n;
    });
  }

  /** 서버 시작 시: 이전 실행의 방은 모두 사라졌으므로 진행 중 수배·열린 계약을 닫는다 (악명·범죄 기록·지급은 유지) */
  closeStale(reason: string, now: number): { wanted: number; contracts: number } {
    return this.tx(() => {
      const w = Number(this.db.prepare('UPDATE wanted SET ended_at = ?, end_reason = ? WHERE ended_at IS NULL').run(now, reason).changes);
      const c = Number(this.db.prepare("UPDATE contracts SET status = 'cancelled', closed_at = ?, close_reason = ? WHERE status = 'open'").run(now, reason).changes);
      return { wanted: w, contracts: c };
    });
  }

  contract(id: number): ContractRow | null {
    const r = this.db.prepare('SELECT * FROM contracts WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? rowContract(r) : null;
  }

  contractsOfRoom(roomId: string): ContractRow[] {
    return (this.db.prepare('SELECT * FROM contracts WHERE room_id = ? ORDER BY id DESC LIMIT 50').all(roomId) as Record<string, unknown>[]).map(rowContract);
  }

  acceptsOf(contractId: number): string[] {
    return (this.db.prepare('SELECT hunter FROM contract_accepts WHERE contract_id = ?').all(contractId) as { hunter: string }[]).map(r => r.hunter);
  }

  /** 계약 수락 (DB 단 검사: 존재·열림·만료·자기 계정·중복). 방 단 검사(파티·이전 파티·쌍 제한)는 호출자가 먼저 한다 */
  acceptContract(contractId: number, hunter: string, now: number): { ok: boolean; msg?: string } {
    return this.tx(() => {
      const c = this.contract(contractId);
      if (!c) return { ok: false, msg: '없는 계약입니다' };
      if (c.status !== 'open') return { ok: false, msg: '종료된 계약입니다' };
      if (c.expiresAt <= now) return { ok: false, msg: '만료된 계약입니다' };
      if (c.target === hunter) return { ok: false, msg: '자기 자신에게 걸린 현상금은 수락할 수 없습니다' };
      const r = this.db.prepare('INSERT OR IGNORE INTO contract_accepts (contract_id, hunter, accepted_at) VALUES (?, ?, ?)').run(contractId, hunter, now);
      if (Number(r.changes) === 0) return { ok: false, msg: '이미 수락한 계약입니다' };
      return { ok: true };
    });
  }

  /** (hunter, target) 쌍의 최근 지급 수 — 반복 계정 쌍 농사 방지 */
  pairPayouts(hunter: string, target: string, sinceMs: number): number {
    return (this.db.prepare('SELECT COUNT(*) AS c FROM payouts WHERE hunter = ? AND target = ? AND at >= ?').get(hunter, target, sinceMs) as { c: number }).c;
  }

  /**
   * 현상금 지급 — 유효한 처치와 지급을 한 트랜잭션으로 묶는다.
   * 계약 열림·만료·수락·자기 계정·쌍 제한을 다시 확인하고, payouts(contract_id UNIQUE, incident_id UNIQUE)로 중복 청구를 막는다.
   * 같은 트랜잭션에서 계약 paid, 수배 종료, 헌터 포인트 적립. 중간 실패 시 전부 롤백(누락·중복 없음).
   */
  claimBounty(a: { contractId: number; hunter: string; target: string; incidentId: string; now: number; pairWindowMs: number; pairMax: number }): { ok: boolean; msg?: string; amount?: number } {
    return this.tx(() => {
      const c = this.contract(a.contractId);
      if (!c) return { ok: false, msg: 'no_contract' };
      if (c.target !== a.target) return { ok: false, msg: 'target_mismatch' };
      if (c.status !== 'open') return { ok: false, msg: `contract_${c.status}` };
      if (c.expiresAt <= a.now) return { ok: false, msg: 'contract_expired' };
      if (a.hunter === a.target) return { ok: false, msg: 'self' };
      const acc = this.db.prepare('SELECT 1 FROM contract_accepts WHERE contract_id = ? AND hunter = ?').get(a.contractId, a.hunter);
      if (!acc) return { ok: false, msg: 'not_accepted' };
      if (this.pairPayouts(a.hunter, a.target, a.now - a.pairWindowMs) >= a.pairMax) return { ok: false, msg: 'pair_limit' };
      const ins = this.db.prepare("INSERT OR IGNORE INTO payouts (contract_id, incident_id, hunter, target, amount, status, at) VALUES (?, ?, ?, ?, ?, 'credited', ?)").run(a.contractId, a.incidentId, a.hunter, a.target, c.reward, a.now);
      if (Number(ins.changes) === 0) return { ok: false, msg: 'duplicate' };
      if (faults.payoutAfterInsert) throw new Error('fault injected: payoutAfterInsert');
      this.db.prepare("UPDATE contracts SET status = 'paid', closed_at = ?, close_reason = 'bounty_kill' WHERE id = ?").run(a.now, a.contractId);
      this.db.prepare("UPDATE wanted SET ended_at = ?, end_reason = 'bounty_kill' WHERE id = ? AND ended_at IS NULL").run(a.now, c.wantedId);
      this.ensureJustice(a.hunter);
      this.db.prepare('UPDATE account_justice SET bounty_points = bounty_points + ? WHERE account_id = ?').run(c.reward, a.hunter);
      return { ok: true, amount: c.reward };
    });
  }

  payoutsOf(account: string, limit = 10): { contractId: number; targetName: string | null; amount: number; at: number }[] {
    return (this.db.prepare('SELECT y.contract_id, p.name AS tname, y.amount, y.at FROM payouts y LEFT JOIN profiles p ON p.guest_id = y.target WHERE y.hunter = ? ORDER BY y.at DESC LIMIT ?').all(account, limit) as { contract_id: number; tname: string | null; amount: number; at: number }[])
      .map(r => ({ contractId: r.contract_id, targetName: r.tname, amount: r.amount, at: r.at }));
  }

  payoutCount(): number { return (this.db.prepare('SELECT COUNT(*) AS c FROM payouts').get() as { c: number }).c; }

  /** 운영 점검용 일관성 검사: paid 계약 = 지급 1건, 지급 합 = 포인트 합 */
  integrity(): { paidWithoutPayout: number; payoutWithoutPaid: number; pointsSum: number; payoutSum: number } {
    const q = (sql: string) => (this.db.prepare(sql).get() as { c: number | null }).c ?? 0;
    return {
      paidWithoutPayout: q("SELECT COUNT(*) AS c FROM contracts c WHERE c.status = 'paid' AND NOT EXISTS (SELECT 1 FROM payouts y WHERE y.contract_id = c.id)"),
      payoutWithoutPaid: q("SELECT COUNT(*) AS c FROM payouts y JOIN contracts c ON c.id = y.contract_id WHERE c.status <> 'paid'"),
      pointsSum: q('SELECT SUM(bounty_points) AS c FROM account_justice'),
      payoutSum: q('SELECT SUM(amount) AS c FROM payouts'),
    };
  }

  // ---------------------------------------------------------------- Phase 5 결과·전적·업적
  /**
   * 세션 결과 저장 — 한 트랜잭션. match_results(session_id PK) 가 이미 있으면 아무것도 바꾸지 않고 dup (재전송·재처리에도 전적·업적 중복 증가 없음).
   * 일반 전적·업적은 test=0 이고 practice=0 인 세션만. 개발 테스트·연습은 결과 행과 test_games 만 기록.
   * 반환: newAch = 이번 저장으로 처음 얻은 업적 (계정별)
   */
  saveMatch(m: MatchSave): { status: 'ok' | 'dup'; newAch: Record<string, string[]> } {
    return this.tx(() => {
      const ins = this.db.prepare(`INSERT OR IGNORE INTO match_results (session_id, room_id, mode, outcome, reason, test, practice, started_at, ended_at, duration_sec, participants, survivors, boss_defeated, boss_hp_pct, button_by, disasters, npc_kills, summary)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(m.sessionId, m.roomId, m.mode, m.outcome, m.reason, m.test ? 1 : 0, m.practice ? 1 : 0, m.startedAt, m.endedAt, m.durationSec,
        m.participants, m.survivors, m.bossDefeated ? 1 : 0, m.bossHpPct, m.buttonBy, m.disasters, m.npcKills, m.summary);
      if (Number(ins.changes) === 0) return { status: 'dup' as const, newAch: {} };
      if (faults.matchAfterInsert) throw new Error('fault: matchAfterInsert');
      const counted = !m.test && !m.practice;
      const newAch: Record<string, string[]> = {};
      const now = m.endedAt;
      for (const p of m.players) {
        const r = this.db.prepare(`INSERT OR IGNORE INTO match_players (session_id, account_id, name, winner, alive, notorious, score, boss_dmg, device_ops, heal, deaths, button, contrib, awards)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(m.sessionId, p.account, p.name, p.winner ? 1 : 0, p.alive ? 1 : 0, p.notorious ? 1 : 0, p.score, p.bossDmg, p.deviceOps, p.heal, p.deaths, p.button ? 1 : 0, p.contrib, p.awards);
        if (Number(r.changes) === 0) continue; // 같은 세션 같은 계정 — 한 번만
        this.db.prepare('INSERT OR IGNORE INTO account_stats (account_id) VALUES (?)').run(p.account);
        if (counted) {
          this.db.prepare(`UPDATE account_stats SET games = games + 1, wins = wins + ?, losses = losses + ?, boss_kills = boss_kills + ?, buttons = buttons + ?, updated_at = ? WHERE account_id = ?`)
            .run(p.winner ? 1 : 0, m.outcome === 'defeat' ? 1 : 0, p.bossKill ? 1 : 0, p.button ? 1 : 0, now, p.account);
          for (const a of p.achievements) {
            const ar = this.db.prepare('INSERT OR IGNORE INTO achievements (account_id, ach_id, session_id, at) VALUES (?, ?, ?, ?)').run(p.account, a, m.sessionId, now);
            if (Number(ar.changes) > 0) (newAch[p.account] ??= []).push(a);
          }
        } else {
          this.db.prepare('UPDATE account_stats SET test_games = test_games + 1, updated_at = ? WHERE account_id = ?').run(now, p.account);
        }
      }
      return { status: 'ok' as const, newAch };
    });
  }
  matchExists(sessionId: string): boolean { return !!this.db.prepare('SELECT 1 FROM match_results WHERE session_id = ?').get(sessionId); }
  accountRecord(account: string): AccountRecord {
    const r = this.db.prepare('SELECT games, wins, losses, boss_kills, buttons, test_games FROM account_stats WHERE account_id = ?').get(account) as
      | { games: number; wins: number; losses: number; boss_kills: number; buttons: number; test_games: number } | undefined;
    return r ? { games: r.games, wins: r.wins, losses: r.losses, bossKills: r.boss_kills, buttons: r.buttons, testGames: r.test_games } : { games: 0, wins: 0, losses: 0, bossKills: 0, buttons: 0, testGames: 0 };
  }
  achievementsOf(account: string): { id: string; sessionId: string; at: number }[] {
    return (this.db.prepare('SELECT ach_id, session_id, at FROM achievements WHERE account_id = ? ORDER BY at').all(account) as { ach_id: string; session_id: string; at: number }[]).map(r => ({ id: r.ach_id, sessionId: r.session_id, at: r.at }));
  }
  matchCount(): { results: number; players: number; achievements: number } {
    const c = (sql: string) => (this.db.prepare(sql).get() as { c: number }).c;
    return { results: c('SELECT COUNT(*) AS c FROM match_results'), players: c('SELECT COUNT(*) AS c FROM match_players'), achievements: c('SELECT COUNT(*) AS c FROM achievements') };
  }

  close() { this.db.close(); }
}

function rowContract(r: Record<string, unknown>): ContractRow {
  return {
    id: Number(r.id), wantedId: Number(r.wanted_id), roomId: String(r.room_id), target: String(r.target), reward: Number(r.reward), status: String(r.status),
    createdAt: Number(r.created_at), expiresAt: Number(r.expires_at), closedAt: r.closed_at == null ? null : Number(r.closed_at), closeReason: r.close_reason == null ? null : String(r.close_reason),
  };
}

function timingSafeEq(a: string, b: string) {
  const ba = Buffer.from(a), bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
