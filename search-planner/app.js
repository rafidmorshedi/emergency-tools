/* global L */
import { findPlaces } from '../shared/places.js';

const $ = id => document.getElementById(id), el = (tag, text, cls) => { const n = document.createElement(tag); if (text !== undefined) n.textContent = text; if (cls) n.className = cls; return n; };
const num = (n, d = 0) => n.toLocaleString('en-AU', { maximumFractionDigits: d, minimumFractionDigits: d }), many = (n, one, more = `${one}s`) => `${num(n)} ${n === 1 ? one : more}`;
const pct = v => (v > 0 && v < 0.01 ? `${(v * 100).toFixed(1)}%` : `${Math.round(v * 100)}%`), time = h => { const m = Math.round(h * 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`; };
const small = () => innerWidth < 800, calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches, toMap = () => { if (small()) $('map').scrollIntoView({ behavior: calm() ? 'auto' : 'smooth' }); };
// Distances in km from the last known point for 25, 50, 75 and 95% of earlier cases.
const CASES = {
  hikerHill: ['Hiker, hills or mountains', [1.1, 3.1, 5.8, 18.3], 100], hikerFlat: ['Hiker, flat country', [0.6, 1.8, 3.2, 9.9], 100],
  child: ['Child, 1 to 16 years', [0.3, 0.9, 2.4, 11.3], 70], autism: ['Child with autism', [0.4, 0.9, 2.3, 8.0], 70],
  dementiaHill: ['Person with dementia, hills', [0.3, 0.8, 1.9, 8.3], 50], dementiaFlat: ['Person with dementia, flat country', [0.3, 1.0, 2.4, 12.8], 50]
};
const NUMBERS = ['hours', 'pace', 'areaTeams', 'people', 'pathTeams', 'shift', 'shifts', 'forestSpeed', 'sweepSpeed', 'teamPace', 'seeForest', 'seeOpen', 'near'], CHOICES = ['rule', 'trees', 'visible'];
const settings = { hours: 6, pace: 100, areaTeams: 6, people: 5, pathTeams: 2, shift: 6, shifts: 3, forestSpeed: 50, sweepSpeed: 1.5, teamPace: 80, seeForest: 20, seeOpen: 50, near: 50, rule: 'naismith', trees: 'map', visible: 'medium', vehicles: true, category: 'hikerHill', distances: [...CASES.hikerHill[1]] };
let start = { lat: -38.5072, lon: 143.9140 }, base = null, placing = '', worker = null, loader = null, asked = 0, run = 0, clock = 0, loadedKey = '', ground = null, plan = null, planKey = '', shift = 0, picture = null, want = 0, area = null;

const map = L.map('map', { zoomSnap: 0.5, renderer: L.canvas({ padding: 0.3 }) });
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, Overture Maps Foundation' }).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
const frame = L.rectangle([[0, 0], [0, 0]], { color: '#12332c', weight: 2, fill: false, dashArray: '6 5', interactive: false }).addTo(map), segLayer = L.layerGroup().addTo(map), routeLayer = L.layerGroup().addTo(map), tagLayer = L.layerGroup().addTo(map), pointLayer = L.layerGroup().addTo(map);

// The map contains most of the probability, but it stays small enough for a quick calculation.
const half = () => Math.max(2.5, Math.min(12, settings.distances[2] * 1.6));
function bounds() { const k = half(), y = k / 111.32, x = y / Math.cos(start.lat * Math.PI / 180); return { west: start.lon - x, east: start.lon + x, south: start.lat - y, north: start.lat + y }; }
const corners = b => [[b.south, b.west], [b.north, b.east]];

function busy(text) {
  $('error').hidden = true; $('go').hidden = true; $('status').hidden = false; progress(text, '', 0);
  const begin = Date.now(), tick = () => { $('clock').textContent = `Time: ${Math.floor((Date.now() - begin) / 1000)} s`; };
  clearInterval(clock); tick(); clock = setInterval(tick, 1000);
}
function progress(text, detail, value) { if (text && $('statusText').textContent !== text) $('statusText').textContent = text; $('statusDetail').textContent = detail; $('bar').value = value; }
function idle() { clearInterval(clock); $('status').hidden = true; $('go').hidden = false; $('go').textContent = plan ? 'Make the search plan again' : 'Make the search plan'; }
function fail(message) { idle(); $('errorText').textContent = message; $('error').hidden = false; $('error').scrollIntoView({ block: 'nearest' }); }

// ---- Settings ----
for (const [k, [name]] of Object.entries(CASES)) { const o = el('option', name); o.value = k; $('category').append(o); }
$('category').append(Object.assign(el('option', 'Other distances'), { value: 'other' }));
function show() {
  for (const k of [...NUMBERS, ...CHOICES, 'category']) $(k).value = settings[k];
  $('vehicles').checked = settings.vehicles; settings.distances.forEach((v, i) => { $(`d${i}`).value = v; });
  $('source').textContent = settings.category === 'other' ? 'These are your own values.' : 'These values come from an international database of earlier searches. Each group contains many different cases.';
}
$('settings').oninput = e => {
  if (e.target.id === 'category') { const c = CASES[$('category').value]; settings.category = $('category').value; if (c) { settings.distances = [...c[1]]; settings.pace = c[2]; } show(); }
  for (const k of NUMBERS) if ($(k).value !== '' && $(k).checkValidity()) settings[k] = Number($(k).value);
  for (const k of CHOICES) settings[k] = $(k).value;
  settings.vehicles = $('vehicles').checked;
  const d = [0, 1, 2, 3].map(i => Number($(`d${i}`).value)); if (/^d\d$/.test(e.target.id)) { settings.distances = d; settings.category = 'other'; $('category').value = 'other'; $('source').textContent = 'These are your own values.'; }
  draw(); stale();
};
$('settings').onsubmit = e => { e.preventDefault(); make(); };
const key = () => JSON.stringify([settings, start, base]), stale = () => { $('stale').hidden = !plan || key() === planKey; };

// ---- Points ----
const coord = p => `${Math.abs(p.lat).toFixed(4)}° ${p.lat < 0 ? 'S' : 'N'}, ${Math.abs(p.lon).toFixed(4)}° ${p.lon < 0 ? 'W' : 'E'}`;
function marker(p, text, name, cls = '') { return L.marker([p.lat, p.lon], { title: name, alt: name, icon: L.divIcon({ html: el('div', text, `point ${cls}`), className: '', iconSize: [34, 34] }), zIndexOffset: 1000 }); }
function draw() {
  pointLayer.clearLayers(); marker(start, '?', 'Last known point').addTo(pointLayer);
  const b = base || plan?.base; if (b) marker(b, 'B', 'Team base', 'base').addTo(pointLayer);
  frame.setBounds(corners(bounds()));
  $('points').textContent = `Last known point: ${coord(start)}. Team base: ${base ? coord(base) : 'the nearest road'}.`;
}
function setPlacing(v) { placing = v; $('setStart').setAttribute('aria-pressed', v === 'start'); $('setBase').setAttribute('aria-pressed', v === 'base'); $('setStart').textContent = v === 'start' ? 'Tap the map' : 'Set the last known point'; $('setBase').textContent = v === 'base' ? 'Tap the map' : 'Set the team base'; $('map').classList.toggle('placing', !!v); if (v) toMap(); }
$('setStart').onclick = () => setPlacing(placing === 'start' ? '' : 'start'); $('setBase').onclick = () => setPlacing(placing === 'base' ? '' : 'base');
function putPoint(e) {
  const p = e.latlng.wrap(), q = { lat: p.lat, lon: p.lng };
  if (Math.abs(q.lat) > 75 || Math.abs(q.lon) > 179.5) return fail('The app cannot use a point here.');
  if (placing === 'start') { start = q; base = null; clearPlan(); } else base = q;
  setPlacing(''); draw(); stale();
}
map.on('click', e => { if (placing) putPoint(e); });
$('find').onsubmit = async e => {
  e.preventDefault(); $('place').blur();
  try {
    const list = await findPlaces($('place').value), go = p => { $('found').replaceChildren(); clearPlan(); base = null; if (p.exact) start = { lat: p.lat, lon: p.lon }; map.setView([p.lat, p.lon], 13, { animate: false }); if (!p.exact) { start = { lat: p.lat, lon: p.lon }; setPlacing('start'); } draw(); toMap(); };
    if (list[0]?.exact) return go(list[0]);
    $('found').replaceChildren(...list.map(p => { const li = el('li'), b = el('button', p.name); b.type = 'button'; b.onclick = () => go(p); li.append(b); return li; }));
  } catch (x) { $('found').replaceChildren(el('li', x.message)); }
};

// ---- Calculation ----
function clearPlan() { plan = null; run++; $('results').hidden = true; document.body.classList.remove('ready'); segLayer.clearLayers(); routeLayer.clearLayers(); tagLayer.clearLayers(); picture?.remove(); picture = null; idle(); }
function startWorker() {
  worker?.terminate(); worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data: m }) => { if (m.type === 'progress') progress(m.text, m.detail, m.value); else if (m.type === 'error') { if (!ground) loadedKey = ''; fail(m.message); } else if (m.type === 'loaded') { ground = m; worker.postMessage({ type: 'plan', settings: { ...settings, start, base } }); } else if (m.type === 'plan') finish(m); else if (m.type === 'picture' && m.n === want) paint(m); };
  worker.onerror = e => { e.preventDefault(); loadedKey = ''; fail('The calculation did not start. This browser is possibly too old.'); };
}
function paths(b) {
  if (!loader) loader = new Worker(new URL('./data.js', import.meta.url), { type: 'module' });
  const id = ++asked;
  return new Promise((ok, no) => { loader.onmessage = ({ data: m }) => { if (m.id !== id) return; if (m.result) ok(m.result); else if (m.error) no(new Error(m.error)); else progress('', `${Math.round(m.value * 100)}%`, 0.05 + 0.3 * m.value); }; loader.onerror = e => { e.preventDefault(); loader = null; no(new Error('The data loader did not start. This browser is possibly too old.')); }; loader.postMessage({ id, bounds: b }); });
}
async function make() {
  if (!$('settings').checkValidity()) { for (const d of document.querySelectorAll('#settings details')) if (d.querySelector(':invalid')) d.open = true; $('settings').reportValidity(); return; }
  const d = settings.distances; if (!(d[0] < d[1] && d[1] < d[2] && d[2] < d[3])) return fail('Each distance in the statistics must be larger than the one before it.');
  const id = ++run, b = bounds(), want2 = JSON.stringify([b, settings.trees]); setPlacing('');
  if (small()) scrollTo({ top: 0 });
  planKey = key(); busy('Step 1 of 4: Load the paths and the water');
  if (loadedKey === want2 && ground) { progress('Step 4 of 4: Calculate the walking times', '', 0.7); return worker.postMessage({ type: 'plan', settings: { ...settings, start, base } }); }
  try {
    if (!area || area.key !== JSON.stringify(b)) { const r = await paths(b); if (id !== run) return; area = { key: JSON.stringify(b), ...r }; }
    ground = null; loadedKey = want2; startWorker(); worker.postMessage({ type: 'load', bounds: b, roads: area.roads, water: area.water, trees: settings.trees });
  } catch (e) { if (id === run) fail(e.message); }
}
$('go').onclick = make;
$('cancel').onclick = () => { run++; worker?.terminate(); worker = null; loader?.terminate(); loader = null; ground = null; loadedKey = ''; idle(); };

// ---- Results ----
function finish(m) {
  plan = m; shift = 0; idle(); draw(); document.body.classList.add('ready'); $('results').hidden = false;
  const areas = m.segs.map(s => s.km2).sort((a, b) => a - b), mid = areas[areas.length >> 1] || 0;
  $('sub').textContent = `The app made ${many(m.segs.length, 'segment')} around the last known point. They contain ${pct(m.covered)} of the total probability. One team can search each segment in one shift. The middle size is ${num(mid, 2)} km². In ${time(settings.hours)}, the person can reach ${num(m.reachable, m.reachable < 10 ? 1 : 0)} km² on this map.` +
    (m.onMap < 0.97 ? ` In earlier cases, ${pct(1 - m.onMap)} of the persons were found outside this map.` : '') + (m.far ? ` ${many(m.far, 'segment is', 'segments are')} too far from the base for one shift.` : '');
  bars(); select(0); stale(); ask(); toMap();
}
const gains = () => plan.shifts.map((s, i) => s.gain + (i ? 0 : plan.pathGain));
function bars() {
  let sum = 0;
  $('bars').replaceChildren(...gains().map((g, i) => { sum += g; const li = el('li'), b = el('button'), fill = el('i'); b.type = 'button'; fill.style.width = `${sum * 100}%`; b.append(fill, el('span', `Shift ${i + 1}, after ${time(settings.shift * (i + 1))}`), el('b', pct(sum))); b.onclick = () => { select(i); toMap(); }; li.append(b); return li; }));
  $('headline').textContent = plan.shifts.length > 1 ? `Estimated chance to find the person: ${pct(gains()[0])} in shift 1, ${pct(sum)} after ${plan.shifts.length} shifts` : `Estimated chance to find the person: ${pct(sum)}`;
}
const seg = id => plan.segs[id - 1], tag = (text, cls = '') => L.divIcon({ html: el('div', text, `tag ${cls}`), className: '', iconSize: [30, 26] });
function about(s, t) {
  const d = el('div'); d.append(el('b', `Segment ${s.id}`), el('span', `${num(s.km2, 2)} km². Probability ${pct(s.poa)}. Mean slope ${Math.round(s.hill)}°. Forest ${pct(s.forest)}. Travel from the base ${s.reach < 99 ? time(s.reach) : 'is not possible'}.` + (t ? ` In this shift: ${time(t.time)} of search, distance between searchers ${Math.round(t.spacing)} m, ${pct(t.pod)} of the persons in the segment found.` : ''))); return d;
}
function select(i) {
  shift = i; [...$('bars').querySelectorAll('button')].forEach((b, k) => b.setAttribute('aria-pressed', k === i));
  const now = plan.shifts[i], tasks = new Map(now.tasks.map(t => [t.id, t])), before = new Set(plan.shifts.slice(0, i).flatMap(s => s.tasks.map(t => t.id)));
  segLayer.clearLayers(); routeLayer.clearLayers(); tagLayer.clearLayers();
  for (const s of plan.segs) {
    const t = tasks.get(s.id), old = before.has(s.id);
    const p = L.polygon(s.rings.map(r => r.map(([x, y]) => [y, x])), { color: '#12332c', weight: t ? 4 : 1, opacity: t ? 1 : 0.65, fillColor: old ? '#0a5c93' : '#12332c', fillOpacity: t ? 0.12 : old ? 0.28 : 0.01 }).on('click', e => { L.DomEvent.stop(e); if (placing) putPoint(e); else L.popup().setLatLng(e.latlng).setContent(about(s, t)).openOn(map); }).addTo(segLayer);
    if (t) { p.bringToFront(); if (s.centre) L.marker([s.centre.lat, s.centre.lon], { icon: tag(s.id), title: `Segment ${s.id}`, interactive: false }).addTo(tagLayer); }
  }
  const routes = i ? [] : plan.routes;
  routes.forEach((r, k) => { const l = r.line.map(([x, y]) => [y, x]); L.polyline(l, { color: '#fff', weight: 7, opacity: 0.8, interactive: false }).addTo(routeLayer); L.polyline(l, { color: '#0a5c93', weight: 4, dashArray: k ? '10 6' : null, interactive: false }).addTo(routeLayer); const m = l[Math.floor(l.length * (k + 1) / (routes.length + 2))]; L.marker(m, { icon: tag(`P${k + 1}`, 'path'), interactive: false }).addTo(tagLayer); });
  $('taskTitle').textContent = `Tasks in shift ${i + 1}`;
  $('taskNote').textContent = now.tasks.length + routes.length ? 'Select a task to see it on the map.' : 'No segment is near enough to the base for this shift length. Set a base that is nearer, or make the shift longer.';
  const all = [[plan.start.lat, plan.start.lon], [plan.base.lat, plan.base.lon], ...now.tasks.flatMap(t => seg(t.id).rings[0].map(([x, y]) => [y, x])), ...routes.flatMap(r => r.line.map(([x, y]) => [y, x]))];
  map.closePopup(); map.fitBounds(all, { padding: [24, 24], animate: false });
  const row = (t, cls, name, gain, text, go) => { const li = el('li'), b = el('button'); b.type = 'button'; b.append(el('span', t, `tag ${cls}`), el('b', name), el('span', `+${pct(gain)}`), el('small', text)); b.onclick = () => { go(); toMap(); }; li.append(b); return li; };
  $('tasks').replaceChildren(
    ...routes.map((r, k) => row(`P${k + 1}`, 'path', `Path team ${k + 1}`, r.gain, `${num(r.km, 1)} km in ${time(r.hours)}, and back at the base. ${r.names.length ? `${r.names.join(', ')}.` : 'Paths without a name.'}`, () => map.fitBounds(r.line.map(([x, y]) => [y, x]), { padding: [20, 20] }))),
    ...now.tasks.map((t, k) => { const s = seg(t.id); return row(t.id, '', `Area team ${k + 1}`, t.gain, `${num(s.km2, 2)} km², slope ${Math.round(s.hill)}°. Travel ${time(t.reach)} in and the same out. Search ${time(t.time)}, with ${Math.round(t.spacing)} m between searchers.`, () => { const q = s.rings[0].map(([x, y]) => [y, x]); map.fitBounds(q, { padding: [50, 50], maxZoom: 15 }); if (s.centre) L.popup().setLatLng([s.centre.lat, s.centre.lon]).setContent(about(s, t)).openOn(map); }); }));
}
function ask() { const what = $('what').value; want++; if (what === 'none') { picture?.remove(); picture = null; $('key').replaceChildren(); $('keyTitle').textContent = ''; } else if (plan) worker.postMessage({ type: 'picture', what, n: want }); }
$('what').onchange = () => { ask(); toMap(); };
function paint(m) {
  const c = document.createElement('canvas'); c.width = m.w; c.height = m.h; c.getContext('2d').putImageData(new ImageData(m.px, m.w, m.h), 0, 0);
  const next = L.imageOverlay(c.toDataURL(), corners(m.bounds), { interactive: false, alt: $('what').selectedOptions[0].textContent, className: 'sharp' }).addTo(map); picture?.remove(); picture = next;
  $('keyTitle').textContent = { probability: 'The smallest area that contains this part of the probability on the map:', person: 'Time to walk from the last known point, to a maximum of:', team: 'Time from the base, one way, to a maximum of:' }[m.what];
  $('key').replaceChildren(...m.key.map(([col, t]) => { const li = el('li'), i = el('i'); i.style.background = `rgb(${col.slice(0, 3)})`; li.append(i, t); return li; }));
}

// ---- Files ----
function save(text, name, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
const esc = t => String(t).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`), pos = ([x, y]) => `lat="${y.toFixed(6)}" lon="${x.toFixed(6)}"`, WARNING = 'For planning, training and exercises only. Not for operational use.';
$('gpx').onclick = () => {
  const trk = (name, line) => `<trk><name>${esc(name)}</name><trkseg>${line.map(p => `<trkpt ${pos(p)}/>`).join('')}</trkseg></trk>`, wpt = (p, n) => `<wpt ${pos([p.lon, p.lat])}><name>${esc(n)}</name></wpt>`;
  save(`<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Search area planner" xmlns="http://www.topografix.com/GPX/1/1"><metadata><desc>${WARNING}</desc></metadata>${wpt(plan.start, 'Last known point')}${wpt(plan.base, 'Team base')}${plan.shifts[shift].tasks.map(t => seg(t.id).rings.map((r, i) => trk(`Segment ${t.id}${i ? ' hole' : ''}`, [...r, r[0]])).join('')).join('')}${shift ? '' : plan.routes.map((r, i) => trk(`Path team ${i + 1}`, r.line)).join('')}</gpx>`, `search-shift-${shift + 1}.gpx`, 'application/gpx+xml');
};
$('csv').onclick = () => {
  const q = v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v), rows = [['shift', 'team', 'segment', 'area_km2', 'probability_before', 'travel_one_way_h', 'search_h', 'spacing_m', 'coverage', 'pod', 'gain', 'latitude', 'longitude']];
  plan.routes.forEach((r, i) => rows.push([1, `Path team ${i + 1}`, '', '', '', '', r.hours.toFixed(2), '', '', '', r.gain.toFixed(4), plan.base.lat.toFixed(5), plan.base.lon.toFixed(5)]));
  plan.shifts.forEach((s, n) => s.tasks.forEach((t, i) => { const x = seg(t.id); rows.push([n + 1, `Area team ${i + 1}`, t.id, x.km2.toFixed(3), t.before.toFixed(4), t.reach.toFixed(2), t.time.toFixed(2), Math.round(t.spacing), t.coverage.toFixed(2), t.pod.toFixed(2), t.gain.toFixed(4), x.centre?.lat.toFixed(5) ?? '', x.centre?.lon.toFixed(5) ?? '']); }));
  save(rows.map(r => r.map(q).join(',')).join('\r\n'), 'search-tasks.csv', 'text/csv');
};
$('geojson').onclick = () => {
  const when = new Map(); plan.shifts.forEach((s, n) => s.tasks.forEach(t => when.set(t.id, [...(when.get(t.id) || []), n + 1]))); const round = ([x, y]) => [+x.toFixed(6), +y.toFixed(6)], close = r => [...r, r[0]].map(round), point = (p, kind) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: round([p.lon, p.lat]) }, properties: { kind } });
  save(JSON.stringify({ type: 'FeatureCollection', name: 'search-plan', metadata: { tool: 'search-planner', version: '0.1', created_at: new Date().toISOString(), authority: 'research_estimate', warning: WARNING, settings: { ...settings }, sources: 'Overture Maps Foundation, © OpenStreetMap contributors, ODbL; Terrain Tiles; Canopy Height Map v2, CC BY 4.0' }, features: [point(plan.start, 'last_known_point'), point(plan.base, 'team_base'), ...plan.segs.map(s => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: s.rings.map(close) }, properties: { kind: 'segment', segment: s.id, area_km2: +s.km2.toFixed(3), probability: +s.poa.toFixed(5), person_hours: +s.effort.toFixed(1), travel_h: s.reach < 99 ? +s.reach.toFixed(2) : null, mean_slope_deg: Math.round(s.hill), forest_share: +s.forest.toFixed(2), shifts: when.get(s.id) || [] } })), ...plan.routes.map((r, i) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: r.line.map(round) }, properties: { kind: 'path_team', team: i + 1, hours: +r.hours.toFixed(2), km: +r.km.toFixed(1) } }))] }, null, 1), 'search-plan.geojson', 'application/geo+json');
};

// A link can set the last known point: ?at=latitude,longitude&person=child
const link = new URLSearchParams(location.search), at = (link.get('at') || '').split(',').map(Number);
if (at.length === 2 && at.every(Number.isFinite) && Math.abs(at[0]) < 75 && Math.abs(at[1]) < 179.5) start = { lat: at[0], lon: at[1] };
if (CASES[link.get('person')]) { settings.category = link.get('person'); settings.distances = [...CASES[settings.category][1]]; settings.pace = CASES[settings.category][2]; }
show(); draw(); map.fitBounds(corners(bounds()), { padding: [6, 6] });
