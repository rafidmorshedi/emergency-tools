import { attachAddresses, buildNetwork, components, edgeFinder, isolation, pointAt, CLASS_NAMES } from '../shared/network.js';
import { blockedSections, merge, readShapes } from '../shared/hazard.js';
import { makePlan } from './plan.js';

let net, find, addresses, blocks = new Map(), inArea = new Set();

onmessage = ({ data }) => {
  try { HANDLERS[data.type](data); } catch (e) { postMessage({ type: 'error', from: data.type, message: e.message }); }
};
const HANDLERS = {
  build({ roads, places, bounds, tracks }) {
    net = buildNetwork(roads, bounds, { tracks });
    if (!net.edges.length) throw new Error('This area contains no roads in the data.');
    if (!net.exits.size) throw new Error('No road crosses the edge of this area, so the app cannot find a connection to the outside. Select a different area.');
    find = edgeFinder(net);
    const a = attachAddresses(net, places, find);
    addresses = a.list; blocks = new Map();
    const r = isolation(net, addresses, blocks), byPlace = new Map();
    for (const ad of addresses) if (r.state[ad.edge] === 0) { const l = byPlace.get(ad.place); if (l) l.push(ad); else byPlace.set(ad.place, [ad]); }
    // The first crew base is the middle of the place with the most addresses.
    const top = [...byPlace].sort((x, y) => y[1].length - x[1].length)[0]?.[1], mid = k => [...top].map(p => p[k]).sort((x, y) => x - y)[top.length >> 1];
    postMessage({
      type: 'built', lines: net.edges.map(e => e.line.map(c => [c[1], c[0]])), state: r.state, total: r.total, never: r.never, far: a.far,
      km: net.edges.reduce((s, e) => s + e.len, 0) / 1000, joined: net.edges.reduce((s, e) => s + (r.state[e.id] === 3 ? 0 : e.len), 0) / net.edges.reduce((s, e) => s + e.len, 0), exits: [...net.exits].map(n => [net.nodes[n].lat, net.nodes[n].lon]),
      base: top ? { lat: mid('lat'), lon: mid('lon') } : null, dots: addresses.map(p => [p.lat, p.lon])
    });
  },
  // shapes: GeoJSON documents. manual: [{ edge, f }]. opened: edges that the user marked as open.
  close({ shapes, manual, opened }) {
    const all = new Map(), missed = [], open = new Set(opened);
    inArea = new Set();
    shapes.forEach((doc, i) => {
      const r = blockedSections(net, readShapes(doc), find);
      missed[i] = { missed: r.missed, roads: r.blocks.size };
      for (const id of r.blocks.keys()) inArea.add(id);
      for (const [id, l] of r.blocks) if (!open.has(id)) all.set(id, [...(all.get(id) || []), ...l]);
    });
    for (const m of manual) all.set(m.edge, [...(all.get(m.edge) || []), [m.f, m.f]]);
    blocks = new Map([...all].map(([id, l]) => [id, merge(l)]));
    let km = 0;
    for (const [id, l] of blocks) for (const [a, b] of l) km += (b - a) * net.edges[id].len / 1000;
    postMessage({ type: 'closed', shapes: missed, blocked: blocks.size, km, ...status(new Set()) });
  },
  status({ cleared, tag }) { postMessage({ type: 'status', tag, ...status(new Set(cleared)) }); },
  tap({ lon, lat, max }) {
    const hit = find(lon, lat, max);
    if (!hit) return postMessage({ type: 'road', road: null });
    const e = net.edges[hit.edge], p = pointAt(e, hit.f);
    postMessage({ type: 'road', road: { edge: e.id, f: hit.f, lon: p[0], lat: p[1], name: e.name, cls: CLASS_NAMES[e.cls], km: e.len / 1000, blocked: blocks.has(e.id), inArea: inArea.has(e.id) } });
  },
  plan({ settings }) {
    if (!blocks.size) throw new Error('No road is blocked. Block a road or add an affected area first.');
    const now = components(net, blocks), ok = n => now.connected.has(now.sets.find(n));
    let moved = 0;
    const bases = settings.bases.map(b => {
      let far = Infinity, best = -1;
      net.nodes.forEach((n, i) => { if (!ok(i)) return; const d = Math.hypot((n.lon - b.lon) * Math.cos(b.lat * Math.PI / 180), n.lat - b.lat); if (d < far) { far = d; best = i; } });
      if (best < 0) throw new Error('No open road connects to the outside, so the crews cannot start.');
      if (far > 0.01) moved++;
      return best;
    });
    const r = makePlan(net, addresses, blocks, { ...settings, bases }, (value, detail) => postMessage({ type: 'progress', value, detail }), settings.budget);
    const line = ([id, forward]) => { const l = net.edges[id].line.map(c => [c[1], c[0]]); return forward ? l : l.reverse(); };
    postMessage({
      type: 'planned', moved, isolated: r.isolated, back: r.back, notReached: r.notReached, hours: r.hours, needed: r.needed, plan: r.plan, nearest: r.nearest, tries: r.tries,
      bases: bases.map(n => ({ lat: net.nodes[n].lat, lon: net.nodes[n].lon })),
      events: r.events.map(e => ({ t: e.t, count: e.count, edge: r.jobs[e.job].edge })),
      crews: r.crews.map(c => ({
        travel: c.travel, work: c.work, jobs: c.jobs.map(x => {
          const j = r.jobs[x.job], e = net.edges[j.edge], mid = pointAt(e, 0.5);
          return { edge: j.edge, group: x.group, name: e.name, cls: CLASS_NAMES[e.cls], km: j.km, points: j.points, needed: j.needed, leave: x.leave, start: x.start, finish: x.finish, driveKm: x.km, path: x.path.map(line), lat: mid[1], lon: mid[0] };
        })
      }))
    });
  }
};
function status(cleared) {
  const left = new Map([...blocks].filter(([id]) => !cleared.has(id))), r = isolation(net, addresses, left);
  return { state: r.state, lost: r.lost, total: r.total, groups: r.groups };
}
