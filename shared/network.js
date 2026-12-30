// Road network, blocked sections and isolation.
const RAD = Math.PI / 180, R = 6371008.8;
export function metres(lon1, lat1, lon2, lat2) {
  const x = (lon2 - lon1) * RAD * Math.cos((lat1 + lat2) / 2 * RAD), y = (lat2 - lat1) * RAD;
  return Math.sqrt(x * x + y * y) * R;
}
// Example travel speeds in km/h for each road class (0 freeway ... 7 four-wheel-drive track).
export const SPEED = [100, 90, 80, 70, 60, 50, 30, 15];
export const CLASS_NAMES = ['Freeway', 'Highway', 'Arterial', 'Sub-arterial', 'Collector', 'Local', 'Minor road or access', '4WD track'];
const EXIT_CLASS = 5; // a local road or better that crosses the edge of the area connects to the outside

export function buildNetwork(doc, bounds, { tracks = false } = {}) {
  const nodes = [], edges = [], index = new Map(), exits = new Set();
  const inside = (lon, lat) => lon >= bounds.west && lon <= bounds.east && lat >= bounds.south && lat <= bounds.north;
  const node = (id, lon, lat) => {
    const key = id ?? `${lon.toFixed(6)},${lat.toFixed(6)}`;
    let n = index.get(key);
    if (n === undefined) { n = nodes.length; index.set(key, n); nodes.push({ lon, lat, edges: [] }); }
    return n;
  };
  const { roads, left } = doc.roads ? { roads: doc.roads.filter(r => tracks || !r.track), left: 0 } : vicmapRoads(doc, tracks);
  for (const { ufi, a: from, b: to, line, cls, name } of roads) {
    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + metres(...line[i - 1], ...line[i]));
    const s = line[0], e = line[line.length - 1], a = node(from, s[0], s[1]), b = node(to, e[0], e[1]), id = edges.length;
    edges.push({ id, a, b, line, cum, len: cum[cum.length - 1], cls, name, ufi });
    nodes[a].edges.push(id); if (b !== a) nodes[b].edges.push(id);
    if (cls <= EXIT_CLASS) { if (!inside(s[0], s[1])) exits.add(a); if (!inside(e[0], e[1])) exits.add(b); }
  }
  // The outermost small street of a road file is not always a road to the outside. Use the larger roads if there are any.
  if (doc.fromFile) {
    const main = [...exits].filter(n => nodes[n].edges.some(id => edges[id].cls < EXIT_CLASS));
    if (main.length) return { nodes, edges, exits: new Set(main), left };
  }
  return { nodes, edges, exits, left };
}
// Vicmap road records in the general form: { ufi, a, b: junctions, line, cls, name }.
function vicmapRoads(doc, tracks) {
  const roads = []; let left = 0;
  for (const f of doc.features) {
    const p = f.properties, cls = p.class_code, type = p.feature_type_code || '';
    const drive = cls >= 0 && cls <= 7 && cls !== null && String(p.vehicular_access) !== '4' && !/trail|foot|ferry/.test(type) && p.road_status !== 'C';
    if (!drive || !f.geometry || (!tracks && (cls === 7 || String(p.vehicular_access) === '3'))) { left++; continue; }
    const lines = f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [f.geometry.coordinates], one = lines.length === 1;
    lines.forEach((line, k) => { if (line.length > 1) roads.push({ ufi: one ? p.ufi : `${p.ufi}-${k}`, a: one ? p.from_ufi : null, b: one ? p.to_ufi : null, line, cls, name: p.ezi_road_name_label || 'Unnamed' }); });
  }
  return { roads, left };
}
export const hours = e => e.len / 1000 / SPEED[e.cls];

// Position on an edge as a share of its length.
export function pointAt(e, f) {
  const d = f * e.len;
  let i = 1;
  while (i < e.cum.length - 1 && e.cum[i] < d) i++;
  const t = e.cum[i] > e.cum[i - 1] ? (d - e.cum[i - 1]) / (e.cum[i] - e.cum[i - 1]) : 0;
  return [e.line[i - 1][0] + t * (e.line[i][0] - e.line[i - 1][0]), e.line[i - 1][1] + t * (e.line[i][1] - e.line[i - 1][1])];
}

// Finds the nearest road to a point, with a grid of approximately 400 m.
export function edgeFinder(net) {
  const S = 0.004, cells = new Map(), key = (x, y) => x * 1e6 + y;
  for (const e of net.edges) for (let i = 1; i < e.line.length; i++) {
    const [x1, y1] = e.line[i - 1], [x2, y2] = e.line[i];
    for (let x = Math.floor(Math.min(x1, x2) / S); x <= Math.floor(Math.max(x1, x2) / S); x++)
      for (let y = Math.floor(Math.min(y1, y2) / S); y <= Math.floor(Math.max(y1, y2) / S); y++) {
        const k = key(x, y); let c = cells.get(k); if (!c) cells.set(k, c = []);
        c.push(e.id, i);
      }
  }
  return (lon, lat, max, accept = () => true) => {
    const kx = Math.cos(lat * RAD) * RAD * R, ky = RAD * R, cx = Math.floor(lon / S), cy = Math.floor(lat / S);
    const cellMin = S * Math.min(kx, ky), rings = Math.ceil(max / cellMin);
    let best = null, bd = max;
    for (let r = 0; r <= rings; r++) {
      if (best && (r - 1) * cellMin > bd) break;
      for (let x = cx - r; x <= cx + r; x++) for (let y = cy - r; y <= cy + r; y++) {
        if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== r) continue;
        const c = cells.get(key(x, y));
        if (!c) continue;
        for (let q = 0; q < c.length; q += 2) {
          const e = net.edges[c[q]], i = c[q + 1];
          if (!accept(e)) continue;
          const x1 = (e.line[i - 1][0] - lon) * kx, y1 = (e.line[i - 1][1] - lat) * ky, x2 = (e.line[i][0] - lon) * kx, y2 = (e.line[i][1] - lat) * ky;
          const dx = x2 - x1, dy = y2 - y1, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / l2)) : 0;
          const d = Math.hypot(x1 + t * dx, y1 + t * dy);
          if (d < bd) { bd = d; best = { edge: e.id, f: e.len ? (e.cum[i - 1] + t * (e.cum[i] - e.cum[i - 1])) / e.len : 0, dist: d }; }
        }
      }
    }
    return best;
  };
}

// Each address goes to its nearest road. An address more than 1 km from a road is not used.
export function attachAddresses(net, doc, find = edgeFinder(net)) {
  const list = [];
  let far = 0;
  if (doc.points) {
    for (const [lon, lat, place] of doc.points) { const hit = find(lon, lat, 1000); if (hit) list.push({ lon, lat, place, edge: hit.edge, f: hit.f }); else far++; }
    return { list, far };
  }
  for (const f of doc.features) {
    if (f.properties.is_primary === 'N' || !f.geometry) continue;
    const c = f.geometry.type === 'MultiPoint' ? f.geometry.coordinates[0] : f.geometry.coordinates, hit = find(c[0], c[1], 1000);
    if (hit) list.push({ lon: c[0], lat: c[1], place: f.properties.locality_name || 'UNKNOWN', edge: hit.edge, f: hit.f }); else far++;
  }
  return { list, far };
}

export class Sets {
  constructor(n) { this.p = Int32Array.from({ length: n }, (_, i) => i); }
  find(i) { while (this.p[i] !== i) { this.p[i] = this.p[this.p[i]]; i = this.p[i]; } return i; }
  join(a, b) { a = this.find(a); b = this.find(b); if (a !== b) this.p[b] = a; return a; }
}

// blocks: Map of edge id to a sorted list of [start, end] shares. A blocked edge cannot carry through traffic,
// but traffic can use the part before the first blocked point and the part after the last one.
export function components(net, blocks) {
  const sets = new Sets(net.nodes.length);
  for (const e of net.edges) if (!blocks.has(e.id)) sets.join(e.a, e.b);
  // If the affected area also covers the point where a road leaves the area, that road is not a connection to the outside.
  const shut = (n, id) => { const b = blocks.get(id), e = net.edges[id]; return !!b && ((e.a === n && b[0][0] < 1e-9 && b[0][1] > 0) || (e.b === n && b[b.length - 1][1] > 1 - 1e-9 && b[b.length - 1][0] < 1)); };
  const connected = new Set();
  for (const n of net.exits) if (!net.nodes[n].edges.every(id => shut(n, id))) connected.add(sets.find(n));
  return { sets, connected };
}
// Gives the network part that an address can use: a node, or -1 if the address is between blocked points.
export function accessNode(net, blocks, addr) {
  const e = net.edges[addr.edge], b = blocks.get(e.id);
  if (!b) return e.a;
  if (addr.f < b[0][0]) return e.a;
  if (addr.f > b[b.length - 1][1]) return e.b;
  return -1;
}
export function isolation(net, addresses, blocks) {
  const none = components(net, new Map()), now = components(net, blocks);
  const state = new Uint8Array(net.edges.length); // 0 connected, 1 isolated, 2 blocked, 3 not connected in the data
  for (const e of net.edges) {
    state[e.id] = !none.connected.has(none.sets.find(e.a)) ? 3 : blocks.has(e.id) ? 2 : now.connected.has(now.sets.find(e.a)) ? 0 : 1;
  }
  const groups = new Map(), lost = [];
  let total = 0, never = 0;
  addresses.forEach((ad, i) => {
    if (state[ad.edge] === 3) { never++; return; }
    total++;
    const n = accessNode(net, blocks, ad);
    if (n >= 0 && now.connected.has(now.sets.find(n))) return;
    lost.push(i);
    const key = n >= 0 ? `n${now.sets.find(n)}` : `p${ad.place}`; // addresses between blocked points: one group for each place
    const g = groups.get(key) || { onBlocked: n < 0, count: 0, places: new Map(), west: 180, south: 90, east: -180, north: -90 };
    g.count++; g.places.set(ad.place, (g.places.get(ad.place) || 0) + 1);
    g.west = Math.min(g.west, ad.lon); g.east = Math.max(g.east, ad.lon); g.south = Math.min(g.south, ad.lat); g.north = Math.max(g.north, ad.lat);
    groups.set(key, g);
  });
  const list = [...groups.values()].sort((a, b) => b.count - a.count).map(g => ({ ...g, places: [...g.places].sort((a, b) => b[1] - a[1]).map(p => p[0]) }));
  return { state, total, never, lost, groups: list };
}
