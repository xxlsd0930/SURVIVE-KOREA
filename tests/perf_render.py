# Phase 2.5-C 렌더링 프레임 시간 측정 (실제 Chromium, 1인 연습 방, 고정 시드).
# 실행: node build.mjs && python tests/perf_render.py [--root 다른_빌드_폴더] [--headless] [--out var/perf/x.json]
# 측정 방식은 빌드와 무관하게 같다: 페이지에 rAF 간격 기록기를 주입하고, 엔진의 draw() 를 감싸 CPU 시간을 잰다.
#  - frameMs: 연속 rAF 콜백 간격(화면 갱신 간격, 60Hz 모니터에서 16.7ms 가 상한)
#  - drawMs : 한 프레임 그리기(draw)에 쓴 CPU 시간 — vsync 와 무관한 렌더 비용
# 장면 이동에는 SK_TEST_HOOKS 순간이동(tp)을 쓴다. 이 스크립트는 렌더 성능 측정용이며 도보·주행 성공 판정에 쓰지 않는다.
import asyncio, json, os, random, subprocess, sys, tempfile, time, urllib.request, argparse
if hasattr(sys.stdout, 'reconfigure'): sys.stdout.reconfigure(encoding='utf-8', errors='replace'); sys.stderr.reconfigure(encoding='utf-8', errors='replace')  # Windows cp949 콘솔·리다이렉트 대비
from playwright.async_api import async_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--root', default=os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
ap.add_argument('--headless', action='store_true')
ap.add_argument('--out', default=None)
ap.add_argument('--seed', default='12345')
ap.add_argument('--secs', type=float, default=6.0)
ap.add_argument('--shots', default=None, help='장면별 스크린샷 저장 폴더')
ap.add_argument('--cpu', type=float, default=1.0, help='CDP CPU 감속 배율(4 = 저사양 PC 근사)')
ap.add_argument('--p3', action='store_true', help='Phase 3 장면(재난 날씨·NPC 다수)만 측정')
args = ap.parse_args()
ROOT = os.path.abspath(args.root)
PORT = 21000 + random.randint(0, 900)
URL = f'http://127.0.0.1:{PORT}/'

# (이름, 지역, 월드 좌표 또는 None=출생점, 줌, 걷기 키)
SCENES = [
    ('부산 출생점 (줌2, 정지)', 'busan', None, 2.0, None),
    ('부산 출생점 (줌1, 정지)', 'busan', None, 1.0, None),
    ('부산 출생점 (줌3, 걷기)', 'busan', None, 3.0, ['KeyD']),
    ('서울 도심 잔해 구간 (줌2)', 'seoul', 'seoul_core', 2.0, None),
    ('서울 도심 잔해 구간 (줌1)', 'seoul', 'seoul_core', 1.0, None),
    ('서울 도심 (줌2, 달리기)', 'seoul', 'seoul_core', 2.0, ['KeyD', 'ShiftLeft']),
]

# Phase 3 장면: (이름, 지역, 위치, 줌, 키, 준비 디버그 명령[]) — 재난·NPC는 개발 훅으로 만든다(렌더 측정 전용).
# NPC는 시민(우호, 이름표 항상 표시 → 그리기 비용이 더 큰 쪽)을 쓴다. 적대 NPC는 측정 중 캐릭터를 죽여 장면이 바뀐다.
P3_SCENES = [
    ('부산 출생점 (줌2, 재난·NPC 없음)', 'busan', None, 2.0, None, []),
    ('부산 태풍 비·안개 (줌2)', 'busan', None, 2.0, None, [('disaster', {'id': 'typhoon', 'here': True, 'warn': 0, 'dur': 300, 'mag': 3})]),
    ('부산 태풍 + NPC 30 (줌2)', 'busan', None, 2.0, None, [('spawnNpc', {'id': 'civilian', 'n': 30, 'dist': 7})]),
    ('부산 태풍 + NPC 30 (줌1)', 'busan', None, 1.0, None, []),
    ('부산 태풍 + NPC 30 (줌2, 걷기)', 'busan', None, 2.0, ['KeyD'], []),
]
if args.p3: SCENES = P3_SCENES

PROBE = """() => {
  const e = window.__SK_engine; if (!e) return false;
  if (!window.__perf) {
    window.__perf = { frames: [], draws: [], on: false };
    const orig = e.draw.bind(e);
    e.draw = (now) => { const t0 = performance.now(); orig(now); if (window.__perf.on) window.__perf.draws.push(performance.now() - t0); };
    let last = 0;
    const loop = (t) => { if (window.__perf.on && last) window.__perf.frames.push(t - last); last = t; requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }
  return true;
}"""

def stats(a):
    if not a: return None
    s = sorted(a); n = len(s)
    pct = lambda p: s[min(n - 1, int(p * n))]
    avg = sum(s) / n
    worst = s[int(n * 0.99):] or s[-1:]
    return {'n': n, 'avg': round(avg, 2), 'p50': round(pct(.5), 2), 'p95': round(pct(.95), 2), 'p99': round(pct(.99), 2), 'max': round(s[-1], 2),
            'fps_avg': round(1000 / avg, 1), 'fps_1pct_low': round(1000 / (sum(worst) / len(worst)), 1)}

async def dbg(pg, op, **kw):
    return await pg.evaluate("""([op, extra]) => new Promise(res => {
      const t = setTimeout(() => res({ ok: false, msg: 'timeout' }), 4000);
      const off = __SK.net.on('msg', m => { if (m.text && m.text.startsWith('[debug]')) { clearTimeout(t); off(); try { res(JSON.parse(m.text.slice(8))); } catch (e) { res(m.text); } } });
      __SK.net.send(Object.assign({ t: 'debug', op }, extra));
    })""", [op, kw])

async def wait_until(pg, expr, timeout=90):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            if await pg.evaluate(expr): return True
        except Exception: pass
        await pg.wait_for_timeout(300)
    return False

async def main():
    db = os.path.join(tempfile.gettempdir(), f'sk-perf-{PORT}.db')
    env = dict(os.environ, PORT=str(PORT), HOST='127.0.0.1', DB_FILE=db, SK_TEST_HOOKS='1', SK_SEED=args.seed, MIN_PLAYERS='1', COUNTDOWN_SEC='1')
    srv = subprocess.Popen(['node', '--no-warnings', os.path.join(ROOT, 'dist', 'server.js')], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    out = {'root': ROOT, 'seed': args.seed, 'headless': args.headless, 'cpuThrottle': args.cpu, 'scenes': []}
    try:
        for _ in range(100):
            try: urllib.request.urlopen(URL + 'api/health', timeout=1); break
            except Exception: time.sleep(0.2)
        async with async_playwright() as p:
            b = await p.chromium.launch(headless=args.headless)
            ctx = await b.new_context(viewport={'width': 1280, 'height': 800})
            pg = await ctx.new_page()
            if args.cpu > 1:
                cdp = await ctx.new_cdp_session(pg)
                await cdp.send('Emulation.setCPUThrottlingRate', {'rate': args.cpu})
            errs = []
            pg.on('pageerror', lambda e: errs.append(str(e)))
            await pg.goto(URL); await pg.wait_for_timeout(800)
            if await pg.evaluate("window.__SK.screen") == 'name':
                await pg.fill('input.field', '성능측정'); await pg.keyboard.press('Enter'); await pg.wait_for_timeout(500)
            await wait_until(pg, "window.__SK.connected")
            await pg.evaluate("__SK.net.send({t:'createRoom', name:'perf', mode:'practice', isPublic:false})")
            ok = await wait_until(pg, "window.__SK_engine !== undefined && window.__SK.screen === 'region'", 120)
            if not ok: raise RuntimeError('게임 시작 화면에 도달하지 못함: ' + str(await pg.evaluate("window.__SK.screen")))
            cur_region = None
            for sc_def in SCENES:
                name, region, where, zoom, keys = sc_def[:5]
                setup = sc_def[5] if len(sc_def) > 5 else []
                if cur_region is None:
                    await pg.evaluate(f"__SK.net.send({{t:'spawn', region:'{region}', profession:'mechanic'}})")
                    await wait_until(pg, "window.__SK.me && window.__SK.me.spawned && window.__SK.hud.alive !== false", 30)
                    cur_region = region
                if where == 'seoul_core' and cur_region != 'seoul_core':
                    # 서울 통제센터 남쪽 도심 도로 (통제센터 (518.5,619.5)) — 사망·재출생 없이 순간이동
                    await dbg(pg, 'tp', x=518, y=690)
                    cur_region = 'seoul_core'
                for op, kw in setup:
                    res = await dbg(pg, op, **kw)
                    print(f'  [hook] {op} {kw} → {str(res)[:80]}', flush=True)
                await pg.evaluate(f"(() => {{ const e = window.__SK_engine; e.zoom = {zoom}; e.zoomTarget = {zoom}; }})()")
                await pg.evaluate(PROBE)
                await pg.wait_for_timeout(2500)  # 청크 수신·지면 캐시 생성 안정화
                for k in (keys or []): await pg.keyboard.down(k)
                p0 = await pg.evaluate("window.__SK.me")
                await pg.evaluate("window.__perf.frames = []; window.__perf.draws = []; window.__perf.on = true")
                await pg.wait_for_timeout(int(args.secs * 1000))
                r = await pg.evaluate("(() => { window.__perf.on = false; return { frames: window.__perf.frames, draws: window.__perf.draws, dbg: window.__SK.debug, me: window.__SK.me }; })()")
                for k in (keys or []): await pg.keyboard.up(k)
                if args.shots:
                    os.makedirs(args.shots, exist_ok=True)
                    await pg.screenshot(path=os.path.join(args.shots, f'perf_{len(out["scenes"])}.png'))
                sc = {'scene': name, 'zoom': zoom, 'frameMs': stats(r['frames']), 'drawMs': stats(r['draws']), 'debug': r['dbg'], 'pos': r['me'] and [round(r['me']['x'], 1), round(r['me']['y'], 1)], 'moved': r['me'] and p0 and round(((r['me']['x'] - p0['x']) ** 2 + (r['me']['y'] - p0['y']) ** 2) ** 0.5, 1)}
                out['scenes'].append(sc)
                print(f"{name}: frame avg {sc['frameMs'] and sc['frameMs']['avg']}ms p95 {sc['frameMs'] and sc['frameMs']['p95']} fps {sc['frameMs'] and sc['frameMs']['fps_avg']} 1%low {sc['frameMs'] and sc['frameMs']['fps_1pct_low']} | moved {sc['moved']} | draw avg {sc['drawMs'] and sc['drawMs']['avg']}ms p95 {sc['drawMs'] and sc['drawMs']['p95']} p99 {sc['drawMs'] and sc['drawMs']['p99']}", flush=True)
            out['pageErrors'] = errs
            await b.close()
    finally:
        srv.terminate()
        try: srv.wait(5)
        except Exception: srv.kill()
        try: os.remove(db)
        except Exception: pass
    if args.out:
        os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
        json.dump(out, open(args.out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    return out

asyncio.run(main())
