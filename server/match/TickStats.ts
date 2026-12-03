// Phase 2.5-D: 틱 처리 시간·간격 분포 기록 (lastTickMs 한 값이 아니라 최근 구간 전체 분포)
// 링 버퍼에 최근 N개를 보관하고 요청 시 평균·p95·p99·최대를 계산한다. 기록 비용은 배열 대입 1회.
export interface Dist { n: number; avg: number; p50: number; p95: number; p99: number; max: number }

export class Ring {
  private a: Float64Array; private i = 0; n = 0; total = 0; maxEver = 0;
  constructor(size: number) { this.a = new Float64Array(size); }
  push(v: number) { this.a[this.i] = v; this.i = (this.i + 1) % this.a.length; if (this.n < this.a.length) this.n++; this.total++; if (v > this.maxEver) this.maxEver = v; }
  dist(): Dist {
    if (!this.n) return { n: 0, avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
    const s = Array.from(this.a.subarray(0, this.n)).sort((x, y) => x - y);
    const q = (p: number) => s[Math.min(this.n - 1, Math.floor(p * this.n))];
    const r = (v: number) => Math.round(v * 1000) / 1000;
    return { n: this.n, avg: r(s.reduce((x, y) => x + y, 0) / this.n), p50: r(q(0.5)), p95: r(q(0.95)), p99: r(q(0.99)), max: r(s[this.n - 1]) };
  }
  reset() { this.i = 0; this.n = 0; this.total = 0; this.maxEver = 0; }
}

/** 방 하나의 틱 통계: 처리 시간(ms), 실제 틱 간격(ms), 스냅샷 전송 간격(ms) — 최근 60초(20Hz × 1200) */
export class TickStats {
  work = new Ring(1200);
  gap = new Ring(1200);
  snapGap = new Ring(600);
  private lastStart = 0; private lastSnap = 0;
  begin(now: number) { if (this.lastStart) this.gap.push(now - this.lastStart); this.lastStart = now; }
  end(ms: number) { this.work.push(ms); }
  snap(now: number) { if (this.lastSnap) this.snapGap.push(now - this.lastSnap); this.lastSnap = now; }
  summary() {
    const g = this.gap.dist();
    return { tickMs: this.work.dist(), tickGapMs: g, hz: g.avg > 0 ? Math.round((1000 / g.avg) * 10) / 10 : 0, snapGapMs: this.snapGap.dist(), ticks: this.work.total, maxEverMs: Math.round(this.work.maxEver * 1000) / 1000 };
  }
}

/** 전송·수신 바이트 (프로세스 전체) */
export const netBytes = { out: 0, in: 0, msgsOut: 0, msgsIn: 0 };
