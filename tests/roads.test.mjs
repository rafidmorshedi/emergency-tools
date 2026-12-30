import test from 'node:test';
import assert from 'node:assert/strict';
import { attachAddresses, buildNetwork, edgeFinder, hours, isolation, metres, pointAt } from '../shared/network.js';
import { blockedSections, merge, readShapes } from '../shared/hazard.js';
import { makePlan } from '../road-isolation/plan.js';

const B = { west: 143, east: 143.1, south: -38.1, north: -38 };
const road = (id, a, b, line, cls = 5, more = {}) => ({ type: 'Feature', geometry: { type: 'LineString', coordinates: line }, properties: { ufi: id, from_ufi: a, to_ufi: b, class_code: cls, feature_type_code: 'road', road_status: 'O', vehicular_access: '1', ezi_road_name_label: `Road ${id}`, ...more } });
const house = (lon, lat, place = 'TOWN') => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { locality_name: place, is_primary: 'Y' } });
const fc = features => ({ type: 'FeatureCollection', features });
const square = (w, s, e, n) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });

// Outside --1-- N1 --2-- N2 --3-- N3, with a dead end 4 from N2.
const line = () => buildNetwork(fc([
  road(1, 10, 11, [[142.99, -38.05], [143.02, -38.05]], 3), road(2, 11, 12, [[143.02, -38.05], [143.04, -38.05]]),
  road(3, 12, 13, [[143.04, -38.05], [143.06, -38.05]]), road(4, 12, 14, [[143.04, -38.05], [143.04, -38.03]]),
  road(5, 13, 15, [[143.06, -38.05], [143.07, -38.05]], 9), road(6, 13, 16, [[143.06, -38.05], [143.08, -38.05]], 7), road(7, 13, 17, [[143.06, -38.05], [143.06, -38.04]], 5, { road_status: 'C' })
]), B);

test('network: classes, exits and length', () => {
  const n = line();
  assert.equal(n.edges.length, 4); // no trail, closed road or 4WD track
  assert.equal(n.exits.size, 1);
  assert.ok(Math.abs(n.edges[1].len - 1753) < 5, String(n.edges[1].len)); // 0.02 degrees of longitude at 38.05 S
  const p = pointAt(n.edges[1], 0.5); assert.ok(Math.abs(p[0] - 143.03) < 1e-9);
});

test('isolation: one blocked road isolates all that is behind it', () => {
  const n = line(), find = edgeFinder(n);
  const a = attachAddresses(n, fc([house(143.025, -38.0501), house(143.035, -38.0501), house(143.05, -38.0501), house(143.0401, -38.04, 'NORTH'), house(143.09, -38.0)]), find);
  assert.equal(a.list.length, 4); assert.equal(a.far, 1);
  assert.equal(isolation(n, a.list, new Map()).lost.length, 0);
  const r = isolation(n, a.list, new Map([[1, [[0.5, 0.5]]]]));
  assert.deepEqual([...r.state], [0, 2, 1, 1]);
  assert.deepEqual(r.lost, [1, 2, 3]); // the first house is before the blocked point, so it keeps its access
  assert.equal(r.groups.length, 1); assert.deepEqual(r.groups[0].places, ['TOWN', 'NORTH']);
  // A house in a blocked section has no access, although the roads at the two ends are not isolated.
  const m = isolation(n, a.list, new Map([[0, [[0, 0.1]]], [2, [[0.4, 0.6]]]]));
  assert.ok(m.lost.includes(2));
});

test('a second route keeps a town connected', () => {
  const n = buildNetwork(fc([road(1, 1, 2, [[142.99, -38.05], [143.03, -38.05]]), road(2, 2, 3, [[143.03, -38.05], [143.05, -38.05]]), road(3, 2, 4, [[143.03, -38.05], [143.03, -38.03]]), road(4, 4, 3, [[143.03, -38.03], [143.05, -38.05]])]), B);
  const a = attachAddresses(n, fc([house(143.0499, -38.0501)])).list;
  assert.equal(isolation(n, a, new Map([[1, [[0.1, 0.3]]]])).lost.length, 0);
  assert.equal(isolation(n, a, new Map([[1, [[0.1, 0.3]]], [3, [[0.1, 0.3]]]])).lost.length, 1);
});

test('affected area: sections, holes, lines and points', () => {
  const n = line(), find = edgeFinder(n), at = g => blockedSections(n, readShapes(g), find);
  let r = at(square(143.03, -38.06, 143.05, -38.045));
  const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-6, `${x} ${y}`);
  assert.deepEqual([...r.blocks.keys()].sort(), [1, 2, 3]);
  near(r.blocks.get(1)[0][0], 0.5); near(r.blocks.get(1)[0][1], 1); near(r.blocks.get(2)[0][1], 0.5); near(r.blocks.get(3)[0][1], 0.25);
  const hole = square(143.0, -38.06, 143.1, -38.04); hole.coordinates.push(square(143.025, -38.055, 143.035, -38.045).coordinates[0]);
  r = at(hole); assert.equal(r.blocks.get(1).length, 2); near(r.blocks.get(1)[0][1], 0.25); near(r.blocks.get(1)[1][0], 0.75);
  // Two areas that overlap give one section.
  r = at({ type: 'GeometryCollection', geometries: [square(143.02, -38.06, 143.03, -38.04), square(143.025, -38.06, 143.035, -38.04)] });
  assert.equal(r.blocks.get(1).length, 1); near(r.blocks.get(1)[0][1], 0.75);
  r = at({ type: 'LineString', coordinates: [[143.03, -38.06], [143.03, -38.04]] }); near(r.blocks.get(1)[0][0], 0.5);
  r = at({ type: 'MultiPoint', coordinates: [[143.03, -38.0501], [143.09, -38.0]] }); near(r.blocks.get(1)[0][0], 0.5); assert.equal(r.missed, 1);
  assert.throws(() => at({ type: 'Point', coordinates: [712345, 5712345] }), /longitude and latitude/);
  assert.throws(() => readShapes({ ...fc([]), crs: { properties: { name: 'EPSG:28355' } } }), /EPSG:28355/);
  assert.throws(() => readShapes(fc([])), /no areas/);
  assert.deepEqual(merge([[0.5, 0.6], [0, 0.2], [0.1, 0.3]]), [[0, 0.3], [0.5, 0.6]]);
});

test('affected area agrees with a simple method on random shapes', () => {
  let s = 3; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const feats = Array.from({ length: 60 }, (_, i) => road(i, i * 2, i * 2 + 1, Array.from({ length: 5 }, () => [143 + rnd() * 0.1, -38.1 + rnd() * 0.1])));
  const n = buildNetwork(fc(feats), B), ring = Array.from({ length: 300 }, (_, i) => { const a = i / 300 * 2 * Math.PI, r = 0.02 + 0.02 * rnd(); return [143.05 + r * Math.cos(a), -38.05 + r * Math.sin(a)]; });
  ring.push(ring[0]);
  const inside = (x, y) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if ((ring[i][1] > y) !== (ring[j][1] > y) && x < (ring[j][0] - ring[i][0]) * (y - ring[i][1]) / (ring[j][1] - ring[i][1]) + ring[i][0]) c = !c; return c; };
  const { blocks } = blockedSections(n, readShapes({ type: 'Polygon', coordinates: [ring] }), edgeFinder(n));
  let bad = 0, all = 0;
  for (const e of n.edges) for (let k = 0; k < 500; k++) { const f = (k + 0.5) / 500, [x, y] = pointAt(e, f); all++; bad += inside(x, y) !== (blocks.get(e.id) || []).some(([a, b]) => f >= a && f <= b); }
  assert.ok(bad / all < 0.001, `${bad} of ${all}`);
});

const S = { crews: 1, bases: [], assess: 10, clear: 1, point: 2, goal: 'people', all: true };
test('plan: one crew, times by hand', () => {
  const n = line(), a = attachAddresses(n, fc([house(143.05, -38.0501), house(143.0401, -38.03)])).list;
  const blocks = new Map([[1, [[0.5, 0.5]]], [3, [[0.5, 0.5]]]]);
  const start = n.edges[1].a, p = makePlan(n, a, blocks, { ...S, bases: [start] }, () => {}, 200);
  const t1 = 2 + hours(n.edges[1]), t2 = t1 + 2 + hours(n.edges[3]);
  assert.equal(p.crews[0].jobs.length, 2);
  assert.ok(Math.abs(p.crews[0].jobs[0].finish - t1) < 1e-9 && Math.abs(p.crews[0].jobs[1].finish - t2) < 1e-9);
  assert.deepEqual(p.events.map(e => e.count), [1, 1]);
  assert.ok(Math.abs(p.plan.wait - (t1 + t2) / 2) < 1e-9);
});

// Separate, slow method: tests every possible decision for each crew, with the option to wait.
function exactBest(n, addr, blocks, set, score) {
  const all = [...blocks.keys()], work = id => { const e = n.edges[id]; let km = 0, pt = 0; for (const [a, b] of blocks.get(id)) if (a === b) pt++; else km += (b - a) * e.len / 1000; return km / set.assess + km / set.clear + pt * set.point + (e.len / 1000 - km) / 50; };
  const reach = (from, open) => { const d = new Map([[from, 0]]); for (let ch = true; ch;) { ch = false; for (const e of n.edges) { if (blocks.has(e.id) && !open.has(e.id)) continue; for (const [x, y] of [[e.a, e.b], [e.b, e.a]]) if (d.has(x) && d.get(x) + hours(e) < (d.get(y) ?? Infinity) - 1e-12) { d.set(y, d.get(x) + hours(e)); ch = true; } } } return d; };
  let best = Infinity;
  const value = fin => {
    const times = [...new Set(fin.values())].sort((a, b) => a - b); let sum = 0;
    const lost = new Set(isolation(n, addr, blocks).lost), count = lost.size;
    for (const t of times) { const still = new Map([...blocks].filter(([id]) => !(fin.get(id) <= t))), now = new Set(isolation(n, addr, still).lost); for (const i of [...lost]) if (!now.has(i)) { sum += t; lost.delete(i); } }
    return sum / count;
  };
  (function go(crews, fin, travel) {
    if (fin.size === all.length) { best = Math.min(best, score(value(fin), travel, Math.max(...fin.values()))); return; }
    const c = crews.reduce((x, y, i) => (y.free < crews[x].free ? i : x), 0), t = crews[c].free;
    if (t === Infinity) return;
    const open = new Set(all.filter(id => fin.get(id) <= t + 1e-12)), d = reach(crews[c].pos, open);
    for (const id of all) if (!fin.has(id)) for (const [x, y] of [[n.edges[id].a, n.edges[id].b], [n.edges[id].b, n.edges[id].a]]) if (d.has(x)) {
      const f = t + d.get(x) + work(id); go(crews.map((q, i) => (i === c ? { pos: y, free: f } : q)), new Map(fin).set(id, f), travel + d.get(x));
    }
    const later = [...fin.values()].filter(f => f > t + 1e-12).sort((x, y) => x - y)[0];
    go(crews.map((q, i) => (i === c ? { ...q, free: later ?? Infinity } : q)), fin, travel);
  })(Array.from({ length: set.crews }, (_, i) => ({ pos: set.bases[i % set.bases.length], free: 0 })), new Map(), 0);
  return best;
}
test('plan: comparison with the exact best plan on small random networks', () => {
  let s = 11; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647, ratio = [];
  for (let k = 0; k < 12; k++) {
    const pos = Array.from({ length: 9 }, (_, i) => [143.01 + 0.03 * (i % 3) + 0.01 * rnd(), -38.09 + 0.03 * Math.floor(i / 3) + 0.01 * rnd()]), f = [road(99, 100, 0, [[142.99, -38.09], pos[0]])];
    const link = (a, b) => f.push(road(f.length, a, b, [pos[a], pos[b]]));
    for (let i = 0; i < 9; i++) { if (i % 3 < 2 && rnd() < 0.85) link(i, i + 1); if (i < 6 && rnd() < 0.85) link(i, i + 3); }
    const n = buildNetwork(fc(f), B), ids = n.edges.map(e => e.id).slice(1).sort(() => rnd() - 0.5).slice(0, 5);
    const blocks = new Map(ids.map(id => [id, rnd() < 0.5 ? [[0.5, 0.5]] : [[0.2, 0.2 + 0.6 * rnd()]]]));
    const addr = attachAddresses(n, fc(pos.slice(1).flatMap(([x, y], i) => Array.from({ length: 1 + Math.floor(rnd() * 9) }, () => house(x + 0.0004 * rnd(), y, `P${i}`))))).list.filter(a => isolation(n, [a], new Map()).never === 0);
    if (!isolation(n, addr, blocks).lost.length) continue;
    const all = [...blocks.keys()].every(id => isolation(n, [], blocks).state[id] === 2);
    if (!all) continue;
    const set = { ...S, crews: 2, bases: [n.edges[0].b] }, score = (w, t, h) => w + 0.01 * t + 0.01 * h;
    const p = makePlan(n, addr, blocks, set, () => {}, 3000), got = score(p.plan.wait, p.plan.travel, p.plan.hours);
    assert.equal(p.back, p.isolated); assert.equal(p.notReached, 0);
    const best = exactBest(n, addr, blocks, set, score);
    assert.ok(got >= best - 1e-6, `plan ${got} is better than the exact answer ${best}`);
    ratio.push(got / best);
  }
  console.log(`crew plan / exact best: ${ratio.map(r => r.toFixed(3)).join(' ')}`);
  assert.ok(ratio.length >= 5 && Math.max(...ratio) < 1.05);
});

test('plan: a crew never drives through a road that is still blocked', () => {
  const G = 7, f = [road(999, 999, 0, [[142.99, -38.095], [143.005, -38.095]])], P = (i, j) => [143.005 + 0.013 * i, -38.095 + 0.013 * j], N = (i, j) => i + G * j;
  for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) { if (i < G - 1) f.push(road(f.length, N(i, j), N(i + 1, j), [P(i, j), P(i + 1, j)])); if (j < G - 1) f.push(road(f.length, N(i, j), N(i, j + 1), [P(i, j), P(i, j + 1)])); }
  const n = buildNetwork(fc(f), B), { blocks } = blockedSections(n, readShapes(square(143.02, -38.08, 143.09, -38.0)), edgeFinder(n));
  const addr = attachAddresses(n, fc(Array.from({ length: 49 }, (_, k) => house(...P(k % G, Math.floor(k / G)), `P${k}`)))).list;
  for (const goal of ['people', 'balance', 'travel']) {
    const p = makePlan(n, addr, blocks, { ...S, crews: 3, bases: [n.edges[0].b], goal }, () => {}, 400);
    assert.equal(p.notReached, 0); assert.equal(p.crews.reduce((s, c) => s + c.jobs.length, 0), blocks.size);
    const fin = new Map(p.jobs.map(j => [j.edge, j.finish]));
    for (const c of p.crews) c.jobs.forEach((x, i) => {
      for (const [id] of x.path) assert.ok(!blocks.has(id) || fin.get(id) <= x.leave + 1e-9);
      const drive = x.path.reduce((s, [id]) => s + hours(n.edges[id]), 0); assert.ok(Math.abs(x.leave + drive - x.start) < 1e-9);
      if (i) assert.ok(x.leave >= c.jobs[i - 1].finish - 1e-9);
    });
    assert.ok(p.plan.wait <= p.nearest.wait + 1e-9 || goal !== 'people');
    console.log(`${goal}: wait ${p.plan.wait.toFixed(2)} h, travel ${p.plan.travel.toFixed(2)} h, end ${p.hours.toFixed(1)} h; nearest road first: ${p.nearest.wait.toFixed(2)}, ${p.nearest.travel.toFixed(2)}; ${p.tries} plans`);
  }
});

test('data load: all pages, and an error if records are missing', async () => {
  const { loadRoads } = await import('../shared/vicmap.js'), old = globalThis.fetch, all = Array.from({ length: 12001 }, (_, i) => ({ id: `tr_road.${i}`, properties: {} }));
  const server = (drop = 0) => async url => {
    const q = new URL(url).searchParams, i = Number(q.get('startIndex')), n = Math.min(5000, Number(q.get('count')));
    return { ok: true, json: async () => ({ features: all.slice(i, i + n - (i ? drop : 0)), numberMatched: all.length }) };
  };
  try {
    globalThis.fetch = server(); assert.equal((await loadRoads(B)).features.length, 12001);
    globalThis.fetch = server(3); await assert.rejects(loadRoads(B), /not complete/);
  } finally { globalThis.fetch = old; }
});

test('plan: jobs start from the side that the crews can reach', () => {
  // West exit - 1 - 2 - 3 - east exit. The road between 2 and 3 is blocked, and the houses are near the east exit.
  const n = buildNetwork(fc([road(1, 1, 2, [[142.99, -38.05], [143.03, -38.05]], 3), road(2, 2, 3, [[143.03, -38.05], [143.06, -38.05]], 3), road(3, 3, 4, [[143.06, -38.05], [143.08, -38.05]], 3), road(4, 4, 5, [[143.08, -38.05], [143.11, -38.05]], 3)]), B);
  assert.equal(n.exits.size, 2);
  const a = attachAddresses(n, fc([house(143.07, -38.0501)])).list, area = blockedSections(n, readShapes(square(143.04, -38.06, 143.2, -38.04)), edgeFinder(n)).blocks;
  assert.equal(isolation(n, a, area).lost.length, 1);
  const p = makePlan(n, a, area, { ...S, all: false, bases: [n.edges[0].b] }, () => {}, 100);
  assert.equal(p.back, 1); assert.equal(p.notReached, 0);
  assert.deepEqual(p.crews[0].jobs.map(j => p.jobs[j.job].edge), [1, 2]);
});

test('a road out of the area does not count if the affected area covers its end', () => {
  const n = buildNetwork(fc([road(1, 1, 2, [[143.05, -38.05], [143.08, -38.05]], 3), road(2, 2, 3, [[143.08, -38.05], [143.11, -38.05]], 3), road(3, 1, 4, [[143.05, -38.05], [143.05, -38.09]])]), B);
  const a = attachAddresses(n, fc([house(143.0501, -38.09), house(143.115, -38.0501)])).list, find = edgeFinder(n);
  assert.equal(isolation(n, a, blockedSections(n, readShapes(square(143.09, -38.06, 143.2, -38.04)), find).blocks).lost.length, a.length);
  // A blocked point on the road keeps the far end connected.
  assert.equal(isolation(n, a, new Map([[1, [[0.5, 0.5]]]])).lost.length, 1);
});
