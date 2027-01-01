// Worldwide open data from the Overture Maps Foundation. The roads come from OpenStreetMap (ODbL).
// The data is in large Parquet files that are sorted by location. The browser reads only the small parts
// that cover the study area, directly from the public store. No server of our own is necessary.
import { parquetMetadataAsync, parquetReadObjects, zstd } from '../vendor/hyparquet/hyparquet.js';
import { metres } from './network.js';

const STAC = 'https://stac.overturemaps.org';
export const stats = { bytes: 0, requests: 0 };

async function fetchRetry(url, init, ok) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, init);
      if (r.status === 429) { attempt = 2; throw new Error('the server is busy'); }
      if (!ok(r)) throw new Error(`HTTP ${r.status}`);
      return await (init?.headers ? r.arrayBuffer() : r.json());
    } catch (e) {
      if (attempt === 2) throw new Error(`The Overture Maps data did not load (${e.message}). Try again.`);
      await new Promise(done => setTimeout(done, 700 * (attempt + 1)));
    }
  }
}
// The index files of one release do not change, so the browser keeps its copy and asks the server only one time.
const json = url => fetchRetry(url, { cache: /catalog\.json$|index\/overture/.test(url) ? 'default' : 'force-cache' }, r => r.ok);
const memo = new Map(), once = (key, make) => { if (!memo.has(key)) memo.set(key, make().catch(e => { memo.delete(key); throw e; })); return memo.get(key); };

// Only the newest releases stay available, so the app looks up the name of the newest one.
export const release = () => once('release', async () => (await json(`${STAC}/catalog.json`)).latest);
const overlaps = (b, w, s, e, n) => w <= b.east && e >= b.west && s <= b.north && n >= b.south;

// Overture deletes a release after approximately 60 days. Our own index is good until then. It is quicker, and it also
// operates when the Overture catalogue has a fault. After that time, or without our index, the app asks the catalogue.
const STORE = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/release/';
const ownIndex = () => once('index', () => json(new URL('../index/overture.json', import.meta.url).href));
const age = name => (Date.now() - Date.parse(name.slice(0, 10))) / 864e5;
async function files(theme, type, b) {
  const own = await ownIndex().catch(() => null), fromOwn = () => own.types[type].files.filter(f => overlaps(b, ...f.slice(2))).map(([name, size]) => ({ url: `${STORE}${own.release}/${own.types[type].path}${name}`, size }));
  if (own?.types[type] && age(own.release) < 50) return fromOwn();
  try { return await catalogFiles(theme, type, b); } catch (e) { if (own?.types[type]) return fromOwn(); throw e; }
}
async function catalogFiles(theme, type, b) {
  const base = `${STAC}/${await release()}/${theme}/${type}/`, c = await once(base, () => json(`${base}collection.json`));
  const items = c.links.filter(l => l.rel === 'item').map(l => new URL(l.href, `${base}collection.json`).href), boxes = c.extent.spatial.bbox;
  // The first box is the total. Then there is one box for each file.
  const use = boxes.length === items.length + 1 ? items.filter((_, i) => overlaps(b, ...boxes[i + 1])) : items;
  const docs = await pool(use, 6, u => once(u, () => json(u)));
  return docs.filter(d => !d.bbox || overlaps(b, ...d.bbox)).map(d => {
    const a = Object.values(d.assets), http = a.flatMap(x => [x.href, ...Object.values(x.alternate || {}).map(y => y.href)]).find(h => /^https:.*amazonaws.*\.parquet$/.test(h));
    if (!http) throw new Error('The layout of the Overture Maps data has changed. This app needs an update.');
    return { url: http, size: a.map(x => x['file:size']).find(Boolean) };
  });
}
async function open({ url, size }) {
  return once(`open ${url}`, async () => {
    if (!size) { const r = await fetch(url, { method: 'HEAD' }); size = Number(r.headers.get('content-length')); if (!size) throw new Error('The Overture Maps data did not give its size.'); }
    const file = {
      byteLength: size, async slice(start, end = size) {
        stats.requests++; stats.bytes += end - start;
        return fetchRetry(url, { headers: { Range: `bytes=${start}-${end - 1}` } }, r => r.status === 206);
      }
    };
    return { file, metadata: await parquetMetadataAsync(file, { geoparquet: false }) };
  });
}
async function pool(list, size, work) {
  const out = [], todo = list.map((x, i) => [x, i]);
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, async () => { for (let t; (t = todo.shift());) out[t[1]] = await work(...t); }));
  return out;
}
const COMPRESSORS = { ZSTD: (input, size) => zstd(input, new Uint8Array(size)) };

// Reads the records of one type that touch the area. `columns` limits the download.
export async function read(theme, type, b, columns, max, what, onProgress = () => {}) {
  const parts = [];
  await pool(await files(theme, type, b), 6, async f => {
    const { file, metadata } = await open(f);
    let row = 0;
    for (const g of metadata.row_groups) {
      const n = Number(g.num_rows), s = k => g.columns.find(c => c.meta_data.path_in_schema.join('.') === `bbox.${k}`)?.meta_data.statistics, v = (k, m) => { const x = s(k); return x?.[`${m}_value`] ?? x?.[m]; };
      const box = [v('xmin', 'min') ?? -180, v('ymin', 'min') ?? -90, v('xmax', 'max') ?? 180, v('ymax', 'max') ?? 90];
      if (overlaps(b, ...box)) parts.push({ file, metadata, row, n });
      row += n;
    }
  });
  let done = 0, total = 0;
  const lists = await pool(parts, 6, async p => {
    const opt = { file: p.file, metadata: p.metadata, compressors: COMPRESSORS, utf8: false, geoparquet: false, useOffsetIndex: true };
    // First the boxes only. Then the other columns for the necessary rows.
    const boxes = await parquetReadObjects({ ...opt, columns: ['bbox'], rowStart: p.row, rowEnd: p.row + p.n }), hits = [];
    boxes.forEach(({ bbox: q }, i) => { if (q && overlaps(b, q.xmin, q.ymin, q.xmax, q.ymax)) hits.push(i); });
    total += hits.length;
    if (total > max) throw new Error(`This area has too much ${what}. Zoom in to a smaller area.`);
    let out = hits.map(i => boxes[i]);
    if (hits.length && columns.length) {
      const first = hits[0], rows = await parquetReadObjects({ ...opt, columns, rowStart: p.row + first, rowEnd: p.row + hits[hits.length - 1] + 1 });
      out = hits.map(i => { const r = Object.assign(rows[i - first], boxes[i]); if (r.geometry) r.geometry = wkb(r.geometry); return r; });
    }
    onProgress(++done, parts.length, total);
    return out;
  });
  return lists.flat();
}

// Geometry in the WKB format.
export function wkb(bytes) {
  if (!(bytes instanceof Uint8Array)) return bytes;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), le = d.getUint8(0) === 1, type = d.getUint32(1, le), t = type % 1000 & 0xff;
  const size = 8 * (2 + ((type & 0x80000000) || (type % 10000 >= 1000 && type < 10000) ? 1 : 0));
  if (t === 1) return { type: 'Point', coordinates: [d.getFloat64(5, le), d.getFloat64(13, le)] };
  if (t === 2) { const n = d.getUint32(5, le); return { type: 'LineString', coordinates: Array.from({ length: n }, (_, i) => [d.getFloat64(9 + i * size, le), d.getFloat64(17 + i * size, le)]) }; }
  if (t === 3 || t >= 4 && t <= 6) {
    // Polygons and multi-part shapes. Each part of a multi-part shape has its own header.
    let at = 5;
    const ring = () => { const n = d.getUint32(at, le), out = []; at += 4; for (let i = 0; i < n; i++, at += size) out.push([d.getFloat64(at, le), d.getFloat64(at + 8, le)]); return out; };
    const polygon = () => { const n = d.getUint32(at, le), out = []; at += 4; for (let i = 0; i < n; i++) out.push(ring()); return out; };
    if (t === 3) return { type: 'Polygon', coordinates: polygon() };
    const n = d.getUint32(at, le), out = []; at += 4;
    for (let i = 0; i < n; i++) { at += 5; if (t === 4) { out.push([d.getFloat64(at, le), d.getFloat64(at + 8, le)]); at += size; } else out.push(t === 5 ? ring() : polygon()); }
    return { type: ['MultiPoint', 'MultiLineString', 'MultiPolygon'][t - 4], coordinates: out };
  }
  return null;
}

// ---- Road network ----
const CLASS = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, residential: 5, living_street: 5, unclassified: 5, unknown: 5, service: 6, track: 7 };
const FOOT = new Set(['path', 'footway', 'bridleway', 'cycleway', 'steps', 'pedestrian']);
const CARS = new Set(['vehicle', 'motor_vehicle', 'car', 'truck']);
// A road that is closed to all cars is not useful for the crews. A private road is, and so is a one-way street.
export function carsPermitted(rules) {
  let no = false;
  for (const r of rules || []) {
    const w = r.when, cars = !w?.mode?.length || w.mode.some(m => CARS.has(m));
    if (!cars || r.between || w?.heading || w?.during || w?.vehicle?.length) continue;
    if (r.access_type === 'denied') no = !(w?.using?.length || w?.recognized?.length); else no = false;
  }
  return !no;
}
// One record of the source can cross many junctions. This function divides it at each junction.
// With `walk`, footpaths are included, and `drive` shows which roads are for cars.
export function segmentsToRoads(list, { walk = false } = {}) {
  const roads = [];
  for (const s of list) {
    const cls = CLASS[s.class] ?? (walk && FOOT.has(s.class) ? 8 : undefined), line = s.geometry?.coordinates, flags = (s.road_flags || []).flatMap(f => (f.between ? [] : f.values || []));
    if (s.subtype !== 'road' || cls === undefined || s.geometry?.type !== 'LineString' || line.length < 2) continue;
    if (['driveway', 'parking_aisle', 'drive_through'].includes(s.subclass) || flags.includes('is_abandoned') || flags.includes('is_under_construction')) continue;
    const cars = cls < 8 && carsPermitted(s.access_restrictions);
    if (!cars && !walk) continue;
    const cum = [0]; for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + metres(...line[i - 1], ...line[i]));
    const len = cum[cum.length - 1], cuts = new Map();
    // A junction is always at a point of the line. Take the nearest one.
    for (const c of s.connectors || []) { const d = (c.at ?? 0) * len; let k = 0; for (let i = 1; i < cum.length; i++) if (Math.abs(cum[i] - d) < Math.abs(cum[k] - d)) k = i; cuts.set(k, c.connector_id); }
    for (const k of [0, line.length - 1]) if (!cuts.has(k)) cuts.set(k, null);
    const at = [...cuts.keys()].sort((a, b) => a - b), name = s.names?.primary || 'Unnamed';
    for (let i = 1; i < at.length; i++) roads.push({ ufi: `${s.id}-${i}`, a: cuts.get(at[i - 1]), b: cuts.get(at[i]), line: line.slice(at[i - 1], at[i] + 1), cls, name, track: cls === 7, ...(walk && { drive: cars && cls < 7 }) });
  }
  return { roads };
}
export async function loadRoads(b, onProgress) {
  return segmentsToRoads(await read('transportation', 'segment', b, ['id', 'names', 'subtype', 'class', 'subclass', 'connectors', 'road_flags', 'access_restrictions', 'geometry'], 120000, 'road data', onProgress));
}

// ---- Addresses, or buildings in the places where the open data has few addresses ----
const TOO_MUCH = /too much/;
export async function loadHomes(b, onProgress = () => {}) {
  const c = r => [(r.bbox.xmin + r.bbox.xmax) / 2, (r.bbox.ymin + r.bbox.ymax) / 2], inside = p => p[0] >= b.west && p[0] <= b.east && p[1] >= b.south && p[1] <= b.north;
  const get = (theme, type, cols, what) => read(theme, type, b, cols, 200000, what, onProgress).catch(e => { if (TOO_MUCH.test(e.message)) return e; throw e; });
  const [addresses, buildings, divisions] = await Promise.all([
    get('addresses', 'address', ['address_levels', 'postal_city'], 'address data'), get('buildings', 'building', [], 'building data'),
    read('divisions', 'division', { west: b.west - 0.05, east: b.east + 0.05, south: b.south - 0.05, north: b.north + 0.05 }, ['names', 'subtype'], 50000, 'place data')
  ]);
  if (addresses instanceof Error && buildings instanceof Error) throw addresses;
  const places = divisions.filter(d => ['locality', 'macrohood', 'neighborhood'].includes(d.subtype) && d.names?.primary).map(d => [...c(d), d.names.primary]);
  return chooseHomes(addresses, buildings, places, c, inside);
}
export function chooseHomes(addresses, buildings, places, c, inside) {
  // Some regions have only a few addresses in the open data. There, the count of buildings is more useful.
  const useAddresses = !(addresses instanceof Error) && addresses.length && (buildings instanceof Error || addresses.length >= 0.25 * buildings.length);
  const unit = useAddresses || buildings instanceof Error ? 'address' : 'building', S = 0.05, cells = new Map(), key = (x, y) => `${Math.floor(x / S)},${Math.floor(y / S)}`;
  for (const p of places) { const k = key(p[0], p[1]); if (cells.has(k)) cells.get(k).push(p); else cells.set(k, [p]); }
  const nearest = (x, y) => {
    let best = '', far = Infinity; const kx = Math.cos(y * Math.PI / 180);
    const see = l => { for (const p of l || []) { const d = Math.hypot((p[0] - x) * kx, p[1] - y); if (d < far) { far = d; best = p[2]; } } };
    for (let i = -1; i < 2; i++) for (let j = -1; j < 2; j++) see(cells.get(key(x + i * S, y + j * S)));
    if (!best) see(places);
    return best || 'Unnamed place';
  };
  if (unit === 'address' && addresses instanceof Error) throw addresses;
  const points = (unit === 'address' ? addresses : buildings).map(r => { const [x, y] = c(r); return [x, y, (r.address_levels?.length > 1 && r.address_levels[r.address_levels.length - 1]?.value) || r.postal_city || nearest(x, y)]; }).filter(inside);
  return { points, unit };
}

// ---- For walking: all roads and paths, and water ----
export async function loadPaths(b, onProgress) {
  return segmentsToRoads(await read('transportation', 'segment', b, ['id', 'names', 'subtype', 'class', 'subclass', 'connectors', 'road_flags', 'access_restrictions', 'geometry'], 80000, 'path data', onProgress), { walk: true });
}
export async function loadWater(b, onProgress) {
  const list = await read('base', 'water', b, ['subtype', 'class', 'names', 'geometry'], 40000, 'water data', onProgress);
  return list.map(w => ({ subtype: w.subtype, cls: w.class, name: w.names?.primary || '', geometry: w.geometry })).filter(w => /Line|Polygon/.test(w.geometry?.type));
}
