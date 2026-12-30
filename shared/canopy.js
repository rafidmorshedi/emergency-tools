// Tree heights from the Meta and WRI Canopy Height Map, version 2 (CC BY 4.0).
// Source Cooperative supplies a copy that a browser can read. Each file covers one zoom 10 tile.
// Its smaller copies have 512, 1024 ... pixels, which agree exactly with zoom 11, 12 ... terrain cells.
export const CANOPY_URL = 'https://data.source.coop/tge-labs/meta-chm-v2/chm/{q}.tif';
const FILE_ZOOM = 10;

export function quadkey(x, y, z) {
  let q = '';
  for (let i = z - 1; i >= 0; i--) q += ((x >> i) & 1) + 2 * ((y >> i) & 1);
  return q;
}
async function openFile(url) {
  // Check first, because a file that does not exist is different from a failed connection.
  const res = await fetch(url, { headers: { Range: 'bytes=0-0' } });
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await import('../vendor/geotiff/geotiff.js');
  return globalThis.GeoTIFF.fromUrl(url);
}

// Gives { height, known } for each cell. Files with no land are not loaded. `known` is 0 where the map has no data.
export async function loadCanopy(g, isLand, onProgress = () => {}, open = openFile) {
  const size = 256 * 2 ** (g.z - FILE_ZOOM), height = new Uint8Array(g.w * g.h), known = new Uint8Array(g.w * g.h);
  const width = Math.max(512, size), step = width / size, files = [];
  for (let ty = Math.floor(g.y0 / size); ty <= Math.floor((g.y0 + g.h - 1) / size); ty++)
    for (let tx = Math.floor(g.x0 / size); tx <= Math.floor((g.x0 + g.w - 1) / size); tx++) {
      const c0 = Math.max(0, tx * size - g.x0), r0 = Math.max(0, ty * size - g.y0);
      const f = { tx, ty, c0, r0, c1: Math.min(g.w, (tx + 1) * size - g.x0), r1: Math.min(g.h, (ty + 1) * size - g.y0) };
      let land = false;
      for (let r = f.r0; r < f.r1 && !land; r++) for (let c = f.c0; c < f.c1 && !land; c++) land = isLand(c, r);
      if (land) files.push(f);
    }
  const total = files.length;
  let done = 0;
  onProgress(0, total);
  const next = async () => {
    for (let f; (f = files.shift());) {
      const url = CANOPY_URL.replace('{q}', quadkey(f.tx, f.ty, FILE_ZOOM));
      for (let attempt = 0; ; attempt++) {
        try { await readFile(f, await open(url)); break; } catch (e) {
          if (attempt === 2) throw new Error(`The tree height map did not load (${e.message}). Try again, or calculate without the map.`);
          await new Promise(ok => setTimeout(ok, 500 * (attempt + 1)));
        }
      }
      onProgress(++done, total);
    }
  };
  async function readFile(f, tif) {
    if (!tif) return;
    let data, mask;
    for (let i = 0, n = await tif.getImageCount(); i < n; i++) {
      const im = await tif.getImage(i);
      if (im.getWidth() !== width) continue;
      if (im.getBitsPerSample() === 1) mask = im; else data = im;
    }
    if (!data) throw new Error('the file has an unexpected structure');
    const x = f.c0 + g.x0 - f.tx * size, y = f.r0 + g.y0 - f.ty * size, w = f.c1 - f.c0, h = f.r1 - f.r0;
    const window = [x * step, y * step, (x + w) * step, (y + h) * step];
    const [v] = await data.readRasters({ window }), m = mask ? (await mask.readRasters({ window }))[0] : null;
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      let sum = 0, n = 0;
      for (let b = 0; b < step; b++) for (let a = 0; a < step; a++) {
        const i = (r * step + b) * w * step + c * step + a;
        if (!m || m[i]) { sum += v[i]; n++; }
      }
      if (n) { const at = (r + f.r0) * g.w + c + f.c0; height[at] = Math.round(sum / n); known[at] = 1; }
    }
  }
  await Promise.all(Array.from({ length: 4 }, next));
  return { height, known };
}

// Highest trees in the cells near each cell.
export function tallestNear(g, height, reach = 1) {
  const out = new Uint8Array(height.length);
  for (let r = 0; r < g.h; r++) for (let c = 0; c < g.w; c++) {
    let m = 0;
    for (let y = Math.max(0, r - reach); y <= Math.min(g.h - 1, r + reach); y++)
      for (let x = Math.max(0, c - reach); x <= Math.min(g.w - 1, c + reach); x++) if (height[y * g.w + x] > m) m = height[y * g.w + x];
    out[r * g.w + c] = m;
  }
  return out;
}
