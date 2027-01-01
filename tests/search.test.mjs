import test from 'node:test';
import assert from 'node:assert/strict';
import * as T from '../shared/terrain.js';
import { MODELS, driveTimes, lineCells, polygonCells, speedTable, steepness, walkTimes } from '../shared/walk.js';
import { areaTeams, effortMap, outlines, pathTeams, pod, probability, segments, shareInside } from '../search-planner/search.js';
import { segmentsToRoads, wkb } from '../shared/overture.js';

const flat = (w, h) => { const g = T.makeGrid({ west: 10, east: 10 + w * 3.4332275390625e-4, north: 0.05, south: 0.05 - h * 3.4332275390625e-4 }, 12); return g; };
const ground = (g, z = new Float32Array(g.w * g.h)) => ({ z, hill: steepness(g, z), kind: new Uint8Array(g.w * g.h).fill(1), ease: new Float32Array(g.w * g.h).fill(1) });
const near = (a, b, e, m) => assert.ok(Math.abs(a - b) <= e, `${m || ''} ${a} is not near ${b}`);

test('walking speed: the rules give their published values', () => {
  const { naismith, tobler, gps } = MODELS, deg = Math.atan(0.1) * 180 / Math.PI;
  near(naismith(0, 0, true), 5, 1e-9); near(naismith(0, 0, false), 4, 1e-9);
  near(1 / naismith(deg, deg, true), 1 / 5 + 100 / 600, 1e-9, '100 m of climb in 1 km adds 10 minutes');
  const down = Math.atan(-0.3) * 180 / Math.PI; near(1 / naismith(down, 17, true), 1 / 5 + 1 / 6, 1e-9, '300 m of steep descent adds 10 minutes');
  near(tobler(0, 0, true), 5.036, 0.001); near(tobler(0, 0, false) / tobler(0, 0, true), 0.6, 1e-9);
  near(gps(0, 0, true), 4.85, 0.01); near(gps(0, 0, false), 4.65, 0.01);
  for (const m of Object.values(MODELS)) for (const p of [true, false]) { assert.ok(m(20, 20, p) < m(5, 5, p) && m(5, 5, p) < m(0, 0, p)); for (let a = -60; a <= 60; a++) assert.ok(m(a, Math.abs(a), p) <= 6.01 && m(a, Math.abs(a), p) >= 0); }
});
test('walking time: flat ground, a slope, a path, and a wall of water', () => {
  const g = flat(81, 81), a = ground(g), t = speedTable('naismith'), mid = 40 * g.w + 40, size = g.cell[40] / 1000, one = walkTimes(g, a, [[mid, 0]], t);
  for (const [x, y] of [[30, 0], [0, -30], [30, 30], [20, 10], [25, 7]]) near(one[(40 + y) * g.w + 40 + x] / (Math.hypot(x, y) * size / 4), 1, 0.03, 'flat');
  const slope = ground(g, Float32Array.from({ length: g.w * g.h }, (_, i) => (i % g.w) * g.cell[40] * 0.2)), s = walkTimes(g, slope, [[mid, 0]], t), deg = Math.atan(0.2) * 180 / Math.PI;
  near(s[mid + 30], 30 * size / MODELS.naismith(Math.round(deg * 2) / 2, deg, false), 0.01, 'up'); assert.ok(s[mid + 30] > s[mid - 30] && s[mid - 30] > one[mid - 30] * 0.7);
  const path = ground(g); for (let c = 0; c < g.w; c++) path.kind[40 * g.w + c] = 2; near(walkTimes(g, path, [[mid, 0]], t)[mid + 30], 30 * size / 5, 1e-3, 'path');
  const bush = ground(g); bush.ease.fill(0.5); near(walkTimes(g, bush, [[mid, 0]], t)[mid + 30], one[mid + 30] * 2, 1e-3, 'bush');
  const wall = ground(g); for (let r = 0; r < g.h; r++) wall.kind[r * g.w + 50] = 0; assert.equal(walkTimes(g, wall, [[mid, 0]], t)[mid + 20], Infinity);
  wall.kind[10 * g.w + 50] = 1; near(walkTimes(g, wall, [[mid, 0]], t)[mid + 20] / (2 * Math.hypot(10, 30) * size / 4), 1, 0.04, 'around the wall');
  const v = new Float32Array(g.w * g.h); for (let c = 0; c < g.w; c++) v[40 * g.w + c] = 40; near(driveTimes(g, v, mid)[mid + 30], 30 * size / 40, 1e-4); assert.equal(driveTimes(g, v, mid)[mid + 30 * g.w], Infinity);
});
test('lines and areas change into the correct cells', () => {
  const at = p => p, got = new Set(), n = 20; lineCells(at, [[1.5, 1.5], [10.5, 6.5]], n, n, i => got.add(i)); assert.ok(got.has(n + 1) && got.has(6 * n + 10));
  const cells = new Set(); polygonCells(at, [[[2, 2], [12, 2], [12, 12], [2, 12], [2, 2]], [[5, 5], [8, 5], [8, 8], [5, 8], [5, 5]]], n, n, i => cells.add(i)); assert.equal(cells.size, 100 - 9);
});
test('probability: agrees with the distance statistics, and ignores water and places that are too far', () => {
  const d = [0.4, 1.0, 2.0, 4.0]; for (const [km, v] of [[0.4, 0.25], [1, 0.5], [2, 0.75], [4, 0.95], [0, 0], [9, 1]]) near(shareInside(d, km), v, 1e-9);
  const g = flat(401, 401), a = ground(g), mid = 200 * g.w + 200, size = g.cell[200] / 1000, t = walkTimes(g, a, [[mid, 0]], speedTable('naismith')), line = new Uint8Array(g.w * g.h), s = { start: mid, distances: d, hours: 100, near: 0.5, flat: 4 };
  const inside = (p, km) => { let x = 0; for (let i = 0; i < p.length; i++) if (Math.hypot(i % g.w - 200, Math.floor(i / g.w) - 200) * size <= km) x += p[i]; return x; };
  const r = probability(g, a.kind, line, t, s); for (let i = 0; i < 4; i++) near(inside(r.p, d[i]), [0.25, 0.5, 0.75, 0.95][i], 0.03, `${d[i]} km`);
  for (let c = 0; c < g.w; c++) { line[190 * g.w + c] = 1; a.kind[190 * g.w + c] = 2; } const u = walkTimes(g, a, [[mid, 0]], speedTable('naismith')), b = probability(g, a.kind, line, u, s).p; let on = 0; for (let c = 0; c < g.w; c++) on += b[190 * g.w + c]; assert.ok(on > 0.3 && on < 0.5, `path ${on}`);
  const short = probability(g, a.kind, line, u, { ...s, hours: 0.25 }); near(short.p.reduce((x, y) => x + y, 0), short.onMap, 0.01); for (let i = 0; i < u.length; i++) if (u[i] > 0.25) assert.equal(short.p[i], 0); assert.ok(short.unreachable > 0.4);
});
function area() {
  const g = T.makeGrid({ west: 143.8, east: 144.0, south: -38.6, north: -38.45 }, 12), z = T.practiceHeights(g), a = ground(g, z), line = new Uint8Array(g.w * g.h);
  for (let i = 0; i < z.length; i++) if (z[i] <= 0 || a.hill[i] > 45) a.kind[i] = 0; else if ((i % g.w) > g.w / 2) a.ease[i] = 0.4;
  lineCells(p => p, [[20, 30], [200, 180], [380, 200]], g.w, g.h, i => { if (a.kind[i]) { a.kind[i] = 2; line[i] = 1; } });
  const mid = 180 * g.w + 200; a.kind[mid] = 2;
  const t = walkTimes(g, a, [[mid, 0]], speedTable('naismith')), { p } = probability(g, a.kind, line, t, { start: mid, distances: [0.5, 1.2, 2.5, 6], hours: 12, near: 0.5, flat: 4 });
  const speed = a.ease.map(x => 1.5 * x), width = a.ease.map(x => (x < 1 ? 36 : 90)); return { g, a, line, p, t, effort: effortMap(g, a.kind, speed, width) };
}
test('segments: one team can search each one, they do not overlap, and the outlines agree with the cells', () => {
  const { g, a, line, p, effort } = area(), target = 22, s = segments(g, p, effort, line, target, 80);
  assert.ok(s.count > 20, `${s.count} segments`); const ok = Array.from(s.loads).filter(x => x > 0.5 * target && x < 1.6 * target).length; console.log(`${s.count} segments, ${ok} between 50% and 160% of the target, work ${Math.min(...s.loads).toFixed(1)} to ${Math.max(...s.loads).toFixed(1)} person-hours`); assert.ok(ok > 0.9 * s.count);
  for (let i = 0; i < p.length; i++) if (!a.kind[i]) assert.equal(s.label[i], -1);
  const exact = outlines(g, s.label, s.count, 0), cells = new Float64Array(s.count), again = new Int32Array(p.length).fill(-1); for (const k of s.label) if (k >= 0) cells[k]++;
  exact.forEach((rings, k) => { assert.ok(rings.length); let n = 0; polygonCells(q => q, rings.map(r => [...r, r[0]]), g.w, g.h, i => { n++; assert.equal(again[i], -1); again[i] = k; assert.equal(s.label[i], k); }); assert.equal(n, cells[k]); });
  const thin = outlines(g, s.label, s.count), size = r => Math.abs(r.reduce((q, [x, y], i) => { const [u, v] = r[(i + 1) % r.length]; return q + x * v - u * y; }, 0) / 2); let all = 0, sum = 0; thin.forEach((r, k) => { all += size(r[0]) - r.slice(1).reduce((q, x) => q + size(x), 0); sum += cells[k]; }); near(all / sum, 1, 0.02);
});
test('area teams: the gain is correct and is the best possible one for a shift', () => {
  const segs = [{ poa: 0.3, effort: 20, reach: 0.5 }, { poa: 0.1, effort: 5, reach: 0.2 }, { poa: 0.25, effort: 30, reach: 2.8 }, { poa: 0.05, effort: 20, reach: 0 }], r = areaTeams(segs, { teams: 2, people: 5, hours: 6, shifts: 2 });
  assert.deepEqual(r.shifts[0].tasks.map(x => x.k), [0, 1]); near(r.shifts[0].tasks[0].gain, 0.3 * pod(5 * 5 / 20), 1e-9); assert.ok(r.shifts[0].tasks.every(x => x.k !== 2));
  near(r.shifts[1].tasks.find(x => x.k === 0)?.before ?? r.left[0], 0.3 - 0.3 * pod(1.25), 1e-9); near(pod(1), 0.632, 0.001);
  const gain = (k, n) => segs[k].poa * pod(5 * (6 - 2 * segs[k].reach) / segs[k].effort); let best = 0; for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) if (i !== 2 && j !== 2) best = Math.max(best, gain(i) + gain(j)); near(r.shifts[0].gain, best, 1e-9);
});
test('path teams: each team returns in time, and two teams do not search the same path two times', () => {
  const nodes = [], edges = [], links = [], n = 6, cells = new Float32Array(3000); let c = 0;
  for (let i = 0; i < n * n; i++) { nodes.push({}); links.push([]); }
  const add = (a, b) => { const id = edges.length, l = [c++, c++, c++]; l.forEach((x, i) => { cells[x] = 0.001 * (1 + (id * 7) % 11); }); edges.push({ a, b, ab: 0.2, ba: 0.25, km: 0.8, cells: l, size: 0.038 }); links[a].push(id); links[b].push(id); };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { if (x + 1 < n) add(y * n + x, y * n + x + 1); if (y + 1 < n) add(y * n + x, y * n + x + n); }
  const r = pathTeams({ nodes, edges, links }, cells, 60, null, 0, 2, 4); assert.equal(r.routes.length, 2);
  for (const t of r.routes) { assert.ok(t.hours <= 4 + 1e-9 && t.hours > 3); let at = 0; for (const [id, out] of t.steps) { const e = edges[id]; assert.equal(out ? e.a : e.b, at); at = out ? e.b : e.a; } assert.equal(at, 0); }
  const sets = r.routes.map(t => new Set(t.steps.map(x => x[0]))), same = [...sets[0]].filter(x => sets[1].has(x)).length; assert.ok(same <= sets[1].size / 2, `${same} of ${sets[1].size}`);
  near(cells.reduce((a, b) => a + b, 0) - r.left.reduce((a, b) => a + b, 0), r.got, 1e-6);
});
test('paths for walkers, and areas in the WKB format', () => {
  const s = (id, cls, m = {}) => ({ id, subtype: 'road', class: cls, geometry: { type: 'LineString', coordinates: [[1, 1], [1.01, 1]] }, connectors: [], ...m }), no = { access_restrictions: [{ access_type: 'denied', when: { mode: ['motor_vehicle'] } }] };
  const r = segmentsToRoads([s('a', 'path'), s('b', 'residential'), s('c', 'track', no), s('d', 'steps'), { ...s('e', 'x'), subtype: 'rail' }], { walk: true }).roads; assert.deepEqual(r.map(x => [x.cls, x.drive]), [[8, false], [5, true], [7, false], [8, false]]);
  const b = new DataView(new ArrayBuffer(1 + 4 + 4 + 4 + 4 * 16)); b.setUint8(0, 1); b.setUint32(1, 3, true); b.setUint32(5, 1, true); b.setUint32(9, 4, true); [0, 0, 1, 0, 1, 1, 0, 0].forEach((v, i) => b.setFloat64(13 + 8 * i, v, true)); assert.deepEqual(wkb(new Uint8Array(b.buffer)).coordinates, [[[0, 0], [1, 0], [1, 1], [0, 0]]]);
});
