// npm test 진입점: World·Pipeline·Game 단위 검사 + 서버 스모크(가상 클라이언트 2개) + 탐색 점검을 차례로 실행하고 결과 표를 출력한다.
// 지도 모드: 기본 = 실제 지도(data/processed/world 있으면), SK_REAL_MAP=0 이면 절차 생성.
// 각 스위트는 별도 프로세스로 실행(스모크는 자체 서버를 임시 포트에 띄운다). 하나라도 실패하면 exit 1.
import { spawn } from 'node:child_process';
import path from 'node:path';

const DIST = path.resolve(__dirname); // dist/tests
const ROOT = path.resolve(__dirname, '..', '..');

interface Row { suite: string; name: string; ok: boolean; detail: string }

function runSuite(suite: string, file: string, args: string[] = [], timeoutMs = 240000): Promise<{ rows: Row[]; code: number | null }> {
  return new Promise(resolve => {
    const rows: Row[] = [];
    const p = spawn(process.execPath, ['--no-warnings', path.join(DIST, file), ...args], { cwd: ROOT, env: process.env });
    let buf = '';
    const onData = (d: Buffer) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        const m = /^(PASS|FAIL)\s+(.*?)(?:\s{2,}(?:—\s*)?(.*))?$/.exec(line.trim());
        if (m) rows.push({ suite, name: m[2].trim(), ok: m[1] === 'PASS', detail: (m[3] || '').trim() });
      }
    };
    p.stdout.on('data', onData); p.stderr.on('data', onData);
    const timer = setTimeout(() => { rows.push({ suite, name: '스위트 시간 초과', ok: false, detail: `${timeoutMs / 1000}s` }); p.kill('SIGKILL'); }, timeoutMs);
    p.on('exit', code => { clearTimeout(timer); resolve({ rows, code }); });
  });
}

async function main() {
  const all: Row[] = [];
  const suites: [string, string, string[]][] = [
    ['World', 'world.test.js', ['12345']],
    ['Pipeline(합성 데이터)', 'pipeline.test.js', ['--gen']],
    ['Game 단위(GameSim)', 'game.test.js', []],
    ['Phase 3 단위(재난·NPC·전투)', 'phase3.test.js', []],
    ['Phase 3.5 단위(아이템·사망 동시성)', 'phase35.test.js', []],
    ['Server 스모크(가상 클라이언트 2)', 'smoke2.js', []],
    ['탐색 점검(물리·출입·세션·퍼징)', 'explore.js', []],
  ];
  // Phase 4 스위트는 Phase 4 기능이 켜져 있을 때만 (SK_PHASE4=0 기준선 실행에서는 "미실행"으로 표시)
  if (process.env.SK_PHASE4 === '0') console.log('\n[미실행] Phase 4 단위·Phase 4 스모크 — SK_PHASE4=0 (Phase 4 꺼짐 기준선)');
  else suites.push(
    ['Phase 4 단위(PvP·정당방위·현상금·파티·거래·지도)', 'phase4.test.js', []],
    ['Phase 4 스모크(실서버·WebSocket·정원 20)', 'smoke4.js', []],
  );
  // Phase 5 스위트 (SK_PHASE5=0 이면 미실행)
  if (process.env.SK_PHASE5 === '0') console.log('\n[미실행] Phase 5 단위·Phase 5 스모크 — SK_PHASE5=0 (Phase 5 꺼짐 기준선)');
  else suites.push(
    ['Phase 5 단위(보스·장치·버튼·휴전·결과·DB v3)', 'phase5.test.js', []],
    ['Phase 5 스모크(실서버·WebSocket)', 'smoke5.js', []],
  );
  for (const [name, file, args] of suites) {
    console.log(`\n▶ ${name} (${file})`);
    const t0 = Date.now();
    const { rows, code } = await runSuite(name, file, args);
    if (!rows.length) rows.push({ suite: name, name: '결과 없음', ok: false, detail: `exit=${code}` });
    if (code !== 0 && rows.every(r => r.ok)) rows.push({ suite: name, name: '프로세스 종료 코드', ok: false, detail: `exit=${code}` });
    all.push(...rows);
    console.log(`  ${rows.filter(r => r.ok).length}/${rows.length} 통과 (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
  console.log(`\n=== 결과 표 (지도 모드: ${process.env.SK_REAL_MAP === '0' ? '절차 생성' : '실제 지도(기본)'}) ===`);
  console.log('| 스위트 | 항목 | 결과 | 비고 |\n|---|---|---|---|');
  for (const r of all) console.log(`| ${r.suite} | ${r.name} | ${r.ok ? '통과' : '**실패**'} | ${r.detail.replace(/\|/g, '/')} |`);
  const failed = all.filter(r => !r.ok);
  console.log(`\n총 ${all.length}개 중 ${all.length - failed.length}개 통과, ${failed.length}개 실패`);
  process.exit(failed.length ? 1 : 0);
}
main();
