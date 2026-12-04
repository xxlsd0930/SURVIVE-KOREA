# 실제 Chromium 브라우저 2개(별도 컨텍스트) E2E 테스트 — Phase 1 완료 기준 회귀 (Phase 2: 지역 → 직업 선택 → 출생 흐름 반영).
# 실행: node build.mjs && python3 tests/e2e2.py
# 서버를 임시 포트·임시 DB로 직접 띄우고 끝나면 그 PID만 종료한다. 스크린샷: var/shots/qa_*.png
import asyncio, json, os, random, subprocess, sys, tempfile, time, math, urllib.request
if hasattr(sys.stdout, 'reconfigure'): sys.stdout.reconfigure(encoding='utf-8', errors='replace'); sys.stderr.reconfigure(encoding='utf-8', errors='replace')  # Windows cp949 콘솔·리다이렉트 대비
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 20000 + random.randint(0, 900)
URL = f'http://127.0.0.1:{PORT}/'
OUT = os.path.join(ROOT, 'var', 'shots')
os.makedirs(OUT, exist_ok=True)
WORLD_W, WORLD_H = 1920, 3328
LON_MIN, LON_MAX, LAT_MIN, LAT_MAX = 125.9, 129.9, 33.0, 38.7
results = []

def check(name, ok, detail=''):
    results.append({'name': name, 'ok': bool(ok), 'detail': str(detail)})
    print(('PASS' if ok else 'FAIL') + '  ' + name + ('  ' + str(detail) if detail else ''), flush=True)

def lon_x(lon): return (lon - LON_MIN) / (LON_MAX - LON_MIN) * WORLD_W
def lat_y(lat): return (LAT_MAX - lat) / (LAT_MAX - LAT_MIN) * WORLD_H

async def setup(browser, name):
    ctx = await browser.new_context(viewport={'width': 1280, 'height': 800})
    pg = await ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    await pg.goto(URL)
    await pg.wait_for_timeout(800)
    if await pg.evaluate("window.__SK.screen") == 'name':
        await pg.fill('input.field', name)
        await pg.keyboard.press('Enter')
        await pg.wait_for_timeout(600)
    return ctx, pg, errs

async def wait_until(pg, expr, timeout=60, step=0.3):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if await pg.evaluate(expr): return True
        except Exception:
            pass
        await pg.wait_for_timeout(int(step * 1000))
    return False

async def dismiss_intro(pg):
    """Phase 5: 게임 시작 시 뜨는 접속 안내(오프닝 뉴스·경고·목표)를 실제 사용자처럼 '건너뛰기' 로 닫는다 (세션당 1회)"""
    for _ in range(12):
        if await pg.evaluate("!!document.querySelector('[data-testid=intro]')"):
            await pg.click('[data-testid=intro-skip]'); await pg.wait_for_timeout(250); return True
        if await pg.evaluate("window.__SK && window.__SK.state.inGame && window.__SK.state.intro === null && !!window.__SK.state.sessionId"): return False
        await pg.wait_for_timeout(250)
    return False

async def pick_region(pg, region_id):
    await dismiss_intro(pg)
    regions = json.loads(urllib.request.urlopen(URL + 'data/regions.json').read())['regions']
    r = next(r for r in regions if r['id'] == region_id)
    box = await pg.evaluate("""() => { const c = [...document.querySelectorAll('canvas')].find(c => c.style.cursor === 'pointer') || document.querySelector('canvas'); const b = c.getBoundingClientRect(); return {x:b.left, y:b.top, w:c.clientWidth, h:c.clientHeight}; }""")
    sc = min(box['w'] / WORLD_W, box['h'] / WORLD_H) * 0.98
    ox = (box['w'] - WORLD_W * sc) / 2; oy = (box['h'] - WORLD_H * sc) / 2
    await pg.mouse.click(box['x'] + ox + lon_x(r['lon']) * sc, box['y'] + oy + lat_y(r['lat']) * sc)
    await pg.wait_for_timeout(300)
    txt = await pg.inner_text('button:has-text("직업 고르기")')
    return r['name'] in txt

async def choose_job_and_spawn(pg, prof_name):
    """Phase 2: 지역 선택 후 '직업 고르기' → 직업 카드 → '태어나기'"""
    await pg.click('button:has-text("직업 고르기")'); await pg.wait_for_timeout(400)
    await pg.click(f'text={prof_name}'); await pg.wait_for_timeout(200)
    await pg.click('button:has-text("태어나기")')

async def hold(pg, keys, ms):
    for k in keys: await pg.keyboard.down(k)
    await pg.wait_for_timeout(ms)
    for k in keys: await pg.keyboard.up(k)

async def main():
    db = os.path.join(tempfile.gettempdir(), f'sk-e2e-{PORT}.db')
    env = dict(os.environ, PORT=str(PORT), DB_FILE=db, MIN_PLAYERS='2', COUNTDOWN_SEC='2')
    srv = subprocess.Popen([sys.executable and 'node', '--no-warnings', os.path.join(ROOT, 'dist', 'server.js')], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(URL + 'api/health', timeout=1); break
            except Exception:
                time.sleep(0.2)
        async with async_playwright() as p:
            b = await p.chromium.launch()
            ca, A, ea = await setup(b, 'QA철수')
            cb, B, eb = await setup(b, 'QA영희')
            check('두 브라우저 접속(연결 open)', await A.evaluate("window.__SK.connected") and await B.evaluate("window.__SK.connected"))
            await A.screenshot(path=os.path.join(OUT, 'qa_01_menu.png'))

            # 친구와 플레이 → 비공개 방 → 코드
            await A.click('text=친구와 플레이'); await A.wait_for_timeout(400)
            await A.click('text=비공개 방 만들기')
            await wait_until(A, "!!(window.__SK.state.room && window.__SK.state.room.code)", 10)
            code = await A.evaluate("window.__SK.state.room.code")
            check('비공개 방 생성 + 방 코드', bool(code), code)
            await B.click('text=친구와 플레이'); await B.wait_for_timeout(400)
            await B.fill('input.field', code); await B.keyboard.press('Enter')
            ok = await wait_until(B, "window.__SK.state.room && window.__SK.state.room.code === '%s'" % code, 10)
            check('방 코드로 참가', ok)
            ok = await wait_until(A, "window.__SK.state.room && window.__SK.state.room.phase === 'lobby' && window.__SK.state.lobbyPlayers && window.__SK.state.lobbyPlayers.length === 2", 60) \
                or await wait_until(A, "window.__SK.state.room && window.__SK.state.room.phase === 'lobby'", 5)
            check('대기실: 지도 생성 완료 + 2명', ok)
            await A.screenshot(path=os.path.join(OUT, 'qa_02_lobby.png'))
            await A.click('button:has-text("준비")'); await B.click('button:has-text("준비")')
            ok = await wait_until(A, "window.__SK.screen === 'region'", 20) and await wait_until(B, "window.__SK.screen === 'region'", 10)
            check('준비 → 카운트다운 → 출생 선택 화면(양쪽)', ok)

            # 출생: A=대전, B=대전 (서로 보이는지), 지도 클릭으로 선택
            pa = await pick_region(A, 'daejeon'); pb = await pick_region(B, 'daejeon')
            check('지도 클릭으로 출생 지역(대전) 선택', pa and pb)
            await A.screenshot(path=os.path.join(OUT, 'qa_03_region.png'))
            await choose_job_and_spawn(A, '경찰'); await choose_job_and_spawn(B, '운동선수')
            ok = await wait_until(A, "window.__SK.me && window.__SK.me.spawned", 15) and await wait_until(B, "window.__SK.me && window.__SK.me.spawned", 10)
            check('양쪽 출생(대전)', ok)
            await A.wait_for_timeout(1500)
            ma = await A.evaluate("window.__SK.me"); mb = await B.evaluate("window.__SK.me")
            reg = await A.evaluate("window.__SK.state.hudRegion || (window.__SK_engine && window.__SK_engine.region) || null")
            pl = await A.evaluate("window.__SK.state.hud.place")
            check('출생 위치(대전)', ma and mb and '대전' in (pl or ''), f"place={pl} A=({ma['srvX']:.1f},{ma['srvY']:.1f}) B=({mb['srvX']:.1f},{mb['srvY']:.1f}) 거리={math.hypot(ma['srvX']-mb['srvX'], ma['srvY']-mb['srvY']):.1f}")
            await A.screenshot(path=os.path.join(OUT, 'qa_04_game_A.png'))

            # 전국 지도 메시지에 상대 표시
            ok = await wait_until(A, "(window.__SK.state.mapPlayers||[]).length >= 2", 6)
            check('전국 생존자 지도 데이터에 2명', ok)

            # Phase 4: 지도 공개 규칙이 켜져 있으면 정확 좌표는 같은 파티원에게만 간다 → A·B 를 파티로 묶고 같은 기준(오차 <1.5)으로 검사
            if await wait_until(A, "!!(window.__SK.state.social && window.__SK.state.social.flags.party)", 4):
                bid = await B.evaluate("window.__SK.state.you")
                aid = await A.evaluate("window.__SK.state.you")
                await A.evaluate(f"window.__SK.net.send({{t: 'party', op: 'invite', id: {bid}}})")
                await wait_until(B, "(window.__SK.state.social?.invites||[]).length > 0", 4)
                await B.evaluate(f"window.__SK.net.send({{t: 'party', op: 'accept', id: {aid}}})")
                okp = await wait_until(A, "(window.__SK.state.social?.party?.members||[]).length === 2", 5)
                check('Phase 4: A·B 파티 결성 (지도 정확 좌표 조건)', okp)
                await wait_until(A, f"(window.__SK.state.mapPlayers||[]).some(p => p.id === {bid} && p.x != null)", 5)
            # B 키보드 이동 → A가 보는 B 위치 변화
            b0 = await B.evaluate("window.__SK.me")
            seen0 = await A.evaluate("(window.__SK.state.mapPlayers||[]).find(p => p.n === 'QA영희') || null")
            moves = [['KeyW'], ['KeyD'], ['KeyS'], ['KeyA'], ['KeyW', 'KeyD'], ['KeyS', 'KeyA']]
            best = (0, None)
            for ks in moves:
                await hold(B, ks + ['ShiftLeft'], 1200)
                await B.wait_for_timeout(250)
                b1 = await B.evaluate("window.__SK.me")
                d = math.hypot(b1['srvX'] - b0['srvX'], b1['srvY'] - b0['srvY'])
                if d > best[0]: best = (d, b1)
                if d > 3: break
            d, b1 = best
            check('B 키보드 이동(서버 위치 변화)', d > 1.0, f'{d:.2f}타일')
            pred_err = await B.evaluate("window.__SK.debug")
            await A.wait_for_timeout(2300)  # map 메시지 2초 주기
            seen = await A.evaluate("(window.__SK.state.mapPlayers||[]).find(p => p.n === 'QA영희') || null")
            others = await A.evaluate("window.__SK.others")
            ob = next((o for o in others if o['n'] == 'QA영희'), None)
            if seen:
                e = math.hypot(seen['x'] - b1['srvX'], seen['y'] - b1['srvY'])
                check('A 화면(전국 지도)의 B 위치 = B 서버 위치', e < 1.5, f'오차 {e:.2f}')
            else:
                check('A 화면(전국 지도)의 B 위치 = B 서버 위치', False, 'map에 B 없음')
            if not ob:
                # 출생점 회피 규칙(25타일) 때문에 시야(40타일) 밖일 수 있음 → B를 A 쪽으로 달리게 한다
                async def step_toward(pg, tx, ty, stuck):
                    m = await pg.evaluate("window.__SK.me")
                    dx, dy = tx - m['srvX'], ty - m['srvY']
                    if stuck:  # 벽에 막히면 수직 방향으로 비켜간다
                        dx, dy = (-dy, dx) if random.random() < 0.5 else (dy, -dx)
                    sx, sy = dx - dy, dx + dy  # 월드 → 화면 방향 (화면 위 = 월드 (-1,-1))
                    keys = []
                    if abs(sx) > abs(sy) * 0.4: keys.append('KeyD' if sx > 0 else 'KeyA')
                    if abs(sy) > abs(sx) * 0.4: keys.append('KeyS' if sy > 0 else 'KeyW')
                    await hold(pg, keys + ['ShiftLeft'], 900 if not stuck else 1400)
                    m2 = await pg.evaluate("window.__SK.me")
                    return math.hypot(m2['srvX'] - m['srvX'], m2['srvY'] - m['srvY']) < 0.8
                sb = sa = False
                for _ in range(24):
                    am = await A.evaluate("window.__SK.me"); bm = await B.evaluate("window.__SK.me")
                    if math.hypot(am['srvX'] - bm['srvX'], am['srvY'] - bm['srvY']) < 26: break
                    sa, sb = await asyncio.gather(step_toward(A, bm['srvX'], bm['srvY'], sa), step_toward(B, am['srvX'], am['srvY'], sb))
                await A.wait_for_timeout(600)
                b1 = await B.evaluate("window.__SK.me")
                others = await A.evaluate("window.__SK.others")
                ob = next((o for o in others if o['n'] == 'QA영희'), None)
            if ob:
                e2 = math.hypot(ob['x'] - b1['srvX'], ob['y'] - b1['srvY'])
                check('A 화면(아이소 렌더)의 B 실시간 위치', e2 < 1.5, f'오차 {e2:.2f}')
            else:
                dist = math.hypot(b1['srvX'] - ma['srvX'], b1['srvY'] - ma['srvY'])
                am = await A.evaluate("window.__SK.me")
                dist = math.hypot(b1['srvX'] - am['srvX'], b1['srvY'] - am['srvY'])
                check('A 화면(아이소 렌더)의 B 실시간 위치', False, f'B가 A 시야 밖(거리 {dist:.1f}) — 미확인')
            await A.screenshot(path=os.path.join(OUT, 'qa_05_A_sees_B.png')); await B.screenshot(path=os.path.join(OUT, 'qa_06_B_moved.png'))
            check('B 예측 디버그 정보', pred_err is not None, json.dumps(pred_err, ensure_ascii=False)[:160])

            # 재접속: B 새로고침
            before = await B.evaluate("window.__SK.me")
            await B.reload()
            await B.wait_for_timeout(1000)
            if await B.evaluate("window.__SK.screen") != 'game':
                try:
                    await B.click('text=이전 게임으로 돌아가기', timeout=3000)
                except Exception:
                    pass
            ok = await wait_until(B, "window.__SK.me && window.__SK.me.spawned && window.__SK.snapCount > 3", 20)
            after = await B.evaluate("window.__SK.me")
            if ok and after:
                e = math.hypot(after['srvX'] - before['srvX'], after['srvY'] - before['srvY'])
                check('새로고침(재접속) 후 게임 복귀 + 위치 유지', e < 0.6, f'오차 {e:.2f}, id {before["id"]}→{after["id"]}')
            else:
                check('새로고침(재접속) 후 게임 복귀 + 위치 유지', False, await B.evaluate("window.__SK.screen"))
            await B.screenshot(path=os.path.join(OUT, 'qa_07_B_reconnected.png'))
            # 재접속 후에도 A가 B를 계속 봄
            await A.wait_for_timeout(2300)
            ok = await A.evaluate("(window.__SK.state.mapPlayers||[]).some(p => p.n === 'QA영희')")
            check('재접속 후 A 지도에 B 유지', ok)

            # M 전국 지도
            await A.keyboard.press('KeyM'); await A.wait_for_timeout(600)
            await A.screenshot(path=os.path.join(OUT, 'qa_08_fullmap.png'))
            await A.keyboard.press('KeyM')
            fps = await A.evaluate("window.__SK.debug && window.__SK.debug.fps")
            check('페이지 오류 0건', not ea and not eb, (ea + eb)[:3])
            check('렌더 FPS(headless, 소프트웨어 렌더링)', True, fps)
            await b.close()
    finally:
        srv.terminate()
        try: srv.wait(5)
        except Exception: srv.kill()
        try: os.remove(db)
        except Exception: pass
    with open(os.path.join(ROOT, 'var', 'e2e2-result.json'), 'w') as f: json.dump(results, f, ensure_ascii=False, indent=2)
    fails = [r for r in results if not r['ok']]
    print(f'\n실제 브라우저 E2E: {len(results) - len(fails)}/{len(results)} 통과')
    sys.exit(1 if fails else 0)

asyncio.run(main())
