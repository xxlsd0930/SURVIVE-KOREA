// QA/테스트 전용 훅: 실제 키 입력을 흉내 내서 목표 지점까지 걸어간다 (서버 권한 이동은 그대로 — 치트 아님)
import { session } from './session';
import { TILES, T } from '../../shared/tiles';

let walkTimer: any = null;
export function walkTo(tx: number, ty: number): Promise<boolean | string> {
  const e = session.engine;
  if (!e) return Promise.resolve(false);
  const walk = (x: number, y: number) => { const t = e.tileAt(x, y); return t >= 0 && !!TILES[t]?.walk; };
  // BFS (반경 60타일 창)
  const p = e.renderPos();
  const sx = Math.floor(p.x), sy = Math.floor(p.y), gx = Math.floor(tx), gy = Math.floor(ty);
  const R = 70, W = R * 2 + 1;
  const prev = new Int32Array(W * W).fill(-1);
  const id = (x: number, y: number) => (y - sy + R) * W + (x - sx + R);
  const q: [number, number][] = [[sx, sy]]; prev[id(sx, sy)] = id(sx, sy);
  let found = false;
  while (q.length) {
    const [x, y] = q.shift()!;
    if (x === gx && y === gy) { found = true; break; }
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (Math.abs(nx - sx) > R || Math.abs(ny - sy) > R) continue;
      if (prev[id(nx, ny)] >= 0 || !walk(nx, ny)) continue;
      prev[id(nx, ny)] = id(x, y); q.push([nx, ny]);
    }
  }
  if (!found) return Promise.resolve('nopath');
  const path: [number, number][] = [];
  let cur = id(gx, gy);
  while (prev[cur] !== cur) { path.unshift([(cur % W) - R + sx, Math.floor(cur / W) - R + sy]); cur = prev[cur]; }
  return followPath(path);
}

/**
 * 경유점(타일 좌표) 목록을 실제 이동 키 상태(엔진 keys — 키보드 이벤트와 같은 입력 경로)로 따라간다.
 * 서버 권한 이동·충돌은 그대로. Phase 3.5: 서버 지도로 계산한 경로(qaPath)도 이 함수로 걷는다.
 * 막히면 마지막 진행 방향과 수직으로 잠깐 비켜선 뒤 다시 시도한다(최대 3회).
 */
export function followPath(path: [number, number][], opts: { budgetMs?: number } = {}): Promise<boolean | string> {
  const e = session.engine;
  if (!e) return Promise.resolve(false);
  clearInterval(walkTimer);
  // 화면 키 → 월드 이동 방향(정규화). W=화면 위=월드(-1,-1)
  const r2 = Math.SQRT1_2;
  const DIR8: Record<string, [number, number]> = {
    'KeyW': [-r2, -r2], 'KeyS': [r2, r2], 'KeyA': [-r2, r2], 'KeyD': [r2, -r2],
    'KeyD+KeyS': [1, 0], 'KeyA+KeyS': [0, 1], 'KeyW+KeyA': [-1, 0], 'KeyW+KeyD': [0, -1],
  };
  const keyFor = (dx: number, dy: number) => {
    const L = Math.hypot(dx, dy) || 1;
    let best = '', bd = -2;
    for (const [k, v] of Object.entries(DIR8)) { const d = (v[0] * dx + v[1] * dy) / L; if (d > bd) { bd = d; best = k; } }
    return best;
  };
  const p0 = e.renderPos();
  let total = 0, px = p0.x, py = p0.y;
  for (const [x, y] of path) { total += Math.hypot(x + 0.5 - px, y + 0.5 - py); px = x + 0.5; py = y + 0.5; }
  return new Promise(resolve => {
    let i = 0, stuck = 0, last = { x: p0.x, y: p0.y }, unstick = 0, sidestep = 0, sideKey = '';
    const deadline = performance.now() + (opts.budgetMs ?? 6000 + total * 600); // 진동 등으로 끝나지 않는 경우 대비
    const stop = (r: boolean | string) => { clearInterval(walkTimer); ['KeyW', 'KeyA', 'KeyS', 'KeyD'].forEach(k => e.keys.delete(k)); resolve(r); };
    walkTimer = setInterval(() => {
      const me = e.renderPos();
      // 경유점은 모서리(방향 전환) 칸. 현재 구간(이전 경유점 → 현재 경유점) 방향으로 끝점을 지났으면 다음으로 넘어간다.
      // 1칸 문(반경 0.32 → 허용 이탈 0.18)을 지나도록 구간 선에서 0.12 이상 벗어나면 먼저 수직으로 붙는다 (8방향 키 양자화 보정)
      const seg = (k: number) => { const px = k > 0 ? path[k - 1][0] + 0.5 : p0.x, py = k > 0 ? path[k - 1][1] + 0.5 : p0.y; const sx2 = path[k][0] + 0.5 - px, sy2 = path[k][1] + 0.5 - py, sl = Math.hypot(sx2, sy2) || 1; return { px, py, ux: sx2 / sl, uy: sy2 / sl, sl }; };
      while (i < path.length) {
        const g = seg(i);
        const prog = (me.x - g.px) * g.ux + (me.y - g.py) * g.uy;
        const cross = Math.abs((me.x - g.px) * -g.uy + (me.y - g.py) * g.ux);
        if ((prog >= g.sl - 0.08 && cross < 0.15) || Math.hypot(path[i][0] + 0.5 - me.x, path[i][1] + 0.5 - me.y) < 0.12) i++; else break;
      }
      ['KeyW', 'KeyA', 'KeyS', 'KeyD'].forEach(k => e.keys.delete(k));
      if (i >= path.length) { stop(true); return; }
      if (performance.now() > deadline) { stop(`timeout@${me.x.toFixed(1)},${me.y.toFixed(1)} step ${i}/${path.length}`); return; }
      const g = seg(i);
      const dx = path[i][0] + 0.5 - me.x, dy = path[i][1] + 0.5 - me.y;
      const cross = (me.x - g.px) * -g.uy + (me.y - g.py) * g.ux; // 구간 선 왼쪽(+)/오른쪽(-) 이탈
      let ddx = dx, ddy = dy;
      if (g.sl > 0.5) {
        if (Math.abs(cross) > 0.12) { ddx = g.uy * cross; ddy = -g.ux * cross; } // 선으로 수직 복귀
        else { ddx = g.ux; ddy = g.uy; }
      }
      const best = sidestep > 0 ? sideKey : keyFor(ddx, ddy);
      if (sidestep > 0) sidestep--;
      best.split('+').forEach(k => e.keys.add(k));
      if (Math.hypot(me.x - last.x, me.y - last.y) < 0.01) {
        if (++stuck > 30) {
          if (unstick >= 3) { stop(`stuck@${me.x.toFixed(1)},${me.y.toFixed(1)} step ${i}/${path.length}`); return; }
          // 모서리·문틀에 걸림 → 진행 방향의 수직 방향으로 0.4초 비켜서기
          unstick++; stuck = 0; sidestep = 8;
          sideKey = unstick % 2 ? keyFor(-dy, dx) : keyFor(dy, -dx);
        }
      } else stuck = 0;
      last = { x: me.x, y: me.y };
    }, 50);
  });
}
/** 가장 가까운 컨테이너 옆 걸을 수 있는 칸 */
export function nearestContainerSpot(): { id: number; x: number; y: number; sx: number; sy: number } | null {
  const e = session.engine; if (!e) return null;
  const p = e.renderPos();
  const list = [...e.objs.values()].filter(o => o.k === 'c' && !(o.f & 2)).sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
  for (const o of list) {
    const cx = Math.floor(o.x), cy = Math.floor(o.y);
    for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) {
      const t = e.tileAt(cx + dx, cy + dy);
      if (t === T.FLOOR || t === T.CONTROL || t === T.DOOR) return { id: o.id, x: o.x, y: o.y, sx: cx + dx, sy: cy + dy };
    }
  }
  return null;
}
