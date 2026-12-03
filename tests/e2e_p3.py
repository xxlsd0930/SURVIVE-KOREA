# Phase 3 실제 브라우저 점검 (Chromium) — 재난 경보·진행 표시·날씨 연출·재난 지도
# 실행: node build.mjs && python tests/e2e_p3.py [--two]
# 서버를 임시 포트·임시 DB·SK_TEST_HOOKS=1 로 직접 띄우고 끝나면 그 PID만 종료한다. 스크린샷: var/shots/qa3_*.png
# 재난은 개발 훅(debug 'disaster', forced=true)으로 발생시키며 결과에 [hook] 으로 표시한다. 랜덤 디렉터는 SK_DIRECTOR=0 으로 끈다.
import asyncio, os, sys, subprocess, tempfile, time, urllib.request, random, json
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.async_api import async_playwright
import e2e_p2 as P2

ROOT = P2.ROOT
PORT = 22000 + random.randint(0, 800)
P2.PORT = PORT
P2.URL = URL = f'http://127.0.0.1:{PORT}/'
OUT = P2.OUT
results = P2.results
check, note, until, setup, spawn_flow = P2.check, P2.note, P2.until, P2.setup, P2.spawn_flow
NPC = os.environ.get('E2E_NPC') == '1'

async def shot(pg, name):
    await pg.screenshot(path=os.path.join(OUT, f'qa3_{name}.png'))

async def practice(browser, name, region, prof):
    ctx, pg, errs = await setup(browser, name)
    await pg.click('text=연습 모드')
    ok = await until(pg, "window.__SK.screen==='region'", 90)
    sp = await spawn_flow(pg, region, prof)
    return ctx, pg, errs, bool(ok and sp)

async def main():
    db = os.path.join(tempfile.gettempdir(), f'sk-e2ep3-{PORT}.db')
    env = dict(os.environ, PORT=str(PORT), DB_FILE=db, MIN_PLAYERS='1', COUNTDOWN_SEC='1', SK_TEST_HOOKS='1', SK_DIRECTOR='0')
    log = open(os.path.join(tempfile.gettempdir(), f'e2ep3-srv-{PORT}.log'), 'w')
    srv = subprocess.Popen(['node', '--no-warnings', os.path.join(ROOT, 'dist', 'server.js')], cwd=ROOT, env=env, stdout=log, stderr=log)
    try:
        for _ in range(60):
            try: urllib.request.urlopen(URL + 'api/health', timeout=1); break
            except Exception: time.sleep(0.25)
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader'])
            ctx, A, errs, ok = await practice(browser, 'QA재난', 'busan', '소방관')
            check('연습 모드 부산 소방관 출생', ok)

            # 1. 지역 경보: 예고 → 발생 (쓰나미는 해안 근처, 플레이어 위치 기준 [hook])
            r = await A.evaluate("__qaDbg('disaster', {id: 'heatwave', here: true, mag: 3, warn: 6, dur: 60})")
            check('[hook] 폭염 강제 발생(예고 6초)', bool(r and r.get('ok')), r)
            card = await until(A, "document.querySelector('[data-testid=disaster-alert]')?.innerText", 6)
            check('긴급재난문자 카드 표시(가상 경보 표기)', bool(card) and '가상' in card and '예고' in card, (card or '')[:90].replace('\n', ' / '))
            await shot(A, '01_alert_warn')
            status = await until(A, "document.querySelector('[data-testid=disaster-status]')?.innerText.includes('후 발생') && document.querySelector('[data-testid=disaster-status]').innerText", 4)
            check('상단 진행 중 재난 표시(예고 남은 시간)', bool(status), (status or '')[:80].replace('\n', ' / '))
            started = await until(A, "document.querySelector('[data-testid=disaster-alert]')?.innerText.includes('발생') && !document.querySelector('[data-testid=disaster-alert]').innerText.includes('예고') ", 12)
            check('발생 시 경보 갱신(예고 → 발생)', bool(started))
            hot0 = await A.evaluate("__SK.state.stats && __SK.state.stats.temp")
            await A.wait_for_timeout(8000)
            hot1 = await A.evaluate("__SK.state.stats && __SK.state.stats.temp")
            note(f'폭염 실외 체온 {hot0} → {hot1}')
            await shot(A, '02_heatwave')

            # 2. 날씨 연출: 폭설·화산재 [hook]
            await A.evaluate("__qaDbg('endDisaster', {})")
            await A.evaluate("__qaDbg('disaster', {id: 'blizzard', here: true, mag: 3, warn: 1, dur: 60})")
            await A.wait_for_timeout(5500)
            fps = await A.evaluate("__SK.debug && __SK.debug.fps")
            await shot(A, '03_blizzard')
            check('폭설 연출 중 렌더 유지', (fps or 0) > 5, f'FPS {fps}')
            await A.evaluate("__qaDbg('endDisaster', {})")

            # 3. 전국 지도: 재난 범위·피해 칸·상세 [hook 지진 + 쓰나미]
            r1 = await A.evaluate("__qaDbg('disaster', {id: 'flood', here: true, mag: 3, warn: 1, dur: 120})")
            r2 = await A.evaluate("__qaDbg('disaster', {id: 'earthquake', region: 'seoul', mag: 3, warn: 1, dur: 40})")
            await A.wait_for_timeout(9000)
            await A.keyboard.press('KeyM')
            await A.wait_for_timeout(700)
            panel = await until(A, "document.querySelector('[data-testid=disaster-panel]')?.innerText", 4)
            check('전국 지도 재난 현황 목록', bool(panel) and '홍수' in panel and '지진' in panel, (panel or '')[:120].replace('\n', ' / '))
            await A.click('[data-testid=disaster-panel] >> text=지진')
            detail = await until(A, "document.querySelector('[data-testid=disaster-detail]')?.innerText", 3)
            check('재난 상세(단계·피해·행동 안내)', bool(detail) and '단계' in detail, (detail or '')[:140].replace('\n', ' / '))
            cells = await A.evaluate("(__SK.state.disasters?.list||[]).map(d => (d.cells||[]).length)")
            check('지도 피해 칸 수신(침수·차단 등)', sum(cells or []) > 0, cells)
            await shot(A, '04_map')
            await A.keyboard.press('KeyM')

            # 4. 지형 변경 반영: 내 주변 침수 타일이 클라이언트 청크에 보임
            ft = await A.evaluate("""(() => { const d = (__SK.state.disasters?.list||[]).find(x => x.type==='flood'); return d ? d.stats.flood : 0; })()""")
            check('홍수 침수 칸(서버 집계)', ft > 0, f'{ft}칸')
            await shot(A, '05_flood')

            # 5. 통신망 마비: 전체 채팅 거부 메시지
            await A.evaluate("__qaDbg('disaster', {id: 'comms', warn: 1, dur: 30})")
            await A.wait_for_timeout(2500)
            tags = await A.evaluate("document.querySelector('[data-testid=disaster-status]')?.innerText")
            check('전국 효과 표시(통신망 마비)', '통신망' in (tags or ''), (tags or '')[:80].replace('\n', ' / '))
            await A.evaluate("__qaDbg('endDisaster', {})")
            await A.wait_for_timeout(1500)
            check('브라우저 오류 없음', not errs, errs[:3])
            await ctx.close()
            await browser.close()
    finally:
        srv.terminate()
        try: srv.wait(5)
        except Exception: srv.kill()
    fail = [r for r in results if not r['ok']]
    print(f"\nPhase 3 브라우저 점검: {len(results) - len(fail)}/{len(results)} 통과")
    sys.exit(1 if fail else 0)

if __name__ == '__main__':
    asyncio.run(main())
