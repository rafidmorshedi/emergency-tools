"""Browser test. It sends practice terrain through real PNG tiles, so no internet access is necessary.
Run: python3 tests/browser.py [output folder for screenshots]"""
import json, re, subprocess, sys, functools, threading, http.server, pathlib
import numpy as np, rasterio, rasterio.shutil
from rasterio.io import MemoryFile
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
TILE_JS = """
import * as T from './shared/terrain.js'; import { encodeTile } from './tests/png-encode.mjs';
import fs from 'node:fs';
const [z, x, y] = process.argv.slice(1).map(Number), s = 0.03 * 256 * 2 ** z / 360, rgb = new Uint8Array(256*256*3);
const o = T.makeGrid({ west: 143.3, east: 143.98, north: -38.45, south: -38.87 }, z), H = T.practiceHeights(o);
for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) {
  const c = Math.min(o.w-1, Math.max(0, x*256+i-o.x0)), r = Math.min(o.h-1, Math.max(0, y*256+j-o.y0));
  const v = Math.round((H[r*o.w+c] + 32768) * 256), k = (j*256+i)*3;
  rgb[k] = v >> 16; rgb[k+1] = v >> 8 & 255; rgb[k+2] = v & 255;
}
fs.writeSync(1, encodeTile(rgb, 4));
"""
@functools.lru_cache(None)
def tile(z, x, y):
    return subprocess.run(['node', '--input-type=module', '-e', TILE_JS, z, x, y], cwd=ROOT, capture_output=True, check=True).stdout

def tree_file():
    # GDAL writes the same structure as the real files: smaller copies, each with a 1-bit mask.
    # Trees are 35 m, with 0 m in stripes. A strip in the north has no data.
    n = 2048
    y, x = np.mgrid[:n, :n] // 4
    with rasterio.Env(GDAL_TIFF_INTERNAL_MASK=True), MemoryFile() as tmp, MemoryFile() as cog:
        with tmp.open(driver='GTiff', width=n, height=n, count=1, dtype='uint8', tiled=True) as d:
            d.write(np.where(x // 32 % 3 == 0, 0, 35).astype('u1'), 1); d.write_mask(y > 20)
        with tmp.open() as d: rasterio.shutil.copy(d, cog.name, driver='COG', BLOCKSIZE=512, COMPRESS='DEFLATE', OVERVIEW_RESAMPLING='NEAREST')
        return cog.read()
TREES = tree_file()

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_port}/fire-tower/'

def page_for(browser, tiles=True, trees=True, **kw):
    ctx = browser.new_context(accept_downloads=True, **kw)
    ctx.route('**/tile.openstreetmap.org/**', lambda r: r.abort())
    def terrain(r):
        if not tiles: return r.fulfill(status=503)
        z, x, y = r.request.url[:-4].split('/')[-3:]
        r.fulfill(body=tile(z, x, y), content_type='image/png', headers={'Access-Control-Allow-Origin': '*'})
    ctx.route('**/elevation-tiles-prod/**', terrain)
    def canopy(r):
        cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Range, Content-Length'}
        if not trees: return r.fulfill(status=503, headers=cors)
        m = re.match(r'bytes=(\d+)-(\d+)', r.request.headers.get('range', ''))
        a, z = (int(m[1]), min(int(m[2]), len(TREES) - 1)) if m else (0, len(TREES) - 1)
        r.fulfill(status=206, body=TREES[a:z + 1], headers={**cors, 'Content-Range': f'bytes {a}-{z}/{len(TREES)}'})
    ctx.route('**/data.source.coop/**', canopy)
    page = ctx.new_page(); page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    return page
def run(page, wait=90000):
    page.click('#go'); page.wait_for_selector('#results:not([hidden]), #error:not([hidden])', timeout=wait)
    assert not page.is_visible('#error'), page.inner_text('#errorText')
    page.wait_for_selector('.leaflet-image-layer')
def shot(page, name, **kw):
    if OUT: page.screenshot(path=str(OUT / f'{name}.png'), **kw)

with sync_playwright() as p:
    b = p.chromium.launch(channel=None if not pathlib.Path('/usr/bin/google-chrome').exists() else 'chrome')
    phone = dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = page_for(b, **phone); pg.goto(URL); pg.wait_for_timeout(400)
    # Nothing runs until the user selects Calculate, and the button is on the screen.
    assert not pg.is_visible('#results') and not pg.is_visible('#status')
    box = pg.locator('#go').bounding_box(); assert box['y'] + box['height'] <= 844, box
    shot(pg, 'start')
    # Record the progress bar. It must move forward only, and show each step.
    pg.evaluate('''() => { window.log = []; new MutationObserver(() => log.push([document.getElementById('bar').value, document.getElementById('statusText').textContent]))
      .observe(document.getElementById('status'), { subtree: true, childList: true, characterData: true, attributes: true }) }''')
    pg.click('#go'); pg.wait_for_function("document.getElementById('bar').value > 0.35")
    assert pg.is_visible('#bar') and pg.is_visible('#clock') and not pg.is_visible('#go')
    box = pg.locator('#bar').bounding_box(); assert box['y'] + box['height'] <= 844, box
    shot(pg, 'progress')
    pg.wait_for_selector('#results:not([hidden])', timeout=90000); pg.wait_for_selector('.leaflet-image-layer')
    log = pg.evaluate('log'); values = [v for v, _ in log]
    assert values == sorted(values) and len(set(values)) > 15, values
    steps = list(dict.fromkeys(t for _, t in log)); print(steps); assert len(steps) == 4, steps
    assert pg.is_visible('#go') and not pg.is_visible('#status')
    head = pg.inner_text('#headline'); print(head, '|', pg.inner_text('#sub'))
    assert head.startswith('3 towers can see'), head
    assert pg.evaluate('document.documentElement.scrollWidth') <= 390, 'page is too wide'
    assert pg.locator('#towers li').count() == 3
    assert sum(int(pg.inner_text(i)[:-1]) for i in ('#oneShare', '#twoShare', '#noneShare')) == 100
    shot(pg, 'phone', full_page=True)
    pg.locator('#bars label').nth(4).click()
    assert pg.inner_text('#headline').startswith('5 towers'), pg.inner_text('#headline')
    pcts = [int(t[:-1]) for t in pg.locator('#bars .pct').all_inner_texts()]; print(pcts)
    assert pcts == sorted(pcts) and len(pcts) == 8
    with pg.expect_download() as d: pg.click('#export')
    doc = json.loads(pathlib.Path(d.value.path()).read_text())
    assert len(doc['features']) == 5 and doc['metadata']['authority'] == 'research_estimate'
    # An existing tower and a changed setting must mark the results as old.
    pg.click('#addFixed'); pg.locator('#map').tap(position={'x': 200, 'y': 200})
    assert pg.locator('#fixed li').count() == 1 and pg.is_visible('#stale')
    pg.fill('#tower', '60'); run(pg)
    assert 'and 1 existing' in pg.inner_text('#headline'), pg.inner_text('#headline')
    assert not pg.is_visible('#stale') and not pg.errors, pg.errors
    before = pg.inner_text('#headline')
    # The tree map is optional. With it, the towers must see less land.
    pg.check('#map-on'); assert not pg.is_visible('#treesRow') and pg.is_visible('#stale')
    run(pg); after = pg.inner_text('#headline'); print(before, '|', after, '|', pg.inner_text('#sub'))
    share = lambda t: int(re.search(r'(\d+)%', t)[1])
    assert share(after) < share(before) and 'tree height map' in pg.inner_text('#sub') and 'no data' in pg.inner_text('#sub')
    assert all(int(v) <= 100 for v in re.findall(r'(\d+)%', pg.inner_text('#sub'))), pg.inner_text('#sub')
    shot(pg, 'trees', full_page=True)
    pg.click('#go'); pg.click('#cancel'); assert pg.is_visible('#go') and 'stopped' in pg.inner_text('#start') and not pg.errors, pg.errors

    pg = page_for(b, viewport={'width': 1280, 'height': 800}); pg.goto(URL + '#n=2&tower=40&range=9999'); run(pg)
    assert pg.input_value('#tower') == '40' and pg.input_value('#range') == '20'
    pg.locator('#towers button').first.click(); pg.wait_for_timeout(500); shot(pg, 'laptop')
    box = pg.locator('#action').bounding_box(); assert abs(box['y'] + box['height'] - 800) < 1, box
    pg = page_for(b, viewport={'width': 1280, 'height': 800}, color_scheme='dark'); pg.goto(URL); run(pg); shot(pg, 'dark')

    pg = page_for(b, trees=False, **phone); pg.goto(URL + '#map=1'); pg.click('#go')
    pg.wait_for_selector('#error:not([hidden])', timeout=30000); print(pg.inner_text('#errorText'))
    assert 'without the map' in pg.inner_text('#errorText')
    pg = page_for(b, tiles=False, **phone); pg.goto(URL); pg.click('#go')
    pg.wait_for_selector('#error:not([hidden])', timeout=30000); print(pg.inner_text('#errorText'))
    assert not pg.is_visible('#results'); shot(pg, 'error')
    pg.click('#practice'); pg.wait_for_selector('#results:not([hidden])', timeout=90000)
    assert pg.is_visible('#practiceNote')
    pg = page_for(b, **phone); pg.goto(URL + '#detail=30&count=240&map=1'); run(pg, 240000)
    b.close()
print('Browser test passed.')
