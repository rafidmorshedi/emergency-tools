// Terrain grid from Terrarium tiles. The grid uses Web Mercator pixels.
import { decodePng } from './png.js';

export const TILE_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const TILE = 256, EARTH = 6378137, RAD = Math.PI / 180;

export const lonToX = (lon, z) => (lon + 180) / 360 * TILE * 2 ** z;
export const latToY = (lat, z) => (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2 * TILE * 2 ** z;
export const xToLon = (x, z) => x / (TILE * 2 ** z) * 360 - 180;
export const yToLat = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / (TILE * 2 ** z)))) / RAD;
// True ground size of one grid cell. Web Mercator sizes are too large away from the equator.
export const cellSize = (lat, z) => 2 * Math.PI * EARTH * Math.cos(lat * RAD) / (TILE * 2 ** z);

export function makeGrid(bounds, z) {
  const x0 = Math.floor(lonToX(bounds.west, z)), y0 = Math.floor(latToY(bounds.north, z));
  const w = Math.ceil(lonToX(bounds.east, z)) - x0, h = Math.ceil(latToY(bounds.south, z)) - y0;
  const cell = new Float64Array(h);
  for (let r = 0; r < h; r++) cell[r] = cellSize(yToLat(y0 + r + 0.5, z), z);
  return {
    z, x0, y0, w, h, cell,
    bounds: { west: xToLon(x0, z), east: xToLon(x0 + w, z), north: yToLat(y0, z), south: yToLat(y0 + h, z) }
  };
}
export const cellToLatLon = (g, c, r) => ({ lat: yToLat(g.y0 + r + 0.5, g.z), lon: xToLon(g.x0 + c + 0.5, g.z) });
export function latLonToCell(g, lat, lon) {
  const c = Math.floor(lonToX(lon, g.z)) - g.x0, r = Math.floor(latToY(lat, g.z)) - g.y0;
  return c >= 0 && r >= 0 && c < g.w && r < g.h ? { c, r } : null;
}
export const decodeHeight = (r, g, b) => r * 256 + g + b / 256 - 32768;

export function tilesFor(g) {
  const list = [];
  for (let ty = Math.floor(g.y0 / TILE); ty <= Math.floor((g.y0 + g.h - 1) / TILE); ty++)
    for (let tx = Math.floor(g.x0 / TILE); tx <= Math.floor((g.x0 + g.w - 1) / TILE); tx++) list.push({ tx, ty });
  return list;
}

// Loads all heights. One missing tile stops the calculation: a gap must not become flat ground.
export async function loadHeights(g, onProgress = () => {}, fetcher = fetch, url = TILE_URL) {
  const heights = new Float32Array(g.w * g.h), queue = tilesFor(g), total = queue.length, n = 2 ** g.z;
  let done = 0;
  const next = async () => {
    for (let t; (t = queue.shift());) {
      const src = url.replace('{z}', g.z).replace('{x}', ((t.tx % n) + n) % n).replace('{y}', t.ty);
      let img;
      for (let attempt = 0; ; attempt++) {
        try {
          const res = await fetcher(src);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          img = await decodePng(await res.arrayBuffer());
          break;
        } catch (e) {
          if (attempt === 2) throw new Error(`Terrain tile ${g.z}/${t.tx}/${t.ty} did not load (${e.message}).`);
          await new Promise(ok => setTimeout(ok, 400 * (attempt + 1)));
        }
      }
      if (img.width !== TILE || img.height !== TILE) throw new Error('A terrain tile has an unexpected size.');
      const ox = t.tx * TILE - g.x0, oy = t.ty * TILE - g.y0;
      for (let y = Math.max(0, -oy); y < TILE && y + oy < g.h; y++)
        for (let x = Math.max(0, -ox); x < TILE && x + ox < g.w; x++) {
          const i = (y * TILE + x) * 3, v = decodeHeight(img.rgb[i], img.rgb[i + 1], img.rgb[i + 2]);
          if (v < -12000 || v > 9000) throw new Error('A terrain tile contains an impossible height.');
          heights[(y + oy) * g.w + x + ox] = v;
        }
      onProgress(++done, total);
    }
  };
  await Promise.all(Array.from({ length: 6 }, next));
  return heights;
}

// Invented terrain, for practice and tests only. It is not a real place.
export function practiceHeights(g) {
  const out = new Float32Array(g.w * g.h), s = 0.03 * TILE * 2 ** g.z / 360;
  for (let r = 0; r < g.h; r++) for (let c = 0; c < g.w; c++) {
    const x = c / s, y = r / s;
    const ridge = 1 - Math.abs(Math.sin(x * 0.55 + y * 0.35 + Math.sin(y * 0.8)));
    out[r * g.w + c] = 420 * ridge * (0.6 + 0.4 * Math.sin(x * 0.9 - y * 0.4)) +
      60 * Math.sin(x * 2.3) * Math.cos(y * 2.9) + 160 - 420 * Math.max(0, (r / g.h - 0.72) * 3 + 0.25 * Math.sin(x * 0.7));
  }
  return out;
}
