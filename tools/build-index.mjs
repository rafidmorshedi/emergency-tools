// Makes index/overture.json: the name, size and location box of each Overture Maps data file that the apps use.
// The apps then find the correct files without the Overture catalogue. Run: node tools/build-index.mjs
import fs from 'node:fs';
import { parquetMetadataAsync } from '../vendor/hyparquet/hyparquet.js';
const STORE = 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/';
const TYPES = { segment: 'transportation', address: 'addresses', building: 'buildings', division: 'divisions', water: 'base' };
async function get(url, init) { for (let n = 0; ; n++) { try { const r = await fetch(url, init); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r; } catch (e) { if (n === 4) throw new Error(`${url}: ${e.message}`); await new Promise(ok => setTimeout(ok, 1000 * 2 ** n)); } } }
async function list(prefix, more = '') {
  const out = []; let token = '';
  do { const t = await (await get(`${STORE}?list-type=2&prefix=${encodeURIComponent(prefix)}${more}${token && `&continuation-token=${encodeURIComponent(token)}`}`)).text(); out.push(t); token = t.match(/<NextContinuationToken>([^<]+)/)?.[1] || ''; } while (token);
  return out.join('');
}
const releases = [...(await list('release/', '&delimiter=/')).matchAll(/<Prefix>release\/([\d-]+\.\d+)\/<\/Prefix>/g)].map(m => m[1]).sort(), release = releases.at(-1);
if (!release) throw new Error('No release found');
const index = { release, made: new Date().toISOString().slice(0, 10), types: {} };
for (const [type, theme] of Object.entries(TYPES)) {
  const prefix = `release/${release}/theme=${theme}/type=${type}/`, files = [...(await list(prefix)).matchAll(/<Key>([^<]+\.parquet)<\/Key>.*?<Size>(\d+)<\/Size>/gs)].map(m => [m[1], Number(m[2])]), rows = [];
  if (!files.length) throw new Error(`No files for ${type}`);
  const todo = files.slice();
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let f; (f = todo.shift());) {
      const [key, size] = f, meta = await parquetMetadataAsync({ byteLength: size, slice: async (a, b = size) => (await get(STORE + key, { headers: { Range: `bytes=${a}-${b - 1}` } })).arrayBuffer() }, { geoparquet: false });
      const box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const g of meta.row_groups) for (const [i, k, m] of [[0, 'xmin', 'min'], [1, 'ymin', 'min'], [2, 'xmax', 'max'], [3, 'ymax', 'max']]) {
        const s = g.columns.find(c => c.meta_data.path_in_schema.join('.') === `bbox.${k}`)?.meta_data.statistics, v = s?.[`${m}_value`] ?? s?.[m] ?? [-180, -90, 180, 90][i];
        box[i] = Math[m](box[i], v);
      }
      rows.push([key.slice(prefix.length), size, ...box.map((v, i) => +(i < 2 ? Math.floor(v * 1e3) : Math.ceil(v * 1e3)) / 1e3)]);
    }
  }));
  index.types[type] = { path: `theme=${theme}/type=${type}/`, files: rows.sort((a, b) => (a[0] < b[0] ? -1 : 1)) };
  console.log(type, rows.length, 'files');
}
fs.mkdirSync(new URL('../index/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../index/overture.json', import.meta.url), `${JSON.stringify(index).replace(/\],\[/g, '],\n[')}\n`);
console.log('Release', release);
