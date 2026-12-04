// FinalArena — 서울 중앙 재난 통제센터(가상)의 최종 전투 배치.
// 지도 생성(gen.ts 7단계)이 이미 만든 통제센터를 그대로 쓴다: 바리케이드 외곽 단지(= 휴전 구역) + 중앙 건물(= 보스 전투 공간)
// + 중앙 비워 둔 자리(= 정상화 버튼). 제어 장치 A·B 는 건물 안 좌우 끝 쪽(서로 멀리)에 놓는다.
// 모든 주요 지점은 실제 타일 충돌(도보) 기준 BFS 로 단지 바깥에서 걸어 들어갈 수 있는지 검증한다.
import { TILES, T } from '../../shared/tiles';
import { blockedAt } from '../../shared/physics';
import { PLAYER_RADIUS } from '../../shared/constants';
import type { SimWorld } from '../game/core';
import { P5, ZONE_HALF } from './config';

export interface Rect { x0: number; y0: number; x1: number; y1: number }
export interface Pt { x: number; y: number }
export interface ArenaCheck { ok: boolean; start: Pt | null; reach: Record<string, boolean>; bossFits: boolean; detail: string }

export class Arena {
  readonly cx: number; readonly cy: number;
  /** 휴전 구역 = 바리케이드 외곽 단지 */
  readonly zone: Rect;
  /** 보스 전투 공간 = 중앙 건물 내부 (벽 제외) */
  readonly inner: Rect;
  readonly devices: { id: 'A' | 'B'; x: number; y: number }[];
  readonly button: Pt;
  readonly bossSpawn: Pt;
  /** 단지 출입구(바리케이드 틈) 근처 바깥 지점 — 지도 표시·검증 시작점 */
  readonly gates: Pt[];
  readonly check: ArenaCheck;

  constructor(private world: SimWorld) {
    const g = world.gen as unknown as { control: Pt; buildings: { type: string; x: number; y: number; w: number; h: number }[] };
    const b = g.buildings.find(q => q.type === 'control');
    this.cx = Math.floor(g.control.x) + 0.5; this.cy = Math.floor(g.control.y) + 0.5;
    if (b) this.inner = { x0: b.x + 1, y0: b.y + 1, x1: b.x + b.w - 1, y1: b.y + b.h - 1 };
    else this.inner = { x0: this.cx - 24, y0: this.cy - 18, x1: this.cx + 24, y1: this.cy + 18 };
    this.zone = { x0: this.cx - ZONE_HALF[0], y0: this.cy - ZONE_HALF[1], x1: this.cx + ZONE_HALF[0], y1: this.cy + ZONE_HALF[1] };
    const iw = this.inner.x1 - this.inner.x0;
    const off = Math.round(iw * P5.arena.deviceOffsetX);
    this.devices = [
      { id: 'A', ...this.clearSpot(this.cx - off, this.cy, P5.arena.deviceClear) },
      { id: 'B', ...this.clearSpot(this.cx + off, this.cy, P5.arena.deviceClear) },
    ];
    this.button = this.clearSpot(this.cx, this.cy, P5.arena.buttonClear);
    this.bossSpawn = this.clearSpot(this.cx, this.cy + P5.arena.bossSpawnOffsetY, P5.boss.radius + 0.6, P5.boss.radius);
    this.gates = [
      { x: this.cx, y: this.zone.y1 + 3 }, { x: this.cx, y: this.zone.y0 - 3 },
      { x: this.zone.x0 - 3, y: this.cy }, { x: this.zone.x1 + 3, y: this.cy },
    ];
    this.check = this.validate();
  }

  private walk(x: number, y: number) { return TILES[this.world.get(Math.floor(x), Math.floor(y))]?.walk ?? false; }

  /** (x,y) 근처에서 반경 clear 안이 모두 걸을 수 있는 칸 중심 (없으면 가장 가까운 걸을 수 있는 칸) */
  private clearSpot(x: number, y: number, clear: number, bodyR = PLAYER_RADIUS): Pt {
    const get = (a: number, b: number) => this.world.get(a, b);
    let fallback: Pt | null = null;
    for (let r = 0; r <= 10; r++) {
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        const px = Math.floor(x + dx) + 0.5, py = Math.floor(y + dy) + 0.5;
        if (!this.inRect(this.inner, px, py)) continue;
        if (blockedAt(get, px, py, bodyR, 'walk')) continue;
        if (!fallback) fallback = { x: px, y: py };
        let ok = true;
        const c = Math.ceil(clear);
        for (let yy = -c; yy <= c && ok; yy++) for (let xx = -c; xx <= c; xx++) {
          if (xx * xx + yy * yy > clear * clear) continue;
          if (!this.walk(px + xx, py + yy)) { ok = false; break; }
        }
        if (ok) return { x: px, y: py };
      }
    }
    return fallback ?? { x: Math.floor(x) + 0.5, y: Math.floor(y) + 0.5 };
  }

  inRect(r: Rect, x: number, y: number) { return x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1; }
  inZone(x: number, y: number) { return this.inRect(this.zone, x, y); }
  inInner(x: number, y: number) { return this.inRect(this.inner, x, y); }
  /** 출생·재출생 금지 구역 (휴전 구역 + 여유) */
  spawnBlocked(x: number, y: number) {
    const m = P5.arena.spawnBlockMargin;
    return x >= this.zone.x0 - m && x < this.zone.x1 + m && y >= this.zone.y0 - m && y < this.zone.y1 + m;
  }

  /** 단지 바깥(출입구 근처)에서 도보 BFS — 장치 A·B·버튼·보스 출현 지점 도달 여부 */
  validate(): ArenaCheck {
    const pad = 12;
    const X0 = Math.floor(this.zone.x0 - pad), Y0 = Math.floor(this.zone.y0 - pad), X1 = Math.ceil(this.zone.x1 + pad), Y1 = Math.ceil(this.zone.y1 + pad);
    const W = X1 - X0, H = Y1 - Y0;
    const seen = new Uint8Array(W * H);
    let start: Pt | null = null;
    // 시작점: 단지 바깥 테두리에서 걸을 수 있는 칸 (출입구 쪽부터)
    const ring: Pt[] = [...this.gates];
    for (let x = X0 + 1; x < X1 - 1; x += 3) ring.push({ x, y: Y0 + 1 }, { x, y: Y1 - 2 });
    for (let y = Y0 + 1; y < Y1 - 1; y += 3) ring.push({ x: X0 + 1, y }, { x: X1 - 2, y });
    const q: number[] = [];
    for (const p of ring) {
      const tx = Math.floor(p.x), ty = Math.floor(p.y);
      if (tx < X0 || ty < Y0 || tx >= X1 || ty >= Y1 || !this.walk(tx, ty)) continue;
      if (!start) start = { x: tx + 0.5, y: ty + 0.5 };
      const i = (ty - Y0) * W + (tx - X0);
      if (!seen[i]) { seen[i] = 1; q.push(i); }
    }
    for (let h = 0; h < q.length; h++) {
      const i = q[h], x = (i % W) + X0, y = Math.floor(i / W) + Y0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < X0 || ny < Y0 || nx >= X1 || ny >= Y1) continue;
        const j = (ny - Y0) * W + (nx - X0);
        if (seen[j] || !this.walk(nx, ny)) continue;
        seen[j] = 1; q.push(j);
      }
    }
    const at = (p: Pt) => { const tx = Math.floor(p.x), ty = Math.floor(p.y); return tx >= X0 && ty >= Y0 && tx < X1 && ty < Y1 && seen[(ty - Y0) * W + (tx - X0)] === 1; };
    const reach: Record<string, boolean> = { A: at(this.devices[0]), B: at(this.devices[1]), button: at(this.button), boss: at(this.bossSpawn) };
    const bossFits = !blockedAt((a, b) => this.world.get(a, b), this.bossSpawn.x, this.bossSpawn.y, P5.boss.radius, 'walk');
    const dAB = Math.hypot(this.devices[0].x - this.devices[1].x, this.devices[0].y - this.devices[1].y);
    const ok = !!start && Object.values(reach).every(Boolean) && bossFits && dAB > P5.devices.reach * 2 + 10;
    return { ok, start, reach, bossFits, detail: `start=${start ? `${start.x},${start.y}` : '없음'} A=${reach.A} B=${reach.B} 버튼=${reach.button} 보스=${reach.boss} 보스크기=${bossFits} A-B=${dAB.toFixed(1)}타일 방문=${q.length}칸` };
  }

  /** 클라이언트 공개 정보 (고정 시설 위치 — 다른 생존자 위치는 포함하지 않음) */
  publicInfo() {
    const r = (v: number) => Math.round(v * 10) / 10;
    return {
      cx: r(this.cx), cy: r(this.cy),
      zone: [r(this.zone.x0), r(this.zone.y0), r(this.zone.x1), r(this.zone.y1)] as [number, number, number, number],
      inner: [r(this.inner.x0), r(this.inner.y0), r(this.inner.x1), r(this.inner.y1)] as [number, number, number, number],
      devices: this.devices.map(d => ({ id: d.id, x: r(d.x), y: r(d.y) })),
      button: { x: r(this.button.x), y: r(this.button.y) },
      gates: this.gates.map(g => ({ x: r(g.x), y: r(g.y) })),
    };
  }
}

export const isControlFloor = (t: number) => t === T.CONTROL || t === T.CONCRETE;
