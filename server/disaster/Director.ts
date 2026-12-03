// Phase 3 재난 디렉터 — 규칙 기반·시드 고정 (외부 AI 없음).
// 시간에 따라 난이도 곡선(동시 재난 수·간격·최대 위험도·연쇄 허용·후반 규모 가산·서울 가중)을 따른다.
// 공정성: 최근 재난에 많이 노출된 플레이어가 있는 지역은 가중치를 낮추고, 사람이 없는 지역도 덜 고른다.
// 제한: 동시 재난 수·지역당 재난 수·지역 재사용 대기·같은 지역 같은 재난 재사용 대기·서버 틱 부하.
import type { DisasterManager, Disaster } from './DisasterManager';
import { DISASTERS, REGIONS, DisasterDef } from '../data';
import { DCFG, CurveStep } from './config';

const L = DCFG.limits, D = DCFG.director;

export interface DirectorPick { def: DisasterDef; region: string | null; weight: number }

export class Director {
  readonly m: DisasterManager;
  private nextThink: number;
  lastSpawnAt = -1e9;
  /** 지역별 마지막 재난 시각 / 지역·종류별 마지막 시각 */
  regionLast = new Map<string, number>();
  typeRegionLast = new Map<string, number>();
  spawned = 0; skippedLoad = 0;
  /** Room 이 매 틱 채워 주는 최근 서버 틱 처리 시간 (부하가 높으면 새 재난 보류) */
  lastTickMs = 0;
  enabled = true;

  constructor(m: DisasterManager) {
    this.m = m;
    this.nextThink = D.firstAt;
  }

  step(now: number): CurveStep {
    const c = D.curve;
    for (const s of c) if (now < s.until) return s;
    return c[c.length - 1];
  }

  /** 디렉터와 강제 발생 모두 지역 대기 시간에 반영 */
  noteCreated(d: Disaster) {
    const now = this.m.now();
    if (d.region) { this.regionLast.set(d.region, now); this.typeRegionLast.set(`${d.region}:${d.def.id}`, now); }
    else this.typeRegionLast.set(`*:${d.def.id}`, now);
  }

  tick() {
    if (!this.enabled) return;
    const now = this.m.now();
    if (now < this.nextThink) return;
    this.nextThink = now + D.thinkEvery;
    const st = this.step(now);
    const act = this.m.active();
    if (act.length >= Math.min(st.target, L.maxConcurrent)) return;
    if (now - this.lastSpawnAt < st.gap) return;
    if (this.lastTickMs > D.maxTickMsForNew) { this.skippedLoad++; return; }
    const pick = this.choose(now, st);
    if (!pick) return;
    const p = pick.def.global ? null : this.m.placeFor(pick.def, pick.region);
    const late = st.lateMag ?? 0;
    const mag = Math.min(3, 1 + Math.floor(this.m.rng() * (st.maxSeverity >= 3 ? 2 : 1.4)) + late);
    const d = this.m.create(pick.def.id, { region: pick.region, x: p?.[0], y: p?.[1], mag });
    if (!d) return;
    d.noChain = !st.chains;
    this.lastSpawnAt = now;
    this.spawned++;
  }

  /** 후보 (재난 × 지역) 가중치 목록 — 테스트·F3 에서도 쓴다 */
  candidates(now: number, st: CurveStep): DirectorPick[] {
    const m = this.m;
    const act = m.active();
    const gen = m.core.world.gen;
    const out: DirectorPick[] = [];
    // 지역별 생존자 수와 최근 노출
    const players = new Map<string, number>();
    const exposure = new Map<string, number>();
    for (const c of m.core.chars.values()) {
      if (!c.alive || !c.connected) continue;
      const r = m.core.world.regionIdAt(c.x, c.y);
      if (!r) continue;
      players.set(r, (players.get(r) ?? 0) + 1);
      const ex = (m.exposure.get(c.pid) ?? []).filter(e => now - e.at <= L.exposureWindow).reduce((a, e) => a + e.sev, 0);
      exposure.set(r, Math.max(exposure.get(r) ?? 0, ex));
    }
    const perRegion = new Map<string, number>();
    for (const d of act) if (d.region) perRegion.set(d.region, (perRegion.get(d.region) ?? 0) + 1);
    for (const def of Object.values(DISASTERS)) {
      if (!m.implemented(def)) continue;
      if ((def.minTime ?? 0) > now) continue;
      const sev = DCFG.severity[def.id] ?? 2;
      if (sev > st.maxSeverity) continue;
      if (def.global) {
        if (act.some(d => d.def.id === def.id)) continue;
        if (now - (this.typeRegionLast.get(`*:${def.id}`) ?? -1e9) < L.typeRegionCooldown) continue;
        // 전국 재난은 전체 노출이 높으면 덜 고른다
        const exAll = Math.max(0, ...exposure.values());
        out.push({ def, region: null, weight: def.weight * 0.5 / (1 + D.exposurePenalty * exAll) });
        continue;
      }
      for (const rg of gen.regions) {
        const id = rg.def.id;
        if (def.requireTags && !def.requireTags.every(t => rg.def.tags.includes(t))) continue;
        if ((perRegion.get(id) ?? 0) >= L.maxPerRegion) continue;
        if (act.some(d => d.region === id && d.def.id === def.id)) continue;
        if (now - (this.regionLast.get(id) ?? -1e9) < L.regionCooldown) continue;
        if (now - (this.typeRegionLast.get(`${id}:${def.id}`) ?? -1e9) < L.typeRegionCooldown) continue;
        let w = def.weight * (REGIONS.find(r => r.id === id)?.hazardBias?.[def.id] ?? 1);
        if (def.tagMul) for (const t of rg.def.tags) w *= def.tagMul[t] ?? 1;
        const n = players.get(id) ?? 0;
        w *= n > 0 ? Math.min(D.playerRegionBonusMax, 1 + D.playerRegionBonus * n) : D.emptyRegionMul;
        if (id === 'seoul' && st.seoulBias) w *= st.seoulBias;
        const ex = exposure.get(id) ?? 0;
        if (ex > 0) w /= 1 + D.exposurePenalty * ex;
        if (w > 0) out.push({ def, region: id, weight: w });
      }
    }
    return out;
  }

  choose(now: number, st: CurveStep): DirectorPick | null {
    const c = this.candidates(now, st);
    if (!c.length) return null;
    const total = c.reduce((a, x) => a + x.weight, 0);
    let r = this.m.rng() * total;
    for (const x of c) { r -= x.weight; if (r <= 0) return x; }
    return c[c.length - 1];
  }

  /** 지역 위험도 0~3 (전국 재난 지도 색): 진행 중·예고 재난의 위험도 최댓값, 범위가 지역 중심에 걸치면 포함 */
  regionRisk(): Record<string, number> {
    const out: Record<string, number> = {};
    const gen = this.m.core.world.gen;
    for (const d of this.m.active()) {
      const sev = Math.min(3, (DCFG.severity[d.def.id] ?? 2) + (d.mag >= 3 ? 1 : 0));
      for (const rg of gen.regions) {
        const hit = d.def.global || d.region === rg.def.id || Math.hypot(rg.cx - d.x, rg.cy - d.y) <= d.r + rg.r * 0.5;
        if (hit) out[rg.def.id] = Math.max(out[rg.def.id] ?? 0, d.def.global ? Math.min(sev, 1) : sev);
      }
    }
    return out;
  }
}
