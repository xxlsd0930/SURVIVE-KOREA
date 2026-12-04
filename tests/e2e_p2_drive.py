# e2e_p2 의 "2인 동승 운전 30초" 구간만 반복 (Phase 5 회귀 판단용)
# 실행: node build.mjs && python tests/e2e_p2_drive.py --runs 5 --phase5 on|off
# 판정 조건은 e2e_p2 와 같다: 주행 > 30타일, 두 화면 차량 위치 오차 < 0.5, 운전자·승객 서버 위치 오차 < 0.5, 탑승자·좌석 양쪽 일치.
# 조건: e2e_p2 와 같은 시드 12345·재난 켬·NPC 켬. 차이: 부산 구간(40초 운전·파밍·tp)을 거치지 않고 대전에서 바로 출생해 시작한다(세션 경과 약 1분).
# 진단: 주행 중 0.5초마다 A 의 서버 상태(qaMe: 체력·생존·차량)·감염·출혈·접속·세션 경과·최종 목표 단계를 기록하고, 실패하면 두 화면을 캡처한다.
import asyncio, os, sys, subprocess, tempfile, time, urllib.request, random, json, math, argparse
if hasattr(sys.stdout, 'reconfigure'): sys.stdout.reconfigure(encoding='utf-8', errors='replace'); sys.stderr.reconfigure(encoding='utf-8', errors='replace')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.async_api import async_playwright
import e2e_p2 as P2

ROOT, OUT = P2.ROOT, P2.OUT
ap = argparse.ArgumentParser(); ap.add_argument('--runs', type=int, default=5); ap.add_argument('--phase5', default='on')
args = ap.parse_args()
P5ON = args.phase5 != 'off'

STATE_JS = """(async () => {
  const me = await __qaDbg('qaMe');
  return { t: performance.now(), veh: __SK.vehicle ? __SK.vehicle.id : null, seat: __SK.vehicle ? __SK.vehicle.seat : null,
    hp: me && me.hp, alive: me && me.alive, srvVeh: me && me.vehicle, inf: __SK.state.stats && __SK.state.stats.infection, bleed: __SK.state.stats && __SK.state.stats.bleed,
    conn: __SK.net && __SK.net.ws ? __SK.net.ws.readyState : null, stage: __SK.state.final && __SK.state.final.stage, outcome: !!__SK.state.outcome,
    intro: __SK.state.intro, toast: __SK.state.toast && __SK.state.toast.text, screen: __SK.screen, respawn: !!__SK.state.respawnPicking };
})()"""

async def one_run(k):
    port = 23000 + random.randint(0, 800)
    P2.PORT = port; P2.URL = f'http://127.0.0.1:{port}/'
    P2.results.clear()
    db = os.path.join(tempfile.gettempdir(), f'sk-drive-{port}.db')
    env = dict(os.environ, PORT=str(port), HOST='127.0.0.1', DB_FILE=db, MIN_PLAYERS='2', COUNTDOWN_SEC='2', SK_TEST_HOOKS='1', SK_SEED='12345')
    env.pop('SK_PHASE5', None)
    if not P5ON: env['SK_PHASE5'] = '0'
    log = open(os.path.join(tempfile.gettempdir(), f'drive-srv-{port}.log'), 'w')
    srv = subprocess.Popen(['node', '--no-warnings', os.path.join(ROOT, 'dist', 'server.js')], cwd=ROOT, env=env, stdout=log, stderr=log)
    rec = {'run': k, 'phase5': P5ON, 'port': port, 'ok': False}
    try:
        for _ in range(60):
            try: urllib.request.urlopen(P2.URL + 'api/health', timeout=1); break
            except Exception: time.sleep(0.25)
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader'])
            ca, A, ea = await P2.setup(browser, 'QA정비'); cb, B, eb = await P2.setup(browser, 'QA의사')
            await A.click('text=친구와 플레이'); await A.wait_for_timeout(300); await A.click('text=비공개 방 만들기')
            code = await P2.until(A, "window.__SK.state.room && window.__SK.state.room.code", 10)
            await B.click('text=친구와 플레이'); await B.wait_for_timeout(300); await B.fill('input.field', code); await B.keyboard.press('Enter')
            await P2.until(A, "window.__SK.state.room && window.__SK.state.lobbyPlayers.length===2", 60)
            for pg in (A, B): await pg.click('button:has-text("준비")')
            for pg in (A, B): await P2.until(pg, "window.__SK.screen==='region'", 60)
            sp = await asyncio.gather(P2.spawn_flow(A, 'daejeon', '정비사'), P2.spawn_flow(B, 'daejeon', '의사'))
            rec['spawn'] = sp
            if not all(sp): raise RuntimeError(f'출생 실패 {sp}')
            mb = await B.evaluate("__SK.me")
            await A.evaluate(f"__qaDbg('tp', {{x:{mb['srvX']}, y:{mb['srvY']}, r:4}})"); await A.wait_for_timeout(1200)
            cand = await P2.find_good_vehicle(A)
            vid = None
            for v in cand[:8]:
                if await P2.board(A, v, 'A 대전 차량'): vid = v['id']; break
            rec['vehicle'] = vid
            if not vid: raise RuntimeError('A 탑승 실패')
            vv = await A.evaluate(f"__SK.vehicles.find(v=>v.id==={vid})")
            okb = await P2.board(B, vv, 'B 동승')
            seatB = await B.evaluate("__SK.vehicle && __SK.vehicle.seat")
            if not (okb and seatB): raise RuntimeError(f'B 동승 실패 seat={seatB}')
            await P2.hold(B, ['KeyW'], 800)
            spd = await A.evaluate("__SK.vehicle.speed")
            rec['passengerSpeed'] = spd
            dj = json.loads(urllib.request.urlopen(P2.URL + 'data/regions.json').read())['regions']
            seoul = next(r for r in dj if r['id'] == 'seoul')
            samples = []; stop = False
            async def sampler():
                while not stop:
                    try: samples.append(await A.evaluate(STATE_JS))
                    except Exception as e: samples.append({'err': str(e)[:80]})
                    await asyncio.sleep(0.5)
            st = asyncio.create_task(sampler())
            t0 = time.time()
            d2disp, d2 = await P2.drive_route(A, 30, (P2.lon_x(seoul['lon']), P2.lat_y(seoul['lat'])), f'drive_{"on" if P5ON else "off"}_{k}')
            rec['driveSec'] = round(time.time() - t0, 1)
            stop = True; await st
            await A.wait_for_timeout(1200)
            va = await A.evaluate(f"__SK.vehicles.find(v=>v.id==={vid})"); vb = await B.evaluate(f"__SK.vehicles.find(v=>v.id==={vid})")
            ma = await A.evaluate("__SK.me"); mb2 = await B.evaluate("__SK.me")
            ea2 = math.hypot(va['x'] - vb['x'], va['y'] - vb['y']) if va and vb else 99
            ec = math.hypot(ma['srvX'] - mb2['srvX'], ma['srvY'] - mb2['srvY'])
            occA = await A.evaluate("__SK.vehicle ? JSON.stringify(__SK.vehicle.occupants.map(o=>[o.name,o.seat]).sort()) : null")
            occB = await B.evaluate("__SK.vehicle ? JSON.stringify(__SK.vehicle.occupants.map(o=>[o.name,o.seat]).sort()) : null")
            elapsed = await A.evaluate("__qaDbg('p5Info')") if P5ON else None
            rec.update({'path': round(d2, 1), 'disp': round(d2disp, 1), 'vehErr': round(ea2, 3), 'charErr': round(ec, 3), 'occA': occA, 'occB': occB,
                        'p5Info': elapsed, 'drive': P2.DRIVE_LOG[-1] if P2.DRIVE_LOG else None})
            rec['checks'] = {'주행>30': d2 > 30, '차량 위치 일치': ea2 < 0.5, '캐릭터 위치 일치': ec < 0.5, '탑승 상태 일치': bool(occA) and occA == occB and 'QA의사' in occA,
                             '승객 제어 불가': abs(spd) < 0.3}
            rec['ok'] = all(rec['checks'].values())
            # 하차 시점(차량을 잃은 첫 샘플) 요약
            lost = next((s for s in samples if 'veh' in s and s['veh'] is None), None)
            rec['firstLost'] = lost
            rec['samples'] = samples
            rec['hpRange'] = [min((s.get('hp') or 999) for s in samples if 'hp' in s), max((s.get('hp') or 0) for s in samples if 'hp' in s)] if samples else None
            if not rec['ok']:
                tag = f'drive_fail_{"on" if P5ON else "off"}_{k}'
                await A.screenshot(path=os.path.join(OUT, tag + '_A.png')); await B.screenshot(path=os.path.join(OUT, tag + '_B.png'))
                rec['shots'] = [tag + '_A.png', tag + '_B.png']
            rec['pageErrors'] = ea + eb
            await browser.close()
    except Exception as ex:
        import traceback
        rec['error'] = traceback.format_exc()[-500:]
    finally:
        srv.terminate()
        try: srv.wait(timeout=5)
        except Exception: srv.kill()
        log.close()
        try: rec['serverLogTail'] = open(os.path.join(tempfile.gettempdir(), f'drive-srv-{port}.log'), encoding='utf-8', errors='replace').read()[-600:]
        except Exception: pass
        for suf in ('', '-wal', '-shm'):
            try: os.remove(db + suf)
            except Exception: pass
    return rec

async def main():
    out = []
    for k in range(1, args.runs + 1):
        r = await one_run(k)
        out.append(r)
        print(f"{'PASS' if r['ok'] else 'FAIL'}  [{'켬' if P5ON else '끔'}] {k}회: 주행 {r.get('path')} 차량오차 {r.get('vehErr')} 캐릭터오차 {r.get('charErr')} 체력범위 {r.get('hpRange')} "
              f"차량 잃은 첫 샘플 {json.dumps(r.get('firstLost'), ensure_ascii=False) if r.get('firstLost') else '-'} {('오류 ' + r['error'][-160:]) if r.get('error') else ''}", flush=True)
    os.makedirs(os.path.join(ROOT, 'var', 'p5'), exist_ok=True)
    with open(os.path.join(ROOT, 'var', 'p5', f'drive_{"on" if P5ON else "off"}.json'), 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    n = sum(1 for r in out if r['ok'])
    print(f"\n2인 동승 운전 30초 [Phase 5 {'켬' if P5ON else '끔'}]: {n}/{len(out)} 통과")

asyncio.run(main())
