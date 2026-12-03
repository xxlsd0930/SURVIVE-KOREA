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
  clearInterval(walkTimer);
  // 화면 키 → 월드 이동 방향(정규화). W=화면 위=월드(-1,-1)
  const r2 = Math.SQRT1_2;
  const DIR8: Record<string, [number, number]> = {
    'KeyW': [-r2, -r2], 'KeyS': [r2, r2], 'KeyA': [-r2, r2], 'KeyD': [r2, -r2],
    'KeyD+KeyS': [1, 0], 'KeyA+KeyS': [0, 1], 'KeyW+KeyA': [-1, 0], 'KeyW+KeyD': [0, -1],
  };
  return new Promise(resolve => {
    let i = 0, stuck = 0, last = { x: p.x, y: p.y };
    const deadline = performance.now() + 6000 + path.length * 600; // 진동 등으로 끝나지 않는 경우 대비
    walkTimer = setInterval(() => {
      const me = e.renderPos();
      while (i < path.length && Math.hypot(path[i][0] + 0.5 - me.x, path[i][1] + 0.5 - me.y) < (i === path.length - 1 ? 0.35 : 0.55)) i++;
      ['KeyW', 'KeyA', 'KeyS', 'KeyD'].forEach(k => e.keys.delete(k));
      if (i >= path.length) { clearInterval(walkTimer); resolve(true); return; }
      if (performance.now() > deadline) { clearInterval(walkTimer); resolve(`timeout@${me.x.toFixed(1)},${me.y.toFixed(1)} step ${i}/${path.length}`); return; }
      // 다음 경유점 방향과 가장 가까운 8방향(화면 키 조합) 선택 → 대각 이동으로 모서리에 덜 걸린다
      const dx = path[i][0] + 0.5 - me.x, dy = path[i][1] + 0.5 - me.y;
      const L = Math.hypot(dx, dy) || 1;
      let best = '', bd = -2;
      for (const [k, v] of Object.entries(DIR8)) { const d = (v[0] * dx + v[1] * dy) / L; if (d > bd) { bd = d; best = k; } }
      best.split('+').forEach(k => e.keys.add(k));
      if (Math.hypot(me.x - last.x, me.y - last.y) < 0.01) { if (++stuck > 60) { clearInterval(walkTimer); ['KeyW', 'KeyA', 'KeyS', 'KeyD'].forEach(k => e.keys.delete(k)); resolve(`stuck@${me.x.toFixed(1)},${me.y.toFixed(1)} step ${i}/${path.length}`); } } else stuck = 0;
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
