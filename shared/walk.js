// Walking speed on a slope, and travel time across terrain.
import { FastHeap } from './heap.js';
const RAD = Math.PI / 180;

// Each model gives km/h on the map (horizontal distance). `way` is the slope in the direction of travel in degrees
// (positive is uphill). `hill` is the steepness of the ground. `path` is true on a road or path.
export const MODELS = {
  // Naismith (1892), with 4 km/h away from paths (Aitken) and the corrections for descents (Langmuir).
  naismith(way, hill, path) {
    const climb = Math.tan(way * RAD) * 1000, t = 1 / (path ? 5 : 4); // hours for 1 km
    if (climb > 0) return 1 / (t + climb / 600);
    if (way <= -5 && way >= -12) return Math.min(path ? 6 : 5, 1 / Math.max(0.1, t + climb / 1800)); // without a limit, the rule gives 8 km/h here
    return 1 / (way < -12 ? t - climb / 1800 : t);
  },
  // Tobler (1993), with the factor 0.6 away from paths.
  tobler: (way, hill, path) => 6 * Math.exp(-3.5 * Math.abs(Math.tan(way * RAD) + 0.05)) * (path ? 1 : 0.6),
  // Model from 88,000 km of GPS tracks in the United Kingdom (arXiv 2303.16065), for unpaved ways and for open ground.
  gps: (way, hill, path) => (path ? Math.exp(1.58 - 0.00389 * hill - 0.00965 * way - 0.00248 * way * way) : Math.exp(1.536 - 0.00731 * hill - 0.00965 * way - 0.00187 * way * way))
};
// A table makes the travel time calculation quick. Index: path, way -60 to 60 in half degrees, hill 0 to 60 degrees.
const WAYS = 241, HILLS = 61;
export function speedTable(model) {
  const t = new Float32Array(2 * WAYS * HILLS);
  for (let p = 0; p < 2; p++) for (let w = 0; w < WAYS; w++) for (let h = 0; h < HILLS; h++) t[(p * WAYS + w) * HILLS + h] = Math.max(0.05, MODELS[model](w / 2 - 60, h, p === 1));
  return t;
}
export const lookUp = (t, way, hill, path) => t[((path ? WAYS : 0) + Math.max(0, Math.min(WAYS - 1, Math.round(way * 2) + 120))) * HILLS + Math.min(HILLS - 1, Math.round(hill))];

// Steepness of the ground in degrees.
export function steepness(g, z) {
  const { w, h } = g, out = new Float32Array(w * h);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    const a = z[r * w + Math.max(0, c - 1)], b = z[r * w + Math.min(w - 1, c + 1)], d = z[Math.max(0, r - 1) * w + c], e = z[Math.min(h - 1, r + 1) * w + c];
    const dx = (b - a) / ((Math.min(w - 1, c + 1) - Math.max(0, c - 1)) * g.cell[r]), dy = (e - d) / ((Math.min(h - 1, r + 1) - Math.max(0, r - 1)) * g.cell[r]);
    out[r * w + c] = Math.atan(Math.hypot(dx, dy)) / RAD;
  }
  return out;
}

// 16 directions, so that routes across open ground are not too long.
const MOVES = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1], [2, 1], [2, -1], [-2, 1], [-2, -1], [1, 2], [1, -2], [-1, 2], [-1, -2]].map(([x, y]) => [x, y, Math.hypot(x, y)]);

// Hours from the start cells to each cell. ground: { z, hill, kind, ease }.
// kind: 0 = not possible, 1 = open ground, 2 = road or path. ease: speed factor for the plants on the ground.
// starts: [[cell, hours]]. Only the quickest route counts.
export function walkTimes(g, ground, starts, table, pace = 1, limit = Infinity) {
  const { w, h, cell } = g, { z, hill, kind, ease } = ground, time = new Float32Array(w * h).fill(Infinity), done = new Uint8Array(w * h), q = new FastHeap();
  for (const [i, t] of starts) if (kind[i] && t < time[i]) { time[i] = t; q.push(t, i); }
  while (q.size) {
    const t = q.top(), i = q.pop();
    if (done[i]) continue;
    if (t > limit) { time[i] = Infinity; continue; }
    done[i] = 1;
    const c = i % w, r = (i - c) / w, path = kind[i] === 2;
    for (let m = 0; m < 16; m++) {
      const [x, y, d] = MOVES[m], nc = c + x, nr = r + y;
      if (nc < 0 || nr < 0 || nc >= w || nr >= h) continue;
      const n = nr * w + nc;
      if (!kind[n] || done[n]) continue;
      if (m > 7) { // a long step must not jump across water or a cliff
        const p = Math.abs(x) === 2 ? [r * w + c + x / 2, nr * w + c + x / 2] : [(r + y / 2) * w + c, (r + y / 2) * w + nc];
        if (!kind[p[0]] || !kind[p[1]]) continue;
      }
      const on = path && kind[n] === 2 && m < 8, far = d * cell[r], way = Math.atan((z[n] - z[i]) / far) / RAD;
      if (!on && Math.abs(way) > 45) continue;
      const v = lookUp(table, way, (hill[i] + hill[n]) / 2, on) * (on ? 1 : (ease[i] + ease[n]) / 2) * pace, nt = t + far / 1000 / v;
      if (nt < time[n]) { time[n] = nt; q.push(nt, n); }
    }
  }
  for (let i = 0; i < time.length; i++) if (!done[i]) time[i] = Infinity;
  return time;
}
// Hours by vehicle on the road cells. `speed` is km/h, 0 where a vehicle cannot go.
export function driveTimes(g, speed, start) {
  const { w, h, cell } = g, time = new Float32Array(w * h).fill(Infinity), done = new Uint8Array(w * h), q = new FastHeap();
  if (!speed[start]) return time;
  time[start] = 0; q.push(0, start);
  while (q.size) {
    const t = q.top(), i = q.pop();
    if (done[i]) continue;
    done[i] = 1;
    const c = i % w, r = (i - c) / w;
    for (let m = 0; m < 8; m++) {
      const [x, y, d] = MOVES[m], nc = c + x, nr = r + y, n = nr * w + nc;
      if (nc < 0 || nr < 0 || nc >= w || nr >= h || !speed[n] || done[n]) continue;
      const nt = t + d * cell[r] / 1000 / ((speed[i] + speed[n]) / 2);
      if (nt < time[n]) { time[n] = nt; q.push(nt, n); }
    }
  }
  return time;
}

// ---- Lines and areas to cells ----
// Calls `mark` for each cell that a line crosses. The cells of one line always touch each other.
export function lineCells(toCell, line, w, h, mark) {
  let last = null;
  for (const p of line) {
    const [x, y] = toCell(p);
    if (last) {
      const n = Math.max(1, Math.ceil(2 * Math.max(Math.abs(x - last[0]), Math.abs(y - last[1]))));
      for (let i = 0; i <= n; i++) { const c = Math.floor(last[0] + (x - last[0]) * i / n), r = Math.floor(last[1] + (y - last[1]) * i / n); if (c >= 0 && r >= 0 && c < w && r < h) mark(r * w + c); }
    }
    last = [x, y];
  }
}
// Calls `mark` for each cell with its centre in the polygon. Holes stay free.
export function polygonCells(toCell, rings, w, h, mark) {
  const edges = [];
  let top = Infinity, low = -Infinity;
  for (const ring of rings) { const p = ring.map(toCell); for (let i = 1; i < p.length; i++) { edges.push([p[i - 1], p[i]]); top = Math.min(top, p[i][1]); low = Math.max(low, p[i][1]); } }
  for (let r = Math.max(0, Math.floor(top - 0.5)); r <= Math.min(h - 1, Math.ceil(low)); r++) {
    const y = r + 0.5, xs = [];
    for (const [a, b] of edges) if ((a[1] <= y) !== (b[1] <= y)) xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) for (let c = Math.max(0, Math.ceil(xs[i] - 0.5)); c <= Math.min(w - 1, Math.floor(xs[i + 1] - 0.5)); c++) mark(r * w + c);
  }
}
