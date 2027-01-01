"""Browser test for the search area planner. Invented terrain, paths and water, so no internet access is necessary.
Run: python3 tests/browser_search.py [output folder for screenshots]"""
import csv, functools, http.server, io, json, math, pathlib, re, struct, subprocess, sys, threading, time
import xml.etree.ElementTree as ET
import pyarrow as pa, pyarrow.parquet as pq
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
LAT, LON = -38.5072, 143.914
TILE_JS = """
import * as T from './shared/terrain.js'; import { encodeTile } from './tests/png-encode.mjs'; import fs from 'node:fs';
const [z, x, y] = process.argv.slice(1).map(Number), rgb = new Uint8Array(256*256*3), H = (lon, lat) => 300 + 220 * Math.sin(lon * 90 + Math.sin(lat * 60)) * Math.cos(lat * 110) + 60 * Math.sin(lon * 400);
for (let j = 0; j < 256; j++) for (let i = 0; i < 256; i++) { const v = Math.round((H(T.xToLon(x*256+i, z), T.yToLat(y*256+j, z)) + 32768) * 256), k = (j*256+i)*3; rgb[k] = v >> 16; rgb[k+1] = v >> 8 & 255; rgb[k+2] = v & 255; }
fs.writeSync(1, encodeTile(rgb, 4));
"""
@functools.lru_cache(None)
def tile(z, x, y): return subprocess.run(['node', '--input-type=module', '-e', TILE_JS, z, x, y], cwd=ROOT, capture_output=True, check=True).stdout

wkb = lambda l: b'\x01' + (2).to_bytes(4, 'little') + len(l).to_bytes(4, 'little') + b''.join(struct.pack('<dd', *c) for c in l)
poly = lambda l: b'\x01' + (3).to_bytes(4, 'little') + (1).to_bytes(4, 'little') + len(l).to_bytes(4, 'little') + b''.join(struct.pack('<dd', *c) for c in l)
box = lambda l: dict(xmin=min(c[0] for c in l), xmax=max(c[0] for c in l), ymin=min(c[1] for c in l), ymax=max(c[1] for c in l))
def overture():
    segs, k, st = [], 12, pa.struct
    P = lambda i, j: (LON + (i - 6) * .016 + .004 * math.sin(3 * j), LAT + (j - 6) * .013 + .003 * math.cos(2 * i))
    def add(a, b, cls, name):
        p, q = P(*a), P(*b); l = [p, ((p[0] + q[0]) / 2 + .001, (p[1] + q[1]) / 2), q]
        segs.append(dict(id=f'{a}{b}', names=dict(primary=name), subtype='road', **{'class': cls}, subclass=None, connectors=[dict(connector_id=str(a), at=0.0), dict(connector_id=str(b), at=1.0)], road_flags=None, access_restrictions=None, geometry=wkb(l), bbox=box(l)))
    for i in range(k + 1):
        for j in range(k + 1):
            if i < k and j == 4: add((i, j), (i + 1, j), 'secondary', 'Ridge Road')
            elif i < k and (i * 7 + j * 3) % 5 < 2: add((i, j), (i + 1, j), 'path', f'Walking Track {j}')
            if j < k and (i * 5 + j * 2) % 4 < 2: add((i, j), (i, j + 1), 'path' if i % 3 else 'track', f'Bush Track {i}')
    lake = [(LON + .02, LAT - .03), (LON + .05, LAT - .03), (LON + .05, LAT - .015), (LON + .02, LAT - .015), (LON + .02, LAT - .03)]; creek = [(LON - .09, LAT + .005), (LON, LAT + .012), (LON + .09, LAT + .03)]
    water = [dict(subtype='lake', **{'class': 'lake'}, names=dict(primary='Test Lake'), geometry=poly(lake), bbox=box(lake)), dict(subtype='stream', **{'class': 'stream'}, names=None, geometry=wkb(creek), bbox=box(creek))]
    bb, nm = st([(c, pa.float32()) for c in ('xmin', 'xmax', 'ymin', 'ymax')]), st([('primary', pa.string())])
    road = pa.schema([('id', pa.string()), ('names', nm), ('subtype', pa.string()), ('class', pa.string()), ('subclass', pa.string()), ('connectors', pa.list_(st([('connector_id', pa.string()), ('at', pa.float64())]))), ('road_flags', pa.list_(st([('values', pa.list_(pa.string())), ('between', pa.list_(pa.float64()))]))), ('access_restrictions', pa.list_(st([('access_type', pa.string()), ('when', st([('mode', pa.list_(pa.string()))])), ('between', pa.list_(pa.float64()))]))), ('geometry', pa.binary()), ('bbox', bb)])
    def file(rows, schema): b = io.BytesIO(); pq.write_table(pa.Table.from_pylist(rows, schema=schema), b, compression='zstd'); return b.getvalue()
    return {'segment': file(segs, road), 'water': file(water, pa.schema([('subtype', pa.string()), ('class', pa.string()), ('names', nm), ('geometry', pa.binary()), ('bbox', bb)]))}
WORLD = overture()
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_port}/search-planner/'

def page_for(b, ok=True, **kw):
    ctx = b.new_context(accept_downloads=True, **kw); ctx.route('**/tile.openstreetmap.org/**', lambda r: r.abort()); ctx.route('**/index/overture.json', lambda r: r.fulfill(status=404)); cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*'}
    ctx.route('**/elevation-tiles-prod/**', lambda r: r.fulfill(body=tile(*r.request.url[:-4].split('/')[-3:]), content_type='image/png', headers=cors))
    ctx.route('**/data.source.coop/**', lambda r: r.fulfill(status=503, headers=cors))
    def world(r):
        u = r.request.url
        if r.request.method == 'OPTIONS': return r.fulfill(status=204, headers=cors)
        if not ok: return r.fulfill(status=429, headers=cors)
        if 'o.s3.' in u: d = WORLD[re.search(r'/(\w+)\.parquet', u)[1]]; m = re.match(r'bytes=(\d+)-(\d+)', r.request.headers['range']); return r.fulfill(status=206, body=d[int(m[1]):int(m[2]) + 1], headers=cors)
        if u.endswith('/catalog.json'): return r.fulfill(json={'latest': 'R1'}, headers=cors)
        t = re.search(r'R1/\w+/(\w+)/', u)[1]
        if u.endswith('collection.json'): return r.fulfill(json={'extent': {'spatial': {'bbox': [[-180, -90, 180, 90]] * 2}}, 'links': [{'rel': 'item', 'href': f'https://stac.overturemaps.org/R1/x/{t}/0/0.json'}]}, headers=cors)
        r.fulfill(json={'assets': {'aws': {'href': f'https://o.s3.us-west-2.amazonaws.com/{t}.parquet', 'file:size': len(WORLD[t])}}}, headers=cors)
    ctx.route('**/stac.overturemaps.org/**', world); ctx.route('**/o.s3.us-west-2.amazonaws.com/**', world)
    pg = ctx.new_page(); pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e))); return pg
def shot(pg, name, **kw):
    if OUT: pg.wait_for_timeout(600); pg.screenshot(path=str(OUT / f'{name}.png'), **kw)
def plan(pg):
    pg.click('#go'); pg.wait_for_selector('#results:not([hidden]), #error:not([hidden])', timeout=90000); assert pg.is_hidden('#error'), pg.inner_text('#errorText'); pg.wait_for_selector('#status', state='hidden', timeout=90000); pg.wait_for_selector('.leaflet-image-layer', state='attached')
def download(pg, sel):
    with pg.expect_download() as d: pg.click(sel)
    return pathlib.Path(d.value.path()).read_text()
num = lambda t: float(re.search(r'([\d.]+)%', t)[1])

with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome' if pathlib.Path('/usr/bin/google-chrome').exists() else None)
    phone = dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = page_for(b, **phone); pg.goto(URL); pg.wait_for_timeout(300); assert pg.is_hidden('#results') and pg.is_visible('#go'); shot(pg, 'search-start', full_page=True)
    # The tree map does not load: the message is clear, and a different setting works.
    pg.click('#go'); pg.wait_for_selector('#error:not([hidden])', timeout=90000); print('Message:', pg.inner_text('#errorText')); assert 'tree' in pg.inner_text('#errorText')
    pg.click('summary:has-text("Terrain and visibility")'); pg.select_option('#trees', 'forest'); t = time.time(); plan(pg); print(f'{time.time() - t:.1f} s')
    print(pg.inner_text('#headline'), '|', pg.inner_text('#sub')); print(pg.inner_text('#tasks').replace('\n', ' ')[:700])
    assert pg.locator('#tasks li').count() == 8 and pg.locator('#bars li').count() == 3 and pg.evaluate('document.documentElement.scrollWidth') <= 390
    shot(pg, 'search-phone'); shot(pg, 'search-phone-full', full_page=True)
    doc = json.loads(download(pg, '#geojson')); segs = [f for f in doc['features'] if f['properties']['kind'] == 'segment']
    near = [f['properties'] for f in segs if f['properties']['travel_h'] is not None]; print(len(segs), 'segments, person-hours', min(s['person_hours'] for s in near), '-', max(s['person_hours'] for s in near)); assert all(5 < s['person_hours'] < 40 for s in near)
    lake = (LON + .035, LAT - .0225)
    def hit(r, q): return sum((a[1] > q[1]) != (c[1] > q[1]) and q[0] < (c[0] - a[0]) * (q[1] - a[1]) / (c[1] - a[1]) + a[0] for a, c in zip(r, r[1:])) % 2 == 1
    assert not any(hit(f['geometry']['coordinates'][0], lake) and not any(hit(h, lake) for h in f['geometry']['coordinates'][1:]) for f in segs), 'a segment contains the lake'
    rows = list(csv.DictReader(io.StringIO(download(pg, '#csv')))); area = [r for r in rows if r['segment']]; assert len(area) == 18 and all(abs(2 * float(r['travel_one_way_h']) + float(r['search_h']) - 6) < .03 for r in area)
    for r in area: assert abs(float(r['probability_before']) * float(r['pod']) - float(r['gain'])) < 2e-3
    gpx = ET.fromstring(download(pg, '#gpx')); ns = {'g': 'http://www.topografix.com/GPX/1/1'}; assert len(gpx.findall('g:trk', ns)) >= 8 and len(gpx.findall('g:wpt', ns)) == 2
    first = num(pg.inner_text('#headline')); pg.click('#bars li:nth-child(3) button'); assert 'shift 3' in pg.inner_text('#taskTitle') and pg.locator('#tasks li').count() == 6
    # A smaller area for a child, less time, and dark clothes
    pg.select_option('#category', 'dementiaHill'); assert pg.input_value('#pace') == '50' and pg.is_visible('#stale'); plan(pg); print('Dementia:', pg.inner_text('#headline')); assert num(pg.inner_text('#headline')) > first and pg.is_hidden('#stale')
    bright = num(pg.inner_text('#headline')); pg.select_option('#visible', 'low'); plan(pg); assert num(pg.inner_text('#headline')) < bright
    for r in ('tobler', 'gps'): pg.select_option('#rule', r); plan(pg); print(r, pg.inner_text('#headline'))
    for w in ('person', 'team', 'none'): pg.select_option('#what', w); pg.wait_for_timeout(500); print(w, pg.inner_text('#key').replace('\n', ' ')); w == 'person' and shot(pg, 'search-walk')
    pg.select_option('#what', 'probability')  # move the points, wrong values, stop
    pg.click('#setBase'); pg.tap('#map', position={'x': 200, 'y': 300}); assert pg.is_visible('#stale'); plan(pg)
    pg.fill('#hours', ''); pg.click('#go'); assert pg.is_hidden('#status'); pg.fill('#hours', '3'); pg.click('#setStart'); pg.tap('#map', position={'x': 190, 'y': 200}); assert pg.is_hidden('#results'); pg.click('#go'); pg.wait_for_selector('#status:not([hidden])'); pg.click('#cancel'); assert pg.is_visible('#go'); plan(pg)
    pg.fill('#place', 'Lorne, AU'); pg.press('#place', 'Enter'); pg.wait_for_selector('#found button'); pg.click('#found button'); assert 'Tap the map' in pg.inner_text('#setStart'); assert not pg.errors, pg.errors
    pg = page_for(b, viewport={'width': 1280, 'height': 800}); pg.goto(f'{URL}?person=child'); pg.click('summary:has-text("Terrain and visibility")'); pg.select_option('#trees', 'open'); plan(pg); shot(pg, 'search-laptop'); assert not pg.errors, pg.errors
    pg = page_for(b, ok=False, **phone); pg.goto(URL); pg.click('#go'); pg.wait_for_selector('#error:not([hidden])', timeout=30000); print(pg.inner_text('#errorText')); assert 'busy' in pg.inner_text('#errorText')
    b.close()
print('Search browser test passed.')
