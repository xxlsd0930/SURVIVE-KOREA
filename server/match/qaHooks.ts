// Phase 3.5 QA 전용 도우미 (SK_TEST_HOOKS=1 일 때 Room.debug 에서만 호출된다 — 일반 실행 경로에서는 쓰이지 않음).
// - qaSpecialty: 고정 시드에서 지역 특산품 보장 컨테이너의 ID·건물을 테스트에 알려 준다 (일반 플레이어에게는 공개하지 않음)
// - qaPath: 서버 지도(권위 있는 타일)로 걸어갈 경로를 계산한다. 이동 자체는 클라이언트가 실제 키 입력으로 수행하므로
//   서버의 거리·벽·충돌 판정은 그대로 적용된다 (순간이동 아님).
import type { World } from '../world/World';
import { blockedAt, lineClear } from '../../shared/physics';
import { PLAYER_RADIUS } from '../../shared/constants';
import { ID_CONTAINER } from '../game/core';

export function qaSpecialty(world: World, region: string) {
  const g = world.gen;
  const c = g.containers.find(c => c.specialty && c.region === region);
  if (!c) return { ok: false, msg: 'no specialty container' };
  const b = g.buildings.find(b => b.id === c.building);
  return {
    ok: true, cid: ID_CONTAINER + c.id, x: c.x, y: c.y, region: c.region,
    building: b ? { id: b.id, type: b.type, x: b.x, y: b.y, w: b.w, h: b.h, door: b.door, region: b.region } : null,
  };
}

/** 지역 소속 건물 (buildingRegions 와 같은 기준) — 테스트가 지역 중심 거리 대신 실제 소속으로 건물을 고르게 한다 */
export function qaRegionBuildings(world: World, region: string, types: string[]) {
  return world.gen.buildings.filter(b => b.region === region && types.includes(b.type)).map(b => ({ id: b.id, type: b.type, x: b.x, y: b.y, w: b.w, h: b.h, door: b.door }));
}

/**
 * (fx,fy) 에서 걸어서 갈 수 있는 경로. 목표는 좌표(goal) 또는 컨테이너 조사 가능 위치(box: 조사 거리 안 + 시야 확보).
 * 4방향 BFS, 탐색 창은 출발·목표를 감싸는 사각형 + margin. 경유점은 방향이 바뀌는 칸만 남긴다.
 */
export function qaPath(world: World, fx: number, fy: number, target: { x: number; y: number; box?: boolean; reach?: number }, margin = 40, maxCells = 900_000, obstacles: { x: number; y: number; r: number }[] = []) {
  const get = (x: number, y: number) => world.get(x, y);
  const sx = Math.floor(fx), sy = Math.floor(fy);
  const gx = Math.floor(target.x), gy = Math.floor(target.y);
  const x0 = Math.max(0, Math.min(sx, gx) - margin), y0 = Math.max(0, Math.min(sy, gy) - margin);
  const x1 = Math.max(sx, gx) + margin, y1 = Math.max(sy, gy) + margin;
  const W = x1 - x0 + 1, H = y1 - y0 + 1;
  if (W * H > maxCells) return { ok: false, msg: 'too far' };
  const reach = (target.reach ?? 2.2) - 0.35; // 서버 조사 거리보다 조금 안쪽에서 멈춘다 (판정은 서버가 원래 거리로 한다)
  // 차량(주차·잔해 아님)은 타일이 아니라 차체 원으로 충돌한다 → 경로에서도 장애물로 본다 (서버 하차 판정과 같은 식)
  const obs = obstacles.filter(o => o.x > x0 - 3 && o.x < x1 + 3 && o.y > y0 - 3 && o.y < y1 + 3);
  const free = (x: number, y: number) => !blockedAt(get, x + 0.5, y + 0.5, PLAYER_RADIUS, 'walk') && !obs.some(o => Math.hypot(o.x - (x + 0.5), o.y - (y + 0.5)) < o.r + PLAYER_RADIUS + 0.15);
  const isGoal = (x: number, y: number) => target.box
    ? Math.hypot(x + 0.5 - target.x, y + 0.5 - target.y) <= reach && lineClear(get, x + 0.5, y + 0.5, target.x, target.y)
    : x === gx && y === gy;
  const prev = new Int32Array(W * H).fill(-1);
  const id = (x: number, y: number) => (y - y0) * W + (x - x0);
  const q = new Int32Array(W * H);
  let qh = 0, qt = 0;
  // 출발 칸이 막혀 있으면(벽에 붙어 선 경우) 그대로 시작한다
  prev[id(sx, sy)] = id(sx, sy); q[qt++] = id(sx, sy);
  let end = -1;
  while (qh < qt) {
    const c = q[qh++];
    const x = (c % W) + x0, y = Math.floor(c / W) + y0;
    if (isGoal(x, y)) { end = c; break; }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < x0 || ny < y0 || nx > x1 || ny > y1) continue;
      const n = id(nx, ny);
      if (prev[n] >= 0 || !free(nx, ny)) continue;
      prev[n] = c; q[qt++] = n;
    }
  }
  if (end < 0) return { ok: false, msg: 'nopath', explored: qt };
  const cells: [number, number][] = [];
  for (let c = end; ; c = prev[c]) { cells.unshift([(c % W) + x0, Math.floor(c / W) + y0]); if (prev[c] === c) break; }
  // 방향이 바뀌는 칸만 남긴다 (마지막 칸은 항상 포함)
  const path: [number, number][] = [];
  for (let i = 1; i < cells.length; i++) {
    const a = cells[i - 1], b = cells[i], n = cells[i + 1];
    if (!n || n[0] - b[0] !== b[0] - a[0] || n[1] - b[1] !== b[1] - a[1]) path.push(b);
  }
  return { ok: true, path, cells: cells.length, explored: qt };
}
