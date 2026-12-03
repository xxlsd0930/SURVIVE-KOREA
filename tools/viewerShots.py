# Map Viewer 스크린샷 (실제 처리 데이터). 사용: python3 tools/viewerShots.py [port]
import sys, subprocess, time, os
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
port = sys.argv[1] if len(sys.argv) > 1 else '8097'
srv = subprocess.Popen(['node', 'dist/tools/viewerServer.js', '--port', port], cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
out = os.path.join(ROOT, 'var/preview'); os.makedirs(out, exist_ok=True)
errs = []
try:
    time.sleep(1.2)
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page(viewport={'width': 1400, 'height': 900})
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.goto(f'http://127.0.0.1:{port}/')
        pg.wait_for_function('typeof layers !== "undefined" && layers !== null', timeout=120000)
        time.sleep(1)
        pg.screenshot(path=f'{out}/real_viewer_korea.png')
        def view(lon, lat, z, name, toggles=None):
            if toggles:
                for k, v in toggles.items():
                    pg.evaluate(f'(()=>{{const c=document.querySelector("input[data-l={k}]"); if (c.checked !== {str(v).lower()}) c.click();}})()')
            pg.evaluate(f'cam.x = ({lon} - 125.9) / 4 * W; cam.y = (38.7 - {lat}) / 5.7 * H; cam.z = {z}; draw();')
            time.sleep(0.6)
            pg.screenshot(path=f'{out}/{name}.png')
        view(126.98, 37.56, 4, 'real_viewer_seoul')
        view(129.05, 35.15, 4, 'real_viewer_busan')
        view(127.0, 37.4, 1.2, 'real_viewer_metro_provenance', {'provSrc': True, 'roads': False, 'water': False, 'urban': False})
        view(127.0, 37.4, 1.2, 'real_viewer_metro_urban_pois', {'provSrc': False, 'urban': True, 'pois': True, 'generated': False})
        view(126.53, 33.38, 3, 'real_viewer_jeju', {'urban': False, 'pois': False, 'generated': True, 'roads': True, 'water': True})
        b.close()
finally:
    srv.terminate()
print('errors:', errs[:10])
