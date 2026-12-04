# Phase 5 실제 브라우저 점검 (Chromium 3개: A·B·C, 소규모 테스트 서버 SK_BOSS_MODE=small)
# 실행: node build.mjs && python tests/e2e_p5.py
# 서버를 임시 포트·임시 DB·127.0.0.1·SK_TEST_HOOKS=1 로 직접 띄우고 끝나면 그 PID만 종료한다. 스크린샷: var/shots/qa5_*.png
# 접속 안내·J·장치·버튼·치료는 실제 키보드(E·J·Q·Esc·Enter)와 화면 버튼 클릭으로, PvP 는 실제 마우스 클릭으로 한다.
# 시간 단축(p5Activate)·위치 맞추기(p5Tp·qaTpTo)·보스 체력/처치(p5Kill)·물자(qaGive)·체력(qaHp)·출생 보호 종료(qaProtect)는 테스트 훅(forced)이며 [hook] 으로 표시한다.
# 훅을 쓴 세션은 서버가 "개발 테스트"로 저장해야 한다 (결과 화면 표시로 확인).
import asyncio, os, sys, subprocess, tempfile, time, urllib.request, random, json
if hasattr(sys.stdout, 'reconfigure'): sys.stdout.reconfigure(encoding='utf-8', errors='replace'); sys.stderr.reconfigure(encoding='utf-8', errors='replace')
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
STORY = json.load(open(os.path.join(ROOT, 'data', 'story.json'), encoding='utf-8'))
P5 = json.load(open(os.path.join(ROOT, 'data', 'phase5.json'), encoding='utf-8'))

async def shot(pg, name):
    await pg.screenshot(path=os.path.join(OUT, f'qa5_{name}.png'))

async def dbg(pg, op, extra=None):
    return await pg.evaluate(f"__qaDbg('{op}', {json.dumps(extra or {})})")

async def me_hp(pg):
    r = await dbg(pg, 'qaMe')
    return r and r.get('hp')

async def resume(pg):
    await pg.wait_for_timeout(1200)
    if await pg.evaluate("window.__SK.screen") not in ('game', 'region', 'ended'):
        try: await pg.click('text=이전 게임으로 돌아가기', timeout=5000)
        except Exception: pass
    await pg.evaluate(P2.HELPER)
    return await until(pg, "['region','game','ended'].includes(__SK.screen) && __SK.screen", 20)

async def target_kind(pg, kind, tries=6):
    """Q 로 상호작용 대상을 순환해 원하는 종류가 될 때까지 (실제 키)"""
    for _ in range(tries):
        t = await pg.evaluate("__SK.target && __SK.target.kind")
        if t == kind: return True
        await pg.keyboard.press('KeyQ'); await pg.wait_for_timeout(250)
    return (await pg.evaluate("__SK.target && __SK.target.kind")) == kind

async def main():
    db = os.path.join(tempfile.gettempdir(), f'sk-e2ep5-{PORT}.db')
    env = dict(os.environ, PORT=str(PORT), HOST='127.0.0.1', DB_FILE=db, MIN_PLAYERS='2', COUNTDOWN_SEC='2', SK_TEST_HOOKS='1', SK_SEED='12345', SK_DIRECTOR='0', SK_AMBIENT='0', SK_BOSS_MODE='small', JOIN_CUTOFF_SEC='600')
    for k in ('SK_PHASE4', 'SK_PHASE5', 'SK_BOSS_AT', 'SESSION_SEC'): env.pop(k, None)
    log = open(os.path.join(tempfile.gettempdir(), f'e2ep5-srv-{PORT}.log'), 'w')
    srv = subprocess.Popen(['node', '--no-warnings', os.path.join(ROOT, 'dist', 'server.js')], cwd=ROOT, env=env, stdout=log, stderr=log)
    note(f'조건: 시드 12345, 랜덤 재난 디렉터 끔·자연 좀비 끔, SK_BOSS_MODE=small, 포트 {PORT}, 서버 PID {srv.pid}')
    try:
        for _ in range(60):
            try: urllib.request.urlopen(URL + 'api/health', timeout=1); break
            except Exception: time.sleep(0.25)
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader'])
            pages = {}
            for nm, label in (('A', 'QA가'), ('B', 'QA나'), ('C', 'QA다')):
                pages[nm] = await setup(browser, label)
            A, B, C = (pages[k][1] for k in 'ABC')
            ctxC = pages['C'][0]
            errs = {k: pages[k][2] for k in pages}
            await A.click('text=친구와 플레이'); await A.wait_for_timeout(300)
            await A.click('text=비공개 방 만들기')
            code = await until(A, "window.__SK.state.room && window.__SK.state.room.code", 10)
            for pg in (B, C):
                await pg.click('text=친구와 플레이'); await pg.wait_for_timeout(300)
                await pg.fill('input.field', code); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(400)
            await until(A, "window.__SK.state.room && window.__SK.state.room.phase==='lobby' && window.__SK.state.lobbyPlayers.length===3", 120)
            for pg in (A, B, C): await pg.click('button:has-text("준비")')
            ok = all([await until(pg, "window.__SK.screen==='region'", 30) for pg in (A, B, C)])
            check('3명 로비 → 게임 시작', ok, f'방 코드 {code}')

            # ---------------------------------------------------------------- 1. 접속 안내: 오프닝 뉴스 → 경고 → 목표
            news = await until(A, "document.querySelector('[data-testid=intro-news]')?.innerText", 8)
            await shot(A, '01_intro_news')
            check('접속 즉시 오프닝 뉴스 "아포칼립스 출몰" (게임 내 가상 뉴스 표시)', bool(news) and STORY['opening']['headline'] in news and '가상' in news, (news or '')[:60].replace('\n', ' / '))
            await A.click('[data-testid=intro-next]'); await A.wait_for_timeout(300)
            warn = await until(A, "document.querySelector('[data-testid=intro-warn]')?.innerText", 3)
            await shot(A, '02_intro_warn')
            check('두 번째: 경고문 (감염·소음·출혈·약탈자)', bool(warn) and '감염' in warn and '붕대' in warn, (warn or '')[:60].replace('\n', ' / '))
            await A.keyboard.press('Enter'); await A.wait_for_timeout(300)
            brief = await until(A, "document.querySelector('[data-testid=intro-brief]')?.innerText", 3)
            await shot(A, '03_intro_brief')
            check('세 번째: 최종 목표 안내 (파밍 → 서울 집결 → 보스 → 버튼 → 정상화, 17분)', bool(brief) and '서울' in brief and '정상화 버튼' in brief and '17분' in brief and '소규모' in brief, (brief or '')[:80].replace('\n', ' / '))
            await A.click('[data-testid=intro-next]'); await A.wait_for_timeout(300)
            closedA = await A.evaluate("__SK.state.intro === null && !document.querySelector('[data-testid=intro]')")
            await B.keyboard.press('Escape'); await B.wait_for_timeout(300)
            skippedB = await B.evaluate("__SK.state.intro === null")
            await C.click('[data-testid=intro-skip]'); await C.wait_for_timeout(300)
            skippedC = await C.evaluate("__SK.state.intro === null")
            check('안내 닫기: 끝까지 보기(A) · Esc 건너뛰기(B) · 버튼 건너뛰기(C)', closedA and skippedB and skippedC, f'A={closedA} B={skippedB} C={skippedC}')
            newsLog = await until(A, f"(__SK.state.disasters?.news||[]).some(n => n.text === {json.dumps(STORY['opening']['newsLine'])})", 5)
            check('오프닝 뉴스가 뉴스 기록에도 남음 (세션 시작 사건)', bool(newsLog), '')

            sp = await asyncio.gather(*(spawn_flow(pg, 'seoul', prof) for pg, prof in ((A, '소방관'), (B, '의사'), (C, '경찰'))))
            check('3명 서울 출생', all(sp), sp)
            ids = {k: await pages[k][1].evaluate("__SK.state.you") for k in 'ABC'}
            fi = await A.evaluate("__SK.state.finalInfo")
            m = P5['arena']['spawnBlockMargin']
            def blocked(x, y): return fi['zone'][0] - m <= x < fi['zone'][2] + m and fi['zone'][1] - m <= y < fi['zone'][3] + m
            pos = {k: await pages[k][1].evaluate("__SK.me") for k in 'ABC'}
            check('출생 위치: 최종 구역(+여유) 밖', all(not blocked(pos[k]['srvX'], pos[k]['srvY']) for k in 'ABC'), {k: (round(pos[k]['srvX']), round(pos[k]['srvY'])) for k in 'ABC'})

            # ---------------------------------------------------------------- 2. 목표 추적기·J·새로고침
            obj = await until(A, "document.querySelector('[data-testid=objective]')?.innerText", 5)
            check('목표 추적기: 보스 출현까지 남은 시간(서버 시간) + 통제센터 거리', bool(obj) and '재앙의 근원 출현까지' in obj and 'km' in obj, (obj or '').replace('\n', ' / ')[:100])
            await A.keyboard.press('KeyJ'); await A.wait_for_timeout(400)
            bj = await A.evaluate("!!document.querySelector('[data-testid=brief]')")
            await shot(A, '04_brief_J')
            await A.keyboard.press('KeyJ'); await A.wait_for_timeout(300)
            bj2 = await A.evaluate("!document.querySelector('[data-testid=brief]')")
            check('J: 목표 안내 열기/닫기', bj and bj2, '')
            await A.keyboard.press('KeyM'); await A.wait_for_timeout(900)
            await shot(A, '05_map_control')
            await A.keyboard.press('KeyM'); await A.wait_for_timeout(300)
            note('전국 지도 통제센터 표시: 스크린샷 qa5_05_map_control.png (캔버스 그림 — 눈으로 확인)')
            await A.reload(); await A.wait_for_timeout(1500)
            scr = await resume(A)
            await A.wait_for_timeout(1500)
            again = await A.evaluate("__SK.state.intro")
            check('새로고침(같은 세션 재접속): 접속 안내를 다시 띄우지 않음', scr in ('game', 'region') and again is None, f'화면 {scr}, intro={again}')

            # ---------------------------------------------------------------- 3. 개방 (훅)
            for pg in (A, B, C): await dbg(pg, 'qaProtect', {'sec': 0})
            act = await dbg(A, 'p5Activate')
            note(f"[hook] p5Activate → 경과 {round((act or {}).get('elapsed', 0))}초 (bossAt {fi['bossAt']}) / 3명 출생 보호 종료")
            await dbg(A, 'p5Tp', {'at': 'A'}); await dbg(B, 'p5Tp', {'at': 'B'}); await dbg(C, 'p5Tp', {'at': 'A', 'off': 1.6, 'ang': 0})
            note('[hook] A → 장치 A 옆, B → 장치 B 옆, C → 장치 A 옆')
            await A.wait_for_timeout(1500)
            hud = await until(A, "document.querySelector('[data-testid=boss-hud]')?.innerText", 5)
            al = await until(A, f"(__SK.state.disasters?.news||[]).some(n => n.text === {json.dumps(STORY['alerts']['newsBossActive'])})", 4)
            await shot(A, '06_boss_active')
            check('개방: 보스 HUD (이름·단계·방어막·장치 상태) + 개방 뉴스', bool(hud) and '재앙의 근원' in hud and '방어막' in hud and bool(al), (hud or '').replace('\n', ' / ')[:120])
            seen = await until(A, "__SK.npcs.some(n => n.s === 'zero')", 4)
            check('보스 엔티티 화면 표시 (스냅샷)', bool(seen), '')

            # ---------------------------------------------------------------- 4. 휴전 (실제 클릭)
            h0 = await me_hp(A)
            posA = await A.evaluate("__SK.me")
            await dbg(C, 'qaTpTo', {'target': ids['A'], 'dist': 1.1}); await C.wait_for_timeout(900)
            n = 0
            for _ in range(2):
                pt = await C.evaluate(f"(() => {{ const o = __SK.others.find(o => o.id === {ids['A']}); return o ? __SK.screenOf(o.x, o.y - 0.3) : null; }})()")
                if not pt: break
                await C.mouse.click(pt['x'], pt['y'] - 12); n += 1; await C.wait_for_timeout(500)
            h1 = await me_hp(A)
            toastC = await C.evaluate("__SK.state.toast && __SK.state.toast.text")
            check('휴전 구역: 다른 생존자 클릭 공격 → 피해 없음', n > 0 and h1 == h0, f'클릭 {n}회, A 체력 {h0}→{h1}, 안내 "{toastC}"')

            # ---------------------------------------------------------------- 5. 제어 장치 (실제 E)
            await dbg(C, 'p5Tp', {'at': 'gate'}); note('[hook] C → 단지 출입구')
            await A.wait_for_timeout(600)
            prA = await until(A, "(__SK.hud.prompt||'').includes('제어 장치 A') && __SK.hud.prompt", 4)
            prB = await until(B, "(__SK.hud.prompt||'').includes('제어 장치 B') && __SK.hud.prompt", 4)
            check('장치 옆 프롬프트 "E — 조작하기 (제어 장치 …)"', bool(prA) and bool(prB) and '조작하기' in prA, f'A "{prA}" / B "{prB}"')
            await A.keyboard.press('KeyE'); await B.keyboard.press('KeyE')
            await A.wait_for_timeout(1200)
            await shot(A, '07_device_holding')
            weak = await until(A, "__SK.state.final?.boss?.shield === 'weak'", P5['modes']['small']['holdSec'] + 4)
            sh = await A.evaluate("document.querySelector('[data-testid=boss-shield]')?.innerText")
            check('A·B 가 각각 E 로 장치 유지 → 방어막 약화 (HUD 표시)', bool(weak) and '약화' in (sh or ''), sh)

            # ---------------------------------------------------------------- 6. 공격 예고 표시
            await dbg(A, 'p5Attack', {'id': 'quake'})
            hz = await until(A, "(__SK.state.final?.hz||[]).some(h => h.k === 'quake') && __SK.state.final.hz.find(h => h.k === 'quake')", 3)
            await A.wait_for_timeout(500)
            await shot(A, '08_telegraph_quake')
            check('보스 공격 예고: 서버 예고 정보 수신 (예고 시간 ≥ 설정값) + 화면 표시', bool(hz) and hz['hitAt'] - hz['warnAt'] >= P5['attacks']['quake']['warn'] - 0.01, f"[hook] p5Attack quake, 예고 {hz and round(hz['hitAt'] - hz['warnAt'], 2)}초 (스크린샷 qa5_08)")
            await A.wait_for_timeout(2500)

            # ---------------------------------------------------------------- 7. 다른 생존자 치료 (실제 E)
            # 보스는 전투 공간 안 생존자만 노린다 → 치료 시험은 단지 출입구(전투 공간 밖)에서
            await dbg(A, 'p5Tp', {'at': 'gate'}); await A.wait_for_timeout(500)
            await dbg(B, 'qaGive', {'id': 'firstaid', 'q': 2}); await dbg(A, 'qaHp', {'hp': 35})
            await dbg(B, 'qaTpTo', {'target': ids['A'], 'dist': 1.2}); await B.wait_for_timeout(1000)
            note('[hook] A → 단지 출입구(전투 공간 밖), B 구급상자 2 지급, A 체력 35, B → A 옆')
            got = await target_kind(B, 'p')
            pr = await B.evaluate("__SK.hud.prompt")
            ha0 = await me_hp(A)
            if got: await B.keyboard.press('KeyE'); await B.wait_for_timeout(700)
            ha1 = await me_hp(A)
            check('다른 생존자 치료: 프롬프트 "치료하기" + E → 체력 회복 (서버가 의료품 선택)', got and '치료하기' in (pr or '') and ha1 > ha0, f'"{pr}" A 체력 {ha0}→{ha1}')

            # ---------------------------------------------------------------- 8. 처치 → 정상화 버튼 → 엔딩·결과
            k = await dbg(A, 'p5Kill'); note(f"[hook] p5Kill → {(k or {}).get('stage')}")
            rdy = await until(A, "__SK.state.final?.stage === 'NORMALIZATION_READY'", 6)
            bh = await until(A, "document.querySelector('[data-testid=button-hud]')?.innerText", 3)
            check('처치 → 정상화 버튼 HUD', bool(rdy) and bool(bh) and '정상화 버튼' in bh, (bh or '').replace('\n', ' / ')[:80])
            await dbg(B, 'p5Tp', {'at': 'button'}); await B.wait_for_timeout(900)
            prb = await until(B, "(__SK.hud.prompt||'').includes('정상화 버튼') && __SK.hud.prompt", 4)
            await B.keyboard.press('KeyE')
            await B.wait_for_timeout(1200)
            await shot(B, '09_button_hold')
            end = await until(A, "document.querySelector('[data-testid=ending]')?.innerText", P5['button']['holdSec'] + 5)
            await shot(A, '10_ending_victory')
            check('버튼 E 유지 → 승리 엔딩 연출 (모든 접속자)', bool(prb) and bool(end) and '대한민국을 구했습니다' in end and bool(await until(C, "__SK.state.outcome?.outcome === 'victory'", 3)), (prb or '')[:40])
            mv0 = await A.evaluate("__SK.me")
            await A.keyboard.down('KeyD'); await A.wait_for_timeout(700); await A.keyboard.up('KeyD')
            mv1 = await A.evaluate("__SK.me")
            check('확정 후 월드 정지: 이동 입력 무시', abs(mv1['srvX'] - mv0['srvX']) < 0.05 and abs(mv1['srvY'] - mv0['srvY']) < 0.05, f"({mv0['srvX']:.2f},{mv0['srvY']:.2f})→({mv1['srvX']:.2f},{mv1['srvY']:.2f})")
            await A.mouse.click(640, 400); await A.wait_for_timeout(500)
            res = await until(A, "document.querySelector('[data-testid=results]')?.innerText", 4)
            await shot(A, '11_results')
            check('엔딩 건너뛰기 → 결과 화면 (공동 승리·시상·기여도)', bool(res) and '공동 승리' in res and '대한민국의 영웅' in res and '생존자 기여도' in res, (res or '')[:80].replace('\n', ' / '))
            tag = await A.evaluate("!!document.querySelector('[data-testid=results-test]')")
            saved = await A.evaluate("document.querySelector('[data-testid=results-saved]')?.innerText")
            check('결과: 개발 테스트 표시(훅 사용) + 저장 상태 표시', tag and saved in ('결과 저장됨',), f'저장 "{saved}"')
            ach = await A.evaluate("document.querySelector('[data-testid=results]')?.innerText.includes('업적에 반영되지 않습니다')")
            check('개발 테스트 결과는 업적 미반영 안내', bool(ach), '')
            sid = await A.evaluate("__SK.state.outcome.sessionId")
            # C: 엔딩 중 새로고침 → 같은 결과
            await C.reload(); await C.wait_for_timeout(1500)
            await resume(C)
            same = await until(C, f"__SK.state.outcome && __SK.state.outcome.sessionId === {json.dumps(sid)} && __SK.state.outcome.outcome", 8)
            check('엔딩 중 새로고침(재접속): 같은 세션 결과 다시 받음', same == 'victory', f'outcome={same}')
            ended = await until(A, "__SK.screen === 'ended' && document.querySelector('[data-testid=results]') && true", P5['timeline']['endingSec'] + 6)
            await shot(A, '12_ended_results')
            check(f"엔딩({P5['timeline']['endingSec']}초) 뒤 방 종료 → 결과 화면 유지", bool(ended), '')
            await A.click('[data-testid=results-leave]'); await A.wait_for_timeout(800)
            check('결과 화면 → 메인 메뉴로', await A.evaluate("__SK.screen") == 'menu', '')

            for k2, e in errs.items():
                check(f'{k2}: 페이지 오류 없음', not e, '; '.join(e)[:200])
            await browser.close()
    except Exception as ex:
        import traceback
        check('예외 없이 완료', False, traceback.format_exc()[-600:])
    finally:
        srv.terminate()
        try: srv.wait(timeout=5)
        except Exception: srv.kill()
        for suf in ('', '-wal', '-shm'):
            try: os.remove(db + suf)
            except Exception: pass
    fail = sum(1 for r in results if not r['ok'])
    print(f"\nPhase 5 브라우저 점검: {len(results) - fail}/{len(results)} 통과")
    sys.exit(1 if fail else 0)

asyncio.run(main())
