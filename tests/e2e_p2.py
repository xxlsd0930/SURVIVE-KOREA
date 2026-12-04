# Phase 2 실제 브라우저 시나리오 (Chromium 2개, 별도 컨텍스트) — 지시서 19절
# A: 부산 정비사, B: 대전 의사 → 파밍 → A 차량 수리/주유 → A 운전 → 대전에서 합류 → B 동승 → 서울 방향 주행
# → 두 화면 일치 → 재접속 → 사망·드롭·초기화 → 재출생 → 동일 컨테이너 마지막 아이템 동시 획득
#
# 실행: node build.mjs && python3 tests/e2e_p2.py
# 서버를 임시 포트·임시 DB·SK_TEST_HOOKS=1 로 직접 띄우고 끝나면 그 PID만 종료한다. 스크린샷: var/shots/qa2_*.png
# 순간이동(tp)·사망(kill)은 SK_TEST_HOOKS 전용 debug 메시지이며, 사용한 곳은 결과에 [tp]/[hook] 으로 표시한다.
import asyncio, json, os, random, subprocess, sys, tempfile, time, math, urllib.request
if hasattr(sys.stdout, 'reconfigure'): sys.stdout.reconfigure(encoding='utf-8', errors='replace'); sys.stderr.reconfigure(encoding='utf-8', errors='replace')  # Windows cp949 콘솔·리다이렉트 대비
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = 21000 + random.randint(0, 800)
URL = f'http://127.0.0.1:{PORT}/'
OUT = os.path.join(ROOT, 'var', 'shots')
os.makedirs(OUT, exist_ok=True)
WORLD_W, WORLD_H = 1920, 3328
LON_MIN, LON_MAX, LAT_MIN, LAT_MAX = 125.9, 129.9, 33.0, 38.7
results = []
notes = []
# Phase 3.5: 고정 시드·재난/NPC 조건 (환경 변수로 변경). 기본 = 시드 12345, 재난·NPC 기본 설정
SEED = os.environ.get('E2E_SEED', '12345')
DISASTERS = os.environ.get('E2E_DISASTERS', '1')
NPCS = os.environ.get('E2E_NPCS', '1')

def check(name, ok, detail=''):
    results.append({'name': name, 'ok': bool(ok), 'detail': str(detail)})
    print(('PASS' if ok else 'FAIL') + '  ' + name + ('  ' + str(detail) if detail else ''), flush=True)

def note(s):
    notes.append(s); print('NOTE  ' + s, flush=True)

def lon_x(lon): return (lon - LON_MIN) / (LON_MAX - LON_MIN) * WORLD_W
def lat_y(lat): return (LAT_MAX - lat) / (LAT_MAX - LAT_MIN) * WORLD_H

HELPER = """
window.__qaAct = (a) => new Promise(res => {
  window.__qaRid = (window.__qaRid || 0) + 1;
  const rid = 700000 + Math.floor(Math.random() * 100000) * 10 + window.__qaRid;
  let off = null;
  const t = setTimeout(() => { off && off(); res({ ok: false, msg: 'timeout' }); }, 7000);
  off = __SK.net.on('actResult', m => { if (m.rid === rid) { clearTimeout(t); off(); res(m); } });
  __SK.net.send({ t: 'act', rid, a });
});
window.__qaDbg = (op, extra) => new Promise(res => {
  let off = null;
  const t = setTimeout(() => { off && off(); res(null); }, 4000);
  off = __SK.net.on('msg', m => { if (m.text && m.text.startsWith('[debug]')) { clearTimeout(t); off(); try { res(JSON.parse(m.text.slice(8))); } catch (e) { res(m.text); } } });
  __SK.net.send(Object.assign({ t: 'debug', op }, extra || {}));
});
true;
"""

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
    await pg.evaluate(HELPER)
    return ctx, pg, errs

async def until(pg, expr, timeout=30, step=0.25):
    t0 = time.time()
    while time.time() - t0 < timeout:
        try:
            v = await pg.evaluate(expr)
            if v: return v
        except Exception:
            pass
        await pg.wait_for_timeout(int(step * 1000))
    return None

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

async def spawn_flow(pg, region_id, prof_name):
    ok = await pick_region(pg, region_id)
    await pg.click('button:has-text("직업 고르기")'); await pg.wait_for_timeout(400)
    await pg.click(f'text={prof_name}'); await pg.wait_for_timeout(200)
    await pg.click('button:has-text("태어나기")')
    alive = await until(pg, "window.__SK.screen==='game' && window.__SK.self && window.__SK.self.alive && window.__SK.me && window.__SK.me.spawned", 25)
    await pg.wait_for_timeout(1200)
    return ok and bool(alive)

async def hold(pg, keys, ms):
    for k in keys: await pg.keyboard.down(k)
    await pg.wait_for_timeout(ms)
    for k in keys: await pg.keyboard.up(k)

async def inv_ids(pg):
    return await pg.evaluate("(window.__SK.self?.inv||[]).filter(Boolean).map(i=>i.id)")

ITEMS = {}

def cat(iid): return (ITEMS.get(iid) or {}).get('cat', '?')

async def loot_some(pg, label, want_special=False, max_boxes=10):
    """실제 키보드 이동(walkTo) + E 조사 + '모두 가져가기' 클릭. 걷기 실패 시 tp(표시)"""
    got = set(); used_tp = 0; walked = 0; opened = 0
    tried = set()
    for _ in range(max_boxes * 2):
        if opened >= max_boxes: break
        spot = await pg.evaluate("""(() => { const s = __SK.nearestContainerSpot(); return s; })()""")
        # 이미 시도한 것 제외: 가장 가까운 것 중 다른 것
        if not spot or spot['id'] in tried:
            objs = await pg.evaluate("__SK.objs.filter(o=>o.k==='c' && !(o.f&2))")
            me = await pg.evaluate("__SK.me")
            objs = [o for o in objs if o['id'] not in tried]
            if not objs:
                # 시야(상자 24타일) 안에 남은 상자가 없으면 가까운 다른 건물 안으로 이동[tp]
                b = await pg.evaluate(f"""(() => {{ const e = window.__SK_engine; const d = b => Math.hypot(b.x+b.w/2-{me['srvX']}, b.y+b.h/2-{me['srvY']});
                  const L = e.buildings.filter(b => ['house','apartment','convenience','market','mart','hospital','police','gas','warehouse','school'].includes(b.type) && !(window.__qaVisited||[]).includes(b.idx)).sort((a,b)=>d(a)-d(b)); return L[0] || null; }})()""")
                if not b or used_tp > 30: break
                await pg.evaluate(f"(window.__qaVisited = window.__qaVisited || []).push({b['idx']})")
                cx, cy = b['x'] + b['w'] / 2, b['y'] + b['h'] / 2
                dx, dy = b['door'][0] + 0.5, b['door'][1] + 0.5
                ix = dx + (1 if cx > dx + 0.5 else -1 if cx < dx - 0.5 else 0); iy = dy + (1 if cy > dy + 0.5 else -1 if cy < dy - 0.5 else 0)
                await pg.evaluate(f"__qaDbg('tp', {{x:{ix}, y:{iy}, r:2.5}})"); used_tp += 1
                await pg.wait_for_timeout(1500)
                continue
            if want_special:
                stalls = [o for o in objs if o.get('s') in ('stall',)]
                if stalls: objs = stalls
            o = min(objs, key=lambda o: (o['x'] - me['x']) ** 2 + (o['y'] - me['y']) ** 2)
            r = await pg.evaluate(f"__qaDbg('tp', {{x:{o['x']}, y:{o['y']}, r:1.6}})")
            used_tp += 1
            target_id = o['id']
            if not r or not r.get('ok'): tried.add(target_id); continue
        else:
            target_id = spot['id']
            w = await pg.evaluate(f"__SK.walkTo({spot['sx']}+0.5, {spot['sy']}+0.5)")
            if w is True: walked += 1
            else:
                r = await pg.evaluate(f"__qaDbg('tp', {{x:{spot['x']}, y:{spot['y']}, r:1.6}})")
                used_tp += 1
                if not r or not r.get('ok'): tried.add(target_id); continue
        tried.add(target_id)
        await pg.wait_for_timeout(300)
        tgt = await pg.evaluate("__SK.target")
        if not tgt or tgt.get('kind') not in ('c', 'd'):
            continue
        await pg.keyboard.press('KeyE')
        box = await until(pg, "window.__SK.box && window.__SK.box.items", 6)
        if box is None: continue
        opened += 1
        cnt = await pg.evaluate("window.__SK.box.items.length")
        if cnt:
            before = set(await inv_ids(pg))
            try:
                await pg.click('button:has-text("모두 가져가기")', timeout=2000)
            except Exception:
                pass
            await pg.wait_for_timeout(700)
            after = await inv_ids(pg)
            for i in after:
                if i not in before: got.add(i)
        await pg.keyboard.press('Escape'); await pg.wait_for_timeout(200)
        await pg.evaluate("__qaAct({k:'closeBox'})")
        cats = {cat(i) for i in await inv_ids(pg)}
        have_food = 'food' in cats or 'special' in cats
        have_water = 'drink' in cats
        have_gear = bool(cats & {'weapon', 'armor', 'tool', 'med', 'material', 'part', 'fuel'})
        have_special = 'special' in cats
        if have_food and have_water and have_gear and (have_special or not want_special) and opened >= 3:
            break
    return {'got': sorted(got), 'opened': opened, 'walked': walked, 'tp': used_tp}

async def market_run(pg, label, max_boxes=8, region_id=None):
    """가장 가까운 시장(없으면 마트) 문 안쪽으로 이동[tp] 후 그 건물 상자 조사 — 특산품은 시장·마트에서 확률이 높다"""
    me = await pg.evaluate("__SK.me")
    if region_id:  # 지역 특산품은 해당 지역 소속 건물에서만 나오므로 지역 중심에 가까운 시장을 고른다
        rr = next(r for r in json.loads(urllib.request.urlopen(URL + 'data/regions.json').read())['regions'] if r['id'] == region_id)
        me = {'srvX': lon_x(rr['lon']), 'srvY': lat_y(rr['lat'])}
    b = await pg.evaluate(f"""(() => {{ const e = window.__SK_engine; const d = b => Math.hypot(b.x+b.w/2-{me['srvX']},b.y+b.h/2-{me['srvY']});
      const M = e.buildings.filter(b => b.type==='market' && d(b) < 160).sort((a,b)=>d(a)-d(b));
      const L = M.length ? M : e.buildings.filter(b => b.type==='mart').sort((a,b)=>d(a)-d(b)); return L[0] || null; }})()""")
    if not b: return {'got': [], 'opened': 0, 'walked': 0, 'tp': 0, 'building': None}
    cx, cy = b['x'] + b['w'] / 2, b['y'] + b['h'] / 2
    dx, dy = b['door'][0] + 0.5, b['door'][1] + 0.5
    ix, iy = dx + (1 if cx > dx + 0.5 else -1 if cx < dx - 0.5 else 0), dy + (1 if cy > dy + 0.5 else -1 if cy < dy - 0.5 else 0)
    r = await pg.evaluate(f"__qaDbg('tp', {{x:{ix}, y:{iy}, r:2.5}})")
    if not r or not r.get('ok'): r = await pg.evaluate(f"__qaDbg('tp', {{x:{cx}, y:{cy}, r:4}})")
    await pg.evaluate(f"(window.__qaVisited = window.__qaVisited || []).push({b['idx']})")
    note(f"[tp] {label}: {region_id or ''} 중심에 가장 가까운 {b['type']} 건물 안으로 이동 (중심에서 {math.hypot(cx-me['srvX'], cy-me['srvY']):.0f}타일)")
    await pg.wait_for_timeout(1200)
    res = await loot_some(pg, label, want_special=True, max_boxes=max_boxes)
    res['building'] = b['type']
    return res

async def save_fail(pg, tag, extra=None):
    """실패 시 화면·상태 저장 (Phase 3.5 지시서 11절: 시드·위치·대상 ID·서버 응답)"""
    try:
        await pg.screenshot(path=os.path.join(OUT, f'fail_{tag}.png'))
        st = await pg.evaluate("JSON.stringify({me: __SK.me, self: __SK.self && {inv: __SK.self.inv, alive: __SK.self.alive, vehicle: __SK.self.vehicle}, target: __SK.target, hud: __SK.hud})")
        with open(os.path.join(OUT, f'fail_{tag}.json'), 'w', encoding='utf8') as f:
            json.dump({'seed': SEED, 'state': json.loads(st), 'extra': extra}, f, ensure_ascii=False, indent=1, default=str)
        note(f'실패 자료 저장: var/shots/fail_{tag}.png/.json')
    except Exception as e:
        note(f'실패 자료 저장 실패 {tag}: {e}')

async def walk_server_path(pg, x, y, box=False, tries=6):
    """서버 지도 기준 경로(qaPath, 테스트 훅)를 받아 실제 이동 키로 걷는다. 청크 로딩·막힘 시 현재 위치에서 다시 계획.
    반환: (성공 여부, 기록)"""
    log = []
    for k in range(tries):
        r = await pg.evaluate(f"__qaDbg('qaPath', {{x:{x}, y:{y}, box:{'true' if box else 'false'}, margin:{40 + k * 20}}})")
        if not r or not r.get('ok'):
            log.append(('plan', r)); await pg.wait_for_timeout(500); continue
        if not r['path']: return True, log  # 이미 도착
        # 긴 경로는 앞부분(경유점 40개)만 걷고 다시 계획한다 → 청크 로드·이동 오차 반영
        seg = r['path'][:40]
        w = await pg.evaluate(f"__SK.followPath({json.dumps(seg)})")
        log.append(('walk', len(r['path']), w))
        if w is True and len(seg) == len(r['path']): return True, log
        await pg.wait_for_timeout(300)
    return False, log

async def specialty_run(pg, label, region_id, prof_check=True):
    """Phase 3.5 5-2: 출생 지역 특산품 보장 상자까지 실제 키 입력으로 걸어가 E 조사 → 특산품 획득 → 아이템 ID 확인.
    보장 상자 위치는 SK_TEST_HOOKS 전용 qaSpecialty 로만 얻는다 (일반 플레이어에게 공개하지 않음). 순간이동 없음."""
    spec_id = next(r for r in json.loads(urllib.request.urlopen(URL + 'data/regions.json').read())['regions'] if r['id'] == region_id)['specialty']
    info = await pg.evaluate(f"__qaDbg('qaSpecialty', {{region:'{region_id}'}})")
    out = {'item': spec_id, 'info': info, 'walked': False, 'opened': False, 'got': 0, 'tp': 0}
    if not info or not info.get('ok'):
        return out
    me0 = await pg.evaluate("__SK.me")
    out['dist0'] = round(math.hypot(info['x'] - me0['srvX'], info['y'] - me0['srvY']), 1)
    ok, log = await walk_server_path(pg, info['x'], info['y'], box=True, tries=10)
    out['walked'] = ok; out['walkLog'] = log[-3:]
    if not ok:
        await save_fail(pg, f'specialty_walk_{label}', out); return out
    await pg.wait_for_timeout(400)
    # E 로 조사 — 상호작용 대상이 그 상자가 될 때까지 Q 로 순환 (서버가 거리·벽을 다시 검증)
    for _ in range(6):
        tgt = await pg.evaluate("__SK.target")
        if tgt and tgt.get('id') == info['cid']: break
        await pg.keyboard.press('KeyQ'); await pg.wait_for_timeout(200)
    out['target'] = await pg.evaluate("__SK.target")
    await pg.keyboard.press('KeyE')
    box = await until(pg, f"window.__SK.box && window.__SK.box.items && window.__SK.box.box && window.__SK.box.box.id === {info['cid']} && !(window.__SK.self && window.__SK.self.job) && window.__SK.box", 10)
    if not box:
        await save_fail(pg, f'specialty_open_{label}', out); return out
    out['opened'] = True
    items = await pg.evaluate("__SK.box.items")
    sp = [it for it in items if it['id'] == spec_id]
    out['boxItems'] = [it['id'] for it in items]
    before = await pg.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{spec_id}').reduce((a,i)=>a+i.q,0)")
    for it in sp:
        r = await pg.evaluate(f"__qaAct({{k:'take', box:{{t:'c', id:{info['cid']}}}, uid:{it['uid']}}})")
        out.setdefault('take', []).append(r)
    await pg.wait_for_timeout(600)
    after = await pg.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{spec_id}').reduce((a,i)=>a+i.q,0)")
    out['got'] = after - before
    out['uids'] = await pg.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{spec_id}').map(i=>i.uid)")
    await pg.keyboard.press('Escape'); await pg.wait_for_timeout(200)
    await pg.evaluate("__qaAct({k:'closeBox'})")
    # 재조사: 특산품이 다시 생성되지 않아야 한다
    r = await pg.evaluate(f"__qaAct({{k:'search', box:{{t:'c', id:{info['cid']}}}}})")
    await until(pg, f"window.__SK.box && window.__SK.box.box && window.__SK.box.box.id === {info['cid']} && !(window.__SK.self && window.__SK.self.job)", 8)
    again = await pg.evaluate("__SK.box ? __SK.box.items.map(i=>i.id) : null")
    out['research'] = again
    await pg.evaluate("__qaAct({k:'closeBox'})")
    return out

async def use_item_ui(pg, item_id):
    """인벤토리(Tab) → 우클릭 → '사용' 클릭 (실제 UI)"""
    uid = await pg.evaluate(f"(window.__SK.self.inv.find(i=>i&&i.id==='{item_id}')||{{}}).uid")
    if not uid: return False
    if not await pg.evaluate("__SK.state.invOpen"):
        await pg.keyboard.press('Tab'); await pg.wait_for_timeout(400)
    try:
        await pg.click(f'[data-uid="{uid}"][data-from]', button='right', timeout=2000)
        await pg.click('button:has-text("사용")', timeout=2000)
        ok = True
    except Exception:
        ok = False
    await pg.wait_for_timeout(500)
    if await pg.evaluate("__SK.state.invOpen"):
        await pg.keyboard.press('Tab'); await pg.wait_for_timeout(200)
    return ok

ROUTE_JS = """
(tx, ty) => {
  const e = window.__SK_engine; const s = __SK.vehicle; if (!e || !s) return null;
  const v = __SK.vehicles.find(v => v.id === s.id); if (!v) return null;
  const ROAD = new Set([8,9,10,11,20,21,22,24,25,26]);
  const sx = Math.floor(v.x), sy = Math.floor(v.y), R = 110, W = 2*R+1;
  // Phase 3.5: 다른 차량(주차 차량)은 타일이 아니라 차체로 충돌 → 차체 중심선 주변 칸을 막는다
  const blockV = new Set();
  for (const o of __SK.vehicles) { if (o.id === v.id || Math.abs(o.x - v.x) > R || Math.abs(o.y - v.y) > R) continue;
    for (let f = -1; f <= 1; f += 0.5) { const px = o.x + Math.cos(o.a) * 1.6 * f, py = o.y + Math.sin(o.a) * 1.6 * f;
      for (let dy=-2; dy<=2; dy++) for (let dx=-2; dx<=2; dx++) if (Math.hypot(dx, dy) <= 2.2) blockV.add((Math.floor(px)+dx) + ',' + (Math.floor(py)+dy)); } }
  const ok = (x, y) => { if (blockV.has(x + ',' + y)) return false; for (let dy=-1; dy<=1; dy++) for (let dx=-1; dx<=1; dx++) if (!ROAD.has(e.tileAt(x+dx, y+dy))) return false; return true; };
  const prev = new Int32Array(W*W).fill(-1), id = (x,y)=>(y-sy+R)*W+(x-sx+R);
  // 시작점이 여유 폭이 없으면 가장 가까운 여유 칸에서 시작
  let st = null; for (let r=0; r<6 && !st; r++) for (let dy=-r; dy<=r && !st; dy++) for (let dx=-r; dx<=r; dx++) if (ok(sx+dx, sy+dy)) { st=[sx+dx, sy+dy]; break; }
  if (!st) return null;
  const q=[st]; prev[id(st[0],st[1])]=id(st[0],st[1]);
  let best=st, bs=-1e9; const L=Math.hypot(tx-v.x, ty-v.y)||1, ux=(tx-v.x)/L, uy=(ty-v.y)/L;
  while (q.length) { const [x,y]=q.shift(); const sc=(x-v.x)*ux+(y-v.y)*uy; if (sc>bs){bs=sc;best=[x,y];}
    for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]) { const nx=x+dx, ny=y+dy; if (Math.abs(nx-sx)>R||Math.abs(ny-sy)>R) continue; if (prev[id(nx,ny)]>=0||!ok(nx,ny)) continue; prev[id(nx,ny)]=id(x,y); q.push([nx,ny]); } }
  const path=[]; let c=id(best[0],best[1]); while (prev[c]!==c) { path.unshift([(c%W)-R+sx+0.5, Math.floor(c/W)-R+sy+0.5]); c=prev[c]; }
  return { path, gain: bs };
}
"""

DRIVE_LOG = []

async def drive_route(pg, seconds, toward, tag='drive'):
    """도로 경로(클라이언트가 받은 청크 타일로 BFS)를 키 입력(W/A/D/S/Space)으로 따라가는 자동 조향. 서버 권한 물리는 그대로.
    Phase 3.5: 측정값(누적 거리·직선 변위·평균 속도·충돌·연료·내구도·막힘·경로 재계획·노면)을 DRIVE_LOG 에 남긴다"""
    t0 = time.time(); t_end = t0 + seconds
    start = await pg.evaluate("__SK.vehicle && (__SK.vehicles.find(v=>v.id===__SK.vehicle.id)||null)")
    s0 = await pg.evaluate("__SK.vehicle")
    route = None; wi = 0; last_plan = 0; stuck_t = 0.0; held = set(); dist_sum = 0.0; prevp = None
    m = {'tag': tag, 'collisions': 0, 'stuck': 0, 'replans': 0, 'noroute': 0, 'tiles': {}, 'samples': 0, 'maxSpeed': 0.0, 'hpDrops': 0}
    prev_sp = 0.0; prev_h = start['h'] if start else None
    async def setkeys(ks):
        nonlocal held
        for k in held - ks: await pg.keyboard.up(k)
        for k in ks - held: await pg.keyboard.down(k)
        held = set(ks)
    while time.time() < t_end:
        v = await pg.evaluate("(() => { const s=__SK.vehicle; if(!s) return null; const e=__SK.vehicles.find(v=>v.id===s.id); const en=window.__SK_engine; return e ? {x:e.x,y:e.y,a:e.a,sp:s.speed,h:e.h,t:en?en.tileAt(Math.floor(e.x),Math.floor(e.y)):-1} : null })()")
        if not v: break
        m['samples'] += 1; m['tiles'][str(v['t'])] = m['tiles'].get(str(v['t']), 0) + 1
        m['maxSpeed'] = max(m['maxSpeed'], abs(v['sp']))
        # 충돌 추정: 0.2초 사이 속도 절댓값이 3 이상 급감(브레이크 키를 누르지 않은 상태) 또는 내구도 감소
        if abs(prev_sp) - abs(v['sp']) > 3 and 'Space' not in held and 'KeyS' not in held: m['collisions'] += 1
        if prev_h is not None and v['h'] < prev_h: m['hpDrops'] += 1; m.setdefault('drops', []).append(round(prev_h - v['h'], 1))
        prev_sp = v['sp']; prev_h = v['h']
        if prevp: dist_sum += math.hypot(v['x'] - prevp[0], v['y'] - prevp[1])
        prevp = (v['x'], v['y'])
        if route is None or time.time() - last_plan > 6 or wi >= len(route) - 2:
            r = await pg.evaluate(f"({ROUTE_JS})({toward[0]}, {toward[1]})")
            last_plan = time.time(); m['replans'] += 1
            if r and r['path']: route = r['path']; wi = 0
            else: m['noroute'] += 1
        if not route: await setkeys({'KeyW'}); await pg.wait_for_timeout(200); continue
        while wi < len(route) - 1 and math.hypot(route[wi][0] - v['x'], route[wi][1] - v['y']) < 5: wi += 1
        tx, ty = route[min(len(route) - 1, wi + 2)]
        want = math.atan2(ty - v['y'], tx - v['x'])
        d = (want - v['a'] + math.pi) % (2 * math.pi) - math.pi
        ks = set()
        if abs(d) > 0.12: ks.add('KeyD' if d > 0 else 'KeyA')
        if abs(d) < 0.9 or abs(v['sp']) < 2: ks.add('KeyW')
        if abs(d) > 1.2 and abs(v['sp']) > 5: ks = {('KeyD' if d > 0 else 'KeyA'), 'Space'}
        if abs(v['sp']) < 0.6 and 'KeyW' in held: stuck_t += 0.2
        else: stuck_t = 0
        if stuck_t > 1.6:
            m['stuck'] += 1
            await setkeys({'KeyS', 'KeyA' if d > 0 else 'KeyD'}); await pg.wait_for_timeout(1200)
            stuck_t = 0; route = None; continue
        await setkeys(ks)
        await pg.wait_for_timeout(200)
    elapsed = time.time() - t0
    await setkeys(set())
    await hold(pg, ['Space'], 1500)
    end = await pg.evaluate("__SK.vehicle && (__SK.vehicles.find(v=>v.id===__SK.vehicle.id)||null)")
    s1 = await pg.evaluate("__SK.vehicle")
    if not start or not end: DRIVE_LOG.append(m); return 0.0, 0.0
    disp = math.hypot(end['x'] - start['x'], end['y'] - start['y'])
    m.update({'vehicle': start['id'], 'type': start['s'], 'start': [round(start['x'], 1), round(start['y'], 1), round(start['a'], 2)],
              'end': [round(end['x'], 1), round(end['y'], 1)], 'path': round(dist_sum, 1), 'disp': round(disp, 1), 'sec': round(elapsed, 1),
              'avgSpeed': round(dist_sum / max(1e-6, elapsed), 2), 'fuel': [s0 and round(s0['fuel'], 1), s1 and round(s1['fuel'], 1)],
              'drops': m.get('drops', []), 'hp': [start['h'], end['h']], 'maxSpeed': round(m['maxSpeed'], 2), 'toward': [round(toward[0]), round(toward[1])]})
    DRIVE_LOG.append(m)
    note(f"주행 측정 {tag}: " + json.dumps({k: m[k] for k in ('vehicle', 'type', 'path', 'disp', 'sec', 'avgSpeed', 'maxSpeed', 'collisions', 'hpDrops', 'drops', 'stuck', 'replans', 'noroute', 'fuel', 'hp', 'start', 'end')}, ensure_ascii=False))
    return disp, dist_sum

async def drive(pg, seconds, toward=None):
    """실제 키 입력 운전. 막히면 후진+조향. toward=(x,y) 면 그 방향으로 조향 시도"""
    t_end = time.time() + seconds
    start = await pg.evaluate("__SK.vehicle && (__SK.vehicles.find(v=>v.id===__SK.vehicle.id)||null)")
    stuck_t = 0.0
    await pg.keyboard.down('KeyW')
    steer_key = None
    while time.time() < t_end:
        await pg.wait_for_timeout(250)
        v = await pg.evaluate("(() => { const s=__SK.vehicle; if(!s) return null; const e=__SK.vehicles.find(v=>v.id===s.id); return e ? {x:e.x,y:e.y,a:e.a,sp:s.speed} : null })()")
        if not v: break
        if steer_key: await pg.keyboard.up(steer_key); steer_key = None
        if toward:
            want = math.atan2(toward[1] - v['y'], toward[0] - v['x'])
            d = (want - v['a'] + math.pi) % (2 * math.pi) - math.pi
            if abs(d) > 0.25:
                steer_key = 'KeyD' if d > 0 else 'KeyA'
                await pg.keyboard.down(steer_key)
        if abs(v['sp']) < 0.8: stuck_t += 0.25
        else: stuck_t = 0
        if stuck_t > 1.25:
            await pg.keyboard.up('KeyW')
            k = random.choice(['KeyA', 'KeyD'])
            await hold(pg, ['KeyS', k], 1300)
            await hold(pg, [k, 'KeyW'], 700)
            await pg.keyboard.down('KeyW'); stuck_t = 0
    await pg.keyboard.up('KeyW')
    if steer_key: await pg.keyboard.up(steer_key)
    await hold(pg, ['Space'], 1500)
    end = await pg.evaluate("__SK.vehicle && (__SK.vehicles.find(v=>v.id===__SK.vehicle.id)||null)")
    if not start or not end: return 0.0, start, end
    return math.hypot(end['x'] - start['x'], end['y'] - start['y']), start, end

async def find_good_vehicle(pg, max_n=12):
    vs = await pg.evaluate("__SK.vehicles"); me = await pg.evaluate("__SK.me")
    # Phase 3.5 6절: 주행 조건 고정 — 승용차·SUV 우선, 내구도 70 이상(가까운 순). 없으면 기존 후보
    base = [v for v in vs if v['s'] in ('sedan', 'suv', 'compact', 'police', 'ambulance', 'truck', 'military') and not (v['f'] & 2) and v.get('dr') is None]
    good = [v for v in base if v['s'] in ('sedan', 'suv') and v['h'] >= 70]
    d2 = lambda v: (v['x'] - me['x']) ** 2 + (v['y'] - me['y']) ** 2
    cand = sorted(good, key=d2) + sorted([v for v in base if v not in good], key=d2)
    return cand[:max_n]

async def board(pg, v, tp_label):
    """차량 옆으로 이동(도보 시도 → 실패 시 tp) 후 F"""
    w = await pg.evaluate(f"__SK.walkTo({v['x']}, {v['y']}+2)")
    if w is not True:
        r = await pg.evaluate(f"__qaDbg('tp', {{x:{v['x']}, y:{v['y']}, r:3.4}})")
        note(f'[tp] {tp_label}: 차량 옆 이동(도보 경로 실패 {w})')
        if not r or not r.get('ok'): return False
    await pg.wait_for_timeout(500)
    await pg.keyboard.press('KeyF')
    return bool(await until(pg, f"window.__SK.vehicle && window.__SK.vehicle.id === {v['id']}", 4))

async def main():
    global ITEMS
    db = os.path.join(tempfile.gettempdir(), f'sk-e2ep2-{PORT}.db')
    env = dict(os.environ, PORT=str(PORT), DB_FILE=db, MIN_PLAYERS='2', COUNTDOWN_SEC='2', SK_TEST_HOOKS='1', SK_SEED=SEED, SK_DISASTERS=DISASTERS, SK_NPCS=NPCS)
    note(f'조건: 시드 {SEED}, 재난 {"켬" if DISASTERS != "0" else "끔"}, NPC {"켬" if NPCS != "0" else "끔"}, 포트 {PORT}')
    log = open(os.path.join(tempfile.gettempdir(), f'e2ep2-srv-{PORT}.log'), 'w')  # Windows 호환 (Phase 2.5)
    srv = subprocess.Popen(['node', '--no-warnings', os.path.join(ROOT, 'dist', 'server.js')], cwd=ROOT, env=env, stdout=log, stderr=log)
    try:
        for _ in range(60):
            try: urllib.request.urlopen(URL + 'api/health', timeout=1); break
            except Exception: time.sleep(0.25)
        ITEMS = {i['id']: i for i in json.loads(urllib.request.urlopen(URL + 'data/items.json').read())['items']}
        async with async_playwright() as p:
            browser = await p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader'])
            ca, A, ea = await setup(browser, 'QA정비')
            cb, B, eb = await setup(browser, 'QA의사')
            # 방
            await A.click('text=친구와 플레이'); await A.wait_for_timeout(300)
            await A.click('text=비공개 방 만들기')
            code = await until(A, "window.__SK.state.room && window.__SK.state.room.code", 10)
            await B.click('text=친구와 플레이'); await B.wait_for_timeout(300)
            await B.fill('input.field', code); await B.keyboard.press('Enter')
            await until(A, "window.__SK.state.room && window.__SK.state.room.phase==='lobby' && window.__SK.state.lobbyPlayers.length===2", 90)
            await A.click('button:has-text("준비")'); await B.click('button:has-text("준비")')
            ok = await until(A, "window.__SK.screen==='region'", 30) and await until(B, "window.__SK.screen==='region'", 10)
            check('로비 → 준비 → 출생 지역 선택 화면', ok, f'방 코드 {code}')

            # 1. 출생: A 부산 정비사, B 대전 의사
            sa = await spawn_flow(A, 'busan', '정비사')
            await A.screenshot(path=os.path.join(OUT, 'qa2_01_A_busan.png'))
            sb = await spawn_flow(B, 'daejeon', '의사')
            selfA = await A.evaluate("__SK.self"); selfB = await B.evaluate("__SK.self")
            placeA = await A.evaluate("__SK.state.hud.place"); placeB = await B.evaluate("__SK.state.hud.place")
            check('A 부산 정비사 출생', sa and selfA['prof'] == 'mechanic' and '부산' in (placeA or ''), f"place={placeA} 시작={[i['id'] for i in selfA['inv'] if i]}")
            check('B 대전 의사 출생', sb and selfB['prof'] == 'doctor' and '대전' in (placeB or ''), f"place={placeB} 시작={[i['id'] for i in selfB['inv'] if i]}")
            check('직업 시작 아이템(정비사 수리도구 / 의사 붕대)', any(i and i['id'] == 'toolkit' for i in selfA['inv']) and any(i and i['id'] == 'bandage' for i in selfB['inv']))

            # 2-1. 지역 특산품 (Phase 3.5 5-2): 보장 상자까지 실제 키 입력으로 걸어가 E 조사 — 순간이동 없음
            spA, spB = await asyncio.gather(specialty_run(A, 'A', 'busan'), specialty_run(B, 'B', 'daejeon'))
            for nm, sp in (('A', spA), ('B', spB)):
                info = sp.get('info') or {}
                bd = info.get('building') or {}
                check(f"{nm} 지역 특산품 획득 (보장 상자까지 도보 + E 조사, tp 없음)", sp['walked'] and sp['opened'] and sp['got'] >= 1,
                      f"{sp['item']} +{sp['got']} uid={sp.get('uids')} 상자#{info.get('cid')} 건물#{bd.get('id')}({bd.get('type')},{bd.get('region')}) 출생점 거리 {sp.get('dist0')} 걸음={sp['walked']} 상자 {sp.get('boxItems')} {'' if sp['walked'] else sp.get('walkLog')}")
                check(f"{nm} 특산품 상자 재조사 시 특산품 재생성 없음", sp['opened'] and sp.get('research') is not None and sp['item'] not in (sp.get('research') or []), f"재조사 내용 {sp.get('research')}")

            # 2-2. 일반 파밍
            la, lb = await asyncio.gather(loot_some(A, 'A', max_boxes=16), loot_some(B, 'B', max_boxes=16))
            for nm, pg, lr in (('A', A, la), ('B', B, lb)):
                cats = {cat(i) for i in await inv_ids(pg)}
                check(f'{nm} 건물 탐색·파밍(실제 E 조사 + 모두 가져가기)', lr['opened'] >= 1 and len(lr['got']) >= 1,
                      f"조사 {lr['opened']}회, 걸어서 접근 {lr['walked']}회, tp {lr['tp']}회, 새 아이템 {lr['got']}")
                if lr['tp']: note(f"[tp] {nm} 일반 파밍: 컨테이너 접근 {lr['tp']}회 순간이동(도보 경로 실패 또는 시야 밖 컨테이너) — 특산품 판정과 무관")
                check(f'{nm} 식량·물 보유', ('food' in cats or 'special' in cats) and 'drink' in cats, sorted(cats))
                check(f'{nm} 장비류 보유(무기·방어구·도구·의료·재료)', bool(cats & {'weapon', 'armor', 'tool', 'med', 'material', 'part', 'fuel'}), sorted(cats))
            await A.screenshot(path=os.path.join(OUT, 'qa2_02_A_loot.png')); await B.screenshot(path=os.path.join(OUT, 'qa2_03_B_loot.png'))

            # 3. 음식 사용(UI) → 생존 상태 회복, 특산품 효과
            await B.evaluate("__qaDbg('damage', {amount: 25})")
            await B.wait_for_timeout(600)
            st0 = await B.evaluate("__SK.me && __SK.state.stats")
            food = 'daejeon_bread' if 'daejeon_bread' in await inv_ids(B) else next((i for i in await inv_ids(B) if cat(i) == 'food'), None)
            q0 = await B.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{food}').reduce((a,i)=>a+i.q,0)") if food else 0
            used = await use_item_ui(B, food) if food else False
            await B.wait_for_timeout(800)
            st1 = await B.evaluate("__SK.state.stats")
            q1 = await B.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{food}').reduce((a,i)=>a+i.q,0)") if food else 0
            fed = st1 and st0 and (st1['food'] > st0['food'] or st0['food'] >= 99)
            check('B 대전 특산 빵 사용(인벤토리 UI 우클릭 → 사용) → 포만감 회복', food == 'daejeon_bread' and used and q1 == q0 - 1 and fed, f"{food}: 수량 {q0}→{q1}, 포만감 {st0 and st0['food']}→{st1 and st1['food']}")
            band = await use_item_ui(B, 'bandage')
            await B.wait_for_timeout(800)
            st2 = await B.evaluate("__SK.state.stats")
            check('B 붕대 사용 → 체력 회복 [hook: 체력 25 감소 후]', band and st2['hp'] > st1['hp'], f"hp {st1['hp']}→{st2['hp']}")
            # 부산 어묵(포만감 +30, 스태미나 +40): 먼저 달려서 스태미나를 줄인 뒤 사용 → 수량 1 감소 + 스태미나 증가로 효과 확인
            if 'busan_eomuk' in await inv_ids(A):
                await hold(A, ['ShiftLeft', 'KeyW'], 3500); await hold(A, ['ShiftLeft', 'KeyS'], 3500)
                await A.wait_for_timeout(300)
                q0 = await A.evaluate("(__SK.self.inv||[]).filter(i=>i&&i.id==='busan_eomuk').reduce((a,i)=>a+i.q,0)")
                s0 = await A.evaluate("__SK.state.stats")
                okA = await use_item_ui(A, 'busan_eomuk')
                await A.wait_for_timeout(800)
                q1 = await A.evaluate("(__SK.self.inv||[]).filter(i=>i&&i.id==='busan_eomuk').reduce((a,i)=>a+i.q,0)")
                s1 = await A.evaluate("__SK.state.stats")
                eff = s1['stamina'] > s0['stamina'] + 10 or (s0['stamina'] >= s0.get('maxStamina', 100) - 1 and s1['food'] > s0['food'])
                check('A 부산 어묵 사용 → 효과(스태미나·포만감)', okA and q1 == q0 - 1 and eff, f"수량 {q0}→{q1}, 스태미나 {s0['stamina']}→{s1['stamina']}, 포만감 {s0['food']}→{s1['food']}")
            else:
                check('A 부산 어묵 사용 → 효과(스태미나·포만감)', False, '부산 어묵 없음')
            await A.screenshot(path=os.path.join(OUT, 'qa2_04_A_special.png'))

            # 4. A 차량 발견 → 수리 또는 주유 → 운전
            cand = await find_good_vehicle(A)
            vid = None; serviced = None
            for v in cand[:8]:
                if await board(A, v, 'A 부산 차량'):
                    vid = v['id']; break
            check('A 부산에서 차량 발견·탑승(F)', vid is not None, f'후보 {len(cand)}대')
            if vid:
                vs = await A.evaluate("__SK.vehicle")
                # 정차 상태에서 하차 → 수리/주유 (내려서 해야 함)
                await A.keyboard.press('KeyF'); await until(A, "!window.__SK.vehicle", 4)
                await A.wait_for_timeout(400)
                vinfo = await A.evaluate(f"__SK.vehicles.find(v=>v.id==={vid})")
                if vinfo and vinfo['h'] < 100:
                    r = await A.evaluate(f"__qaAct({{k:'repairVehicle', vehicle:{vid}}})")
                    serviced = ('수리', r)
                else:
                    r = await A.evaluate(f"__qaAct({{k:'refuel', vehicle:{vid}}})")
                    serviced = ('주유', r)
                    if not r.get('ok'):
                        # 연료통도 주유기도 없으면 차를 일부러 박아서 수리 대상 만들기 대신 → 다른 차 수리 시도
                        for v2 in cand[:12]:
                            vi = await A.evaluate(f"__SK.vehicles.find(v=>v.id==={v2['id']})")
                            if vi and vi['h'] < 100:
                                await A.evaluate(f"__qaDbg('tp', {{x:{vi['x']}, y:{vi['y']}, r:3.4}})")
                                note('[tp] A: 수리 가능한(내구도<100) 다른 차량 옆으로 이동')
                                r = await A.evaluate(f"__qaAct({{k:'repairVehicle', vehicle:{v2['id']}}})")
                                serviced = ('수리', r); vid = v2['id']; break
                await until(A, "!(window.__SK.self && window.__SK.self.job)", 15)
                after = await A.evaluate(f"__SK.vehicles.find(v=>v.id==={vid})")
                check(f'A 차량 {serviced[0] if serviced else "정비"} (서버 승인)', serviced and serviced[1].get('ok'), f"{serviced} → 내구도 {after and after['h']}")
                await A.screenshot(path=os.path.join(OUT, 'qa2_05_A_service.png'))
                # 다시 탑승 후 실제 운전 40초 (북서쪽 대전 방향)
                v3 = await A.evaluate(f"__SK.vehicles.find(v=>v.id==={vid})")
                entered = await board(A, v3, 'A 재탑승')
                fuel0 = (await A.evaluate("__SK.vehicle"))['fuel'] if entered else None
                dj = json.loads(urllib.request.urlopen(URL + 'data/regions.json').read())['regions']
                djr = next(r for r in dj if r['id'] == 'daejeon')
                dist, path_len = await drive_route(A, 40, (lon_x(djr['lon']), lat_y(djr['lat'])), 'A_busan_40s')
                vstate = await A.evaluate("__SK.vehicle")
                check('A 실제 키보드 운전 40초 (부산 시내, 대전 방향)', entered and path_len > 40, f"주행 {path_len:.1f}타일(직선 변위 {dist:.1f}), 연료 {fuel0:.1f}→{vstate['fuel']:.1f}" if vstate and fuel0 is not None else f'주행 {path_len:.1f}')
                check('운전 시 연료 소모', vstate and fuel0 is not None and vstate['fuel'] < fuel0)
                sk = await A.evaluate("__SK.self.skills.driving")
                check('운전 숙련도 경험치', sk and sk['xp'] > 0, sk)
                await A.screenshot(path=os.path.join(OUT, 'qa2_06_A_driving.png'))
                await A.keyboard.press('KeyF'); await until(A, "!window.__SK.vehicle", 5)
            note('[tp] A 부산→대전 장거리 이동: 차량째 이동하는 테스트 훅이 없어 A만 순간이동, 대전에서는 현지 차량 사용 (부산 차량은 부산에 남음)')

            # 5. 대전에서 합류
            mb = await B.evaluate("__SK.me")
            r = None
            for ox, oy in ((0, 0), (2, 0), (0, 2), (-2, 0), (0, -2)):
                r = await A.evaluate(f"__qaDbg('tp', {{x:{mb['srvX'] + ox}, y:{mb['srvY'] + oy}, r:4}})")
                if r and r.get('ok'): break
            await A.wait_for_timeout(1500)
            seeA = await A.evaluate("__SK.others.some(o=>o.n==='QA의사')"); seeB = await B.evaluate("__SK.others.some(o=>o.n==='QA정비')")
            placeA2 = await A.evaluate("__SK.state.hud.place")
            check('대전 합류: 서로 화면에 보임 [tp]', r and r.get('ok') and seeA and seeB and '대전' in (placeA2 or ''), f'A 위치 {placeA2}, tp={r}')
            # 대전 차량: A 운전석, B 동승
            cand = await find_good_vehicle(A)
            vid2 = None
            for v in cand[:8]:
                if await board(A, v, 'A 대전 차량'):
                    vid2 = v['id']; break
            check('A 대전 차량 탑승(운전석)', vid2 is not None and (await A.evaluate("__SK.vehicle.seat")) == 0)
            if vid2:
                vv = await A.evaluate(f"__SK.vehicles.find(v=>v.id==={vid2})")
                okb = await board(B, vv, 'B 동승')
                seatB = await B.evaluate("__SK.vehicle && __SK.vehicle.seat")
                check('B 같은 차량 동승(F)', okb and seatB and seatB > 0, f'좌석 {seatB}')
                # 승객 입력 무시
                await hold(B, ['KeyW'], 800)
                spd = await A.evaluate("__SK.vehicle.speed")
                check('승객(B) 입력으로 차량 제어 불가', abs(spd) < 0.3, f'속도 {spd:.2f}')
                # 서울 방향 실제 운전 30초
                seoul = next(r for r in dj if r['id'] == 'seoul')
                # 진단(판정과 무관): 주행 전 A 서버 상태 — 앞 구간 피해 누적으로 주행 중 사망하는지 확인용
                preA = await A.evaluate("__qaDbg('qaMe')"); stA = await A.evaluate("__SK.state.stats")
                note(f"동승 주행 전 A: 체력 {preA and preA.get('hp')} 생존 {preA and preA.get('alive')} 감염 {stA and stA.get('infection')} 출혈 {stA and stA.get('bleed')}")
                d2disp, d2 = await drive_route(A, 30, (lon_x(seoul['lon']), lat_y(seoul['lat'])), 'AB_daejeon_30s')
                await A.wait_for_timeout(1200)
                va = await A.evaluate(f"__SK.vehicles.find(v=>v.id==={vid2})"); vb = await B.evaluate(f"__SK.vehicles.find(v=>v.id==={vid2})")
                ma = await A.evaluate("__SK.me"); mb2 = await B.evaluate("__SK.me")
                ea2 = math.hypot(va['x'] - vb['x'], va['y'] - vb['y']) if va and vb else 99
                ec = math.hypot(ma['srvX'] - mb2['srvX'], ma['srvY'] - mb2['srvY'])
                check('함께 서울 방향 실제 운전 30초', d2 > 30, f'주행 {d2:.1f}타일(직선 변위 {d2disp:.1f})')
                check('두 브라우저의 차량 위치 일치', ea2 < 0.5, f'오차 {ea2:.3f}')
                check('운전자·승객 캐릭터 서버 위치 일치(같은 차)', ec < 0.5, f'오차 {ec:.3f}')
                if d2 <= 30 or ec >= 0.5:
                    postA = await A.evaluate("__qaDbg('qaMe')")
                    note(f"동승 주행 실패 진단: A 서버 상태 {json.dumps(postA, ensure_ascii=False)[:160]}, 클라이언트 생존 {await A.evaluate('!!(__SK.self && __SK.self.alive)')}, 재출생 선택 {await A.evaluate('!!__SK.state.respawnPicking')}")
                    await A.screenshot(path=os.path.join(OUT, 'fail_together_A.png')); await B.screenshot(path=os.path.join(OUT, 'fail_together_B.png'))
                    note('실패 자료 저장: var/shots/fail_together_A.png / fail_together_B.png')
                # 하차된 경우에도 예외로 중단하지 않고 판정을 남긴다 (판정 기준 그대로)
                occA = await A.evaluate("__SK.vehicle ? JSON.stringify(__SK.vehicle.occupants.map(o=>[o.name,o.seat]).sort()) : null")
                occB = await B.evaluate("__SK.vehicle ? JSON.stringify(__SK.vehicle.occupants.map(o=>[o.name,o.seat]).sort()) : null")
                check('탑승 상태(탑승자·좌석) 양쪽 일치', bool(occA) and occA == occB and 'QA의사' in occA, occA)
                hudA = await A.evaluate("__SK.hud"); stB = await B.evaluate("__SK.state.stats")
                check('차량 HUD 속도·연료 표시 데이터', hudA and 'vehSpeed' in hudA, json.dumps(hudA, ensure_ascii=False)[:150])
                await A.screenshot(path=os.path.join(OUT, 'qa2_07_A_together.png')); await B.screenshot(path=os.path.join(OUT, 'qa2_08_B_passenger.png'))
                # 하차
                await B.keyboard.press('KeyF'); await A.keyboard.press('KeyF')
                await until(A, "!window.__SK.vehicle", 5); await until(B, "!window.__SK.vehicle", 5)

            # 6. 재접속(B 새로고침)
            before = await B.evaluate("JSON.stringify({inv:(__SK.self.inv||[]).filter(Boolean).map(i=>[i.uid,i.id,i.q]), sk:Object.fromEntries(Object.entries(__SK.self.skills).map(([k,v])=>[k,[v.lv,Math.round(v.xp)]])), me:[__SK.me.srvX,__SK.me.srvY], prof:__SK.self.prof})")
            await B.reload(); await B.wait_for_timeout(1200)
            if await B.evaluate("window.__SK.screen") != 'game':
                try: await B.click('text=이전 게임으로 돌아가기', timeout=3000)
                except Exception: pass
            await B.evaluate(HELPER)
            ok = await until(B, "window.__SK.screen==='game' && window.__SK.self && window.__SK.me && window.__SK.snapCount>3", 25)
            after = await B.evaluate("JSON.stringify({inv:(__SK.self.inv||[]).filter(Boolean).map(i=>[i.uid,i.id,i.q]), sk:Object.fromEntries(Object.entries(__SK.self.skills).map(([k,v])=>[k,[v.lv,Math.round(v.xp)]])), me:[__SK.me.srvX,__SK.me.srvY], prof:__SK.self.prof})") if ok else None
            if after:
                bj, aj = json.loads(before), json.loads(after)
                check('재접속 후 인벤토리 동일(uid·수량)', bj['inv'] == aj['inv'], f"{len(aj['inv'])}개")
                check('재접속 후 숙련도·직업 유지', bj['sk'] == aj['sk'] and bj['prof'] == aj['prof'], aj['sk'])
                check('재접속 후 위치 유지', math.hypot(bj['me'][0] - aj['me'][0], bj['me'][1] - aj['me'][1]) < 0.6)
            else:
                check('재접속 후 복귀', False, await B.evaluate("window.__SK.screen"))
            await B.screenshot(path=os.path.join(OUT, 'qa2_09_B_reconnected.png'))

            # 7. 동일 컨테이너 마지막 아이템 동시 획득 (A,B 같은 상자 앞)
            await A.evaluate("__qaAct({k:'closeBox'})"); await B.evaluate("__qaAct({k:'closeBox'})")
            race_done = False
            for attempt in range(4):
              objs = await B.evaluate("__SK.objs.filter(o=>o.k==='c' && !(o.f&3))")
              mb = await B.evaluate("__SK.me")
              objs.sort(key=lambda o: (o['x'] - mb['srvX']) ** 2 + (o['y'] - mb['srvY']) ** 2)
              if not objs:
                  bb = await B.evaluate(f"""(() => {{ const e = window.__SK_engine; const L = e.buildings.filter(b => ['house','apartment','convenience','mart','warehouse'].includes(b.type));
                    L.sort((a,b)=>Math.hypot(a.x-{mb['srvX']},a.y-{mb['srvY']})-Math.hypot(b.x-{mb['srvX']},b.y-{mb['srvY']})); return L[{2+attempt*3}] || null; }})()""")
                  if bb:
                      await B.evaluate(f"__qaDbg('tp', {{x:{bb['door'][0]+0.5}, y:{bb['door'][1]+0.5}, r:3}})"); await B.wait_for_timeout(1200)
                  continue
              for o in objs[:6]:
                  rb = await B.evaluate(f"__qaDbg('tp', {{x:{o['x']}, y:{o['y']}, r:1.6}})")
                  ra = await A.evaluate(f"__qaDbg('tp', {{x:{o['x']}, y:{o['y']}, r:1.6}})")
                  if not (rb and rb.get('ok') and ra and ra.get('ok')): continue
                  await A.wait_for_timeout(400)
                  sb_ = await B.evaluate(f"__qaAct({{k:'search', box:{{t:'c', id:{o['id']}}}}})")
                  if not sb_.get('ok'): continue
                  await until(B, "window.__SK.box && window.__SK.box.box && !window.__SK.self.job", 8)
                  items = await B.evaluate("__SK.box ? __SK.box.items : []")
                  if not items: continue
                  # 마지막 하나만 남기고 B가 가져감
                  for it in items[:-1]:
                      await B.evaluate(f"__qaAct({{k:'take', box:{{t:'c', id:{o['id']}}}, uid:{it['uid']}}})")
                  last = items[-1]
                  # actResult 뒤에 self 가 따로 오므로, 기준 수량은 B 가 방금 가져간 결과가 반영된 뒤에 잰다 (판정 조건은 그대로)
                  await B.wait_for_timeout(500)
                  cntA0 = await A.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{last['id']}').reduce((a,i)=>a+i.q,0)")
                  cntB0 = await B.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{last['id']}').reduce((a,i)=>a+i.q,0)")
                  sa_ = await A.evaluate(f"__qaAct({{k:'search', box:{{t:'c', id:{o['id']}}}}})")
                  await until(A, "window.__SK.box && !window.__SK.self.job", 8)
                  # Phase 3.5 8절: 동시 획득 전 준비 확인 — 최신 self, 슬롯·무게 여유, 두 사람 모두 같은 상자를 열었고 대상 uid 가 남아 있음
                  iw = (ITEMS.get(last['id']) or {}).get('w', 1) * last['q']
                  prep = {}
                  for nm, pg in (('A', A), ('B', B)):
                      for _k in range(4):
                          st = await pg.evaluate("(() => { const s=__SK.self; return {free:(s.inv||[]).filter(x=>!x).length, w:s.weight, mw:s.maxWeight, inv:(s.inv||[]).filter(Boolean).map(i=>({uid:i.uid,id:i.id,q:i.q})) }; })()")
                          if st['free'] >= 1 and st['mw'] - st['w'] >= iw + 0.1: break
                          # 여유가 없으면 무거운 일반 물건 하나를 정상 '버리기' 행동으로 내려놓는다(준비 단계, 판정과 무관)
                          heavy = max(st['inv'], key=lambda i: (ITEMS.get(i['id']) or {}).get('w', 0) * i['q'])
                          await pg.evaluate(f"__qaAct({{k:'drop', uid:{heavy['uid']}}})"); await pg.wait_for_timeout(400)
                          note(f'동시 획득 준비: {nm} 가방 여유 확보 위해 {heavy["id"]} 버림 (빈칸 {st["free"]}, 무게 {st["w"]:.1f}/{st["mw"]:.1f})')
                      prep[nm] = st
                  seesA = await A.evaluate(f"!!(__SK.box && __SK.box.box.id==={o['id']} && __SK.box.items.some(i=>i.uid==={last['uid']}))")
                  seesB = await B.evaluate(f"!!(__SK.box && __SK.box.box.id==={o['id']} && __SK.box.items.some(i=>i.uid==={last['uid']}))")
                  left_n = await B.evaluate("__SK.box ? __SK.box.items.length : -1")
                  ready = seesA and seesB and left_n == 1 and all(prep[k]['free'] >= 1 and prep[k]['mw'] - prep[k]['w'] >= iw + 0.1 for k in prep)
                  prep_txt = f"A {prep['A']['free']}칸 {prep['A']['w']:.1f}/{prep['A']['mw']:.1f}, B {prep['B']['free']}칸 {prep['B']['w']:.1f}/{prep['B']['mw']:.1f}, 상자 열림 A={seesA} B={seesB}, 남은 {left_n}, 대상 {last['id']}#{last['uid']} 무게 {iw}"
                  if not ready:
                      note('동시 획득 준비 실패 → 다른 상자로: ' + prep_txt)
                      await save_fail(A, 'race_prep_A', {'box': o, 'last': last, 'prep': prep}); continue
                  check('동시 획득 준비(최신 상태·빈칸·무게·두 사람 상자 열림·대상 uid·남은 수량 1)', True, prep_txt)
                  cntA0 = await A.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{last['id']}').reduce((a,i)=>a+i.q,0)")
                  cntB0 = await B.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{last['id']}').reduce((a,i)=>a+i.q,0)")
                  ra, rb = await asyncio.gather(
                      A.evaluate(f"__qaAct({{k:'take', box:{{t:'c', id:{o['id']}}}, uid:{last['uid']}}})"),
                      B.evaluate(f"__qaAct({{k:'take', box:{{t:'c', id:{o['id']}}}, uid:{last['uid']}}})"))
                  await A.wait_for_timeout(600)
                  # 기존 같은 아이템 스택과 합쳐지면 uid가 바뀌므로 아이템 id 수량 증가로 판정
                  hasA = (await A.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{last['id']}').reduce((a,i)=>a+i.q,0)")) > cntA0
                  hasB = (await B.evaluate(f"(__SK.self.inv||[]).filter(i=>i&&i.id==='{last['id']}').reduce((a,i)=>a+i.q,0)")) > cntB0
                  boxLeft = await B.evaluate("__SK.box ? __SK.box.items.length : -1")
                  oks = [bool(ra.get('ok')), bool(rb.get('ok'))]
                  check('동일 컨테이너 마지막 아이템 동시 획득 → 1명만 성공 + 상자에서 제거 [tp]', oks.count(True) == 1 and (hasA != hasB) and boxLeft == 0, f"A={ra.get('ok')}({ra.get('msg','')}) B={rb.get('ok')}({rb.get('msg','')}) 수량증가 A={hasA} B={hasB} 상자 남은 {boxLeft} 아이템={last['id']}")
                  race_done = True
                  break
              if race_done: break
            if not race_done: check('동일 컨테이너 마지막 아이템 동시 획득', False, '적합한 컨테이너를 찾지 못함')
            await A.evaluate("__qaAct({k:'closeBox'})"); await B.evaluate("__qaAct({k:'closeBox'})")

            # 8. 사망(테스트 훅) → 드롭·초기화 → 재출생(다른 지역·직업)
            pre = await A.evaluate("JSON.stringify({n:(__SK.self.inv||[]).filter(Boolean).length, sk:__SK.self.skills, me:[__SK.me.srvX,__SK.me.srvY]})")
            await A.evaluate("__qaDbg('kill', {})")
            dead = await until(A, "window.__SK.self && window.__SK.self.alive===false && window.__SK.self.death", 6)
            info = await A.evaluate("__SK.self.death")
            await A.wait_for_timeout(800)
            await A.screenshot(path=os.path.join(OUT, 'qa2_10_A_death.png'))
            prej = json.loads(pre)
            invn = await A.evaluate("(__SK.self.inv||[]).filter(Boolean).length + Object.values(__SK.self.equip||{}).filter(Boolean).length")
            drops = await B.evaluate(f"__SK.objs.filter(o=>o.k==='d' && Math.hypot(o.x-{prej['me'][0]},o.y-{prej['me'][1]})<4).length")
            check('사망 처리 [hook: kill] + 사망 화면 정보', dead and info and info.get('causeText'), f"{info and info.get('causeText')}, 생존 {info and info.get('survivedSec')}초")
            check('사망 시 인벤토리·장비 비움 + 드롭(B 화면에서 보임)', invn == 0 and drops >= 1, f'소지 {invn}, 드롭 {drops}')
            # 재출생 대기
            early = await A.evaluate("document.body.innerText.includes('재출생 대기')")
            check('재출생 대기 표시', early)
            ok = await until(A, "document.body.innerText.includes('다시 태어나기') && !document.body.innerText.includes('재출생 대기')", 30)
            await A.click('text=지역·직업 선택하고 다시 태어나기')
            await until(A, "window.__SK.screen==='region'", 10)
            ok2 = await spawn_flow(A, 'namyangju', '농부')
            s2 = await A.evaluate("__SK.self")
            lvs = {k: v['lv'] for k, v in s2['skills'].items()}
            xps = sum(v['xp'] for v in s2['skills'].values())
            base = {k: 1 for k in lvs}; base['survival'] = 2  # 농부 시작 숙련도 (professions.json)
            place = await A.evaluate("__SK.state.hud.place")
            check('재출생(남양주·농부): 다른 지역·직업', ok and ok2 and s2['prof'] == 'farmer' and '남양주' in (place or ''), f'place={place}')
            lv1xp = sum(v['xp'] for k, v in s2['skills'].items() if v['lv'] == 1)
            check('재출생 후 성장 초기화(직업 시작 레벨, Lv1 숙련도 경험치 0)', lvs == base and lv1xp < 1, f'{lvs} (사망 전 {json.loads(pre)["sk"] and {k: v["lv"] for k, v in json.loads(pre)["sk"].items()}})')
            owned = sorted([i['id'] for i in s2['inv'] if i] + [e['id'] for e in (s2.get('equip') or {}).values() if e])
            check('재출생 후 새 직업 시작 장비만 보유(인벤토리+장착)', owned == sorted(['potato', 'water', 'knife']), owned)
            await A.screenshot(path=os.path.join(OUT, 'qa2_11_A_respawn.png'))

            fps = await A.evaluate("window.__SK.debug && window.__SK.debug.fps")
            check('페이지 오류 0건', not ea and not eb, (ea + eb)[:3])
            check('렌더 FPS(headless 소프트웨어 렌더링)', (fps or 0) >= 30, fps)
            await browser.close()
    finally:
        srv.terminate()
        try: srv.wait(5)
        except Exception: srv.kill()
        try: os.remove(db)
        except Exception: pass
    passed = sum(1 for r in results if r['ok'])
    print(f'\n실제 브라우저 Phase 2 시나리오: {passed}/{len(results)} 통과')
    with open(os.path.join(ROOT, 'var', 'e2e_p2_result.json'), 'w', encoding='utf8') as f:
        json.dump({'seed': SEED, 'disasters': DISASTERS, 'npcs': NPCS, 'results': results, 'notes': notes, 'drive': DRIVE_LOG}, f, ensure_ascii=False, indent=1)
    sys.exit(0 if passed == len(results) else 1)

if __name__ == '__main__':  # e2e_p3 가 도우미 함수를 가져다 쓴다
    asyncio.run(main())
