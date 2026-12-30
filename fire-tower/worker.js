import * as T from '../shared/terrain.js';
import { viewshed, words } from '../shared/viewshed.js';
import { area, candidateSites, chooseSites, landMask, union } from '../shared/coverage.js';

const MAX_TOWERS = 8;
let state;

onmessage = async ({ data }) => {
  try {
    if (data.type === 'run') await run(data.settings);
    else if (data.type === 'show') show(data.n);
  } catch (e) { postMessage({ type: 'error', message: e.message }); }
};

function zoomFor(bounds, detail) {
  // Zoom 12 is approximately 30 m in southern Australia. Finer tiles repeat the same source data.
  const lat = (bounds.north + bounds.south) / 2, limit = detail === 30 ? 2.6e6 : 9e5;
  let z = Math.max(6, Math.min(12, Math.round(Math.log2(T.cellSize(lat, 0) / detail))));
  for (; z > 6; z--) { const g = T.makeGrid(bounds, z); if (g.w * g.h <= limit) break; }
  return z;
}

async function run(s) {
  const t0 = performance.now(), grid = T.makeGrid(s.bounds, zoomFor(s.bounds, s.detail));
  if (grid.w < 20 || grid.h < 20) throw new Error('The area is too small. Zoom out, then set the area again.');
  let heights;
  if (s.practice) heights = T.practiceHeights(grid);
  else heights = await T.loadHeights(grid, (a, b) => postMessage({ type: 'progress', text: `Loading terrain: ${a} of ${b} tiles`, value: 0.4 * a / b }));
  const land = landMask(grid, heights), landArea = area(grid, land);
  if (!landArea) throw new Error('This area contains no land above sea level. Move the map, then set the area again.');
  const surface = heights.map(v => Math.max(v, 0));
  const see = p => { const b = viewshed(grid, surface, p.c, p.r, s); for (let i = 0; i < b.length; i++) b[i] &= land[i]; return b; };
  const sites = candidateSites(grid, heights, s.count), sets = [];
  let last = 0;
  sites.forEach((p, i) => {
    sets.push(see(p));
    if (performance.now() - last > 120) { last = performance.now(); postMessage({ type: 'progress', text: `Checking the view from site ${i + 1} of ${sites.length}`, value: 0.4 + 0.45 * i / sites.length }); }
  });
  postMessage({ type: 'progress', text: 'Selecting the best sites. This can take some seconds.', value: 0.88 });
  const fixedCells = s.fixed.map(f => T.latLonToCell(grid, f.lat, f.lon));
  const inside = fixedCells.filter(Boolean), fixedSets = inside.map(see);
  const base = union(words(grid.w) * grid.h, fixedSets);
  const results = chooseSites(grid, sets, MAX_TOWERS, base, s.detail === 30 ? 1 : 4);
  state = { grid, sets, land, fixedSets, landArea };
  postMessage({
    type: 'done', landArea, baseArea: area(grid, base), bounds: grid.bounds, cell: grid.cell[grid.h >> 1], zoom: grid.z,
    sites: sites.map(p => ({ ...T.cellToLatLon(grid, p.c, p.r), ground: heights[p.r * grid.w + p.c] })),
    results, fixedOutside: s.fixed.length - inside.length, ms: performance.now() - t0
  });
  state.results = results;
}

// Makes the coverage picture. The picture has one pixel for each terrain cell.
function show(n) {
  const { grid, sets, land, fixedSets, landArea, results } = state, W = words(grid.w);
  const list = [...fixedSets, ...results[n - 1].sites.map(i => sets[i])];
  const one = new Uint32Array(W * grid.h), two = new Uint32Array(W * grid.h);
  for (const b of list) for (let i = 0; i < one.length; i++) { two[i] |= one[i] & b[i]; one[i] |= b[i]; }
  const px = new Uint8ClampedArray(grid.w * grid.h * 4);
  for (let r = 0; r < grid.h; r++) for (let c = 0; c < grid.w; c++) {
    const i = r * W + (c >> 5), bit = 1 << (c & 31), at = (r * grid.w + c) * 4;
    if (!(land[i] & bit)) continue;
    const col = two[i] & bit ? [10, 92, 147, 140] : one[i] & bit ? [242, 178, 0, 150] : [0, 0, 0, 0];
    px.set(col, at);
  }
  postMessage({ type: 'picture', n, w: grid.w, h: grid.h, px, seen: area(grid, one) / landArea, twice: area(grid, two) / landArea }, [px.buffer]);
}
