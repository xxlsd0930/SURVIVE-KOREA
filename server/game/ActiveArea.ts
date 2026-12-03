// Phase 3 활성 청크 관리 — 플레이어 주변만 자세히 시뮬레이션한다.
//   tier 2 (활성): 접속 중·생존 플레이어 주변 HOT 청크 반경. NPC 상세 AI·시야·소리·실제 충돌, 재난 세부 효과
//   tier 1 (인접): WARM 반경. NPC 저주기(1Hz) 간단 행동
//   tier 0 (원거리): 상세 연산 중단. NPC 는 상태(위치·체력·사망)를 그대로 보존한 채 멈춘다 (재활성화 시 초기화 없음)
// 여러 플레이어의 영역이 겹쳐도 청크 단위 최댓값 하나만 기록하므로 같은 NPC 가 중복 연산되지 않는다.
// 달리는 차량은 진행 방향 앞쪽 청크를 미리 활성화한다 (차량 이동 방향 사전 로딩과 같은 원리).
import { CHUNK, CHUNKS_X, CHUNKS_Y } from '../../shared/constants';

export interface ActiveSource { x: number; y: number; vx?: number; vy?: number }

export class ActiveArea {
  /** 청크별 tier (0/1/2) */
  readonly tier = new Uint8Array(CHUNKS_X * CHUNKS_Y);
  private touched: number[] = [];
  hotChunks = 0; warmChunks = 0;
  constructor(public hotR = 2, public warmR = 4, public leadSec = 2.5) {}

  recompute(sources: Iterable<ActiveSource>) {
    for (const k of this.touched) this.tier[k] = 0;
    this.touched.length = 0;
    const mark = (cx: number, cy: number, t: number) => {
      if (cx < 0 || cy < 0 || cx >= CHUNKS_X || cy >= CHUNKS_Y) return;
      const k = cx + cy * CHUNKS_X;
      if (this.tier[k] >= t) return;
      if (this.tier[k] === 0) this.touched.push(k);
      this.tier[k] = t;
    };
    const area = (x: number, y: number) => {
      const pcx = Math.floor(x / CHUNK), pcy = Math.floor(y / CHUNK);
      for (let dy = -this.warmR; dy <= this.warmR; dy++) for (let dx = -this.warmR; dx <= this.warmR; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        mark(pcx + dx, pcy + dy, d <= this.hotR ? 2 : 1);
      }
    };
    for (const s of sources) {
      area(s.x, s.y);
      // 차량 진행 방향 앞쪽 (속도 × leadSec)
      if (s.vx || s.vy) {
        const lx = s.x + (s.vx || 0) * this.leadSec, ly = s.y + (s.vy || 0) * this.leadSec;
        if (Math.floor(lx / CHUNK) !== Math.floor(s.x / CHUNK) || Math.floor(ly / CHUNK) !== Math.floor(s.y / CHUNK)) area(lx, ly);
      }
    }
    let h = 0, w = 0;
    for (const k of this.touched) { if (this.tier[k] === 2) h++; else w++; }
    this.hotChunks = h; this.warmChunks = w;
  }

  tierAt(x: number, y: number): number {
    const cx = Math.floor(x / CHUNK), cy = Math.floor(y / CHUNK);
    if (cx < 0 || cy < 0 || cx >= CHUNKS_X || cy >= CHUNKS_Y) return 0;
    return this.tier[cx + cy * CHUNKS_X];
  }
}

// ---------------------------------------------------------------- 소음
/**
 * 게임 내 소음 이벤트 (NPC 청각 판정용 — 스피커 효과음과 별개. 음소거해도 판정은 그대로).
 * r = 들리는 반경(타일), until = 만료 시각(초). 같은 출처(key)의 짧은 반복은 하나로 갱신한다.
 */
export interface NoiseEvent { id: number; x: number; y: number; r: number; kind: string; until: number; at: number; key: string }

export class NoiseSystem {
  list: NoiseEvent[] = [];
  private seq = 0;
  emitted = 0;
  constructor(public max = 96) {}

  emit(now: number, x: number, y: number, r: number, kind: string, ttl = 2, key?: string) {
    if (!(r > 0)) return;
    const k = key ?? `${kind}:${Math.round(x)}:${Math.round(y)}`;
    const ex = this.list.find(n => n.key === k);
    if (ex) { ex.x = x; ex.y = y; ex.r = r; ex.until = now + ttl; ex.at = now; return; }
    if (this.list.length >= this.max) this.list.shift();
    this.list.push({ id: ++this.seq, x, y, r, kind, until: now + ttl, at: now, key: k });
    this.emitted++;
  }

  prune(now: number) { if (this.list.length && this.list.some(n => n.until < now)) this.list = this.list.filter(n => n.until >= now); }

  /** (x,y)에서 들리는 가장 큰 소음 (반경 대비 거리 비율이 가장 작은 것) */
  loudestAt(x: number, y: number, hearMul = 1): NoiseEvent | null {
    let best: NoiseEvent | null = null, bf = 1;
    for (const n of this.list) {
      const d = Math.hypot(n.x - x, n.y - y);
      const f = d / (n.r * hearMul);
      if (f < bf) { bf = f; best = n; }
    }
    return best;
  }
}
