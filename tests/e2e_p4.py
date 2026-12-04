# Phase 4 실제 브라우저 점검 (Chromium 5개: A·B·C·D 4명 + 정원 확인용 E)
# 실행: node build.mjs && python tests/e2e_p4.py
# 서버를 임시 포트·임시 DB·127.0.0.1·SK_TEST_HOOKS=1 로 직접 띄우고 끝나면 그 PID만 종료한다. 스크린샷: var/shots/qa4_*.png
# 공격은 실제 마우스 클릭, 파티·거래·현상금은 실제 P/C 화면 버튼 클릭으로 한다.
# 위치 맞추기(qaTpTo)·출생 보호 종료(qaProtect)·체력 낮추기(qaHp)·물자 지급(qaGive)·재난 발생은 QA 훅(forced)이며 결과에 [hook] 으로 표시한다.
import asyncio, os, sys, subprocess, tempfile, time, urllib.request, random, json
if hasattr(sys.stdout, 'reconfigure'): sys.stdout.reconfigure(encoding='utf-8', errors='replace'); sys.stderr.reconfigure(encoding='utf-8', errors='replace')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from playwright.async_api import async_playwright
import e2e_p2 as P2

ROOT = P2.ROOT
PORT = 21000 + random.randint(0, 800)
P2.PORT = PORT
P2.URL = URL = f'http://127.0.0.1:{PORT}/'
OUT = P2.OUT
results = P2.results
check, note, until, setup, spawn_flow = P2.check, P2.note, P2.until, P2.setup, P2.spawn_flow

async def shot(pg, name):
    await pg.screenshot(path=os.path.join(OUT, f'qa4_{name}.png'))

async def dbg(pg, op, extra=None):
    return await pg.evaluate(f"__qaDbg('{op}', {json.dumps(extra or {})})")

async def pvp(pg):
    return await dbg(pg, 'qaPvp')

async def hp(pg):
    r = await pvp(pg)
    return r and r['me'] and r['me']['hp']

async def close_panels(pg):
    await pg.evaluate("(() => { const s = __SK.state; })()")
    for _ in range(2):
        if await pg.evaluate("__SK.state.showParty || __SK.state.showJustice || __SK.state.showMap"):
            await pg.keyboard.press('Escape'); await pg.wait_for_timeout(200)

async def click_player(pg, target_id, times=1, gap=450):
    """화면에 보이는 대상 생존자를 실제 마우스로 클릭(공격). 보이지 않으면 0 반환"""
    n = 0
    for _ in range(times):
        pos = await pg.evaluate(f"(() => {{ const o = __SK.others.find(o => o.id === {target_id}); return o ? __SK.screenOf(o.x, o.y - 0.3) : null; }})()")
        if not pos: break
        await pg.mouse.click(pos['x'], pos['y'] - 12); n += 1
        await pg.wait_for_timeout(gap)
    return n

async def open_party(pg):
    if not await pg.evaluate("__SK.state.showParty"):
        await pg.keyboard.press('KeyP'); await pg.wait_for_timeout(400)

async def open_justice(pg):
    if not await pg.evaluate("__SK.state.showJustice"):
        await pg.keyboard.press('KeyC'); await pg.wait_for_timeout(600)

async def resume(pg):
    """새로고침 후 같은 방으로 복귀 (메뉴의 '이전 게임으로 돌아가기' — 기존 e2e2·e2e_p2 와 같은 흐름)"""
    await pg.wait_for_timeout(1200)
    if await pg.evaluate("window.__SK.screen") not in ('game', 'region'):
        try: await pg.click('text=이전 게임으로 돌아가기', timeout=5000)
        except Exception: pass
    await pg.evaluate(P2.HELPER)
    return await until(pg, "['region','game'].includes(__SK.screen) && __SK.screen", 20)

async def hit_until_damage(att, vic_pg, vic_id, tries=3):
    """실제 클릭 공격을 피해가 들어갈 때까지 최대 tries 회 (순간이동 직후 화면 위치 보정 지연 대비)"""
    h0 = await hp(vic_pg); n = 0; h1 = h0
    for _ in range(tries):
        n += await click_player(att, vic_id, 1, 500)
        h1 = await hp(vic_pg)
        if h1 < h0: break
    return n, h0, h1

async def tp_next(pg, target_pg, target_id, label):
    """대상 옆(시야 확보)으로 [hook] 순간이동. 실패하면 거리를 바꿔 재시도, 그래도 안 되면 대상을 이쪽으로"""
    for dd in (1.1, 1.0, 1.3, 0.9):
        r = await dbg(pg, 'qaTpTo', {'target': target_id, 'dist': dd})
        if r and r.get('ok'): note(f'[hook] {label} ({dd}타일)'); break
    else:
        me = await pg.evaluate("__SK.state.you")
        r = await dbg(target_pg, 'qaTpTo', {'target': me, 'dist': 1.1})
        note(f"[hook] {label} — 반대로 대상을 이동 ({bool(r and r.get('ok'))})")
    await pg.wait_for_timeout(900)
    return r

async def roster_btn(pg, pid, testid):
    sel = f'[data-testid=roster-row][data-id="{pid}"] [data-testid={testid}]'
    await pg.wait_for_selector(sel, timeout=5000)
    await pg.click(sel)

async def main():
    db = os.path.join(tempfile.gettempdir(), f'sk-e2ep4-{PORT}.db')
    env = dict(os.environ, PORT=str(PORT), HOST='127.0.0.1', DB_FILE=db, MIN_PLAYERS='2', COUNTDOWN_SEC='2', SK_TEST_HOOKS='1', SK_SEED='12345', SK_DIRECTOR='0', SK_AMBIENT='0', JOIN_CUTOFF_SEC='600')
    env.pop('SK_PHASE4', None)
    log = open(os.path.join(tempfile.gettempdir(), f'e2ep4-srv-{PORT}.log'), 'w')
    srv = subprocess.Popen(['node', '--no-warnings', os.path.join(ROOT, 'dist', 'server.js')], cwd=ROOT, env=env, stdout=log, stderr=log)
    note(f'조건: 시드 12345, 랜덤 재난 디렉터 끔·자연 좀비 끔, 포트 {PORT}, 서버 PID {srv.pid}')
    try:
        for _ in range(60):
            try: urllib.request.urlopen(URL + 'api/health', timeout=1); break
            except Exception: time.sleep(0.25)
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader'])
            # 0. 이름 화면의 계정 복구 안내
            c0 = await browser.new_context(viewport={'width': 1280, 'height': 800}); p0 = await c0.new_page()
            await p0.goto(URL); await p0.wait_for_timeout(900)
            rec = await until(p0, "document.querySelector('[data-testid=account-recovery]')?.innerText", 5)
            check('이름 화면: 계정 복구 입력 + 새 계정 비연결 안내', bool(rec) and '자동으로 연결되지 않습니다' in rec, (rec or '')[:80].replace('\n', ' / '))
            await c0.close()

            pages = {}
            for nm, label in (('A', 'QA가'), ('B', 'QA나'), ('C', 'QA다'), ('D', 'QA라'), ('E', 'QA마')):
                pages[nm] = await setup(browser, label)
            A, B, C, D, E = (pages[k][1] for k in 'ABCDE')
            errs = {k: pages[k][2] for k in pages}
            await A.click('text=친구와 플레이'); await A.wait_for_timeout(300)
            await A.click('text=비공개 방 만들기')
            code = await until(A, "window.__SK.state.room && window.__SK.state.room.code", 10)
            for pg in (B, C, D, E):
                await pg.click('text=친구와 플레이'); await pg.wait_for_timeout(300)
                await pg.fill('input.field', code); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(400)
            await until(A, "window.__SK.state.room && window.__SK.state.room.phase==='lobby' && window.__SK.state.lobbyPlayers.length===5", 120)
            for pg in (A, B, C, D, E): await pg.click('button:has-text("준비")')
            ok = all([await until(pg, "window.__SK.screen==='region'", 30) for pg in (A, B, C, D, E)])
            check('5명 로비 → 출생 지역 선택', ok, f'방 코드 {code}')
            sp = await asyncio.gather(*(spawn_flow(pg, 'daejeon', prof) for pg, prof in ((A, '소방관'), (B, '의사'), (C, '경찰'), (D, '군인'), (E, '무직'))))
            check('5명 대전 출생', all(sp), sp)
            ids = {k: await pages[k][1].evaluate("__SK.state.you") for k in 'ABCDE'}
            note(f'플레이어 번호 {ids}')

            # 1. 출생 보호 HUD + 보호 중 공격 차단 (실제 클릭)
            prot = await until(A, "document.querySelector('[data-testid=protect]')?.innerText", 4)
            check('출생 보호 HUD (공격·피격 모두 불가 안내)', bool(prot) and '공격·피격 모두 불가' in prot, (prot or '').replace('\n', ' '))
            r = await dbg(B, 'qaTpTo', {'target': ids['A'], 'dist': 1.1}); note(f"[hook] B → A 옆 1.1타일 {r and r.get('forced')}")
            await B.wait_for_timeout(700)
            h0 = await hp(A); n = await click_player(B, ids['A'], 2); h1 = await hp(A)
            check('출생 보호 중 공격 → 피해 없음 (실제 클릭)', n > 0 and h1 == h0, f'클릭 {n}회, A 체력 {h0}→{h1}')
            for pg in (A, B, C, D, E): await dbg(pg, 'qaProtect', {'sec': 0})
            note('[hook] 5명 출생 보호 강제 종료 (qaProtect sec=0)')
            await A.wait_for_timeout(400)

            # 2. 벽: 벽 너머 생존자는 화면에 안 보이고 공격도 닿지 않음
            r = None; tgt = None; dd = None
            # 출생점 근처가 개활지라 벽이 없으면: E 를 대전 시장 건물 안쪽 벽 옆으로 옮긴다 [hook qaSpecialty + tp]
            sp = await dbg(E, 'qaSpecialty', {'region': 'daejeon'})
            bd = (sp or {}).get('building')
            if bd:
                rt = await dbg(E, 'tp', {'x': bd['x'] + 1.5, 'y': bd['y'] + 1.5, 'r': 1.6})
                note(f"[hook] E → 대전 시장 건물#{bd['id']} 안쪽 모서리 ({(rt or {}).get('ok')})")
                await E.wait_for_timeout(600)
            for k in ('E', 'A', 'C', 'D'):
                for dd in (1.0, 1.2, 1.4, 2.2, 3.0):
                    r = await dbg(B, 'qaTpTo', {'target': ids[k], 'dist': dd, 'behindWall': True})
                    if r and r.get('ok'): tgt = k; break
                if tgt: break
            if tgt:
                T = pages[tgt][1]
                note(f'[hook] B → {tgt} 와 벽을 사이에 둔 {dd}타일 지점')
                await B.wait_for_timeout(2200)  # 클라이언트는 안 보이게 된 생존자를 1.5초 뒤 지운다 → 그 뒤에 판정
                vis = await B.evaluate(f"__SK.others.some(o => o.id === {ids[tgt]})")
                me = (await pvp(T))['me']; bm = (await pvp(B))['me']
                import math
                aim = math.atan2(me['y'] - bm['y'], me['x'] - bm['x'])
                # 벽 두께(1타일) 때문에 근접 무기는 원래 닿지 않는다 → 권총으로 벽 너머 사격 [hook qaGive]
                await dbg(B, 'qaGive', {'id': 'pistol', 'q': 1}); await dbg(B, 'qaGive', {'id': 'ammo_9mm', 'q': 12})
                await B.wait_for_timeout(500)
                puid = await B.evaluate("(__SK.self.inv||[]).find(i => i && i.id === 'pistol')?.uid")
                eq = await B.evaluate(f"__qaAct({{k: 'equip', uid: {puid}}})") if puid else None
                note(f"[hook] B 권총·9mm 지급 후 장착 {bool(eq and eq.get('ok'))}")
                h0 = await hp(T)
                for _ in range(3): await B.evaluate(f"__qaAct({{k: 'attack', aim: {aim}}})"); await B.wait_for_timeout(600)
                h1 = await hp(T)
                ammo = await B.evaluate("(__SK.self.inv||[]).filter(i=>i&&i.id==='ammo_9mm').reduce((a,i)=>a+i.q,0)")
                check('벽 너머: 화면에 표시 안 됨 + 권총 사격 피해 없음', bool(eq and eq.get('ok')) and (not vis) and h1 == h0, f'거리 {dd}, B 화면에 {tgt} 표시={vis}, 체력 {h0}→{h1}, 남은 탄 {ammo}/12(발사 확인)')
                # 대조: 같은 권총으로 벽 없이 맞히면 피해가 들어간다
                await dbg(B, 'qaTpTo', {'target': ids[tgt], 'dist': 2.2})
                await B.wait_for_timeout(700)
                me = (await pvp(T))['me']; bm = (await pvp(B))['me']
                aim2 = math.atan2(me['y'] - bm['y'], me['x'] - bm['x'])
                h2 = await hp(T)
                for _ in range(3):
                    await B.evaluate(f"__qaAct({{k: 'attack', aim: {aim2}}})"); await B.wait_for_timeout(600)
                    if (await hp(T)) < h2: break
                h3 = await hp(T)
                check('대조: 같은 거리·벽 없음 → 권총 피해 O', h3 < h2, f'[hook] 같은 거리 개활 지점, 체력 {h2}→{h3}')
            else:
                check('벽 너머 확인 (미실행: 벽 너머 지점 없음)', False, str(r))

            # 3. 파티: P 화면 초대·수락, 최대 4명(A·B·C·E), D 초대 거부
            # (위 대조 사격으로 B·E 는 전투 중 → 전투 잠금 15초가 지나야 파티 가입 가능: 규칙대로 기다린다)
            await A.wait_for_timeout(16000)
            note('전투 잠금(15초) 대기 후 파티 결성')
            await dbg(B, 'qaTpTo', {'target': ids['A'], 'dist': 1.1})
            await open_party(A)
            for k in ('B', 'C', 'E'):
                await roster_btn(A, ids[k], 'invite-btn'); await A.wait_for_timeout(300)
                pg = pages[k][1]
                await open_party(pg)
                await pg.wait_for_selector('[data-testid=party-invite] button:has-text("수락")', timeout=5000)
                await pg.click('[data-testid=party-invite] button:has-text("수락")'); await pg.wait_for_timeout(400)
            members = await until(A, "document.querySelectorAll('[data-testid=party-member]').length === 4 && 4", 5)
            await shot(A, '01_party4')
            toast0 = await A.evaluate("__SK.state.toasts ? __SK.state.toasts.length : 0")
            await roster_btn(A, ids['D'], 'invite-btn'); await A.wait_for_timeout(600)
            dinv = await D.evaluate("(__SK.state.social?.invites || []).length")
            check('파티 4명 결성 (P 화면 초대·수락) + 5번째 초대 거부', members == 4 and dinv == 0, f'인원 {members}, D 받은 초대 {dinv}')
            for pg in (A, B, C, E): await close_panels(pg)
            # 파티원 공격 차단
            await B.wait_for_timeout(500)
            h0 = await hp(A); n = await click_player(B, ids['A'], 2); h1 = await hp(A)
            check('같은 파티원 공격 → 피해 없음 (실제 클릭)', n > 0 and h1 == h0, f'클릭 {n}회, A 체력 {h0}→{h1}')

            # 4. 거래: A 붕대 2 ↔ B 물 1 (P 화면 요청·수락, 거래 창 클릭)
            await dbg(A, 'qaGive', {'id': 'bandage', 'q': 3}); await dbg(B, 'qaGive', {'id': 'water', 'q': 2}); note('[hook] A 붕대 3, B 물 2 지급')
            await A.wait_for_timeout(500)
            cnt = lambda pg, iid: pg.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{iid}').reduce((a,i)=>a+i.q,0)")
            before = [await cnt(A, 'bandage'), await cnt(A, 'water'), await cnt(B, 'bandage'), await cnt(B, 'water')]
            await open_party(A)
            await roster_btn(A, ids['B'], 'trade-btn'); await A.wait_for_timeout(400)
            await open_party(B)
            await B.wait_for_selector('[data-testid=trade-req] button:has-text("거래 수락")', timeout=5000)
            await B.click('[data-testid=trade-req] button:has-text("거래 수락")')
            ok = await until(A, "!!document.querySelector('[data-testid=trade-panel]')", 5) and await until(B, "!!document.querySelector('[data-testid=trade-panel]')", 5)
            for pg in (A, B): await pg.evaluate("__SK.state.showParty && document.querySelector('[data-testid=party-panel] button.btn')?.click()")
            async def offer_one(pg, iid, rightclicks=0):
                idx = await pg.evaluate(f"(__SK.self.inv||[]).filter(Boolean).findIndex(i => i.id === '{iid}')")
                cell = pg.locator('[data-testid=trade-inv] > *').nth(idx)
                if rightclicks:
                    for _ in range(rightclicks): await cell.click(button='right'); await pg.wait_for_timeout(120)
                else: await cell.click()
                await pg.click('[data-testid=trade-offer]'); await pg.wait_for_timeout(500)
            await offer_one(A, 'bandage', rightclicks=2)
            await offer_one(B, 'water', rightclicks=1)
            await shot(A, '02_trade')
            ver = await A.evaluate("__SK.state.social?.trade?.ver")
            await A.click('[data-testid=trade-confirm]'); await A.wait_for_timeout(300)
            await B.click('[data-testid=trade-confirm]')
            closed = await until(A, "!document.querySelector('[data-testid=trade-panel]')", 5)
            await A.wait_for_timeout(500)
            after = [await cnt(A, 'bandage'), await cnt(A, 'water'), await cnt(B, 'bandage'), await cnt(B, 'water')]
            check('거래 성공 (같은 버전 양쪽 승인, 정확한 수량)', bool(ok) and bool(closed) and after == [before[0] - 2, before[1] + 1, before[2] + 2, before[3] - 1], f'버전 {ver}, [A붕대,A물,B붕대,B물] {before}→{after}')
            # 거래 취소
            await open_party(A); await roster_btn(A, ids['B'], 'trade-btn'); await A.wait_for_timeout(300)
            await open_party(B)
            await B.wait_for_selector('[data-testid=trade-req] button:has-text("거래 수락")', timeout=5000)
            await B.click('[data-testid=trade-req] button:has-text("거래 수락")')
            await until(B, "!!document.querySelector('[data-testid=trade-panel]')", 5)
            await B.click('[data-testid=trade-cancel]')
            gone = await until(A, "!document.querySelector('[data-testid=trade-panel]') && !__SK.state.social?.trade", 5)
            same = [await cnt(A, 'bandage'), await cnt(A, 'water'), await cnt(B, 'bandage'), await cnt(B, 'water')] == after
            check('거래 취소 → 양쪽 창 닫힘, 물자 변화 없음', bool(gone) and same)
            for pg in (A, B): await close_panels(pg)

            # 5. 지도(M): 파티원 표시, 일반 생존자는 도시만
            await A.keyboard.press('KeyM'); await A.wait_for_timeout(1500)
            rows = await A.evaluate("[...document.querySelectorAll('[data-testid=map-row]')].map(e => e.innerText)")
            mp = await A.evaluate("__SK.state.mapPlayers.map(p => ({id: p.id, x: p.x, pt: p.pt, me: p.me, city: p.city}))")
            leak = [m for m in mp if not m.get('me') and not m.get('pt') and m.get('x') is not None]
            check('지도: 파티원 정확 위치, 파티 아닌 D 는 도시만 (클라이언트 수신값)', len(leak) == 0 and any(m.get('pt') and m.get('x') is not None for m in mp), f"목록 {rows}")
            await shot(A, '03_map_party')

            # 6. 정당방위: D(파티 밖) → C 불법 유효타 → C 반격 합법
            await close_panels(A)
            await tp_next(D, C, ids['C'], 'D → C 옆')
            n, h0, h1 = await hit_until_damage(D, C, ids['C'])
            hud = await until(C, "document.querySelector('[data-testid=pvp-hud]')?.innerText", 4)
            check('불법 유효타 → 피해자 HUD 정당방위 (실제 클릭)', n > 0 and h1 < h0 and bool(hud) and '정당방위' in hud, f'C 체력 {h0}→{h1}, HUD "{(hud or "").strip()}"')
            n, h0, h1 = await hit_until_damage(C, D, ids['D'])
            await open_justice(C)
            jc = await until(C, "document.querySelector('[data-testid=justice-me]')?.innerText", 4)
            check('정당방위 반격 → 피해 O, 반격자 불법 유효타 0', n > 0 and h1 < h0 and bool(jc) and '불법 유효타 0' in jc, f'D 체력 {h0}→{h1}, C 기록 "{(jc or "").splitlines()[1] if jc else ""}"')
            await close_panels(C)

            # 7. 불법 살해 → 빨간 이름·수배
            await dbg(C, 'qaHp', {'hp': 2}); note('[hook] C 체력 2')
            await D.wait_for_timeout(300)
            n = await click_player(D, ids['C'], 6, 500)
            dead = await until(C, "__SK.state.alive === false || (__SK.self && __SK.self.alive === false)", 5)
            await open_justice(D)
            jd = await until(D, "document.querySelector('[data-testid=justice-me]')?.innerText.includes('영구 악명') && document.querySelector('[data-testid=justice-me]').innerText", 5)
            await shot(D, '04_red_name')
            alert = await A.evaluate("JSON.stringify(__SK.state.toasts || '')")
            check('불법 살해 → 영구 악명·수배 (C 화면)', bool(dead) and bool(jd) and '현재 수배 중' in jd, f'클릭 {n}회, D "{(jd or "").splitlines()[0] if jd else ""}"')
            await close_panels(D)

            # 8. 현상금: A 가 C 화면에서 계약 수락 → D 처치 → 1회 지급
            await open_justice(A)
            await A.wait_for_selector('[data-testid=accept-contract]', timeout=6000)
            await A.click('[data-testid=accept-contract]'); await A.wait_for_timeout(800)
            acc = await until(A, "document.querySelector('[data-testid=wanted-row]')?.innerText.includes('수락함')", 4)
            await shot(A, '05_contract')
            await close_panels(A)
            await tp_next(A, D, ids['D'], 'A → D 옆'); await dbg(D, 'qaHp', {'hp': 2}); note('[hook] D 체력 2')
            n = await click_player(A, ids['D'], 6, 500)
            await until(D, "__SK.self && __SK.self.alive === false", 5)
            await open_justice(A)
            paid = await until(A, "[...document.querySelectorAll('[data-testid=contract-row]')].some(e => e.innerText.includes('지급 완료')) && document.querySelector('[data-testid=justice-me]').innerText", 6)
            await A.wait_for_timeout(2500)
            jm = await A.evaluate("document.querySelector('[data-testid=justice-me]')?.innerText")
            check('현상금 계약 수락 → 처치 → 지급 1회 (포인트 100, 헌터 범죄 0)', bool(acc) and bool(paid) and '현상금 포인트 100' in (jm or '') and '불법 유효타 0' in (jm or ''), f'클릭 {n}회, A "{(jm or "").splitlines()[1] if jm else ""}"')
            await shot(A, '06_paid')
            await close_panels(A)

            # 9. 빨간 이름 유지: D 재출생 + 새로고침(재접속)
            await D.wait_for_timeout(20500)
            await D.reload()
            scr = await resume(D)
            if not await D.evaluate("!!(__SK.self && __SK.self.alive)"):
                # 사망 화면 → 재출생 (e2e_p2 와 같은 흐름)
                await until(D, "document.body.innerText.includes('다시 태어나기') && !document.body.innerText.includes('재출생 대기')", 30)
                await D.click('text=지역·직업 선택하고 다시 태어나기')
                await until(D, "window.__SK.screen==='region' || __SK.state.respawnPicking", 10)
                await spawn_flow(D, 'daejeon', '군인')
            note(f"D 새로고침 후 화면 {scr}, 생존 {await D.evaluate('!!(__SK.self && __SK.self.alive)')}")
            await open_justice(D)
            jd2 = await until(D, "document.querySelector('[data-testid=justice-me]')?.innerText.includes('영구 악명') && document.querySelector('[data-testid=justice-me]').innerText", 6)
            check('빨간 이름 유지: 사망·재출생·새로고침(재접속) 후', bool(jd2) and '현재 수배 중' not in jd2, f'"{(jd2 or "").splitlines()[0] if jd2 else ""}" (수배는 사망으로 종료)')
            await close_panels(D)

            # 10. 통신망 마비 지도
            r = await dbg(A, 'disaster', {'id': 'comms', 'warn': 0, 'dur': 40}); note(f"[hook] 통신망 마비 강제 발생 {bool(r and r.get('ok'))}")
            await A.keyboard.press('KeyM')
            banner = await until(A, "document.querySelector('[data-testid=map-comms]')?.innerText", 12)
            await A.wait_for_timeout(1500)
            rows = await A.evaluate("document.querySelectorAll('[data-testid=map-row]').length")
            await shot(A, '07_map_comms')
            check('통신망 마비: 지도에 나만 (파티원·생존자 목록 끊김)', bool(banner) and rows == 1, f'행 {rows}')
            await dbg(A, 'endDisaster', {})
            back = await until(A, "!document.querySelector('[data-testid=map-comms]') && document.querySelectorAll('[data-testid=map-row]').length > 1 && document.querySelectorAll('[data-testid=map-row]').length", 15)
            check('통신망 복구 → 지도 재계산', bool(back), f'행 {back}')
            await close_panels(A)

            # 11. 재접속: B 새로고침 → 파티 유지, A 지도에 B 정확 위치
            await B.reload()
            await resume(B)
            await until(B, "__SK.screen==='game' && __SK.me && __SK.me.spawned", 20)
            pm = await until(B, "(__SK.state.social?.party?.members || []).length", 6)
            bx = await until(A, f"__SK.state.mapPlayers.some(p => p.id === {ids['B']} && p.pt && p.x != null)", 6)
            check('재접속(새로고침) 후 파티 유지 + 파티원 위치 복구', pm == 4 and bool(bx), f'B 파티 인원 {pm}')

            pe = {k: [e for e in v if 'WebSocket' not in e] for k, v in errs.items()}
            check('페이지 오류 없음', not any(pe.values()), {k: v[:2] for k, v in pe.items() if v})
            await browser.close()
    except Exception as e:
        import traceback; traceback.print_exc()
        check('예외 없이 완료', False, str(e)[:300])
    finally:
        srv.terminate()
        try: srv.wait(5)
        except Exception: srv.kill()
        try: os.remove(db)
        except Exception: pass
    fail = sum(1 for r in results if not r['ok'])
    print(f"\nPhase 4 브라우저 점검: {len(results) - fail}/{len(results)} 통과")
    with open(os.path.join(OUT, 'e2e_p4.json'), 'w', encoding='utf8') as f:
        json.dump({'port': PORT, 'results': results, 'notes': P2.notes}, f, ensure_ascii=False, indent=1)
    sys.exit(1 if fail else 0)

if __name__ == '__main__':
    asyncio.run(main())
