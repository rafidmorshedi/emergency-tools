// A made-up district for speed and quality checks: a coast road with towns, inland roads and many small streets.
import { attachAddresses, buildNetwork, edgeFinder } from '../shared/network.js';
export function district({ towns = 6, grid = 9, seed = 5 } = {}) {
  let s = seed; const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 2 ** 32; };
  const feats = [], homes = [], ids = new Map(); let uid = 1;
  const nid = p => { const k = p.map(v => v.toFixed(6)).join(); if (!ids.has(k)) ids.set(k, ids.size + 1); return ids.get(k); };
  const road = (a, b, cls, name) => feats.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [a, b] }, properties: { ufi: uid++, from_ufi: nid(a), to_ufi: nid(b), class_code: cls, feature_type_code: 'road', road_status: 'O', vehicular_access: '1', ezi_road_name_label: name } });
  const path = (a, b, n, cls, name, bend = 0) => { let p = a; for (let i = 1; i <= n; i++) { const t = i / n, q = [a[0] + t * (b[0] - a[0]) + (i < n ? bend * (rnd() - .5) : 0), a[1] + t * (b[1] - a[1]) + (i < n ? bend * (rnd() - .5) : 0)]; road(p, q, cls, name); if (cls >= 5 || rnd() < .3) homes.push([(p[0] + q[0]) / 2 + 2e-4, (p[1] + q[1]) / 2 + 2e-4, name.split(' ')[0]]); p = q; } };
  const cx = i => 143.36 + i * 0.09, bounds = { west: 143.3, east: 143.98, south: -38.87, north: -38.45 };
  for (let i = 0; i < towns; i++) {
    const x = cx(i), y = -38.72 + 0.02 * rnd(), g = 0.0016, half = grid >> 1, name = `Town${i}`;
    const at = (c, r) => [x + (c - half) * g, y + (r - half) * g];
    for (let c = 0; c < grid; c++) for (let r = 0; r < grid; r++) {
      if (c + 1 < grid && (r === half || rnd() < .8)) { road(at(c, r), at(c + 1, r), r === half ? 3 : 5, `${name} Street ${r}`); for (let k = 0; k < 6; k++) homes.push([at(c, r)[0] + g * rnd(), at(c, r)[1] + 1e-4, name]); }
      if (r + 1 < grid && (c === half || rnd() < .6)) { road(at(c, r), at(c, r + 1), 5, `${name} Avenue ${c}`); for (let k = 0; k < 5; k++) homes.push([at(c, r)[0] + 1e-4, at(c, r)[1] + g * rnd(), name]); }
    }
    if (i) { const p = globalThis.__prev; path(p, at(0, half), 7, 2, 'Coast Road', 0.004); } else path([143.29, y], at(0, half), 5, 2, 'Coast Road', 0.004);
    globalThis.__prev = at(grid - 1, half);
    path(at(half, grid - 1), [x + 0.02 * rnd(), -38.44], 12, i % 2 ? 4 : 3, `Inland${i} Road`, 0.01);
    for (let k = 0; k < 14; k++) { const e = feats[Math.floor(feats.length - 1 - rnd() * 10)].geometry.coordinates[1]; path(e, [e[0] + 0.03 * (rnd() - .5), e[1] + 0.02 * rnd()], 2, 6, `Bush${i} Track ${k}`); }
  }
  path(globalThis.__prev, [143.99, -38.7], 5, 2, 'Coast Road', 0.004);
  const net = buildNetwork({ features: feats }, bounds), places = { features: homes.map(h => ({ geometry: { type: 'Point', coordinates: h.slice(0, 2) }, properties: { locality_name: h[2] } })) };
  return { net, addresses: attachAddresses(net, places, edgeFinder(net)).list, bounds };
}
