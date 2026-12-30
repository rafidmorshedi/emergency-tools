// Finds the road sections in an affected area. The input is GeoJSON in longitude and latitude.
export function readShapes(doc) {
  const out = { polygons: [], lines: [], points: [] };
  const crs = doc?.crs?.properties?.name;
  if (crs && !/CRS84|4326|4283|7844/.test(crs)) throw new Error(`The file uses the coordinate system ${crs}. Save it in longitude and latitude (EPSG:4326), then try again.`);
  const check = c => {
    if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) throw new Error('The file contains a position that is not valid.');
    if (Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90) throw new Error('The positions are not longitude and latitude. Save the file in EPSG:4326, then try again.');
    return c;
  };
  const add = g => {
    if (!g) return;
    const c = g.coordinates;
    if (g.type === 'Polygon') out.polygons.push(c.map(r => r.map(check)));
    else if (g.type === 'MultiPolygon') c.forEach(p => out.polygons.push(p.map(r => r.map(check))));
    else if (g.type === 'LineString') out.lines.push(c.map(check));
    else if (g.type === 'MultiLineString') c.forEach(l => out.lines.push(l.map(check)));
    else if (g.type === 'Point') out.points.push(check(c));
    else if (g.type === 'MultiPoint') c.forEach(p => out.points.push(check(p)));
    else if (g.type === 'GeometryCollection') g.geometries.forEach(add);
  };
  if (doc?.type === 'FeatureCollection') doc.features.forEach(f => add(f.geometry));
  else if (doc?.type === 'Feature') add(doc.geometry);
  else if (doc?.type) add(doc);
  else throw new Error('The file is not GeoJSON.');
  if (!out.polygons.length && !out.lines.length && !out.points.length) throw new Error('The file contains no areas, lines or points.');
  return out;
}

// The boundary segments of one polygon, in bands of latitude, so that each test reads only a few of them.
class Area {
  constructor(rings) {
    this.w = this.s = Infinity; this.e = this.n = -Infinity;
    for (const [x, y] of rings.flat()) { this.w = Math.min(this.w, x); this.e = Math.max(this.e, x); this.s = Math.min(this.s, y); this.n = Math.max(this.n, y); }
    const count = rings.reduce((a, r) => a + r.length, 0);
    this.bands = Math.max(1, Math.min(2000, Math.ceil(count / 4)));
    this.h = (this.n - this.s) / this.bands || 1;
    this.list = Array.from({ length: this.bands }, () => []);
    for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [x1, y1] = r[j], [x2, y2] = r[i];
      if (x1 === x2 && y1 === y2) continue;
      for (let b = this.band(Math.min(y1, y2)); b <= this.band(Math.max(y1, y2)); b++) this.list[b].push(x1, y1, x2, y2);
    }
  }
  band(y) { return Math.max(0, Math.min(this.bands - 1, Math.floor((y - this.s) / this.h))); }
  contains(x, y) {
    if (x < this.w || x > this.e || y < this.s || y > this.n) return false;
    const L = this.list[this.band(y)];
    let inside = false;
    for (let i = 0; i < L.length; i += 4) if ((L[i + 1] > y) !== (L[i + 3] > y) && x < (L[i + 2] - L[i]) * (y - L[i + 1]) / (L[i + 3] - L[i + 1]) + L[i]) inside = !inside;
    return inside;
  }
  crossings(x1, y1, x2, y2, out) {
    const a = this.band(Math.min(y1, y2)), b = this.band(Math.max(y1, y2));
    for (let k = a; k <= b; k++) { const L = this.list[k]; for (let i = 0; i < L.length; i += 4) cross(x1, y1, x2, y2, L[i], L[i + 1], L[i + 2], L[i + 3], out); }
  }
}
function cross(x1, y1, x2, y2, x3, y3, x4, y4, out) {
  const d = (x2 - x1) * (y4 - y3) - (y2 - y1) * (x4 - x3);
  if (!d) return;
  const t = ((x3 - x1) * (y4 - y3) - (y3 - y1) * (x4 - x3)) / d, u = ((x3 - x1) * (y2 - y1) - (y3 - y1) * (x2 - x1)) / d;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) out.push(t);
}
export function merge(list) {
  const out = [];
  for (const [a, b] of [...list].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-9) last[1] = Math.max(last[1], b); else out.push([a, b]);
  }
  return out;
}

const NEAR_ROAD = 50; // a damage point must be this near to a road, in metres
// Gives { blocks: Map(edge id -> [[start, end], ...]), missed: number of points that are not near a road }.
export function blockedSections(net, shapes, find) {
  const blocks = new Map(), put = (id, a, b) => { const l = blocks.get(id); if (l) l.push([a, b]); else blocks.set(id, [[a, b]]); };
  const areas = shapes.polygons.map(r => new Area(r));
  for (const e of net.edges) {
    if (!e.len) continue;
    let w = Infinity, s = Infinity, x = -Infinity, n = -Infinity;
    for (const [a, b] of e.line) { w = Math.min(w, a); x = Math.max(x, a); s = Math.min(s, b); n = Math.max(n, b); }
    for (const ar of areas) {
      if (ar.w > x || ar.e < w || ar.s > n || ar.n < s) continue;
      for (let i = 1; i < e.line.length; i++) {
        const [x1, y1] = e.line[i - 1], [x2, y2] = e.line[i], cuts = [0, 1];
        ar.crossings(x1, y1, x2, y2, cuts);
        cuts.sort((p, q) => p - q);
        for (let k = 1; k < cuts.length; k++) {
          const a = cuts[k - 1], b = cuts[k], m = (a + b) / 2;
          if (b - a < 1e-12 || !ar.contains(x1 + m * (x2 - x1), y1 + m * (y2 - y1))) continue;
          const seg = e.cum[i] - e.cum[i - 1];
          put(e.id, (e.cum[i - 1] + a * seg) / e.len, (e.cum[i - 1] + b * seg) / e.len);
        }
      }
    }
    for (const line of shapes.lines) for (let j = 1; j < line.length; j++) {
      const [x3, y3] = line[j - 1], [x4, y4] = line[j];
      if (Math.min(x3, x4) > x || Math.max(x3, x4) < w || Math.min(y3, y4) > n || Math.max(y3, y4) < s) continue;
      for (let i = 1; i < e.line.length; i++) {
        const cuts = [];
        cross(...e.line[i - 1], ...e.line[i], x3, y3, x4, y4, cuts);
        for (const t of cuts) { const f = (e.cum[i - 1] + t * (e.cum[i] - e.cum[i - 1])) / e.len; put(e.id, f, f); }
      }
    }
  }
  let missed = 0;
  for (const [lon, lat] of shapes.points) { const hit = find(lon, lat, NEAR_ROAD); if (hit) put(hit.edge, hit.f, hit.f); else missed++; }
  for (const [id, l] of blocks) blocks.set(id, merge(l));
  return { blocks, missed };
}
