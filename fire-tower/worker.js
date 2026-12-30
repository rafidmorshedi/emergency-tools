import * as T from '../shared/terrain.js';
import { loadCanopy, tallestNear } from '../shared/canopy.js';
import { getBit, viewshed, words } from '../shared/viewshed.js';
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

// Sends the progress. Each stage has a share of the bar that is near its share of the time.
function stages(list) {
  const total = list.reduce((a, x) => a + x[1], 0);
  let last = 0;
  return (index, part, detail = '') => {
    const now = performance.now();
    if (part > 0 && part < 1 && now - last < 100) return;
    last = now;
    const before = list.slice(0, index).reduce((a, x) => a + x[1], 0);
    postMessage({ type: 'progress', step: index + 1, steps: list.length, text: list[index][0], detail, value: (before + list[index][1] * part) / total });
  };
}

async function run(s) {
  const t0 = performance.now(), grid = T.makeGrid(s.bounds, zoomFor(s.bounds, s.detail)), { w, h } = grid;
  if (w < 20 || h < 20) throw new Error('The area is too small. Zoom out, then set the area again.');
  const useMap = s.map && !s.practice;
  const list = [['Load the terrain', 1], ...(useMap ? [['Load the tree heights', 4]] : []), ['Check the view from each site', 3], ['Select the best sites', s.detail === 30 ? 3 : 5]];
  const progress = stages(list), VIEW = list.length - 2, PICK = list.length - 1;
  progress(0, 0);
  const heights = s.practice ? T.practiceHeights(grid) : await T.loadHeights(grid, (a, b) => progress(0, a / b, `${a} of ${b} tiles`));
  const land = landMask(grid, heights), landArea = area(grid, land);
  if (!landArea) throw new Error('This area contains no land above sea level. Move the map, then set the area again.');
  const isLand = (c, r) => getBit(land, w, c, r);
  const surface = heights.map(v => Math.max(v, 0)), tops = surface.slice(), near = new Uint8Array(w * h);
  let trees = null;
  if (useMap) {
    const map = await loadCanopy(grid, isLand, (a, b) => progress(1, b ? a / b : 1, `${a} of ${b} files`));
    let sum = 0, known = 0, cells = 0;
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      if (!isLand(c, r)) continue;
      const i = r * w + c;
      cells++; known += map.known[i]; sum += map.height[i]; tops[i] += map.height[i];
    }
    if (!known) throw new Error('The tree height map has no data for this area. Turn off the map, then calculate again.');
    near.set(tallestNear(grid, map.height));
    trees = { mean: sum / known, missing: 1 - known / cells };
  } else if (s.trees) {
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) if (isLand(c, r)) { tops[r * w + c] += s.trees; near[r * w + c] = s.trees; }
  }
  // A tower below the trees cannot see far. Thus, a clearing gets priority over a high point in tall forest.
  const score = heights.map((v, i) => isLand(i % w, (i - i % w) / w) ? Math.max(0.01, v + 10 * Math.min(0, s.tower - near[i] - 2)) : -1);
  const see = p => { const b = viewshed(grid, surface, tops, p.c, p.r, s); for (let i = 0; i < b.length; i++) b[i] &= land[i]; return b; };
  const sites = candidateSites(grid, score, s.count);
  const sets = sites.map((p, i) => { progress(VIEW, i / sites.length, `Site ${i + 1} of ${sites.length}`); return see(p); });
  const inside = s.fixed.map(f => T.latLonToCell(grid, f.lat, f.lon)).filter(Boolean), fixedSets = inside.map(see);
  const base = union(words(w) * h, fixedSets);
  progress(PICK, 0);
  const results = chooseSites(grid, sets, MAX_TOWERS, base, s.detail === 30 ? 1 : 4, v => progress(PICK, v, `${Math.round(v * 100)}% of the combinations checked`));
  state = { grid, sets, land, fixedSets, landArea, results };
  postMessage({
    type: 'done', landArea, baseArea: area(grid, base), bounds: grid.bounds, cell: grid.cell[h >> 1], zoom: grid.z, trees,
    sites: sites.map(p => ({ ...T.cellToLatLon(grid, p.c, p.r), ground: heights[p.r * w + p.c], trees: near[p.r * w + p.c] })),
    results, fixedOutside: s.fixed.length - inside.length, ms: performance.now() - t0
  });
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
