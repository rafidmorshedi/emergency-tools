/* global L */
import { listFires, loadAddresses, loadFire, loadRoads } from '../shared/vicmap.js';
import { fileRoads } from '../shared/roadfile.js';
import { readFile } from './files.js';

const $ = id => document.getElementById(id), el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const COLOR = { open: '#6d7c77', isolated: '#ec9a00', blocked: '#a3160c', cleared: '#0a5c93' };
const num = n => Math.round(n).toLocaleString('en-AU'), many = (n, one, more = `${one}s`) => `${num(n)} ${Math.round(n) === 1 ? one : more}`;
// Vicmap names are in capital letters. Other names stay as they are.
const title = s => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s(-])\S/g, c => c.toUpperCase()) : s);
const small = () => innerWidth < 800, toMap = () => { if (small()) $('map').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
const FIELDS = { crews: 'crews', assess: 'assess', clearRate: 'clear', point: 'point', day: 'day' };
const settings = { crews: 3, assess: 10, clear: 2, point: 2, day: 10, goal: 'people', scope: 'needed' };
const MAX_KM = 90;
const VIC = { west: 140.9, south: -39.3, east: 150.1, north: -33.9 }, within = (a, b) => a.west >= b.west && a.east <= b.east && a.south >= b.south && a.north <= b.north;
const CREDIT = { vic: 'Roads: Vicmap © State of Victoria', world: 'Roads: © OpenStreetMap contributors, Overture Maps Foundation', file: 'Roads: your file' };
let areaMoved = false, source = 'vic', roadFile = null, unit = ['address', 'addresses'];
const homes = n => many(n, ...unit);

let bounds = { west: 143.3, south: -38.87, east: 143.98, north: -38.45 }; // Otways, Victoria
let worker, docs, net, closed, plan, bases = [], shapes = [], manual = [], opened = new Set(), mode = '', drawing = [], clock = 0, run = 0, crewShown = -1, planKey = '', tag = 0;

const map = L.map('map', { zoomSnap: 0.5, renderer: L.canvas({ padding: 0.3 }) });
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
const credit = () => { for (const k in CREDIT) map.attributionControl.removeAttribution(CREDIT[k]); map.attributionControl.addAttribution(CREDIT[source]); };
L.control.scale({ imperial: false }).addTo(map);
const corners = b => [[b.south, b.west], [b.north, b.east]], line = o => ({ interactive: false, smoothFactor: 1, ...o });
const areaBox = L.rectangle(corners(bounds), line({ color: '#12332c', weight: 2, fill: false, dashArray: '6 5' })).addTo(map);
const hazard = L.geoJSON(null, { interactive: false, style: { color: COLOR.blocked, weight: 1.5, fillColor: COLOR.blocked, fillOpacity: 0.1 }, pointToLayer: (f, p) => L.circleMarker(p, line({ radius: 5, color: COLOR.blocked })) }).addTo(map);
const roads = {
  open: L.polyline([], line({ color: COLOR.open, weight: 1.3 })), isolated: L.polyline([], line({ color: COLOR.isolated, weight: 3.5 })),
  cleared: L.polyline([], line({ color: COLOR.cleared, weight: 4 })), blocked: L.polyline([], line({ color: COLOR.blocked, weight: 4, dashArray: '7 5', lineCap: 'butt' }))
};
for (const l of Object.values(roads)) l.addTo(map);
const dots = L.layerGroup().addTo(map), route = L.layerGroup().addTo(map), pins = L.layerGroup().addTo(map), sketch = L.layerGroup().addTo(map);
map.fitBounds(corners(bounds), { padding: [8, 8] });

// ---- Progress bar and errors ----
function busy(text, stop) {
  $('error').hidden = true; $('go').hidden = true; $('status').hidden = false; $('cancel').hidden = !stop;
  progress(text, '', 0);
  const begin = Date.now(), tick = () => { $('clock').textContent = `Time: ${Math.floor((Date.now() - begin) / 1000)} s`; };
  clearInterval(clock); tick(); clock = setInterval(tick, 1000);
}
function progress(text, detail, value) { if (text && $('statusText').textContent !== text) $('statusText').textContent = text; $('statusDetail').textContent = detail; $('bar').value = value; }
function idle() { clearInterval(clock); $('status').hidden = true; $('go').hidden = false; $('go').textContent = net ? 'Make the recovery plan' : 'Load the roads'; }
function fail(message) { idle(); $('errorText').textContent = message; $('error').hidden = false; $('error').scrollIntoView({ block: 'nearest' }); }

// ---- Area and road data ----
function span(b) { return { x: (b.east - b.west) * 111.32 * Math.cos((b.north + b.south) / 2 * Math.PI / 180), y: (b.north - b.south) * 111.32 }; }
function showArea() { if (location.search || areaMoved) history.replaceState(null, '', `?area=${[bounds.west, bounds.south, bounds.east, bounds.north].map(v => v.toFixed(4)).join()}&data=${source === 'vic' ? 'vic' : 'world'}`); const { x, y } = span(bounds); $('areaText').textContent = `Area: ${x.toFixed(0)} × ${y.toFixed(0)} km.`; areaBox.setBounds(corners(bounds)); }
function startWorker() {
  worker?.terminate();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => ON[data.type](data);
  worker.onerror = e => { e.preventDefault(); fail('The calculation did not start. This browser is possibly too old.'); };
}
const build = () => worker.postMessage({ type: 'build', ...docs });
// The worldwide data loads in its own thread. The thread stays, because it keeps the index of the data files.
let data = null, asked = 0; const waiting = new Map();
function world(what, area, onProgress) {
  if (!data) {
    data = new Worker(new URL('./data.js', import.meta.url), { type: 'module' });
    data.onmessage = ({ data: m }) => { const w = waiting.get(m.id); if (!w) return; if (m.result) { waiting.delete(m.id); w.ok(m.result); } else if (m.error) { waiting.delete(m.id); w.no(new Error(m.error)); } else w.onProgress(m); };
    data.onerror = e => { e.preventDefault(); for (const w of waiting.values()) w.no(new Error('The data loader did not start. This browser is possibly too old.')); waiting.clear(); data = null; };
  }
  return new Promise((ok, no) => { waiting.set(++asked, { ok, no, onProgress }); data.postMessage({ id: asked, what, bounds: area }); });
}
async function load() {
  if (source === 'file' && !roadFile) return fail('Select a road file first.');
  const id = ++run, area = { ...bounds }, tracks = $('tracks').checked, now = () => id === run;
  reset(); busy('Step 1 of 3: Load the roads', true); progress('', source === 'vic' ? 'From the Victorian Government server' : source === 'world' ? 'From the Overture Maps store' : 'From your file', 0.05);
  try {
    let r, p;
    if (source === 'vic') {
      r = await loadRoads(area, (n, all) => { if (now()) progress('', `${num(n)} of ${num(all)} road sections`, 0.05 + 0.4 * n / all); }); if (!now()) return;
      if (!r.features.length) setSource('world'); // the area is not in Victoria
    }
    if (source === 'world') r = await world('roads', area, m => { if (now()) progress('', `${num(m.count)} road records`, 0.05 + 0.4 * m.done / m.all); });
    if (source === 'file') r = { fromFile: true, roads: roadFile.roads.filter(x => { let w = 180, s = 90, e = -180, n = -90; for (const [x1, y1] of x.line) { w = Math.min(w, x1); e = Math.max(e, x1); s = Math.min(s, y1); n = Math.max(n, y1); } return w <= area.east && e >= area.west && s <= area.north && n >= area.south; }) };
    if (!now()) return;
    if (r.roads && !r.roads.length) throw new Error('This area contains no roads in the data. Select a different area.');
    progress('Step 2 of 3: Load the addresses', '', 0.5);
    if (source === 'vic') p = await loadAddresses(area, (n, all) => { if (now()) progress('', `${num(n)} of ${num(all)} addresses`, 0.5 + 0.35 * n / all); });
    else p = await world('homes', area, m => { if (now()) progress('', `${num(m.count)} records`, 0.5 + 0.35 * m.done / m.all); });
    if (!now()) return;
    unit = p.unit === 'building' ? ['building', 'buildings'] : ['address', 'addresses'];
    $('chartTitle').textContent = `${title(unit[1].toUpperCase())} that are still isolated`; $('goalPeople').textContent = `Reconnect ${unit[1]} first`;
    progress('Step 3 of 3: Make the road network', '', 0.88);
    docs = { roads: r, places: p, bounds: area, tracks };
    startWorker(); build();
    $('fireBox').hidden = !within(area, VIC);
    if (within(area, VIC)) fires(area, id);
  } catch (e) { if (now()) fail(e.message); }
}
function reset() {
  worker?.terminate(); worker = null; net = closed = docs = null; manual = []; opened = new Set(); bases = [];
  setMode(''); dropPlan(); dots.clearLayers(); pins.clearLayers(); map.closePopup();
  for (const l of Object.values(roads)) l.setLatLngs([]);
  for (const s of ['results', 'blocks', 'settings', 'reload']) $(s).hidden = true;
  $('start').hidden = false; document.body.classList.remove('loaded');
}
async function fires(area, id) {
  const put = (...o) => $('fires').replaceChildren(...o), opt = (t, v = '') => { const o = el('option', t); o.value = v; return o; };
  put(opt('The list loads'));
  try {
    const list = await listFires(area); if (id !== run) return;
    if (!list.length) return put(opt('No large fire since 1970 in this area'));
    put(opt('Select a fire'), ...list.map(f => opt(`${f.season}${f.name ? `, ${f.name}` : ''} (${num(f.ha)} ha)`, JSON.stringify(f.ids))));
  } catch { if (id === run) put(opt('The list did not load')); }
}

// ---- Messages from the worker ----
const ON = {
  built(d) {
    const again = net; // after Stop, the worker starts again with the same data
    net = d;
    if (again) return update();
    if (d.base) bases = [d.base];
    $('start').hidden = true; $('reload').hidden = false; document.body.classList.add('loaded');
    for (const s of ['results', 'blocks', 'settings']) $(s).hidden = false;
    $('gaps').hidden = d.joined > 0.7;
    $('gaps').textContent = `Only ${Math.round(d.joined * 100)} % of the road length connects to a road that leaves the area. The road data possibly has gaps at the junctions, so the result is not reliable.`;
    idle(); drawBases(); update();
  },
  closed(d) {
    d.shapes.forEach((s, i) => { if (shapes[i]) Object.assign(shapes[i], s); });
    closed = d; closed.now = d; drawState(d, new Set()); headline(); drawShapes(); stale(); outside();
    if (ON.after) { const f = ON.after; ON.after = null; f(); }
  },
  status(d) { if (d.tag === tag) drawState(d, new Set(clearedAt(timeNow()))); },
  road({ road }) {
    if (!road) return;
    const box = el('div'), b = el('button', road.blocked ? 'Mark as open' : 'Block this road');
    box.append(el('b', title(road.name)), el('span', `${road.cls}, section of ${road.km < 1 ? `${Math.round(road.km * 1000)} m` : `${road.km.toFixed(1)} km`}. ${road.blocked ? 'Blocked.' : 'Open.'}`), el('br'), b);
    b.onclick = () => {
      map.closePopup();
      if (road.blocked) { manual = manual.filter(m => m.edge !== road.edge); if (road.inArea) opened.add(road.edge); } else if (road.inArea) opened.delete(road.edge); else manual.push({ edge: road.edge, f: road.f });
      update();
    };
    L.popup({ minWidth: 180 }).setLatLng([road.lat, road.lon]).setContent(box).openOn(map);
  },
  progress(d) { progress('Compare the crew plans', d.detail, d.value); },
  planned(d) { idle(); plan = d; planKey = key(); showPlan(); },
  error(d) { if (d.from === 'close' && shapes.length) { shapes.pop(); update(); } if (d.from === 'build') net = null; fail(d.message); }
};
function update() { worker.postMessage({ type: 'close', shapes: shapes.map(s => s.doc), manual, opened: [...opened] }); }

// ---- Map and headline ----
function drawState(d, cleared) {
  const set = { open: [], isolated: [], blocked: [], cleared: [] };
  d.state.forEach((s, i) => { set[cleared.has(i) ? 'cleared' : s === 2 ? 'blocked' : s === 1 ? 'isolated' : 'open'].push(net.lines[i]); });
  for (const k in set) roads[k].setLatLngs(set[k]);
  dots.clearLayers();
  const lot = d.lost.length > 3000; // many dots hide the roads
  for (const i of d.lost) L.circleMarker(net.dots[i], line({ radius: lot ? 1.3 : 2.6, stroke: !lot, color: '#5a3a00', weight: 0.8, fillColor: COLOR.isolated, fillOpacity: 1 })).addTo(dots);
}
function headline() {
  const c = closed, n = c.lost.length;
  $('headline').textContent = !c.blocked ? 'All roads are open' : n ? `${homes(n)} ${n === 1 ? 'is' : 'are'} isolated` : `No ${unit[0]} is isolated`;
  $('sub').textContent = c.blocked ? `${many(c.blocked, 'road section is', 'road sections are')} blocked${c.km >= 0.05 ? `, with ${c.km.toFixed(c.km < 10 ? 1 : 0)} km of road in the affected area` : ''}. The area has ${homes(c.total)} with road access.`
    : `The area has ${num(net.km)} km of road and ${homes(net.total)} with road access. Block a road or add an affected area to see the effect.` + (net.never ? ` ${num(net.never)} more ${net.never === 1 ? `${unit[0]} has` : `${unit[1]} have`} no connection in the road data, and the app does not count them.` : '');
  drawGroups(false);
}
function drawGroups(all) {
  const g = closed.groups, show = all ? g : g.slice(0, 6);
  $('groups').hidden = !g.length;
  $('groups').replaceChildren(...show.map(x => {
    const li = el('li'), b = el('button'); b.type = 'button';
    b.append(el('b', x.places.slice(0, 2).map(title).join(', ')), el('b', num(x.count)), el('small', (x.places.length > 2 ? `and ${many(x.places.length - 2, 'more place')}. ` : '') + (x.onBlocked ? `These ${unit[1]} are on blocked road sections.` : 'No open road leads out.')));
    b.onclick = () => { map.fitBounds([[x.south, x.west], [x.north, x.east]], { padding: [30, 30], maxZoom: 14 }); toMap(); };
    li.append(b); return li;
  }));
  $('allGroups').hidden = all || g.length <= 6; $('allGroups').textContent = `Show all ${g.length} places`;
}
$('allGroups').onclick = () => drawGroups(true);

// ---- Affected areas ----
function addShape(doc, name) { shapes.push({ doc, name }); ON.after = () => { const b = hazard.getBounds(); if (b.isValid()) map.fitBounds(b, { padding: [20, 20], maxZoom: 13 }); }; update(); }
// Tells the user if the affected area is larger than the road data.
function outside() {
  const b = hazard.getBounds(), out = shapes.length && b.isValid() && !L.latLngBounds(corners(docs.bounds)).pad(0.002).contains(b);
  $('outside').hidden = !out;
}
function drawShapes() {
  hazard.clearLayers(); shapes.forEach(s => hazard.addData(s.doc));
  const rows = shapes.map((s, i) => [s.name, s.roads ? many(s.roads, 'road section') : 'No road is in it', s.missed ? `${many(s.missed, 'point is', 'points are')} more than 50 m from a road, and the app does not use ${s.missed > 1 ? 'them' : 'it'}` : '', () => { shapes.splice(i, 1); update(); }]);
  if (manual.length) rows.push([many(manual.length, 'road') + ' that you blocked', '', '', () => { manual = []; update(); }]);
  if (opened.size) rows.push([many(opened.size, 'road') + ' that you marked as open', '', '', () => { opened.clear(); update(); }]);
  $('shapes').replaceChildren(...rows.map(([name, a, b, remove]) => {
    const li = el('li'), t = el('span', name), x = el('button', 'Remove'); x.type = 'button'; x.setAttribute('aria-label', `Remove ${name}`); x.onclick = remove;
    if (a || b) t.append(el('small', [a, b].filter(Boolean).join('. '))); li.append(t, x); return li;
  }));
}
$('import').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = '';
  if (!f) return;
  $('error').hidden = true;
  try { addShape(await readFile(f), f.name); } catch (e) { fail(e.message); }
};
$('fires').onchange = async () => {
  const v = $('fires').value, name = `Fire ${$('fires').selectedOptions[0].textContent}`, id = run;
  if (!v) return;
  $('fires').disabled = true; $('error').hidden = true;
  try { const d = await loadFire(JSON.parse(v)); if (id === run) { addShape(d, name); toMap(); } } catch (e) { fail(e.message); }
  $('fires').disabled = false; $('fires').value = '';
};
$('clear').onclick = () => { shapes = []; manual = []; opened.clear(); dropPlan(); update(); };

// ---- Map taps ----
const TEXT = { draw: ['Draw an area', 'Finish the area'], addBase: ['Move the crew base', 'Tap the map at the base'], moreBase: ['Add a crew base', 'Tap the map at the base'] };
function setMode(m) {
  mode = m; drawing = []; sketch.clearLayers();
  for (const id in TEXT) { $(id).textContent = TEXT[id][+(m === id)]; $(id).setAttribute('aria-pressed', m === id); }
  $('map').classList.toggle('placing', !!m);
}
$('draw').onclick = () => {
  if (mode !== 'draw') { setMode('draw'); toMap(); return; }
  const ring = drawing.map(p => [p.lng, p.lat]); setMode('');
  if (ring.length < 3) return fail('An area needs a minimum of three corners. Select "Draw an area", then tap the corners on the map.');
  addShape({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...ring, ring[0]]] } }, 'Area that you drew');
};
for (const id of ['addBase', 'moreBase']) $(id).onclick = () => { setMode(mode === id ? '' : id); if (mode) toMap(); };
map.on('click', e => {
  if (!net) return;
  const p = e.latlng.wrap();
  if (mode === 'draw') {
    drawing.push(p); sketch.clearLayers();
    L.polygon(drawing, line({ color: COLOR.blocked, weight: 2, dashArray: '5 4', fillOpacity: 0.1 })).addTo(sketch);
    drawing.forEach(q => L.circleMarker(q, line({ radius: 4, color: COLOR.blocked, fillOpacity: 1 })).addTo(sketch));
  } else if (mode) {
    const b = { lat: p.lat, lon: p.lng };
    bases = mode === 'addBase' ? [b] : [...bases, b].slice(0, 20);
    setMode(''); drawBases(); stale();
  } else if ($('status').hidden) {
    // A finger is less accurate than a mouse, so the search distance depends on the zoom.
    worker.postMessage({ type: 'tap', lon: p.lng, lat: p.lat, max: Math.max(15, 22 * 156543 * Math.cos(p.lat * Math.PI / 180) / 2 ** map.getZoom()) });
  }
});
function drawBases() {
  pins.clearLayers();
  $('bases').replaceChildren(...(bases.length < 2 ? [] : bases.map((b, i) => {
    const li = el('li', undefined), x = el('button', 'Remove'); x.type = 'button'; x.onclick = () => { bases.splice(i, 1); drawBases(); stale(); };
    li.append(el('span', `Base ${'ABCDEFGHIJKLMNOPQRST'[i]}`), x); return li;
  })));
  bases.forEach((b, i) => { const n = 'ABCDEFGHIJKLMNOPQRST'[i]; L.marker([b.lat, b.lon], { icon: L.divIcon({ html: el('div', n, 'pin'), className: '', iconSize: [30, 30] }), title: `Crew base ${n}`, alt: `Crew base ${n}`, interactive: false }).addTo(pins); });
}

// ---- Settings ----
for (const id in FIELDS) $(id).value = settings[FIELDS[id]];
$('settings').oninput = () => { for (const id in FIELDS) if ($(id).value !== '' && $(id).checkValidity()) settings[FIELDS[id]] = Number($(id).value); settings.goal = $('goal').value; settings.scope = $('scope').value; stale(); if (plan) planText(); };
$('settings').onsubmit = e => { e.preventDefault(); makePlan(); };
const key = () => JSON.stringify([settings.crews, settings.assess, settings.clear, settings.point, settings.goal, settings.scope, bases, manual, [...opened], shapes.map(s => s.name)]);
function stale() { $('planStale').hidden = !plan || key() === planKey; }

// ---- Recovery plan ----
function makePlan() {
  if (!$('settings').reportValidity()) return;
  if (!closed?.blocked) return fail('No road is blocked. Tap a road, select a past fire, or import an area first.');
  if (settings.scope === 'needed' && !closed.lost.length) return fail('No connection is lost, so no road is necessary to reconnect. To plan for all the blocked roads, change "Roads to clear".');
  dropPlan(); busy('Compare the crew plans', true);
  worker.postMessage({ type: 'plan', settings: { crews: settings.crews, assess: settings.assess, clear: settings.clear, point: settings.point, goal: settings.goal, all: settings.scope === 'all', bases, budget: 8000 } });
}
function dropPlan() { plan = null; crewShown = -1; $('plan').hidden = true; $('clearedKey').hidden = true; route.clearLayers(); if (closed) drawState(closed, new Set()); }
$('go').onclick = () => (net ? makePlan() : load());
$('reload').onclick = load;
$('cancel').onclick = () => { run++; if (waiting.size) { data?.terminate(); data = null; waiting.clear(); } idle(); if (net) { startWorker(); build(); } else reset(); };
// ---- Area, place search and road source ----
function setSource(v) { source = v; $('source').value = v; $('fileBox').hidden = v !== 'file'; credit(); }
function setArea(b) {
  const { x, y } = span(b);
  if (x > MAX_KM || y > MAX_KM) return fail(`The area is ${x.toFixed(0)} × ${y.toFixed(0)} km. The maximum is ${MAX_KM} km on each side. Zoom in, then try again.`);
  if (x < 1 || y < 1) return fail('The area is too small. Zoom out, then try again.');
  if (b.west < -180 || b.east > 180) return fail('The area crosses the 180 degree line. The app cannot use such an area. Move the map, then try again.');
  $('error').hidden = true; run++; bounds = b; areaMoved = true;
  if (source === 'vic' && !within(b, VIC)) setSource('world');
  reset(); showArea(); idle();
  return true;
}
function view() {
  const v = map.getBounds(), turn = 360 * Math.round((v.getWest() + v.getEast()) / 720);
  return { west: v.getWest() - turn, south: v.getSouth(), east: v.getEast() - turn, north: v.getNorth() };
}
$('useView').onclick = () => setArea(view());
$('source').onchange = () => { run++; setSource($('source').value); reset(); showArea(); idle(); if (source === 'vic' && !within(bounds, VIC)) fail('This area is not in Victoria. Use the worldwide data, or select a different area.'); };
$('importRoads').onclick = () => $('roadFile').click();
$('roadFile').onchange = async () => {
  const f = $('roadFile').files[0]; $('roadFile').value = '';
  if (!f) return;
  $('error').hidden = true;
  try {
    const r = fileRoads(await readFile(f)), b = r.bounds, px = (b.east - b.west) * 0.003, py = (b.north - b.south) * 0.003, { x, y } = span(b);
    // The area is a little smaller than the file. Thus, a road that goes to the edge of the file is a road out of the area.
    let a = { west: b.west + px, east: b.east - px, south: b.south + py, north: b.north - py };
    if (x > MAX_KM || y > MAX_KM) { a = view(); if (!within(a, b)) throw new Error(`The file covers ${x.toFixed(0)} × ${y.toFixed(0)} km. The maximum is ${MAX_KM} km. Move and zoom the map to a part of the file, then select the file again.`); }
    if (!setArea(a)) return;
    roadFile = r; map.fitBounds(corners(a), { padding: [8, 8] });
    $('roadFileText').textContent = `${f.name}: ${many(r.roads.length, 'road section')}.${r.typed ? '' : ' The file has no road type that the app knows, so all the roads are local roads.'}`;
    load();
  } catch (e) { fail(e.message); }
};
const plain = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const country = (() => { try { const d = new Intl.DisplayNames(['en'], { type: 'region' }); return c => d.of(c); } catch { return c => c; } })();
let places = null;
$('find').onsubmit = async e => {
  e.preventDefault(); $('place').blur();
  const t = $('place').value.trim(), at = t.match(/^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/), note = m => $('found').replaceChildren(el('li', m));
  if (!t) return;
  if (at) { const la = Number(at[1]), lo = Number(at[2]); return Math.abs(la) <= 85 && Math.abs(lo) <= 180 ? go(la, lo) : note('This position is not valid. Write the latitude first, then the longitude.'); }
  try {
    if (!places) { note('The place list loads.'); const r = await fetch('../vendor/geonames/places.tsv'); if (!r.ok) throw 0; places = (await r.text()).split('\n').map(l => l.split('\t')); for (const p of places) p.key = plain(p[0]); }
  } catch { return note('The place list did not load. Try again.'); }
  const [name, ...more] = t.split(',').map(plain), fits = p => more.every(m => !m || plain(country(p[1]) || '').startsWith(m) || p[1].toLowerCase() === m || p[2].toLowerCase() === m);
  const hit = [...places.filter(p => p.key === name && fits(p)), ...places.filter(p => p.key !== name && p.key.startsWith(name) && fits(p))].slice(0, 6);
  if (!hit.length) return note('No place found. The list has places with more than approximately 1,000 people. You can also move the map to the place.');
  $('found').replaceChildren(...hit.map(p => { const li = el('li'), b = el('button', [p[0], p[2], country(p[1])].filter(Boolean).join(', ')); b.type = 'button'; b.onclick = () => go(+p[3], +p[4]); li.append(b); return li; }));
};
function go(lat, lon) { $('found').replaceChildren(); map.setView([lat, lon], small() ? 11 : 12, { animate: false }); if (setArea(view())) toMap(); }

const when = t => { const d = Math.floor(t / settings.day + 1e-9), h = t - d * settings.day; return `day ${d + 1}, hour ${h.toFixed(1)}`; };
const long = t => (t < settings.day ? `${t.toFixed(1)} h` : `${(t / settings.day).toFixed(1)} work days`);
const timeNow = () => (plan ? $('time').value / 1000 * plan.hours : 0);
const clearedAt = t => (plan ? plan.crews.flatMap(c => c.jobs.filter(j => j.finish <= t + 1e-9).map(j => j.edge)) : []);
function planText() {
  const p = plan, a = p.plan, b = p.nearest; p.jobs = p.crews.reduce((n, c, i) => n + legs(c, i).length, 0);
  $('planHead').textContent = p.isolated && p.back ? `${p.back === p.isolated ? 'All' : `${num(p.back)} of ${num(p.isolated)}`} isolated ${unit[1]} are reconnected in ${long(p.events[p.events.length - 1].t)}` : `The crews clear the roads in ${long(p.hours)}`;
  const parts = [`${many(p.crews.length, 'crew')} clear ${many(p.crews.reduce((s, c) => s + c.jobs.length, 0), 'road section')} in ${many(p.jobs, 'job')}. The work takes ${long(p.hours)}, with ${a.travel.toFixed(1)} h of travel for all the crews together.`];
  if (p.back) parts.push(`${p.back === p.isolated ? `An isolated ${unit[0]}` : `Each of these ${unit[1]}`} waits ${long(a.wait)} on average.`);
  if (p.back && b.back === a.back && (b.wait > a.wait * 1.005 || b.travel > a.travel * 1.02)) parts.push(`If each crew always goes to the nearest blocked road, the average is ${long(b.wait)}, with ${b.travel.toFixed(1)} h of travel.`);
  if (p.isolated > p.back) parts.push(`${homes(p.isolated - p.back)} ${p.isolated - p.back === 1 ? 'stays' : 'stay'} isolated, because no crew can reach the roads.`);
  if (p.notReached) parts.push(`The crews cannot reach ${many(p.notReached, 'road section')}.`);
  if (p.moved) parts.push('A crew base is not near a connected road, so the crews start at the nearest one.');
  parts.push(`The app compared ${num(p.tries)} plans.`);
  $('planSub').textContent = parts.join(' ');
  drawChart(); showTime(); drawPriority(false); drawCrews();
}
function showPlan() { $('plan').hidden = false; $('clearedKey').hidden = false; $('time').value = 0; planText(); stale(); $('plan').scrollIntoView({ block: 'start' }); }

function drawChart() {
  const W = 340, H = 130, L0 = 8, R = 332, T = 18, B = 108, p = plan, x = t => L0 + (R - L0) * t / p.hours, y = n => B - (B - T) * n / Math.max(1, p.isolated), S = 'http://www.w3.org/2000/svg';
  let n = p.isolated, d = `M${L0} ${y(n)}`;
  for (const e of p.events) { d += `H${x(e.t).toFixed(1)}`; n -= e.count; d += `V${y(n).toFixed(1)}`; }
  d += `H${R}`;
  const add = (tag, a, text) => { const e = document.createElementNS(S, tag); for (const k in a) e.setAttribute(k, a[k]); if (text) e.textContent = text; return e; };
  $('svg').setAttribute('viewBox', `0 0 ${W} ${H}`);
  $('svg').replaceChildren(add('path', { d: `${d}V${B}H${L0}Z`, fill: COLOR.isolated, opacity: 0.35 }), add('path', { d, fill: 'none', stroke: COLOR.isolated, 'stroke-width': 2.5 }),
    add('line', { x1: L0, x2: R, y1: B, y2: B, stroke: 'currentColor' }), add('line', { id: 'cursor', x1: L0, x2: L0, y1: T - 6, y2: B, stroke: 'currentColor', 'stroke-width': 2 }),
    add('text', { x: L0, y: T - 7 }, num(p.isolated)), add('text', { x: L0, y: B + 15 }, 'Start'), add('text', { x: R, y: B + 15, 'text-anchor': 'end' }, `${p.hours.toFixed(1)} work hours`));
}
function showTime() {
  const t = timeNow(), left = plan.isolated - plan.events.filter(e => e.t <= t + 1e-9).reduce((s, e) => s + e.count, 0), done = clearedAt(t), all = plan.crews.reduce((s, c) => s + c.jobs.length, 0);
  $('timeText').textContent = `${when(t).replace('day', 'Day')}: ${num(left)} isolated, ${done.length} of ${many(all, 'section')} cleared`;
  $('time').setAttribute('aria-valuetext', $('timeText').textContent);
  const c = $('svg').querySelector('#cursor'), x = 8 + 324 * t / plan.hours; c?.setAttribute('x1', x); c?.setAttribute('x2', x);
  worker.postMessage({ type: 'status', cleared: done, tag: ++tag });
}
$('time').oninput = showTime;

// One line in the lists is one job: a group of small streets, or the sections of one road that the crew clears one after the other.
function legs(c, i) {
  const out = [], lost = new Map(plan.events.map(e => [e.edge, e.count]));
  for (const j of c.jobs) {
    const last = out[out.length - 1], end = last?.jobs[last.jobs.length - 1], back = lost.get(j.edge) || 0;
    if (last && (end.group === j.group || (last.names.size === 1 && end.name === j.name && j.driveKm < 0.05))) { last.finish = j.finish; last.km += j.km; last.points += j.points; last.back += back; last.jobs.push(j); } else out.push({ crew: i + 1, start: j.start, finish: j.finish, km: j.km, points: j.points, back, jobs: [j], names: new Map() });
    const g = out[out.length - 1]; g.names.set(j.name, (g.names.get(j.name) || 0) + j.km + 0.01);
  }
  for (const g of out) { const l = [...g.names].sort((a, b) => (a[0] === 'Unnamed') - (b[0] === 'Unnamed') || b[1] - a[1]); g.name = title(l[0][0] === 'Unnamed' ? 'Unnamed road' : l[0][0]); g.others = l.length - 1; g.title = g.name + (g.others ? ` and ${many(g.others, 'more road')}` : ''); }
  return out;
}
const size = g => [g.km >= 0.05 ? `${g.km.toFixed(1)} km` : g.km > 0 ? `${Math.round(g.km * 1000)} m` : '', g.points ? many(g.points, 'blocked point') : ''].filter(Boolean).join(' and ');
function drawPriority(all) {
  const list = plan.crews.flatMap(legs).sort((a, b) => a.start - b.start || a.crew - b.crew), show = all ? list : list.slice(0, 10);
  $('priority').replaceChildren(...show.map((g, i) => {
    const li = el('li'), b = el('button'); b.type = 'button';
    b.append(el('span', i + 1, 'n'), el('b', g.title), el('span', `Crew ${g.crew}`), el('small', `${size(g)}. Start ${when(g.start)}. Open ${when(g.finish)}.${g.back ? ` Reconnects ${homes(g.back)}.` : ''}`));
    b.onclick = () => { map.fitBounds(L.latLngBounds(g.jobs.flatMap(j => net.lines[j.edge])), { padding: [40, 40], maxZoom: 15 }); toMap(); };
    li.append(b); return li;
  }));
  $('allJobs').hidden = all || list.length <= 10; $('allJobs').textContent = `Show all ${list.length} jobs`;
}
$('allJobs').onclick = () => drawPriority(true);
function drawCrews() {
  $('crewList').replaceChildren(...plan.crews.map((c, i) => {
    const li = el('li'), b = el('button'), g = legs(c, i); b.type = 'button'; b.setAttribute('aria-pressed', crewShown === i);
    b.append(el('b', `Crew ${i + 1}`), el('span', c.jobs.length ? `${long(c.jobs[c.jobs.length - 1].finish)}` : 'No work'), el('small', c.jobs.length ? `${c.work.toFixed(1)} h of work, ${c.travel.toFixed(1)} h of travel. ${g.slice(0, 4).map(x => x.name).join(', then ')}${g.length > 4 ? `, and ${many(g.length - 4, 'more job')}` : ''}.` : 'The other crews do all the work.'));
    b.onclick = () => { crewShown = crewShown === i ? -1 : i; drawCrews(); showRoute(); if (crewShown >= 0) toMap(); };
    li.append(b); return li;
  }));
}
function showRoute() {
  route.clearLayers();
  if (crewShown < 0) return;
  const c = plan.crews[crewShown], all = [];
  for (const j of c.jobs) { for (const l of j.path) all.push(l); all.push(net.lines[j.edge]); }
  if (!all.length) return;
  L.polyline(all, line({ color: '#fff', weight: 8, opacity: 0.9 })).addTo(route); L.polyline(all, line({ color: '#12332c', weight: 4 })).addTo(route);
  legs(c, crewShown).forEach((g, i) => { const j = g.jobs[0]; L.marker([j.lat, j.lon], { icon: L.divIcon({ html: el('div', i + 1, 'stop'), className: '', iconSize: [24, 24] }), interactive: false, alt: `Stop ${i + 1}` }).addTo(route); });
  map.fitBounds(L.latLngBounds(all.flat()), { padding: [30, 30] });
}

// ---- Downloads ----
function save(text, name, type) { const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
const SOURCES = { vic: 'Vicmap Transport and Vicmap Address, State of Victoria, CC BY 4.0', world: 'Overture Maps Foundation, © OpenStreetMap contributors, Open Database License', file: 'Roads: file of the user. Addresses or buildings: Overture Maps Foundation' };
const rows = () => plan.crews.flatMap((c, i) => legs(c, i).flatMap((g, k) => g.jobs.map(j => ({ job: `${i + 1}-${k + 1}`, ...j }))).map(j => ({ crew: i + 1, ...j, back: plan.events.filter(e => e.edge === j.edge).reduce((s, e) => s + e.count, 0) }))).sort((a, b) => a.start - b.start).map((j, i) => ({ priority: i + 1, ...j }));
$('csv').onclick = () => {
  // A leading apostrophe stops a spreadsheet from reading a road name as a formula.
  const q = v => (typeof v === 'number' ? v : `"${String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`);
  const head = ['priority', 'crew', 'job', 'road', 'road_class', 'affected_km', 'blocked_points', 'travel_start_h', 'work_start_h', 'open_h', 'open_time', 'travel_km', `${unit[1]}_reconnected`, 'latitude', 'longitude'];
  save([head.join(), ...rows().map(j => [j.priority, j.crew, j.job, title(j.name), j.cls, +j.km.toFixed(3), j.points, +j.leave.toFixed(2), +j.start.toFixed(2), +j.finish.toFixed(2), when(j.finish), +j.driveKm.toFixed(2), j.back, +j.lat.toFixed(6), +j.lon.toFixed(6)].map(q).join())].join('\r\n'), 'recovery-plan.csv', 'text/csv');
};
$('geojson').onclick = () => save(JSON.stringify({
  type: 'FeatureCollection', name: 'recovery-plan',
  metadata: { tool: 'road-isolation', version: '0.3', created_at: new Date().toISOString(), authority: 'research_estimate', warning: 'For planning and training only. Not for operational use.', source: SOURCES[source], count_of: unit[1], area: docs.bounds, settings: { ...settings, bases }, affected_areas: shapes.map(s => s.name), isolated: plan.isolated, average_wait_h: +plan.plan.wait.toFixed(2) },
  features: rows().map(j => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: net.lines[j.edge].map(c => [c[1], c[0]]) }, properties: { class_id: 'road_closure', priority: j.priority, crew: j.crew, job: j.job, road: title(j.name), affected_km: +j.km.toFixed(3), blocked_points: j.points, work_start_h: +j.start.toFixed(2), open_h: +j.finish.toFixed(2), reconnected: j.back } }))
}, null, 1), 'recovery-plan.geojson', 'application/geo+json');

setSource('vic');
// A link can set the area and the road data: ?area=west,south,east,north&data=world
const link = new URLSearchParams(location.search), a = (link.get('area') || '').split(',').map(Number);
if (a.length === 4 && a.every(Number.isFinite) && a[0] < a[2] && a[1] < a[3]) { map.fitBounds([[a[1], a[0]], [a[3], a[2]]], { padding: [8, 8] }); setArea({ west: a[0], south: a[1], east: a[2], north: a[3] }); }
if (link.get('data') === 'world') setSource('world');
showArea(); idle();
