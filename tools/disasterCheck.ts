// Phase 3 재난 실제 지도 점검 도구: 지역별 재난을 강제로 일으켜 침수·차단·복구 결과를 숫자로 확인한다.
// 실행: node dist/tools/disasterCheck.js [seed]
import { World } from '../server/world/World';
import { GameSim } from '../server/game/GameSim';
import { T, TILES } from '../shared/tiles';
import { WORLD_W } from '../shared/constants';
import { DCFG } from '../server/disaster/config';
import { DISASTERS } from '../server/data';

async function main() {
  const seed = Number(process.argv[2] ?? 12345);
  const w = await World.create(seed);
  let now = 0;
  const sim = new GameSim(w, { seed, practice: false, now: () => now, disasters: true });
  const mgr = sim.disasters!;
  const adv = (sec: number) => { for (let i = 0; i < sec * 20; i++) { now += 0.05; sim.tick(0.05); } };
  const elev = w.gen.elev;
  const rows: string[] = [];
  const run = (id: string, region: string, dur = 60) => {
    const def = DISASTERS[id];
    const p = mgr.placeFor(def, region);
    const d = mgr.create(id, { region, x: p?.[0], y: p?.[1], warn: 2, dur, mag: 2 })!;
    adv(Math.min(dur * 0.7, 40));
    const fl = [...d.floodIdx];
    const e = fl.map(i => elev ? elev[i] : 0).sort((a, b) => a - b);
    const roads = fl.filter(i => { const b = mgr.mut.baseAt(i % WORLD_W, Math.floor(i / WORLD_W)); return b === T.ROAD || b === T.HIGHWAY || b === T.LANE || b === T.ALLEY; }).length;
    const deep = fl.filter(i => w.get(i % WORLD_W, Math.floor(i / WORLD_W)) === T.FLOOD).length;
    rows.push(`${id.padEnd(10)} ${region.padEnd(10)} 중심(${Math.round(d.x)},${Math.round(d.y)}) r=${Math.round(d.r)} 침수 ${fl.length}(깊음 ${deep}, 도로 ${roads}) 고도 중앙 ${e[Math.floor(e.length / 2)] ?? '-'} 최대 ${e[e.length - 1] ?? '-'} · 화재 ${d.fire?.burning.size ?? 0} · 차단 ${d.blockIdx.size} · 붕괴 ${d.stats.collapsed}`);
    adv(dur + 5);
    return d;
  };
  run('tsunami', 'busan');
  run('tsunami', 'pohang');
  run('flood', 'seoul');
  run('flood', 'namyangju');
  run('typhoon', 'jeju', 50);
  run('landslide', 'namyangju', 12);
  run('landslide', 'gangneung', 12);
  run('wildfire', 'gangneung');
  run('earthquake', 'pohang', 20);
  run('traffic', 'daejeon', 12);
  run('industrial', 'ulsan', 50);
  console.log(rows.join('\n'));
  const c = mgr.mut.counts();
  console.log(`\n재난 후 남은 일시 레이어: 침수 ${c.flood + c.shallow}, 화재 ${c.fire} / 도로 손상 ${c.road} / 영구 ${c.perm}`);
  adv(DCFG.limits.repairSec[1] + 10);
  console.log(`복구 시간 경과 후 도로 손상 ${mgr.mut.road.size} (0 이어야 함)`);
  // 영구 손상 중 통행 불가 칸 (영구 잔해는 도보 가능해야 함)
  let badPerm = 0;
  for (const [i, t] of mgr.mut.perm) if (!TILES[t].walk) badPerm++;
  console.log(`영구 손상 중 도보 불가 칸 ${badPerm} (0 이어야 함)`);
  process.exit(0);
}
main();
