// Search planning: where the person possibly is, search segments of a practical size, and tasks for the teams.
import { FastHeap } from '../shared/heap.js';

// ---- Probability ----
// Share of earlier cases that were found inside a distance. d: km for 25, 50, 75 and 95%.
// Between the known points, the share changes evenly with the logarithm of the distance.
export function shareInside(d, km) {
  const [a, b, c, e] = d, p = [[a, 0.25], [b, 0.5], [c, 0.75], [e, 0.95], [e * 1.6, 1]];
  if (km <= a) return 0.25 * (km / a) ** 2 * 0.5 + 0.25 * (km / a) * 0.5;
  for (let i = 1; i < 5; i++) if (km <= p[i][0]) return p[i - 1][1] + (p[i][1] - p[i - 1][1]) * Math.log(km / p[i - 1][0]) / Math.log(p[i][0] / p[i - 1][0]);
  return 1;
}
// Gives the probability in each cell. s: { start: cell, distances, hours, near: share near paths and streams, flat: km/h on open flat ground }
// The distance statistics decide how much probability each ring has. Inside a ring, the walking time decides:
// a place that is quick to reach gets more, and a place that the person could not reach gets nothing.
export function probability(g, kind, line, time, s) {
  const { w, h, cell } = g, n = w * h, out = new Float32Array(n), sc = s.start % w, sr = (s.start - sc) / w, size = cell[sr] / 1000, end = s.distances[3] * 1.6;
  // Ring limits with equal probability in each ring, but never thinner than one cell.
  const RINGS = 50, limits = [0];
  for (let i = 1, lo = 0; i <= RINGS; i++) {
    let a = lo, b = end;
    for (let k = 0; k < 40; k++) { const m = (a + b) / 2; if (shareInside(s.distances, m) < i / RINGS) a = m; else b = m; }
    if (b - limits[limits.length - 1] >= size) limits.push(b);
    lo = b;
  }
  limits[limits.length - 1] = end;
  const R = limits.length - 1, ring = new Int16Array(n).fill(-1), sum = [new Float64Array(R), new Float64Array(R)], area = new Float64Array(R), weight = new Float32Array(n);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const i = r * w + c, km = Math.hypot(c - sc, r - sr) * size;
    if (km > end) continue;
    let lo = 0, hi = R - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (km > limits[m + 1]) lo = m + 1; else hi = m; }
    ring[i] = lo; area[lo] += size * size;
    if (!kind[i] || !(time[i] <= s.hours)) continue;
    const slow = Math.max(0.5, time[i] / (Math.max(km, size / 2) / s.flat)); // 1 = as quick as flat open ground
    weight[i] = 1 / slow ** 2;
    sum[line[i] ? 1 : 0][lo] += weight[i];
  }
  let total = 0, lost = 0;
  for (let k = 0; k < R; k++) {
    // Only the part of the ring that is on the map gets probability here.
    const share = shareInside(s.distances, limits[k + 1]) - shareInside(s.distances, limits[k]), full = Math.PI * (limits[k + 1] ** 2 - limits[k] ** 2), mass = share * Math.min(1, area[k] / full * (k < 3 ? 1.2 : 1.02));
    const [open, near] = [sum[0][k], sum[1][k]];
    if (open + near === 0) { lost += mass; sum[0][k] = sum[1][k] = 0; continue; }
    const a = near ? (open ? s.near : 1) : 0;
    sum[1][k] = near ? mass * a / near : 0; sum[0][k] = open ? mass * (1 - a) / open : 0;
    total += mass;
  }
  // Rings that the person could not reach: their part goes to the other rings in proportion.
  const scale = total ? (total + lost) / total : 0;
  for (let i = 0; i < n; i++) if (weight[i]) out[i] = weight[i] * sum[line[i] ? 1 : 0][ring[i]] * scale;
  return { p: out, onMap: total + lost, unreachable: lost };
}

// ---- Effort ----
// Person-hours to search each cell one time with coverage 1 (POD 63%). width: metres that one searcher sweeps.
export function effortMap(g, kind, speed, width) {
  const out = new Float32Array(g.w * g.h);
  for (let r = 0; r < g.h; r++) { const km2 = (g.cell[r] / 1000) ** 2; for (let c = 0; c < g.w; c++) { const i = r * g.w + c; if (kind[i]) out[i] = km2 / (speed[i] * width[i] / 1000); } }
  return out;
}
export const pod = coverage => 1 - Math.exp(-coverage);

function blur(src, w, h, radius) {
  let a = Float64Array.from(src), b = new Float64Array(a.length);
  for (let pass = 0; pass < 2; pass++) {
    for (let r = 0; r < h; r++) { let s = 0; for (let c = -radius; c < w; c++) { if (c + radius < w) s += a[r * w + c + radius]; if (c - radius - 1 >= 0) s -= a[r * w + c - radius - 1]; if (c >= 0) b[r * w + c] = s; } }
    for (let c = 0; c < w; c++) { let s = 0; for (let r = -radius; r < h; r++) { if (r + radius < h) s += b[(r + radius) * w + c]; if (r - radius - 1 >= 0) s -= b[(r - radius - 1) * w + c]; if (r >= 0) a[r * w + c] = s; } }
  }
  return a;
}

// ---- Segments ----
// Divides the most important ground into segments. One segment has `target` person-hours of work, so steep or thick
// ground gives smaller segments. The edges follow paths and streams where possible, because teams can find those.
export function segments(g, p, effort, line, target, most) {
  const { w, h } = g, n = w * h;
  let cells = 0, work = 0; for (let i = 0; i < n; i++) if (effort[i]) { cells++; work += effort[i]; }
  const perSegment = Math.max(9, target / (work / cells)), radius = Math.max(1, Math.round(Math.sqrt(perSegment) / 4));
  const smooth = blur(p, w, h, radius), order = [];
  for (let i = 0; i < n; i++) if (effort[i] && smooth[i] > 1e-12) order.push(i);
  order.sort((a, b) => smooth[b] - smooth[a]);
  let inside = new Uint8Array(n), sum = 0, got = 0; const all = p.reduce((a, b) => a + b, 0);
  for (const i of order) { if (sum >= most * target || got > 0.97 * all) break; inside[i] = 1; sum += effort[i]; got += p[i]; }
  // Make the outline even.
  for (let pass = 0; pass < 2; pass++) { const q = blur(inside, w, h, 1), next = new Uint8Array(n); for (let i = 0; i < n; i++) next[i] = effort[i] && q[i] >= 40 ? 1 : 0; inside = next; }
  // Parts that do not touch each other get their own segments.
  const label = new Int32Array(n).fill(-1), seeds = [], stack = [];
  const seen = new Uint8Array(n), NEAR = [1, -1, w, -w], touch = (i, f) => { const c = i % w; if (c + 1 < w) f(i + 1); if (c) f(i - 1); if (i + w < n) f(i + w); if (i >= w) f(i - w); };
  for (let i = 0; i < n; i++) {
    if (!inside[i] || seen[i]) continue;
    const part = []; stack.push(i); seen[i] = 1;
    while (stack.length) { const j = stack.pop(); part.push(j); touch(j, m => { if (inside[m] && !seen[m]) { seen[m] = 1; stack.push(m); } }); }
    const e = part.reduce((s, j) => s + effort[j], 0);
    if (e < 0.25 * target) { for (const j of part) inside[j] = 0; continue; }
    split(part, Math.max(1, Math.round(e / target)));
  }
  // First division: cut each part again and again into halves with equal work.
  function split(part, k) {
    if (k <= 1) { seeds.push(centre(part)); return; }
    let c0 = w, c1 = 0, r0 = h, r1 = 0; for (const i of part) { const c = i % w, r = (i - c) / w; c0 = Math.min(c0, c); c1 = Math.max(c1, c); r0 = Math.min(r0, r); r1 = Math.max(r1, r); }
    const key = c1 - c0 > r1 - r0 ? i => i % w : i => Math.floor(i / w), list = part.slice().sort((a, b) => key(a) - key(b)), half = k >> 1, e = list.reduce((s, i) => s + effort[i], 0) * half / k;
    let s = 0, cut = 0; while (cut < list.length - 1 && s < e) s += effort[list[cut++]];
    split(list.slice(0, Math.max(1, cut)), half); split(list.slice(Math.max(1, cut)), k - half);
  }
  function centre(part) {
    let x = 0, y = 0, e = 0; for (const i of part) { const c = i % w; x += c * effort[i]; y += (i - c) / w * effort[i]; e += effort[i]; }
    x /= e; y /= e; let best = part[0], far = Infinity;
    for (const i of part) { const c = i % w, d = (c - x) ** 2 + ((i - c) / w - y) ** 2; if (d < far) { far = d; best = i; } }
    return best;
  }
  const K = seeds.length, pull = new Float64Array(K).fill(1), mean = Math.sqrt(work / cells), load = new Float64Array(K), dist = new Float32Array(n), q = new FastHeap();
  if (!K) return { label, count: 0, loads: load };
  const ROUNDS = 12;
  let bestLabel = null, bestWorst = Infinity;
  for (let round = 0; round < ROUNDS; round++) {
    label.fill(-1); dist.fill(Infinity); q.clear(); load.fill(0);
    seeds.forEach((i, k) => { dist[i] = 0; label[i] = k; q.push(0, i); });
    const done = new Uint8Array(n);
    while (q.size) {
      const d = q.top(), i = q.pop();
      if (done[i]) continue;
      done[i] = 1; const k = label[i]; load[k] += effort[i];
      touch(i, m => {
        if (!inside[m] || done[m]) return;
        const nd = d + (Math.sqrt(effort[m]) / mean + (line[m] && !line[i] ? 0.35 * radius * 4 : 0)) * pull[k]; // it costs more to cross a path or a stream
        if (nd < dist[m]) { dist[m] = nd; label[m] = k; q.push(nd, m); }
      });
    }
    let worst = 0; for (let k = 0; k < K; k++) worst += Math.abs(load[k] / target - 1);
    if (worst < bestWorst) { bestWorst = worst; bestLabel = { label: label.slice(), load: load.slice() }; }
    if (round === ROUNDS - 1) break;
    const parts = Array.from({ length: K }, () => []); for (let i = 0; i < n; i++) if (label[i] >= 0) parts[label[i]].push(i);
    parts.forEach((part, k) => { if (round < 5) seeds[k] = centre(part); pull[k] *= Math.max(0.7, Math.min(1.4, (load[k] / target) ** 0.5)); });
  }
  return { label: bestLabel.label, count: K, loads: bestLabel.load };
}

// Outlines of the segments as polygons. Neighbours have exactly the same edge.
export function outlines(g, label, count, tolerance = 1.2) {
  const { w, h } = g, W = w + 1, at = (c, r) => (c < 0 || r < 0 || c >= w || r >= h ? -1 : label[r * w + c]), edges = Array.from({ length: count }, () => new Map());
  const add = (k, a, b) => { const m = edges[k]; if (m.has(a)) m.get(a).push(b); else m.set(a, [b]); };
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const k = at(c, r); if (k < 0) continue;
    const a = r * W + c, b = a + 1, d = a + W, e = d + 1;
    if (at(c, r - 1) !== k) add(k, a, b); if (at(c + 1, r) !== k) add(k, b, e); if (at(c, r + 1) !== k) add(k, e, d); if (at(c - 1, r) !== k) add(k, d, a);
  }
  const corner = v => { const c = v % W, r = (v - c) / W; return new Set([at(c - 1, r - 1), at(c, r - 1), at(c - 1, r), at(c, r)]).size > 2; };
  const xy = v => [v % W, Math.floor(v / W)];
  const thin = list => { // Douglas-Peucker, always in the same direction
    if (list.length < 3) return list;
    const back = list[0] > list[list.length - 1], l = back ? list.slice().reverse() : list, keep = new Uint8Array(l.length), todo = [[0, l.length - 1]]; keep[0] = keep[l.length - 1] = 1;
    while (todo.length) {
      const [a, b] = todo.pop(), [x1, y1] = xy(l[a]), [x2, y2] = xy(l[b]), len = Math.hypot(x2 - x1, y2 - y1); let far = 0, best = -1;
      for (let i = a + 1; i < b; i++) { const [x, y] = xy(l[i]), d = len ? Math.abs((x2 - x1) * (y1 - y) - (x1 - x) * (y2 - y1)) / len : Math.hypot(x - x1, y - y1); if (d > far) { far = d; best = i; } }
      if (far > tolerance) { keep[best] = 1; todo.push([a, best], [best, b]); }
    }
    const out = l.filter((_, i) => keep[i]); return back ? out.reverse() : out;
  };
  return edges.map(m => {
    const rings = [];
    while (m.size) {
      const first = m.keys().next().value, loop = [first]; let v = first, from = -1;
      do { const l = m.get(v); let i = 0; if (l.length > 1 && from >= 0) { const turn = v - from, right = turn === 1 ? W : turn === W ? -1 : turn === -1 ? -W : 1; i = Math.max(0, l.indexOf(v + right)); } const next = l.splice(i, 1)[0]; if (!l.length) m.delete(v); from = v; v = next; loop.push(v); } while (v !== first);
      loop.pop();
      const cuts = loop.map((x, i) => (corner(x) ? i : -1)).filter(i => i >= 0);
      let ring = [];
      if (cuts.length < 2) { // no fixed points: use the two points that are in a repeatable place
        let lo = 0, hi = 0; loop.forEach((x, i) => { if (x < loop[lo]) lo = i; if (x > loop[hi]) hi = i; }); for (const x of [lo, hi]) if (!cuts.includes(x)) cuts.push(x); cuts.sort((a, b) => a - b);
      }
      cuts.forEach((a, i) => { const b = cuts[(i + 1) % cuts.length], arc = []; for (let j = a; ; j = (j + 1) % loop.length) { arc.push(loop[j]); if (j === b && arc.length > 1) break; } ring.push(...thin(arc).slice(0, -1)); });
      if (ring.length >= 3) rings.push(ring.map(xy));
    }
    const size = r => Math.abs(r.reduce((s, [x, y], i) => { const [a, b] = r[(i + 1) % r.length]; return s + x * b - a * y; }, 0) / 2);
    return rings.sort((a, b) => size(b) - size(a)); // the first ring is the outline, the others are holes
  });
}

// ---- Path teams ----
// graph: { nodes: [{ x }], edges: [{ a, b, ab, ba: hours, cells }], links: [[edge ids]] }. Each team starts and ends at `base`.
// Again and again, a team takes the path with the most probability for each hour, if there is time to return.
export function pathTeams(graph, density, width, g, base, teams, hours) {
  const { nodes, edges, links } = graph, left = density.slice(), routes = [], q = new FastHeap(), N = nodes.length;
  const run = (from, back) => {
    const dist = new Float64Array(N).fill(Infinity), via = new Int32Array(N).fill(-1), done = new Uint8Array(N); dist[from] = 0; q.clear(); q.push(0, from);
    while (q.size) { const d = q.top(), n = q.pop(); if (done[n]) continue; done[n] = 1; for (const id of links[n]) { const e = edges[id], out = e.a === n, m = out ? e.b : e.a, nd = d + (out !== back ? e.ab : e.ba); if (nd < dist[m]) { dist[m] = nd; via[m] = id; q.push(nd, m); } } }
    return { dist, via };
  };
  const home = run(base, true).dist;
  // A searcher on a path sees a strip. The strip can contain a part of the probability in the cells on the path.
  const part = e => Math.min(0.9, pod(width / 1000 / e.size));
  const value = e => { let s = 0; for (const i of e.cells) s += left[i]; return s * part(e); };
  const worth = edges.map(value);
  let got = 0;
  for (let t = 0; t < teams; t++) {
    let at = base, used = 0, gain = 0; const steps = [], km = [0];
    const go = id => { const e = edges[id], out = e.a === at; used += out ? e.ab : e.ba; km[0] += e.km; steps.push([id, out]); const f = 1 - part(e); gain += value(e); for (const i of e.cells) left[i] *= f; worth[id] = 0; at = out ? e.b : e.a; };
    for (;;) {
      const { dist, via } = run(at, false); let best = -1, score = 0, end = false;
      for (let id = 0; id < edges.length; id++) {
        const e = edges[id]; if (worth[id] < 1e-7) continue;
        for (const out of [true, false]) { const s = out ? e.a : e.b, f = out ? e.b : e.a, time = dist[s] + (out ? e.ab : e.ba); if (!(used + time + home[f] <= hours)) continue; const v = worth[id] / (time + 0.03); if (v > score) { score = v; best = id; end = out; } }
      }
      if (best < 0) break;
      const way = []; for (let n = end ? edges[best].a : edges[best].b; n !== at;) { const id = via[n]; way.unshift(id); n = edges[id].a === n ? edges[id].b : edges[id].a; }
      for (const id of way) go(id);
      go(best); for (const id of [...way, best]) worth[id] = 0;
      for (const id of new Set([...links[edges[best].a], ...links[edges[best].b]])) if (worth[id] > 0) worth[id] = value(edges[id]);
    }
    if (gain < 1e-6) break;
    const { via } = run(at, false), way = []; for (let n = base; n !== at;) { const id = via[n]; way.unshift(id); n = edges[id].a === n ? edges[id].b : edges[id].a; }
    const search = km[0]; for (const id of way) go(id);
    got += gain; routes.push({ steps, hours: used, gain, km: km[0], searchKm: search });
  }
  return { routes, left, got };
}

// ---- Area teams ----
// segs: [{ poa, effort, reach: hours to walk in }]. One team searches one segment in each shift.
// All teams are equal, so the segments with the highest gain give the best result for the shift.
export function areaTeams(segs, s) {
  const left = segs.map(x => x.poa), cover = segs.map(() => 0), shifts = [];
  for (let n = 0; n < s.shifts; n++) {
    const list = segs.map((x, k) => { const time = s.hours - 2 * x.reach, c = Math.max(0, s.people * time / x.effort); return { k, time, coverage: c, pod: pod(c), gain: left[k] * pod(c) }; })
      .filter(x => x.time >= 1 && x.gain > 1e-7).sort((a, b) => b.gain - a.gain).slice(0, s.teams);
    for (const x of list) { x.before = left[x.k]; left[x.k] -= x.gain; cover[x.k] += x.coverage; }
    shifts.push({ tasks: list, gain: list.reduce((a, x) => a + x.gain, 0) });
  }
  return { shifts, left, cover };
}
