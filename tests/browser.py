"""Browser test. It sends practice terrain through real PNG tiles, so no internet access is necessary.
Run: python3 tests/browser.py [output folder for screenshots]"""
import json, subprocess, sys, functools, threading, http.server, pathlib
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

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_port}/fire-tower/'

def page_for(browser, tiles=True, **kw):
    ctx = browser.new_context(accept_downloads=True, **kw)
    ctx.route('**/tile.openstreetmap.org/**', lambda r: r.abort())
    def terrain(r):
        if not tiles: return r.fulfill(status=503)
        z, x, y = r.request.url[:-4].split('/')[-3:]
        r.fulfill(body=tile(z, x, y), content_type='image/png', headers={'Access-Control-Allow-Origin': '*'})
    ctx.route('**/elevation-tiles-prod/**', terrain)
    page = ctx.new_page(); page.errors = []
    page.on('pageerror', lambda e: page.errors.append(str(e)))
    return page
def shot(page, name, **kw):
    if OUT: page.screenshot(path=str(OUT / f'{name}.png'), **kw)

with sync_playwright() as p:
    b = p.chromium.launch(channel=None if not pathlib.Path('/usr/bin/google-chrome').exists() else 'chrome')
    phone = dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = page_for(b, **phone); pg.goto(URL)
    pg.wait_for_selector('#results:not([hidden])', timeout=90000); pg.wait_for_selector('.leaflet-image-layer')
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
    pg.fill('#tower', '60'); pg.click('#go')
    pg.wait_for_selector('#results:not([hidden])', timeout=90000)
    assert 'and 1 existing' in pg.inner_text('#headline'), pg.inner_text('#headline')
    assert not pg.is_visible('#stale') and not pg.errors, pg.errors
    print(pg.inner_text('#headline'))

    pg = page_for(b, viewport={'width': 1280, 'height': 800}); pg.goto(URL + '#n=2&tower=40&range=9999')
    pg.wait_for_selector('.leaflet-image-layer', timeout=90000)
    assert pg.input_value('#tower') == '40' and pg.input_value('#range') == '20'
    pg.locator('#towers button').first.click(); pg.wait_for_timeout(500); shot(pg, 'laptop')
    pg = page_for(b, viewport={'width': 1280, 'height': 800}, color_scheme='dark'); pg.goto(URL)
    pg.wait_for_selector('.leaflet-image-layer', timeout=90000); shot(pg, 'dark')

    pg = page_for(b, tiles=False, **phone); pg.goto(URL)
    pg.wait_for_selector('#error:not([hidden])', timeout=30000); print(pg.inner_text('#errorText'))
    assert not pg.is_visible('#results'); shot(pg, 'error')
    pg.click('#practice'); pg.wait_for_selector('#results:not([hidden])', timeout=90000)
    assert pg.is_visible('#practiceNote')
    pg = page_for(b, **phone); pg.goto(URL + '#detail=30&count=240')
    pg.wait_for_selector('#results:not([hidden])', timeout=180000)
    b.close()
print('Browser test passed.')
