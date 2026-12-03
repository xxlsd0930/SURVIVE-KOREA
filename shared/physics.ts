// 서버/클라이언트 공용 이동·충돌 판정 (원형 바디 vs 타일 그리드)
import { TILES } from './tiles';

export type TileGetter = (x: number, y: number) => number;

/** 반경 r인 원이 (x,y)에 있을 때 통과 불가 타일과 겹치는가 */
export function blockedAt(get: TileGetter, x: number, y: number, r: number, mode: 'walk' | 'drive' | 'boat'): boolean {
  const x0 = Math.floor(x - r), x1 = Math.floor(x + r);
  const y0 = Math.floor(y - r), y1 = Math.floor(y + r);
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      const id = get(tx, ty);
      const info = TILES[id];
      const pass = info ? (mode === 'walk' ? info.walk : mode === 'drive' ? info.drive : info.boat) : false;
      if (pass) continue;
      // 원-사각형 최근접점 거리
      const cx = Math.max(tx, Math.min(x, tx + 1));
      const cy = Math.max(ty, Math.min(y, ty + 1));
      const dx = x - cx, dy = y - cy;
      if (dx * dx + dy * dy < r * r) return true;
    }
  }
  return false;
}

/** 축 분리 이동(벽 미끄러짐). 반환: 실제 이동 후 좌표와 충돌 여부 */
export function moveCircle(get: TileGetter, x: number, y: number, dx: number, dy: number, r: number, mode: 'walk' | 'drive' | 'boat') {
  let hit = false;
  // 큰 이동은 쪼개서 터널링 방지
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 0.25));
  const sx = dx / steps, sy = dy / steps;
  for (let i = 0; i < steps; i++) {
    if (!blockedAt(get, x + sx, y, r, mode)) x += sx; else hit = true;
    if (!blockedAt(get, x, y + sy, r, mode)) y += sy; else hit = true;
  }
  return { x, y, hit };
}

/** 타일 레이캐스트 (시야·총탄). 불투명 타일에 막히면 false */
export function lineClear(get: TileGetter, x0: number, y0: number, x1: number, y1: number): boolean {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.ceil(dist / 0.3);
  for (let i = 1; i < n; i++) {
    const f = i / n;
    const id = get(Math.floor(x0 + (x1 - x0) * f), Math.floor(y0 + (y1 - y0) * f));
    if (TILES[id]?.opaque) return false;
  }
  return true;
}
