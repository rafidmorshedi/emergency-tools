// Worldwide open data from the Overture Maps Foundation. The roads come from OpenStreetMap (ODbL).
// The data is in large Parquet files that are sorted by location. The browser reads only the small parts
// that cover the study area, directly from the public store. No server of our own is necessary.
import { parquetMetadataAsync, parquetReadObjects, zstd } from '../vendor/hyparquet/hyparquet.js';

const STAC = 'https://stac.overturemaps.org';
export const stats = { bytes: 0, requests: 0 };

async function fetchRetry(url, init, ok) {
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url, init);
      if (!ok(r)) throw new Error(`HTTP ${r.status}`);
      return await (init ? r.arrayBuffer() : r.json());
    } catch (e) {
      if (attempt === 2) throw new Error(`The Overture Maps data did not load (${e.message}). Try again.`);
      await new Promise(done => setTimeout(done, 700 * (attempt + 1)));
    }
  }
}
const json = url => fetchRetry(url, undefined, r => r.ok);
const memo = new Map(), once = (key, make) => { if (!memo.has(key)) memo.set(key, make().catch(e => { memo.delete(key); throw e; })); return memo.get(key); };

// Only the newest releases stay available, so the app looks up the name of the newest one.
export const release = () => once('release', async () => (await json(`${STAC}/catalog.json`)).latest);
const overlaps = (b, w, s, e, n) => w <= b.east && e >= b.west && s <= b.north && n >= b.south;

async function files(theme, type, b) {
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
    const opt = { file: p.file, metadata: p.metadata, compressors: COMPRESSORS, geoparquet: false, useOffsetIndex: true };
    // First the boxes only. Then the other columns for the necessary rows.
    const boxes = await parquetReadObjects({ ...opt, columns: ['bbox'], rowStart: p.row, rowEnd: p.row + p.n }), hits = [];
    boxes.forEach(({ bbox: q }, i) => { if (q && overlaps(b, q.xmin, q.ymin, q.xmax, q.ymax)) hits.push(i); });
    total += hits.length;
    if (total > max) throw new Error(`This area has too much ${what}. Zoom in to a smaller area.`);
    let out = hits.map(i => boxes[i]);
    if (hits.length && columns.length) {
      const first = hits[0], rows = await parquetReadObjects({ ...opt, columns, rowStart: p.row + first, rowEnd: p.row + hits[hits.length - 1] + 1 });
      out = hits.map(i => Object.assign(rows[i - first], boxes[i]));
    }
    onProgress(++done, parts.length, total);
    return out;
  });
  return lists.flat();
}

// Geometry in the WKB format: only lines and points are necessary.
export function wkb(bytes) {
  if (!(bytes instanceof Uint8Array)) return bytes;
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), le = d.getUint8(0) === 1, type = d.getUint32(1, le), t = type % 1000 & 0xff;
  const size = 8 * (2 + ((type & 0x80000000) || (type % 10000 >= 1000 && type < 10000) ? 1 : 0));
  if (t === 1) return { type: 'Point', coordinates: [d.getFloat64(5, le), d.getFloat64(13, le)] };
  if (t === 2) { const n = d.getUint32(5, le); return { type: 'LineString', coordinates: Array.from({ length: n }, (_, i) => [d.getFloat64(9 + i * size, le), d.getFloat64(17 + i * size, le)]) }; }
  return null;
}
