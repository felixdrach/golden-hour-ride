"""Screenshots of the ride at the fixed comparison points in tools/checkpoints.json (needs Playwright and a local
server: python3 serve.py 8791). Usage: python3 tools/checkpoints.py <tag>   ->  /tmp/cp_<tag>_<km>.png and a contact sheet."""
import json, os, sys
from playwright.sync_api import sync_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
tag = sys.argv[1] if len(sys.argv) > 1 else 'now'
pts = json.load(open(os.environ.get('CP_FILE', os.path.join(HERE, 'checkpoints.json'))))['points']
NM = os.environ.get('THREE_DIR', '/home/claude/shot/node_modules/three/')
def three(r):
    f = NM + r.request.url.split('three@0.160.0/')[1]
    r.fulfill(path=f, content_type='text/javascript') if os.path.exists(f) else r.abort()
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
    pg = b.new_page(viewport={'width': 960, 'height': 600}); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)[:300]))
    pg.route('**/cdn.jsdelivr.net/npm/three@0.160.0/**', three)
    pg.route('**/api.open-meteo.com/**', lambda r: r.abort())
    pg.goto('http://localhost:8791/?weather=day', timeout=120000); pg.wait_for_function('window.__rideUp', timeout=300000); pg.wait_for_timeout(5000)
    pg.evaluate("document.body.classList.add('clean')")
    files = []
    for cp in pts:
        pg.evaluate(f"window.ride.s = {cp['km'] * 1000}; window.ride.v = 0"); pg.wait_for_timeout(14000)
        f = f"/tmp/cp_{tag}_{cp['km']}.png"; pg.screenshot(path=f); files.append(f)
    b.close()
from PIL import Image
ims = [Image.open(f).resize((480, 300)) for f in files]
sheet = Image.new('RGB', (960, 300 * ((len(ims) + 1) // 2)))
for i, im in enumerate(ims): sheet.paste(im, ((i % 2) * 480, (i // 2) * 300))
sheet.save(f'/tmp/cp_{tag}.png'); print('errors', errs[:3], '->', f'/tmp/cp_{tag}.png')
