// MatchOutcome — Phase 5 승패 확정·결과·기여도 시상·업적·영구 저장 (Room 단위).
// 승패는 정확히 한 번(decided 가드). 승리 시점(버튼 유지 완료 틱)의 서버 상태로 생존자 목록을 고정한다.
// 결과 저장은 PersistenceManager.saveMatch 한 트랜잭션(session_id 고유) — 실패하면 실제 상태('failed')를 결과에 싣고 재시도한다.
import crypto from 'node:crypto';
import type { Player } from '../match/PlayerManager';
import type { GameSim } from '../game/GameSim';
import type { PersistenceManager, MatchSave } from '../persistence/PersistenceManager';
import type { RoomSocial } from '../social/RoomSocial';
import type { MatchResult, ContribView, RoomMode } from '../../shared/protocol';
import { P5 } from './config';

export interface OutcomeRoom {
  readonly id: string; readonly mode: RoomMode;
  players: Map<number, Player>;
  sim: GameSim | null;
  db: PersistenceManager | null;
  social: RoomSocial;
  startedAt: number;
  elapsedSec(): number;
}

export const AWARD_TITLES: Record<string, string> = {
  hero: '대한민국의 영웅', strongest: '최강의 생존자', medic: '든든한 의료진', solver: '재앙의 해결사', wanderer: '전국 방랑자', model: '모범 생존자', enemy: '공공의 적',
};

export class MatchOutcome {
  readonly sessionId = crypto.randomUUID();
  result: MatchResult | null = null;
  decidedAt = 0;
  /** 개발 테스트(테스트 훅 사용·시간 설정 변경) — 결과를 일반 전적·업적으로 저장하지 않는다 */
  readonly taint = new Set<string>();
  /** 저장 재시도 */
  private saveTries = 0; private nextSaveAt = 0; private save: MatchSave | null = null;
  saveMs: number | null = null;

  constructor(private room: OutcomeRoom) {
    if (P5.timelineOverridden) this.taint.add('SK_BOSS_AT');
    if (process.env.SESSION_SEC) this.taint.add('SESSION_SEC');
  }

  decided() { return this.result !== null; }

  /** 승리 대상: 확정 시점에 서버에 캐릭터가 살아 있고, 접속 중이거나 재접속 유예시간 안에 끊긴 사람 (로비·관전·사망·재출생 대기·이탈 제외) */
  winnersNow(): number[] {
    const sim = this.room.sim; if (!sim) return [];
    const now = Date.now(), grace = P5.timeline.reconnectGraceSec * 1000;
    const out: number[] = [];
    for (const p of this.room.players.values()) {
      const c = sim.char(p.id);
      if (!c || !c.alive) continue;
      if (!p.connected && !(p.disconnectedAt && now - p.disconnectedAt <= grace)) continue;
      out.push(p.id);
    }
    return out;
  }

  /** 승패 확정 — 정확히 한 번. 이미 확정됐으면 false */
  decide(outcome: 'victory' | 'defeat', reason: string, buttonPid: number | null = null): boolean {
    if (this.result) return false;
    const room = this.room, sim = room.sim!, fin = sim.final!;
    this.decidedAt = room.elapsedSec();
    const winners = new Set(outcome === 'victory' ? this.winnersNow() : []);
    const aliveNow = new Set(this.winnersNow());
    fin.finish(outcome === 'victory' ? 'VICTORY' : 'DEFEAT');
    const J = room.social.justice;
    const illegal = new Map<number, number>();
    if (J) for (const e of J.log) if (e.kind === 'illegal_kill') illegal.set(e.att, (illegal.get(e.att) ?? 0) + 1);
    const boss = fin.boss;
    const list = [...room.players.values()].filter(p => fin.contrib.has(p.id) && fin.c(p.id).spawns > 0);
    const players: MatchResult['players'] = list.map(p => {
      const v = fin.contribView(p.id, illegal.get(p.id) ?? 0);
      return { id: p.id, name: p.name, winner: winners.has(p.id), alive: aliveNow.has(p.id), red: room.social.isRed(p.guestId), score: fin.score(v), contrib: v, awards: [], achievements: [] };
    });
    const awards = this.awards(players, buttonPid);
    for (const a of awards) players.find(q => q.id === a.pid)?.awards.push(a.id);
    const test = this.taint.size > 0, practice = room.mode === 'practice';
    if (!test && !practice) for (const pl of players) pl.achievements = this.achievementsFor(pl, outcome, buttonPid, boss ? boss.maxHp : 1, fin.bossDead);
    let npcKills = 0; for (const pl of players) npcKills += pl.contrib.summonKills + pl.contrib.hostileKills;
    const durationSec = Math.round(this.decidedAt);
    this.result = {
      sessionId: this.sessionId, outcome, reason, mode: fin.mode, test, practice, durationSec,
      participants: players.length, survivors: outcome === 'victory' ? winners.size : aliveNow.size,
      bossDefeated: fin.bossDead, bossHpPct: boss ? Math.round((Math.max(0, boss.hp) / boss.maxHp) * 1000) / 10 : null,
      buttonBy: buttonPid !== null ? room.players.get(buttonPid)?.name ?? null : null,
      disasters: sim.disasters?.stats().created ?? 0, npcKills,
      players, awards: awards.map(a => ({ id: a.id, title: a.title, name: a.name, value: a.value })),
      saved: room.db ? 'pending' : 'skipped', saveMsg: room.db ? null : '저장소 없음 (DB 미연결)', saveMs: null,
    };
    if (room.db) {
      this.save = {
        sessionId: this.sessionId, roomId: room.id, mode: fin.mode, outcome, reason, test, practice, startedAt: room.startedAt, endedAt: Date.now(), durationSec,
        participants: players.length, survivors: this.result.survivors, bossDefeated: fin.bossDead, bossHpPct: this.result.bossHpPct, buttonBy: buttonPid !== null ? room.players.get(buttonPid)?.guestId ?? null : null,
        disasters: this.result.disasters, npcKills, summary: JSON.stringify({ taint: [...this.taint], awards: this.result.awards }),
        players: players.map(pl => {
          const p = room.players.get(pl.id)!;
          return { account: p.guestId, name: pl.name, winner: pl.winner, alive: pl.alive, notorious: pl.red, score: pl.score, bossDmg: pl.contrib.bossDmg, deviceOps: pl.contrib.deviceOps,
            heal: pl.contrib.heal + pl.contrib.cure, deaths: pl.contrib.deaths, button: pl.contrib.button, bossKill: fin.bossDead && this.bossParticipant(pl.contrib, boss?.maxHp ?? 1),
            contrib: JSON.stringify(pl.contrib), awards: JSON.stringify(pl.awards), achievements: pl.achievements };
        }),
      };
      this.trySave();
    }
    return true;
  }

  private bossParticipant(v: ContribView, maxHp: number) { return v.bossDmg >= maxHp * P5.contribution.bossParticipateDmgPct || v.deviceOps > 0; }

  /** 업적 조건 (실제 서버 집계값만). 저장 시 INSERT OR IGNORE 로 계정당 한 번 */
  private achievementsFor(pl: MatchResult['players'][number], outcome: 'victory' | 'defeat', buttonPid: number | null, bossMax: number, bossDead: boolean): string[] {
    const A = P5.achievements, v = pl.contrib, out: string[] = [];
    const fin = this.room.sim!.final!;
    const k = fin.c(pl.id);
    const win = outcome === 'victory' && pl.winner;
    if (win) out.push('first_savior');
    if (win && buttonPid === pl.id) out.push('last_hope');
    if (bossDead && this.bossParticipant(v, bossMax)) out.push('zero_slayer');
    if (win && k.busanSeoul && !k.tp) out.push('busan_to_seoul');
    if (v.heal + v.cure >= (A.survival_doctor.heal ?? 100)) out.push('survival_doctor');
    if (v.deviceOps > 0) out.push('problem_solver');
    if (win && v.deaths === 0) out.push('deathless');
    if (win && pl.red && (v.bossDmg >= bossMax * (A.burdened_hero.dmgPct ?? 0.05) || v.deviceOps > 0)) out.push('burdened_hero');
    return out;
  }

  /**
   * 시상: 해당 행동이 없는 세션은 생략. 동점이면 ① 개인 기여 점수가 높은 사람 ② 먼저 입장한 사람(플레이어 번호가 작은 쪽).
   * 공공의 적은 범죄 기록 항목일 뿐 보상 없음.
   */
  private awards(players: MatchResult['players'], buttonPid: number | null) {
    const out: { id: string; title: string; name: string; value: string; pid: number }[] = [];
    const best = (id: string, metric: (v: ContribView) => number, fmt: (x: number) => string) => {
      let top: MatchResult['players'][number] | null = null, tv = 0;
      for (const p of players) {
        const m = metric(p.contrib);
        if (m <= 0) continue;
        if (!top || m > tv || (m === tv && (p.score > top.score || (p.score === top.score && p.id < top.id)))) { top = p; tv = m; }
      }
      if (top) out.push({ id, title: AWARD_TITLES[id], name: top.name, value: fmt(tv), pid: top.id });
    };
    if (buttonPid !== null) { const p = players.find(q => q.id === buttonPid); if (p) out.push({ id: 'hero', title: AWARD_TITLES.hero, name: p.name, value: '정상화 버튼 작동', pid: p.id }); }
    best('strongest', v => v.bossDmg + v.summonKills * 40, x => `보스 전투 ${Math.round(x)}점`);
    best('medic', v => v.heal + v.cure, x => `치료 ${Math.round(x)}`);
    best('solver', v => v.deviceOps, x => `장치 협동 ${x}회`);
    best('wanderer', v => v.km, x => `${x.toFixed(1)}km`);
    best('model', v => v.deviceOps * 25 + v.heal * 0.25 + v.cure * 0.3 + v.tradeShares * 4 + v.passengerKm * 1.5, x => `협동 ${Math.round(x)}점`);
    best('enemy', v => v.illegalKills, x => `불법 살해 ${x}회 (범죄 기록)`);
    return out;
  }

  /** 저장 (재시도 포함). 성공·실패 상태를 결과에 그대로 싣는다 */
  trySave(): boolean {
    if (!this.result || !this.save || !this.room.db) return false;
    if (this.result.saved === 'ok' || this.result.saved === 'dup') return false;
    this.saveTries++;
    const t0 = performance.now();
    try {
      const r = this.room.db.saveMatch(this.save);
      this.saveMs = Math.round((performance.now() - t0) * 100) / 100;
      this.result.saved = r.status; this.result.saveMsg = r.status === 'dup' ? '이미 저장된 세션 (중복 저장 없음)' : null; this.result.saveMs = this.saveMs;
      return true;
    } catch (e) {
      this.saveMs = Math.round((performance.now() - t0) * 100) / 100;
      this.result.saved = 'failed'; this.result.saveMsg = `결과 저장 실패 (${this.saveTries}회 시도): ${String((e as Error)?.message ?? e).slice(0, 120)}`; this.result.saveMs = this.saveMs;
      console.error(`[room ${this.room.id}] 결과 저장 실패`, e);
      this.nextSaveAt = Date.now() + 2000;
      return true;
    }
  }
  /** 실패한 저장의 재시도 (최대 5회, 2초 간격). 상태가 바뀌면 true */
  retryTick(): boolean {
    if (!this.result || this.result.saved !== 'failed' || this.saveTries >= 5 || Date.now() < this.nextSaveAt) return false;
    return this.trySave();
  }

  /** 받는 사람별 결과 (본인 범죄·현상금·전적 포함) */
  resultFor(p: Player): MatchResult | null {
    if (!this.result) return null;
    const db = this.room.db;
    let me: MatchResult['me'] = null;
    if (db) {
      const j = db.justice(p.guestId), rec = db.accountRecord(p.guestId);
      me = { id: p.id, notorious: j.notorious, illegalKills: j.illegalKills, illegalHits: j.illegalHits, bountyPoints: j.points, wins: rec.wins, games: rec.games };
    }
    return { ...this.result, me };
  }
}
