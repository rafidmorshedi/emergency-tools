/* global L */
const $ = id => document.getElementById(id);
const NUMBERS = ['tower', 'target', 'trees', 'range'];
const DEFAULTS = {
  tower: 30, target: 50, trees: 0, map: false, range: 20, count: 120, detail: 60, n: 3, fixed: [],
  bounds: { west: 143.3, south: -38.87, east: 143.98, north: -38.45 } // Otways, Victoria
};
const LIMITS = { tower: [1, 150], target: [0, 1000], trees: [0, 100], range: [1, 40] };
const MAX_SPAN_KM = 150;

const pct = v => `${Math.round(v * 100)}%`;
const km2 = m2 => `${Math.round(m2 / 1e6).toLocaleString('en-AU')} km²`;
const coord = p => `${Math.abs(p.lat).toFixed(4)}° ${p.lat < 0 ? 'S' : 'N'}, ${Math.abs(p.lon).toFixed(4)}° ${p.lon < 0 ? 'W' : 'E'}`;

const settings = readLink();
let result = null, resultSettings = null, picture = null, placing = false, worker = null, clock = 0, practice = new URLSearchParams(location.search).has('practice');

const map = L.map('map', { zoomSnap: 0.5 });
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
}).addTo(map);
L.control.scale({ imperial: false }).addTo(map);
const areaBox = L.rectangle(toLeaflet(settings.bounds), { color: '#12332c', weight: 2, fill: false, dashArray: '6 5', interactive: false }).addTo(map);
const towers = L.layerGroup().addTo(map), fixedLayer = L.layerGroup().addTo(map);
const reach = L.circle([0, 0], { radius: 1, color: '#12332c', weight: 1.5, fill: false, interactive: false });
map.fitBounds(toLeaflet(settings.bounds), { padding: [8, 8] });

function toLeaflet(b) { return [[b.south, b.west], [b.north, b.east]]; }

function readLink() {
  const s = structuredClone(DEFAULTS), q = new URLSearchParams(location.hash.slice(1));
  for (const k of NUMBERS) {
    const v = Number(q.get(k));
    if (q.has(k) && Number.isFinite(v) && v >= LIMITS[k][0] && v <= LIMITS[k][1]) s[k] = v;
  }
  if (['60', '120', '240'].includes(q.get('count'))) s.count = Number(q.get('count'));
  if (['60', '30'].includes(q.get('detail'))) s.detail = Number(q.get('detail'));
  s.map = q.get('map') === '1';
  const n = Number(q.get('n')); if (Number.isInteger(n) && n >= 1 && n <= 8) s.n = n;
  const a = (q.get('area') || '').split(',').map(Number);
  if (a.length === 4 && a.every(Number.isFinite)) {
    const b = { west: a[0], south: a[1], east: a[2], north: a[3] };
    if (!areaProblem(b)) s.bounds = b;
  }
  s.fixed = (q.get('fixed') || '').split(';').map(t => t.split(',').map(Number))
    .filter(p => p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) < 85 && Math.abs(p[1]) <= 180)
    .slice(0, 20).map(([lat, lon]) => ({ lat, lon }));
  return s;
}
function link(s) {
  const q = new URLSearchParams();
  for (const k of [...NUMBERS, 'count', 'detail', 'n']) q.set(k, s[k]);
  q.set('map', s.map ? 1 : 0);
  const b = s.bounds;
  q.set('area', [b.west, b.south, b.east, b.north].map(v => v.toFixed(4)).join());
  if (s.fixed.length) q.set('fixed', s.fixed.map(f => `${f.lat.toFixed(5)},${f.lon.toFixed(5)}`).join(';'));
  return `${location.origin}${location.pathname}#${q}`;
}
function span(b) {
  const mid = (b.north + b.south) / 2 * Math.PI / 180;
  return { x: (b.east - b.west) * 111.32 * Math.cos(mid), y: (b.north - b.south) * 111.32 };
}
function areaProblem(b) {
  const { x, y } = span(b);
  if (!(x > 0 && y > 0) || b.west < -180 || b.east > 180 || b.north > 80 || b.south < -80) return 'This area is not valid. Move the map, then try again.';
  if (x > MAX_SPAN_KM || y > MAX_SPAN_KM) return `The area is ${Math.round(x)} × ${Math.round(y)} km. The maximum is ${MAX_SPAN_KM} km on each side. Zoom in, then try again.`;
  if (x < 3 || y < 3) return 'The area is too small. The minimum is 3 km on each side. Zoom out, then try again.';
  return '';
}

function drawSettings() {
  for (const k of [...NUMBERS, 'count', 'detail']) $(k).value = settings[k];
  $('map-on').checked = settings.map; $('treesRow').hidden = $('trees').disabled = settings.map;
  const { x, y } = span(settings.bounds);
  $('areaText').textContent = `Area: ${x.toFixed(0)} × ${y.toFixed(0)} km. The dashed line shows it.`;
  areaBox.setBounds(toLeaflet(settings.bounds));
  fixedLayer.clearLayers();
  $('fixed').replaceChildren(...settings.fixed.map((f, i) => {
    const name = String.fromCharCode(65 + i);
    L.marker([f.lat, f.lon], { icon: icon(name, true), title: `Existing tower ${name}` }).addTo(fixedLayer);
    const li = document.createElement('li'), b = document.createElement('button');
    li.append(`${name}: ${coord(f)}`);
    b.type = 'button'; b.textContent = 'Remove'; b.setAttribute('aria-label', `Remove existing tower ${name}`);
    b.onclick = () => { settings.fixed.splice(i, 1); drawSettings(); checkStale(); };
    li.append(b);
    return li;
  }));
}
const inputs = s => JSON.stringify([NUMBERS.map(k => s[k]), s.map, s.count, s.detail, s.bounds, s.fixed]);
function checkStale() { $('stale').hidden = !(resultSettings && inputs(settings) !== inputs(resultSettings)); }
function icon(text, fixed) {
  const d = document.createElement('div');
  d.className = `ring${fixed ? ' fixed' : ''}`; d.textContent = text;
  return L.divIcon({ html: d, className: '', iconSize: [34, 34] });
}

function calculate() {
  worker?.terminate();
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const used = structuredClone(settings);
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') showProgress(data);
    else if (data.type === 'error') fail(data.message);
    else if (data.type === 'done') finish(data, used);
    else if (data.type === 'picture' && data.n === settings.n) drawPicture(data);
  };
  worker.onerror = e => { e.preventDefault(); fail('The calculation did not start. This browser is possibly too old.'); };
  $('error').hidden = true; $('start').hidden = true; $('go').hidden = true; $('status').hidden = false;
  showProgress({ step: 0, text: 'Start the calculation', detail: '', value: 0 });
  // The clock runs separately, so the user can see that the app still operates.
  const begin = Date.now(), tick = () => { $('clock').textContent = `Time: ${Math.floor((Date.now() - begin) / 1000)} s`; };
  clearInterval(clock); tick(); clock = setInterval(tick, 1000);
  clearResult();
  worker.postMessage({ type: 'run', settings: { ...used, range: used.range * 1000, practice } });
}
function showProgress(p) {
  const text = p.step ? `Step ${p.step} of ${p.steps}: ${p.text}` : p.text;
  if ($('statusText').textContent !== text) $('statusText').textContent = text;
  $('statusDetail').textContent = p.detail; $('bar').value = p.value;
}
function clearResult() {
  result = resultSettings = null;
  $('results').hidden = true; $('stale').hidden = true; $('practiceNote').hidden = true;
  picture?.remove(); picture = null; towers.clearLayers(); reach.remove();
}
function idle() { clearInterval(clock); $('status').hidden = true; $('go').hidden = false; }
function fail(message) { idle(); $('errorText').textContent = message; $('error').hidden = false; }

function finish(data, used) {
  idle();
  if (!data.results.length) return fail('The app found no high points in this area. Select a larger area.');
  result = data; resultSettings = used;
  settings.n = Math.min(settings.n, data.results.length);
  $('practiceNote').hidden = !practice;
  $('bars').replaceChildren(...data.results.map((r, i) => {
    const share = r.area / data.landArea, label = document.createElement('label');
    label.innerHTML = '<input type="radio" name="n"><span class="track"><span class="pct"></span><span class="col"></span></span><span class="n"></span>';
    const input = label.querySelector('input');
    input.checked = i + 1 === settings.n;
    input.setAttribute('aria-label', `${i + 1} ${i ? 'towers' : 'tower'}, ${pct(share)} of the land`);
    input.onchange = () => { settings.n = i + 1; showNumber(); };
    label.querySelector('.pct').textContent = pct(share);
    label.querySelector('.col').style.height = `${share * 80}%`;
    label.querySelector('.n').textContent = i + 1;
    return label;
  }));
  $('results').hidden = false;
  showNumber(); checkStale();
}

function treeText() {
  const t = result.trees, s = resultSettings;
  if (t) return `The result includes the tree height map. The average tree height is ${t.mean.toFixed(0)} m.` + (t.missing > 0.005 ? ` The map has no data for ${pct(t.missing)} of the land, and the app uses 0 m there.` : '');
  return s.trees ? `The result includes ${s.trees} m trees on all land.` : 'The result does not include trees.';
}
const chosenSites = () => result.results[settings.n - 1].sites.map(i => result.sites[i]);

function showNumber() {
  const r = result.results[settings.n - 1], n = settings.n, old = resultSettings.fixed.length - result.fixedOutside;
  const who = `${n} ${old ? 'new ' : ''}${n > 1 ? 'towers' : 'tower'}${old ? ` and ${old} existing` : ''}`;
  $('headline').textContent = `${who} can see ${pct(r.area / result.landArea)} of the land`;
  const gap = (r.upper - r.area) / result.landArea;
  $('sub').textContent = `That is ${km2(r.area)} of ${km2(result.landArea)}. ` +
    (gap < 0.005 ? `This is the best result, or very near it, for the ${result.sites.length} sites tested.`
      : r.upper > 0.995 * result.landArea ? `The app tested ${result.sites.length} sites.`
      : `No other choice from the ${result.sites.length} sites tested can see more than ${pct(r.upper / result.landArea)}.`) +
    ` Terrain cells are ${Math.round(result.cell)} m. ${treeText()}` +
    (result.fixedOutside ? ` ${result.fixedOutside} existing ${result.fixedOutside > 1 ? 'towers are' : 'tower is'} outside the area and not included.` : '');
  towers.clearLayers(); reach.remove();
  $('towers').replaceChildren(...chosenSites().map((s, i) => {
    const m = L.marker([s.lat, s.lon], { icon: icon(i + 1), title: `Tower ${i + 1}`, alt: `Tower ${i + 1}` }).addTo(towers);
    const select = () => reach.setLatLng([s.lat, s.lon]).setRadius(resultSettings.range * 1000).addTo(map);
    m.on('click', select);
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button';
    b.innerHTML = '<span class="ring"></span><span class="where"><small></small></span><span class="plus"></span>';
    b.querySelector('.ring').textContent = i + 1;
    b.querySelector('.where').prepend(coord(s));
    b.querySelector('small').textContent = `Ground at ${Math.round(s.ground)} m` + (s.trees ? `, trees near it up to ${s.trees} m` : '');
    b.querySelector('.plus').textContent = `+${(r.added[i] / result.landArea * 100).toFixed(1)}%`;
    b.onclick = () => { select(); map.panTo([s.lat, s.lon]); if (innerWidth < 800) $('map').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
    li.append(b);
    return li;
  }));
  worker.postMessage({ type: 'show', n });
}

function drawPicture(d) {
  // Round so that the three values add up to 100% and agree with the headline.
  const seen = Math.round(d.seen * 100), twice = Math.min(seen, Math.round(d.twice * 100));
  $('oneShare').textContent = `${seen - twice}%`; $('twoShare').textContent = `${twice}%`; $('noneShare').textContent = `${100 - seen}%`;
  const c = document.createElement('canvas'); c.width = d.w; c.height = d.h;
  c.getContext('2d').putImageData(new ImageData(d.px, d.w, d.h), 0, 0);
  const next = L.imageOverlay(c.toDataURL(), toLeaflet(result.bounds), { interactive: false, alt: 'Land that the towers can see' }).addTo(map);
  picture?.remove(); picture = next;
}

$('settings').oninput = () => {
  for (const k of [...NUMBERS, 'count', 'detail']) if ($(k).value !== '' && $(k).checkValidity()) settings[k] = Number($(k).value);
  settings.map = $('map-on').checked; $('treesRow').hidden = $('trees').disabled = settings.map;
  checkStale();
};
$('settings').onsubmit = e => { e.preventDefault(); if (innerWidth < 800) scrollTo({ top: 0 }); calculate(); };
$('retry').onclick = () => { practice = false; calculate(); };
$('practice').onclick = () => { practice = true; calculate(); };
$('cancel').onclick = () => { worker?.terminate(); idle(); $('start').textContent = 'The calculation stopped. Select Calculate to start again.'; $('start').hidden = false; };
$('useView').onclick = () => {
  const v = map.getBounds(), b = { west: v.getWest(), south: v.getSouth(), east: v.getEast(), north: v.getNorth() }, bad = areaProblem(b);
  $('areaText').textContent = bad;
  if (!bad) { settings.bounds = b; drawSettings(); checkStale(); }
};
function setPlacing(on) {
  placing = on;
  $('addFixed').setAttribute('aria-pressed', on);
  $('addFixed').textContent = on ? 'Tap the map at the tower' : 'Add an existing tower';
  $('map').classList.toggle('placing', on);
}
$('addFixed').onclick = () => { setPlacing(!placing); if (placing && innerWidth < 800) $('map').scrollIntoView(); };
map.on('click', e => {
  if (!placing || settings.fixed.length >= 20) return;
  const p = e.latlng.wrap();
  settings.fixed.push({ lat: p.lat, lon: p.lng });
  setPlacing(false); drawSettings(); checkStale();
});
$('share').onclick = async () => {
  const url = link({ ...resultSettings, n: settings.n });
  try { await navigator.clipboard.writeText(url); $('share').textContent = 'Link copied'; } catch { prompt('Copy this link', url); }
  setTimeout(() => { $('share').textContent = 'Copy link'; }, 2000);
};
$('export').onclick = () => {
  const r = result.results[settings.n - 1], s = resultSettings;
  const point = (p, properties) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [+p.lon.toFixed(6), +p.lat.toFixed(6)] }, properties });
  const doc = {
    type: 'FeatureCollection', name: 'fire-tower-placement',
    metadata: {
      tool: 'fire-tower', version: '0.1', created_at: new Date().toISOString(), authority: 'research_estimate',
      warning: 'For planning and training only. Not for operational use.',
      terrain: practice ? 'invented practice terrain' : `Terrain Tiles (Mapzen, AWS Open Data), zoom ${result.zoom}`, cell_size_m: Math.round(result.cell),
      area: result.bounds, tower_height_m: s.tower, smoke_height_m: s.target, tree_heights: result.trees ? 'Meta and WRI Canopy Height Map v2, CC BY 4.0, averaged to terrain cells' : `${s.trees} m on all land`,
      tree_map_missing_share: result.trees ? +result.trees.missing.toFixed(3) : null, view_distance_km: s.range,
      sites_tested: result.sites.length, land_area_km2: +(result.landArea / 1e6).toFixed(2), seen_area_km2: +(r.area / 1e6).toFixed(2)
    },
    features: [
      ...chosenSites().map((p, i) => point(p, { class_id: 'candidate_lookout', number: i + 1, ground_height_m: Math.round(p.ground), added_area_km2: +(r.added[i] / 1e6).toFixed(2) })),
      ...s.fixed.map((p, i) => point(p, { class_id: 'existing_lookout', name: String.fromCharCode(65 + i), source: 'user_annotation' }))
    ]
  };
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/geo+json' }));
  a.download = 'fire-towers.geojson'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

drawSettings();
