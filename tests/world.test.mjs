import test from 'node:test';
import assert from 'node:assert/strict';
import { carsPermitted, chooseHomes, segmentsToRoads } from '../shared/overture.js';
import { fileRoads, roadClass } from '../shared/roadfile.js';
import { attachAddresses, buildNetwork, hours, isolation, metres } from '../shared/network.js';
import { compactGraph, drive, makePlan } from '../road-isolation/plan.js';
import { blockedSections, readShapes } from '../shared/hazard.js';
import { edgeFinder } from '../shared/network.js';
import { district } from './bench-net.mjs';

const seg = (id, line, connectors, more = {}) => ({ id, subtype: 'road', class: 'residential', names: { primary: `Road ${id}` }, geometry: { type: 'LineString', coordinates: line }, connectors, ...more });
test('worldwide roads: one record becomes one section for each part between junctions', () => {
  const line = [[10, 50], [10.01, 50], [10.01, 50.01], [10.03, 50.01]], cum = [0]; line.slice(1).forEach((c, i) => cum.push(cum[i] + metres(...line[i], ...c)));
  const { roads } = segmentsToRoads([seg('a', line, [{ connector_id: 'x', at: 0 }, { connector_id: 'y', at: cum[1] / cum[3] + 1e-4 }, { connector_id: 'z', at: 1 }]), seg('b', [[10.01, 50], [10.01, 49.99]], [{ connector_id: 'y', at: 0 }, { connector_id: 'w', at: 1 }])]);
  assert.deepEqual(roads.map(r => [r.a, r.b, r.line.length]), [['x', 'y', 2], ['y', 'z', 3], ['y', 'w', 2]]);
  const n = buildNetwork({ roads }, { west: 10.005, east: 11, south: 49, north: 51 });
  assert.equal(n.nodes.length, 4); assert.equal(n.exits.size, 1);
  assert.ok(Math.abs(n.edges.reduce((s, e) => s + e.len, 0) - cum[3] - metres(10.01, 50, 10.01, 49.99)) < 0.01);
});
test('worldwide roads: footpaths, driveways and closed roads are out; private and one-way roads are in', () => {
  const l = [[10, 50], [10.01, 50]], c = [{ connector_id: 'x', at: 0 }, { connector_id: 'y', at: 1 }], has = m => segmentsToRoads([seg('a', l, c, m)]).roads.length === 1;
  assert.ok(has({}) && has({ class: 'track' }) && has({ class: 'service' }) && has({ class: 'unknown' }));
  assert.ok(!has({ class: 'footway' }) && !has({ class: 'service', subclass: 'driveway' }) && !has({ subtype: 'rail' }) && !has({ road_flags: [{ values: ['is_abandoned'], between: null }] }));
  assert.ok(has({ road_flags: [{ values: ['is_bridge'], between: null }] }));
  const rule = (access_type, when = null, between = null) => [{ access_type, when, between }];
  assert.ok(carsPermitted(null) && carsPermitted(rule('denied', { heading: 'backward' })) && carsPermitted(rule('denied', { mode: ['foot'] })) && carsPermitted(rule('allowed', { recognized: ['as_private'] })));
  assert.ok(!carsPermitted(rule('denied')) && !carsPermitted(rule('denied', { mode: ['motor_vehicle'] })));
  assert.ok(carsPermitted([...rule('denied'), ...rule('allowed', { recognized: ['as_private'] })]) && !carsPermitted([...rule('denied'), ...rule('allowed', { mode: ['foot'] })]));
});
test('addresses are used if there are sufficient, if not then buildings', () => {
  const at = (x, y, m = {}) => ({ bbox: { xmin: x, xmax: x, ymin: y, ymax: y }, ...m }), c = r => [r.bbox.xmin, r.bbox.ymin], yes = () => true;
  const b = Array.from({ length: 10 }, (_, i) => at(10 + i / 100, 50)), places = [[10, 50, 'West'], [10.09, 50, 'East']];
  const r = chooseHomes([at(10, 50)], b, places, c, yes); assert.equal(r.unit, 'building'); assert.equal(r.points[0][2], 'West'); assert.equal(r.points[9][2], 'East');
  const a = chooseHomes(b.map(x => ({ ...x, address_levels: [{ value: 'VIC' }, { value: 'LORNE' }] })), b, places, c, yes); assert.equal(a.unit, 'address'); assert.equal(a.points[0][2], 'LORNE');
  assert.equal(chooseHomes(new Error('too much'), b, places, c, yes).unit, 'building'); assert.equal(chooseHomes(b, new Error('too much'), places, c, yes).unit, 'address');
  assert.equal(chooseHomes([], [], places, c, yes).points.length, 0);
});
test('road file: junctions, classes and names', () => {
  const f = (coordinates, properties) => ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates } });
  // The second road starts at a middle point of the first. The third crosses the first without a common point (a bridge).
  const r = fileRoads({ features: [f([[0, 0], [0.01, 0], [0.02, 0]], { FULLNAME: 'Main St', highway: 'primary' }), f([[0.01, 0], [0.01, 0.01]], { FULLNAME: 'Side St', highway: 'residential' }), f([[0.015, -0.01], [0.015, 0.01]], { highway: 'trunk' }), f([[0, 0], [0, 0.01]], { highway: 'footway' })] });
  assert.equal(r.roads.length, 4); assert.deepEqual(r.roads.map(x => x.cls), [2, 2, 5, 1]); assert.equal(r.roads[0].name, 'Main St'); assert.equal(r.roads[0].b, r.roads[2].a);
  assert.deepEqual(['Sub-Arterial', 'Arterial', 'State Highway', 'Local Road', 'Motorway', '4WD', 'Bicycle path', 3].map(roadClass), [3, 2, 1, 5, 0, 7, -1, 5]);
  assert.throws(() => fileRoads({ features: [f([[500000, 5700000], [500100, 5700000]], {})] }), /longitude and latitude/);
  assert.throws(() => fileRoads({ features: [] }), /no road lines/);
});
test('the small graph gives the same travel times as the complete network', () => {
  const { net } = district(), keep = new Set([0, 40, 333, 400, 500]), blocks = new Map([[50, [[0, 1]]], [300, [[0.5, 0.5]]]]), g = compactGraph(net, blocks, keep);
  assert.ok(g.count < net.nodes.length);
  for (const s of keep) {
    const { dist } = drive(net, s, id => !blocks.has(id)), d = new Float64Array(g.count).fill(Infinity); d[g.index.get(s)] = 0;
    for (let ch = true; ch;) { ch = false; for (let n = 0; n < g.count; n++) for (let x = g.start[n]; x < g.start[n + 1]; x++) if (d[n] + g.cost[x] < d[g.to[x]] - 1e-12) { d[g.to[x]] = d[n] + g.cost[x]; ch = true; } }
    for (const t of keep) { const a = dist.get(t) ?? Infinity, b = d[g.index.get(t)]; assert.ok(a === b || Math.abs(a - b) < 1e-9, `${s} ${t} ${a} ${b}`); }
  }
});
test('large plan: complete, on open roads only, and better than the nearest road first', () => {
  const { net, addresses } = district(), { blocks } = blockedSections(net, readShapes({ type: 'Polygon', coordinates: [[[143.33, -38.8], [143.93, -38.8], [143.93, -38.5], [143.33, -38.5], [143.33, -38.8]]] }), edgeFinder(net));
  const base = [...net.exits][0], lost = isolation(net, addresses, blocks).lost.length, got = {};
  for (const goal of ['people', 'travel']) for (const all of [false, true]) {
    const p = makePlan(net, addresses, blocks, { crews: 4, bases: [base], assess: 10, clear: 2, point: 2, goal, all }, () => {}, 2500), fin = new Map(p.jobs.map(j => [j.edge, j.finish])), seen = new Set();
    assert.equal(p.back, lost); assert.equal(p.notReached, 0);
    for (const c of p.crews) c.jobs.forEach((x, i) => {
      assert.ok(!seen.has(x.job)); seen.add(x.job);
      for (const [id] of x.path) assert.ok(!blocks.has(id) || fin.get(id) <= x.leave + 1e-9);
      assert.ok(Math.abs(x.leave + x.path.reduce((s, [id]) => s + hours(net.edges[id]), 0) - x.start) < 1e-9); if (i) assert.ok(x.leave >= c.jobs[i - 1].finish - 1e-9);
    });
    if (all) assert.equal(seen.size, [...blocks.keys()].filter(id => isolation(net, [], blocks).state[id] === 2).length);
    got[goal + all] = p.plan; const lines = p.crews.reduce((s, c) => s + c.jobs.filter((x, i) => !i || x.group !== c.jobs[i - 1].group).length, 0);
    console.log(`${goal}, all ${all}: wait ${p.plan.wait.toFixed(1)}, travel ${p.plan.travel.toFixed(1)}; nearest ${p.nearest.wait.toFixed(1)}, ${p.nearest.travel.toFixed(1)}; ${seen.size} sections in ${lines} jobs; ${p.tries} plans`);
    if (goal === 'people') assert.ok(lines < seen.size / 3, `${lines} jobs for ${seen.size} sections`);
    if (goal === 'people') assert.ok(p.plan.wait < p.nearest.wait); else assert.ok(p.plan.travel <= p.nearest.travel + 1e-9);
  }
  assert.ok(got.travelfalse.travel < got.peoplefalse.travel);
});

test('dense town: each crew gets zones of streets, not hundreds of small jobs', () => {
  const { net, addresses } = district({ towns: 2, grid: 28 }), { blocks } = blockedSections(net, readShapes({ type: 'Polygon', coordinates: [[[143.33, -38.8], [143.93, -38.8], [143.93, -38.5], [143.33, -38.5], [143.33, -38.8]]] }), edgeFinder(net));
  const p = makePlan(net, addresses, blocks, { crews: 8, bases: [[...net.exits][0]], assess: 10, clear: 2, point: 2, goal: 'people', all: false }, () => {}, 4000), lines = p.crews.reduce((s, c) => s + c.jobs.filter((x, i) => !i || x.group !== c.jobs[i - 1].group).length, 0);
  console.log(`dense town: ${p.needed} sections in ${lines} jobs, wait ${p.plan.wait.toFixed(1)} (nearest ${p.nearest.wait.toFixed(1)})`);
  assert.equal(p.back, p.isolated); assert.ok(lines < p.needed / 12); assert.ok(p.plan.wait < p.nearest.wait);
});
