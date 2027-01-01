import * as T from '../shared/terrain.js';
import { loadCanopy } from '../shared/canopy.js';
import { landMask } from '../shared/coverage.js';
import { getBit } from '../shared/viewshed.js';
import { SPEED, buildNetwork } from '../shared/network.js';
import { MODELS, driveTimes, lineCells, lookUp, polygonCells, speedTable, steepness, walkTimes } from '../shared/walk.js';
import { areaTeams, effortMap, outlines, pathTeams, probability, segments } from './search.js';

let site, shown;
const say = (text, detail, value) => postMessage({ type: 'progress', text, detail, value });
onmessage = async ({ data }) => {
  try { if (data.type === 'load') await load(data); else if (data.type === 'plan') plan(data.settings); else if (data.type === 'picture') picture(data.what, data.n); } catch (e) { postMessage({ type: 'error', message: e.message }); }
};

// ---- The ground ----
async function load({ bounds, roads, water, trees }) {
  const mid = (bounds.north + bounds.south) / 2;
  let z = Math.max(9, Math.min(13, Math.round(Math.log2(T.cellSize(mid, 0) / 25)))), g;
  for (; ; z--) { g = T.makeGrid(bounds, z); if (g.w * g.h <= 7e5 || z <= 9) break; }
  say('Step 2 of 4: Load the terrain', '', 0.35);
  const heights = await T.loadHeights(g, (a, b) => say('', `${a} of ${b} tiles`, 0.35 + 0.12 * a / b)), n = g.w * g.h, { w, h } = g;
  const sea = landMask(g, heights), dry = i => getBit(sea, w, i % w, Math.floor(i / w)), forest = new Uint8Array(n);
  let treeMap = false;
  if (trees === 'map') {
    say('Step 3 of 4: Load the tree map', '', 0.48);
    const m = await loadCanopy(g, (c, r) => getBit(sea, w, c, r), (a, b) => say('', `${a} of ${b} files`, 0.48 + 0.2 * (b ? a / b : 1)));
    for (let i = 0; i < n; i++) { forest[i] = m.known[i] && m.height[i] >= 3 ? 1 : 0; if (m.known[i]) treeMap = true; }
    if (!treeMap) throw new Error('The tree map has no data for this area. Change "Plants on the ground" in the settings, then try again.');
  } else if (trees === 'forest') forest.fill(1);
  const toCell = ([lon, lat]) => [T.lonToX(lon, z) - g.x0, T.latToY(lat, z) - g.y0], hill = steepness(g, heights), wet = new Uint8Array(n), line = new Uint8Array(n), path = new Uint8Array(n), drive = new Float32Array(n);
  for (const x of water) {
    const { type, coordinates: c } = x.geometry;
    if (type === 'Polygon') polygonCells(toCell, c, w, h, i => { wet[i] = 1; });
    else if (type === 'MultiPolygon') for (const p of c) polygonCells(toCell, p, w, h, i => { wet[i] = 1; });
    else if (['stream', 'river', 'canal'].includes(x.subtype)) for (const l of type === 'LineString' ? [c] : c) lineCells(toCell, l, w, h, i => { line[i] = 2; });
  }
  for (const r of roads) lineCells(toCell, r.line, w, h, i => { path[i] = 1; line[i] = 1; if (r.drive) drive[i] = Math.max(drive[i], SPEED[r.cls] * 0.8); });
  const kind = new Uint8Array(n); let steep = 0, wetCells = 0;
  for (let i = 0; i < n; i++) { if (path[i]) kind[i] = 2; else if (!dry(i) || wet[i]) wetCells++; else if (hill[i] > 45) steep++; else kind[i] = 1; if (!kind[i]) line[i] = 0; }
  const net = buildNetwork({ roads }, g.bounds, { tracks: true });
  site = { g, heights, hill, kind, line, forest, drive, net, toCell, treeMap };
  postMessage({ type: 'loaded', bounds: g.bounds, cell: g.cell[h >> 1], steep: steep / n, water: wetCells / n, paths: net.edges.reduce((s, e) => s + e.len, 0) / 1000 });
}
// The nearest cell that `good` accepts, to a maximum of `reach` metres.
function nearest(p, good, reach) {
  const { g } = site, [x, y] = site.toCell([p.lon, p.lat]), c = Math.floor(x), r = Math.floor(y), m = Math.ceil(reach / g.cell[g.h >> 1]);
  let best = -1, far = Infinity;
  for (let b = Math.max(0, r - m); b <= Math.min(g.h - 1, r + m); b++) for (let a = Math.max(0, c - m); a <= Math.min(g.w - 1, c + m); a++) { const d = Math.hypot(a - c, b - r), i = b * g.w + a; if (d <= m && d < far && good(i)) { far = d; best = i; } }
  return best;
}
const place = i => { const c = i % site.g.w; return T.cellToLatLon(site.g, c, (i - c) / site.g.w); };

// ---- The plan ----
function plan(s) {
  const t0 = performance.now(), { g, heights, hill, kind, line, forest, drive, net } = site, n = g.w * g.h;
  say('Step 4 of 4: Calculate the walking times', '', 0.7);
  const start = nearest(s.start, i => kind[i], 300);
  if (start < 0) throw new Error('The last known point is in water or outside the map. Move it, then try again.');
  const ease = Float32Array.from(forest, f => (f ? s.forestSpeed / 100 : 1)), ground = { z: heights, hill, kind, ease }, table = speedTable(s.rule);
  const person = walkTimes(g, ground, [[start, 0]], table, s.pace / 100), flat = MODELS[s.rule](0, 0, false) * s.pace / 100;
  say('Step 4 of 4: Calculate the probability', '', 0.78);
  const prob = probability(g, kind, line, person, { start, distances: s.distances, hours: s.hours, near: s.near / 100, flat });
  if (!(prob.onMap > 0)) throw new Error('The person cannot go to any place on this map. Check the last known point and the time.');
  // The base: the point that the user selected, or the nearest road.
  const canDrive = i => drive[i] > 0, far = Math.max(g.w, g.h) * g.cell[g.h >> 1];
  let base = s.base ? nearest(s.base, s.vehicles ? canDrive : i => kind[i], 1000) : nearest(s.start, canDrive, far);
  if (base < 0) base = s.base ? nearest(s.base, i => kind[i], 1000) : start;
  if (base < 0) throw new Error('The team base is in water or outside the map. Move it, then try again.');
  const road = s.vehicles && drive[base] ? driveTimes(g, drive, base) : null, from = [[base, 0]];
  if (road) for (let i = 0; i < n; i++) if (road[i] < s.shift / 2) from.push([i, road[i]]);
  const team = walkTimes(g, ground, from, table, s.teamPace / 100, s.shift);
  // Search speed: the speed on open flat ground, made slower by the slope and the plants.
  say('Step 4 of 4: Make the search segments', '', 0.84);
  const level = lookUp(table, 0, 0, false), factor = { high: 1.8, medium: 1.6, low: 1.1 }[s.visible];
  const speed = Float32Array.from(ease, (e, i) => Math.max(0.05, s.sweepSpeed * e * (lookUp(table, hill[i] / 2, hill[i], false) + lookUp(table, -hill[i] / 2, hill[i], false)) / 2 / level));
  const width = Float32Array.from(forest, f => factor * (f ? s.seeForest : s.seeOpen)), effort = effortMap(g, kind, speed, width);
  // Path teams first: they are quick, and many people are near a path.
  let routes = [], left = prob.p;
  if (s.pathTeams) {
    const graph = pathGraph(net, table, s.teamPace / 100 * 0.7), at = nearestNode(net, place(base));
    if (at >= 0) { const r = pathTeams(graph, prob.p, factor * s.seeForest, g, at, s.pathTeams, s.shift); left = r.left; routes = r.routes.map(x => ({ hours: x.hours, gain: x.gain, km: x.km, names: names(net, x.steps), line: x.steps.flatMap(([id, out], i) => { const l = out ? net.edges[id].line : net.edges[id].line.slice().reverse(); return i ? l.slice(1) : l; }) })); }
  }
  // A team must be able to walk to its segment, search it and return in one shift.
  const target = s.people * Math.max(1, s.shift * 0.75), most = Math.max(40, Math.min(250, s.areaTeams * s.shifts * 4));
  const cut = segments(g, left, effort, line, target, most), shape = outlines(g, cut.label, cut.count);
  const list = Array.from({ length: cut.count }, (_, k) => ({ k, poa: 0, first: 0, effort: cut.loads[k], reach: Infinity, km2: 0, forest: 0, hill: 0, cells: 0, x: 0, y: 0 }));
  let covered = 0;
  for (let i = 0; i < n; i++) { const k = cut.label[i]; if (k < 0) continue; const x = list[k], c = i % g.w, r = (i - c) / g.w; x.poa += left[i]; x.first += prob.p[i]; covered += prob.p[i]; x.reach = Math.min(x.reach, team[i]); x.km2 += (g.cell[r] / 1000) ** 2; x.forest += forest[i]; x.hill += hill[i]; x.cells++; x.x += c; x.y += r; }
  const done = areaTeams(list, { teams: s.areaTeams, people: s.people, hours: s.shift, shifts: s.shifts });
  const ll = ([x, y]) => [T.xToLon(g.x0 + x, g.z), T.yToLat(g.y0 + y, g.z)], rank = new Map(); let next = 1;
  for (const sh of done.shifts) for (const t of sh.tasks) if (!rank.has(t.k)) rank.set(t.k, next++);
  for (const x of list.slice().sort((a, b) => b.poa - a.poa)) if (!rank.has(x.k)) rank.set(x.k, next++);
  // The mean sweep width gives the distance between the searchers.
  const wide = list.map(() => 0); for (let i = 0; i < n; i++) if (cut.label[i] >= 0) wide[cut.label[i]] += width[i];
  const segs = list.map(x => ({ id: rank.get(x.k), poa: x.first, effort: x.effort, reach: x.reach, km2: x.km2, forest: x.forest / x.cells, hill: x.hill / x.cells, width: wide[x.k] / x.cells, rings: shape[x.k].map(r => r.map(ll)), centre: inside(cut.label, x) }));
  function inside(label, x) { let best = -1, d0 = Infinity; const cx = x.x / x.cells, cy = x.y / x.cells; for (let r = Math.max(0, Math.floor(cy) - 40); r < Math.min(g.h, cy + 40); r++) for (let c = Math.max(0, Math.floor(cx) - 40); c < Math.min(g.w, cx + 40); c++) if (label[r * g.w + c] === x.k) { const d = (c - cx) ** 2 + (r - cy) ** 2; if (d < d0) { d0 = d; best = r * g.w + c; } } return best < 0 ? null : place(best); }
  const shifts = done.shifts.map(sh => ({ gain: sh.gain, tasks: sh.tasks.map(t => ({ id: rank.get(t.k), time: t.time, coverage: t.coverage, pod: t.pod, gain: t.gain, before: t.before, reach: list[t.k].reach, spacing: segs[t.k].width / Math.max(t.coverage, 0.2) })) }));
  const reachable = person.reduce((s2, t, i) => s2 + (t <= s.hours ? (g.cell[Math.floor(i / g.w)] / 1000) ** 2 : 0), 0);
  shown = { p: prob.p, person, team, hours: s.hours, shift: s.shift };
  say('', '', 1);
  postMessage({ type: 'plan', start: place(start), base: place(base), segs: segs.sort((a, b) => a.id - b.id), shifts, routes, pathGain: routes.reduce((a, r) => a + r.gain, 0), onMap: prob.onMap, covered, reachable, unreachable: prob.unreachable, far: list.filter(x => s.shift - 2 * x.reach < 1).length, bounds: g.bounds, cell: g.cell[g.h >> 1], zoom: g.z, treeMap: site.treeMap, ms: performance.now() - t0 });
}
function pathGraph(net, table, pace) {
  const { g, heights, toCell } = site, size = g.cell[g.h >> 1] / 1000, edges = net.edges.map(e => {
    const cells = new Set(), pts = []; lineCells(toCell, e.line, g.w, g.h, i => cells.add(i));
    // Heights at points that are two cells apart. Shorter steps show errors of the terrain data as steep slopes.
    const steps = Math.max(1, Math.round(e.len / 1000 / size / 2)); let k = 0;
    for (let i = 0; i <= steps; i++) { const d = e.len * i / steps; while (k < e.cum.length - 2 && e.cum[k + 1] < d) k++; const f = (d - e.cum[k]) / Math.max(1e-9, e.cum[k + 1] - e.cum[k]), a = e.line[k], b = e.line[k + 1], [x, y] = toCell([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]); pts.push(heights[Math.max(0, Math.min(g.h - 1, Math.floor(y))) * g.w + Math.max(0, Math.min(g.w - 1, Math.floor(x)))]); }
    const d = e.len / steps; let ab = 0, ba = 0;
    for (let i = 1; i < pts.length; i++) { const way = Math.atan((pts[i] - pts[i - 1]) / Math.max(1, d)) * 180 / Math.PI, t = s => d / 1000 / lookUp(table, s, Math.abs(way), true) / pace; ab += t(way); ba += t(-way); }
    return { a: e.a, b: e.b, ab, ba, km: e.len / 1000, cells: [...cells], size };
  });
  return { nodes: net.nodes, edges, links: net.nodes.map(x => x.edges) };
}
function nearestNode(net, p) { let best = -1, far = 0.02; net.nodes.forEach((n, i) => { const d = Math.hypot((n.lon - p.lon) * Math.cos(p.lat * Math.PI / 180), n.lat - p.lat); if (d < far && n.edges.length) { far = d; best = i; } }); return best; }
function names(net, steps) { const m = new Map(); for (const [id] of steps) { const e = net.edges[id]; if (e.name !== 'Unnamed') m.set(e.name, (m.get(e.name) || 0) + e.len); } return [...m].sort((a, b) => b[1] - a[1]).slice(0, 4).map(x => x[0]); }

// ---- Pictures for the map ----
const HEAT = [[122, 16, 20, 205], [206, 70, 26, 180], [240, 150, 36, 150], [250, 212, 110, 110]], TIME = [[20, 74, 122, 150], [44, 118, 168, 140], [98, 164, 200, 130], [160, 204, 222, 115], [212, 232, 238, 95]];
function picture(what, n) {
  const { g } = site, size = g.w * g.h, px = new Uint8ClampedArray(size * 4); let key = [];
  if (what === 'probability') {
    // The smallest area that contains 25, 50, 75 and 95% of the probability.
    const order = []; for (let i = 0; i < size; i++) if (shown.p[i] > 0) order.push(i);
    order.sort((a, b) => shown.p[b] - shown.p[a]); const all = order.reduce((s, i) => s + shown.p[i], 0); let sum = 0;
    for (const i of order) { const band = sum < 0.25 * all ? 0 : sum < 0.5 * all ? 1 : sum < 0.75 * all ? 2 : sum < 0.95 * all ? 3 : -1; if (band < 0) break; px.set(HEAT[band], i * 4); sum += shown.p[i]; }
    key = HEAT.map((c, i) => [c, ['25%', '50%', '75%', '95%'][i]]);
  } else {
    const t = what === 'person' ? shown.person : shown.team, end = what === 'person' ? shown.hours : shown.shift / 2, step = end / 5;
    for (let i = 0; i < size; i++) { const k = Math.floor(t[i] / step); if (k < 5) px.set(TIME[k], i * 4); }
    key = TIME.map((c, i) => [c, `${+((i + 1) * step).toFixed(1)} h`]);
  }
  postMessage({ type: 'picture', n, what, w: g.w, h: g.h, px, key, bounds: g.bounds }, [px.buffer]);
}
