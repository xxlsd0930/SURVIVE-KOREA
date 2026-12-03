// Phase 3 재난 실제 지도 점검 도구: 지역별 재난을 강제로 일으켜 침수·차단·복구 결과를 숫자로 확인한다.
// 실행: node dist/tools/disasterCheck.js [seed]  /  node dist/tools/disasterCheck.js director [seed] [분] [인원=4]
// director 모드는 Phase 3 전체(재난 디렉터 + NPC 자연 발생·재난 NPC)를 켜고 생존자가 걸어 다니며 틱 처리 시간을 잰다.
import { World } from '../server/world/World';
import { GameSim } from '../server/game/GameSim';
import { T, TILES } from '../shared/tiles';
import { WORLD_W } from '../shared/constants';
import { DCFG } from '../server/disaster/config';
import { DISASTERS } from '../server/data';

/** 디렉터 30분 모의: N명(서울·부산·대전·제주·인천·대구)이 걸어 다니며 생존, 재난 발생 순서·지역 분포·NPC·처리 시간 */
async function director(seed: number, minutes: number, nPlayers: number) {
  const w = await World.create(seed);
  let now = 0;
  const sim = new GameSim(w, { seed, practice: false, now: () => now, disasters: true, director: true, npcs: true });
  const mgr = sim.disasters!;
  const regions = ['seoul', 'busan', 'daejeon', 'jeju', 'incheon', 'daegu'].slice(0, nPlayers);
  regions.forEach((r, i) => sim.spawn(i + 1, `P${i + 1}`, r, 'athlete'));
  const npcMs: number[] = [];
  let maxNpc = 0, seq = 0;
  const dirs = regions.map(() => [0, 0]);
  const seen = new Set<number>();
  const rows: string[] = [];
  const tickMs: number[] = [], disMs: number[] = [];
  let maxActive = 0;
  const byRegion = new Map<string, number>();
  for (let t = 0; t < minutes * 60 * 20; t++) {
    for (const c of sim.core.chars.values()) { c.gotInput = true; c.food = 100; c.water = 100; if (!c.alive) continue; c.hp = 100; c.infection = Math.min(c.infection, 30); c.bleed = 0; } // 부하 측정용: 끝까지 생존(밸런스 판정 아님)
    // 걸어 다니기: 6초마다 방향 바꿈(같은 시드면 같은 경로)
    if (t % 120 === 0) dirs.forEach((d, i) => { const a = ((t / 120) * 2.39996 + i * 1.7) % (Math.PI * 2); d[0] = Math.cos(a); d[1] = Math.sin(a); });
    seq++; regions.forEach((_, i) => sim.applyInput(i + 1, { seq, mx: dirs[i][0], my: dirs[i][1], run: false, aim: 0 }, 0.05));
    now += 0.05;
    const t0 = performance.now();
    sim.tick(0.05);
    const ms = performance.now() - t0;
    tickMs.push(ms); disMs.push(sim.core.perf.disasterMs); npcMs.push(sim.core.perf.npcMs ?? 0);
    maxNpc = Math.max(maxNpc, sim.npcs!.count());
    mgr.director.lastTickMs = ms;
    for (const d of mgr.list) if (!seen.has(d.id)) {
      seen.add(d.id);
      byRegion.set(d.region ?? '전국', (byRegion.get(d.region ?? '전국') ?? 0) + 1);
      rows.push(`${(d.warnAt / 60).toFixed(1).padStart(5)}분 ${d.def.name.padEnd(8)} ${(d.regionName).padEnd(6)} 규모${d.mag} 예고${(d.startAt - d.warnAt).toFixed(0)}초 지속${(d.endAt - d.startAt).toFixed(0)}초${d.depth ? ` 연쇄(깊이 ${d.depth})` : ''}`);
    }
    maxActive = Math.max(maxActive, mgr.active().length);
  }
  const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * q))]; };
  console.log(rows.join('\n'));
  console.log(`\n생성 ${seen.size}건 (연쇄 ${mgr.chainsSpawned}, 차단 ${mgr.chainsBlocked}), 최대 동시 ${maxActive}, 부하 보류 ${mgr.director.skippedLoad}`);
  console.log(`지역 분포: ${[...byRegion].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  console.log(`틱 처리 ms: 평균 ${(tickMs.reduce((a, b) => a + b, 0) / tickMs.length).toFixed(2)} p95 ${pct(tickMs, 0.95).toFixed(2)} p99 ${pct(tickMs, 0.99).toFixed(2)} 최대 ${Math.max(...tickMs).toFixed(1)} / 재난 처리 p99 ${pct(disMs, 0.99).toFixed(2)} 최대 ${Math.max(...disMs).toFixed(1)}`);
  const ns = sim.npcs!.stats2();
  console.log(`NPC: 최대 ${maxNpc}, 종료 시 ${ns.npcs}(적대 ${ns.hostile}), 생성 ${ns.spawned}, 처치 ${ns.killed}, 정리 ${ns.despawned}, 물림 ${ns.bites}, 사격 ${ns.shots}, 경로 실패 ${ns.pathFail} / NPC 처리 ms 평균 ${(npcMs.reduce((a, b) => a + b, 0) / npcMs.length).toFixed(3)} p99 ${pct(npcMs, 0.99).toFixed(2)} 최대 ${Math.max(...npcMs).toFixed(1)}`);
  const alive = [...sim.core.chars.values()].map(c => `${c.name}:${c.alive ? Math.round(c.hp) : '사망'}`).join(' ');
  console.log(`생존자(매 틱 체력 100 보정 — 부하 측정용): ${alive}`);
  const c = mgr.mut.counts();
  console.log(`종료 시 지형: 침수 ${c.flood + c.shallow}, 화재 ${c.fire}, 도로 손상 ${c.road}, 영구 ${c.perm}`);
  process.exit(0);
}

async function main() {
  if (process.argv[2] === 'director') return director(Number(process.argv[3] ?? 12345), Number(process.argv[4] ?? 30), Number(process.argv[5] ?? 4));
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
