// Choice of sites: maximum covering location problem.
import { words } from './viewshed.js';

// Land is above sea level. The terrain tiles contain small false waves in the sea near cliffs.
// Thus, a separate patch is water if no part of it reaches 5 m and it is less than 5% of the land.
export function landMask(grid, heights) {
  const { w, h } = grid, W = words(w), bits = new Uint32Array(W * h), seen = new Uint8Array(w * h);
  let land = 0;
  for (const v of heights) if (v > 0) land++;
  const patch = new Int32Array(land);
  for (let start = 0; start < heights.length; start++) {
    if (seen[start] || !(heights[start] > 0)) continue;
    let n = 0, top = 0;
    patch[n++] = start; seen[start] = 1;
    for (let k = 0; k < n; k++) {
      const i = patch[k], c = i % w;
      if (heights[i] > top) top = heights[i];
      const visit = j => { if (!seen[j] && heights[j] > 0) { seen[j] = 1; patch[n++] = j; } };
      if (c > 0) visit(i - 1);
      if (c < w - 1) visit(i + 1);
      if (i >= w) visit(i - w);
      if (i + w < heights.length) visit(i + w);
    }
    if (top < 5 && n < 0.05 * land) continue;
    for (let k = 0; k < n; k++) { const c = patch[k] % w; bits[(patch[k] - c) / w * W + (c >> 5)] |= 1 << (c & 31); }
  }
  return bits;
}
const popcount = v => {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
};
// Area in square metres of the cells in `bits` that are not in `covered`.
export function area(grid, bits, covered) {
  const W = words(grid.w);
  let sum = 0;
  for (let r = 0, i = 0; r < grid.h; r++) {
    let n = 0;
    for (const end = i + W; i < end; i++) {
      const v = covered ? bits[i] & ~covered[i] : bits[i];
      if (v) n += popcount(v);
    }
    sum += n * grid.cell[r] ** 2;
  }
  return sum;
}
export const union = (size, list) => {
  const out = new Uint32Array(size);
  for (const b of list) for (let i = 0; i < size; i++) out[i] |= b[i];
  return out;
};

// High points that are spread across the land. Each block gives its highest point, which then
// moves uphill for a maximum of half a block. The limit keeps useful points along a long ridge.
export function candidateSites(grid, heights, count) {
  // Sites that are too near each other are removed, so ask for more until the number is near `count`.
  let best = [];
  for (let ask = count, i = 0; i < 5; i++) {
    const sites = sitesFromBlocks(grid, heights, ask);
    if (Math.abs(sites.length - count) < Math.abs(best.length - count)) best = sites;
    if (!sites.length || sites.length >= 0.9 * count) break;
    ask = Math.round(ask * Math.min(2, count / sites.length));
  }
  return best;
}
function sitesFromBlocks(grid, heights, count) {
  const { w, h } = grid;
  let land = 0;
  for (const v of heights) if (v > 0) land++;
  if (!land) return [];
  const side = Math.max(2, Math.sqrt(land / count)), found = [];
  const nx = Math.ceil(w / side), ny = Math.ceil(h / side);
  for (let by = 0; by < ny; by++) for (let bx = 0; bx < nx; bx++) {
    let best = -1, top = 0;
    for (let r = Math.floor(by * side); r < Math.min(h, (by + 1) * side); r++)
      for (let c = Math.floor(bx * side); c < Math.min(w, (bx + 1) * side); c++)
        if (heights[r * w + c] > top) { top = heights[r * w + c]; best = r * w + c; }
    if (best < 0) continue;
    for (let moved = true, step = 0; moved && step < side / 4; step++) {
      moved = false;
      const c0 = best % w, r0 = (best - c0) / w;
      for (let r = Math.max(0, r0 - 2); r <= Math.min(h - 1, r0 + 2); r++)
        for (let c = Math.max(0, c0 - 2); c <= Math.min(w - 1, c0 + 2); c++)
          if (heights[r * w + c] > heights[best]) { best = r * w + c; moved = true; }
    }
    found.push(best);
  }
  const kept = [], gap = (side * 0.4) ** 2;
  for (const i of [...new Set(found)].sort((a, b) => heights[b] - heights[a])) {
    const c = i % w, r = (i - c) / w;
    if (kept.every(k => (k.c - c) ** 2 + (k.r - r) ** 2 >= gap)) kept.push({ c, r });
  }
  return kept;
}

// For each number of towers from 1 to max: add the best site, then exchange single sites
// while this gives more coverage. It repeats this from `starts` random choices. `upper` is a limit that no choice from these sites can exceed.
export function chooseSites(grid, sets, max, fixed, starts = 4, onProgress = () => {}) {
  const size = words(grid.w) * grid.h, base = fixed || new Uint32Array(size), baseArea = area(grid, base);
  const results = [], bounds = [];
  let chosen = [];
  const gains = covered => sets.map(s => area(grid, s, covered));
  const argmax = (g, skip) => g.reduce((b, v, i) => skip.includes(i) || (b >= 0 && g[b] >= v) ? b : i, -1);
  const addBound = (covered, g) => bounds.push({ base: area(grid, covered), g: Float64Array.from(g).sort().reverse() });
  // Exchanges one site at a time until no exchange helps.
  const improve = start => {
    let set = start;
    for (let pass = 0, better = true; better && pass < 6; pass++) {
      better = false;
      for (let k = 0; k < set.length; k++) {
        const rest = set.filter((_, i) => i !== k);
        const g = gains(union(size, [base, ...rest.map(i => sets[i])])), b = argmax(g, rest);
        if (g[b] > g[set[k]] * (1 + 1e-9)) { set = [...rest, b]; better = true; }
      }
    }
    return { set, area: area(grid, union(size, [base, ...set.map(i => sets[i])])) };
  };
  // Fixed seed: the same input always gives the same result.
  let seed = 12345;
  const random = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
  const count = Math.min(max, sets.length);
  let work = 0;
  const allWork = (starts + 1) * count * (count + 1) / 2;
  for (let p = 1; p <= count; p++) {
    const covered = union(size, [base, ...chosen.map(i => sets[i])]);
    const g = gains(covered);
    addBound(covered, g);
    let best = improve([...chosen, argmax(g, chosen)]);
    onProgress((work += p) / allWork);
    // Other start points, because exchanges of one site can stop at a weaker result.
    for (let s = 0; p > 1 && s < starts; s++) {
      const pick = new Set();
      while (pick.size < p) pick.add(random(sets.length));
      const other = improve([...pick]);
      if (other.area > best.area * (1 + 1e-9)) best = other;
      onProgress((work += p) / allWork);
    }
    chosen = best.set;
    // Put the sites in order of the coverage that each one adds.
    const order = [], added = [];
    let cov = base.slice(), left = [...chosen];
    while (left.length) {
      const g3 = left.map(i => area(grid, sets[i], cov)), b = g3.indexOf(Math.max(...g3));
      order.push(left[b]); added.push(g3[b]);
      cov = union(size, [cov, sets[left[b]]]);
      left.splice(b, 1);
    }
    chosen = order;
    const total = baseArea + added.reduce((a, b) => a + b, 0);
    let upper = Infinity;
    for (const bd of bounds) {
      let u = bd.base;
      for (let i = 0; i < p && i < bd.g.length; i++) u += bd.g[i];
      upper = Math.min(upper, u);
    }
    results.push({ sites: [...chosen], added, area: total, upper: Math.max(upper, total) });
  }
  return results;
}
