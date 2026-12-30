"""Browser test for the road isolation app. It uses an invented road network, so no internet access is necessary.
Run: python3 tests/browser_roads.py [output folder for screenshots]"""
import csv, functools, http.server, io, json, pathlib, random, re, sys, tempfile, threading, urllib.parse, zipfile
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
rnd = random.Random(4)
fc = lambda f: {'type': 'FeatureCollection', 'features': f}

def network():
    """A 14 x 9 grid of roads with some gaps. Two main roads leave the area in the north and the west."""
    n, m, P, F = 14, 9, {}, []
    for j in range(m):
        for i in range(n): P[i, j] = (143.36 + .042 * i + rnd.uniform(-.008, .008), -38.82 + .043 * j + rnd.uniform(-.008, .008))
    def road(a, b, name, cls=5, A=None, B=None):
        p, q = A or P[a], B or P[b]
        mid = [(p[0] + (q[0] - p[0]) * t + rnd.uniform(-.002, .002), p[1] + (q[1] - p[1]) * t + rnd.uniform(-.002, .002)) for t in (.33, .66)]
        F.append({'type': 'Feature', 'id': f'tr_road.{len(F)}', 'geometry': {'type': 'LineString', 'coordinates': [p, *mid, q]}, 'properties': {'ufi': len(F), 'class_code': cls, 'feature_type_code': 'road', 'road_status': 'O', 'vehicular_access': '1', 'from_ufi': hash(a) % 10**9, 'to_ufi': hash(b) % 10**9, 'ezi_road_name_label': name}})
    for j in range(m):
        for i in range(n):
            if i < n - 1 and (j == 4 or rnd.random() < .6): road((i, j), (i + 1, j), f'East Road {j}', 3 if j == 4 else 5)
            if j < m - 1 and (i == 6 or rnd.random() < .6): road((i, j), (i, j + 1), f'North Road {i}', 3 if i == 6 else 5)
    road((6, 8), (99, 1), 'North Road 6', 3, B=(143.6, -38.44)); road((0, 4), (99, 2), 'East Road 4', 3, B=(143.29, -38.65))
    A = []
    for (i, j), (x, y) in P.items():
        for _ in range(rnd.randint(2, 60 if (i, j) in ((6, 4), (11, 2)) else 14)):
            A.append({'type': 'Feature', 'id': f'address.{len(A)}', 'geometry': {'type': 'Point', 'coordinates': [x + rnd.uniform(-.004, .004), y + rnd.uniform(-.004, .004)]}, 'properties': {'locality_name': f'PLACE {i // 3}{j // 3}', 'is_primary': 'Y'}})
    return fc(F), fc(A), P
ROADS, PLACES, P = network()
RING = [[143.62, -38.86], [143.97, -38.86], [143.97, -38.6], [143.8, -38.58], [143.62, -38.62], [143.62, -38.86]]
FIRE = fc([{'type': 'Feature', 'id': 'fire_history.1', 'geometry': {'type': 'MultiPolygon', 'coordinates': [[RING]]}, 'properties': {'season': 1983, 'name': 'Test', 'firekey': 'W1', 'area_ha': 5000}}])

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_port}/road-isolation/'

def page_for(b, ok=True, **kw):
    ctx = b.new_context(accept_downloads=True, **kw)
    ctx.route('**/tile.openstreetmap.org/**', lambda r: r.abort())
    def wfs(r):
        h = {'Access-Control-Allow-Origin': '*'}
        if not ok: return r.fulfill(status=503, headers=h)
        q = urllib.parse.parse_qs(urllib.parse.urlparse(r.request.url).query); f = {'tr_road': ROADS, 'address': PLACES, 'fire_history': FIRE}[q['typeNames'][0].split(':')[1]]['features']
        # The real server also has a maximum number of records, and it gives no error.
        i, n = int(q.get('startIndex', ['0'])[0]), min(80, int(q.get('count', ['80'])[0]))
        r.fulfill(json={**fc(f[i:i + n]), 'numberMatched': len(f), 'numberReturned': len(f[i:i + n])}, headers=h)
    ctx.route('**/opendata.maps.vic.gov.au/**', wfs)
    pg = ctx.new_page(); pg.errors = []; pg.on('pageerror', lambda e: pg.errors.append(str(e)))
    return pg
def shot(pg, name, **kw):
    if OUT: pg.wait_for_timeout(500); pg.screenshot(path=str(OUT / f'{name}.png'), **kw)
number = lambda pg: int(re.sub(r'[^\d]', '', re.match(r'[\d,]+', pg.inner_text('#headline'))[0])) if re.match(r'\d', pg.inner_text('#headline')) else 0
def load(pg):
    pg.goto(URL); pg.click('#go'); pg.wait_for_selector('#results:not([hidden])', timeout=30000); pg.wait_for_function("document.getElementById('sub').textContent.length > 20")
def upload(pg, name, data):
    before = pg.locator('#shapes li').count()
    pg.set_input_files('#file', files=[{'name': name, 'mimeType': 'application/octet-stream', 'buffer': data}]); pg.wait_for_function(f"document.querySelectorAll('#shapes li').length > {before} || !document.getElementById('error').hidden")

def shapefile():
    import shapefile as sf
    d = tempfile.mkdtemp()
    with sf.Writer(f'{d}/a') as w: w.field('id', 'N'); w.poly([[(x, y) for x, y in RING]]); w.record(1)
    pathlib.Path(f'{d}/a.prj').write_text('GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]')
    b = io.BytesIO()
    with zipfile.ZipFile(b, 'w', zipfile.ZIP_DEFLATED) as z: [z.write(f'{d}/a.{e}', f'a.{e}') for e in ('shp', 'shx', 'dbf', 'prj')]
    return b.getvalue()
KML = ('<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>' + ' '.join(f'{x},{y},0' for x, y in RING) + '</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></kml>').encode()

with sync_playwright() as p:
    b = p.chromium.launch(channel='chrome' if pathlib.Path('/usr/bin/google-chrome').exists() else None)
    phone = dict(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = page_for(b, **phone); load(pg)
    assert pg.inner_text('#headline') == 'All roads are open' and number(pg) == 0
    assert pg.evaluate('document.documentElement.scrollWidth') <= 390, 'page is too wide'
    pg.click('#go'); assert 'No road is blocked' in pg.inner_text('#errorText')
    # A past fire
    pg.wait_for_function("document.getElementById('fires').options.length === 2"); pg.select_option('#fires', index=1)
    pg.wait_for_selector('#shapes li'); fire = number(pg); print(pg.inner_text('#headline'), '|', pg.inner_text('#sub')); assert fire > 100
    shot(pg, 'roads-isolated', full_page=True)
    # The same area from each type of file must give the same result.
    pg.click('#clear'); pg.wait_for_function("document.getElementById('headline').textContent === 'All roads are open'")
    kmz = io.BytesIO(); z = zipfile.ZipFile(kmz, 'w', zipfile.ZIP_DEFLATED); z.writestr('doc.kml', KML); z.close()
    for name, data in (('a.geojson', json.dumps(FIRE).encode()), ('a.kml', KML), ('a.kmz', kmz.getvalue()), ('a.zip', shapefile())):
        upload(pg, name, data); assert number(pg) == fire, (name, pg.inner_text('#headline'), pg.inner_text('#errorText'))
        pg.click('#shapes button'); pg.wait_for_function("document.getElementById('headline').textContent === 'All roads are open'")
    upload(pg, 'grid.geojson', json.dumps({'type': 'Point', 'coordinates': [712345, 5712345]}).encode())
    assert 'longitude and latitude' in pg.inner_text('#errorText') and pg.locator('#shapes li').count() == 0
    # Tap a road to block it, then to open it.
    pg.evaluate('scrollTo(0, 0)'); box = pg.locator('#map').bounding_box()
    hit = False
    for dx in range(120, 280, 12):
        pg.locator('#map').tap(position={'x': dx, 'y': 200}); pg.wait_for_timeout(150)
        if pg.locator('.leaflet-popup-content button').count(): hit = True; break
    assert hit; assert pg.inner_text('.leaflet-popup-content button') == 'Block this road'
    pg.locator('.leaflet-popup-content button').tap(); pg.wait_for_function("document.getElementById('sub').textContent.startsWith('1 road section is blocked')")
    pg.locator('#map').tap(position={'x': dx, 'y': 200}); pg.wait_for_function("document.querySelector('.leaflet-popup-content button')?.textContent === 'Mark as open'"); pg.locator('.leaflet-popup-content button').tap()
    pg.wait_for_function("document.getElementById('headline').textContent === 'All roads are open'")
    # Plan
    assert pg.locator('#shapes li').count() == 0; upload(pg, 'fire.geojson', json.dumps(FIRE).encode())
    pg.click('#go'); pg.wait_for_function("document.getElementById('bar').value > 0.5", timeout=20000); assert pg.is_visible('#cancel'); shot(pg, 'roads-progress')
    pg.wait_for_selector('#plan:not([hidden])', timeout=60000); print(pg.inner_text('#planHead'), '|', pg.inner_text('#planSub'))
    assert pg.locator('#crewList li').count() == 3
    pg.evaluate("const t = document.getElementById('time'); t.value = 1000; t.dispatchEvent(new Event('input'))"); print(pg.inner_text('#timeText')); assert ': 0 isolated' in pg.inner_text('#timeText')
    shot(pg, 'roads-plan', full_page=True)
    with pg.expect_download() as d: pg.click('#csv')
    rows = list(csv.DictReader(io.StringIO(pathlib.Path(d.value.path()).read_text()))); assert sum(int(r['addresses_reconnected']) for r in rows) == fire and len(rows[0]) == 14, rows[0]
    with pg.expect_download() as d: pg.click('#geojson')
    assert len(json.loads(pathlib.Path(d.value.path()).read_text())['features']) == len(rows)
    # More crews must not make people wait longer. Old results must have a mark.
    wait = lambda: float(re.search(r'waits ([\d.]+)', pg.inner_text('#planSub'))[1])
    first = wait(); pg.fill('#crews', '8'); assert pg.is_visible('#planStale'); pg.select_option('#scope', 'all'); pg.click('#go'); pg.wait_for_selector('#plan:not([hidden])', timeout=60000)
    print('3 crews', first, '8 crews', wait()); assert wait() <= first and not pg.is_visible('#planStale')
    # Stop, then continue with the same data.
    pg.fill('#crews', '2'); pg.click('#go'); pg.click('#cancel'); pg.wait_for_selector('#go:not([hidden])'); pg.wait_for_timeout(500); assert number(pg) == fire
    # A new load keeps the affected area.
    pg.click('#reload'); pg.wait_for_function(f"document.getElementById('headline').textContent.startsWith('{fire} ')", timeout=20000); assert pg.locator('#shapes li').count() == 1 and pg.is_hidden('#outside')
    assert not pg.errors, pg.errors

    pg = page_for(b, viewport={'width': 1280, 'height': 800}); load(pg); upload(pg, 'fire.geojson', json.dumps(FIRE).encode()); pg.click('#go'); pg.wait_for_selector('#plan:not([hidden])', timeout=60000)
    pg.locator('#crewList button').first.click(); shot(pg, 'roads-laptop')
    # Draw an area
    pg.click('#clear'); pg.click('#draw')
    for x, y in ((500, 300), (700, 300), (700, 500), (500, 500)): pg.locator('#map').click(position={'x': x, 'y': y}); pg.wait_for_timeout(300)
    pg.click('#draw'); pg.wait_for_selector('#shapes li'); assert 'road section' in pg.inner_text('#shapes li')
    assert not pg.errors, pg.errors
    pg = page_for(b, ok=False, **phone); pg.goto(URL); pg.click('#go'); pg.wait_for_selector('#error:not([hidden])', timeout=20000); print(pg.inner_text('#errorText'))
    b.close()
print('Road browser test passed.')
