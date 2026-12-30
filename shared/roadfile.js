// Makes road records from a GeoJSON road file of any road agency.
import { metres } from './network.js';
const pick = (p, names) => { const keys = Object.keys(p), k = names.map(n => keys.find(x => x.toLowerCase() === n)).find(x => x !== undefined && p[x] !== null && p[x] !== ''); return k === undefined ? undefined : p[k]; };
const NAME = ['name', 'ezi_road_name_label', 'road_name', 'roadname', 'road_name_label', 'full_name', 'fullname', 'full_street_name', 'street_name', 'streetname', 'st_name', 'street', 'rd_name', 'road', 'label'];
const TYPE = ['highway', 'fclass', 'class', 'road_class', 'roadclass', 'road_type', 'roadtype', 'functional_class', 'funcclass', 'hierarchy', 'category', 'classification', 'type'];
// The first match in this list gives the class.
const WORDS = [[/foot|cycle|bicycle|path|pedestrian|steps|trail|bridle|rail|ferry|proposed|construction|abandoned/, -1], [/motorway|freeway|expressway|interstate|autobahn/, 0], [/trunk|highway|national/, 1], [/primary|state|principal|major/, 2],
  [/sub.?arterial|secondary/, 3], [/arterial/, 2], [/tertiary|collector|distributor|connector/, 4], [/4wd|four.?wheel|track/, 7], [/service|access|private|alley|minor|lane/, 6]];
export function roadClass(value) { if (value === undefined || typeof value === 'number') return 5; const t = String(value).toLowerCase(); return WORDS.find(([re]) => re.test(t))?.[1] ?? 5; }

export function fileRoads(doc) {
  const crs = doc?.crs?.properties?.name;
  if (crs && !/CRS84|4326|4283|7844/.test(crs)) throw new Error(`The file uses the coordinate system ${crs}. Save it in longitude and latitude (EPSG:4326), then try again.`);
  const list = [], bounds = { west: 180, south: 90, east: -180, north: -90 }, key = c => `${c[0].toFixed(5)},${c[1].toFixed(5)}`, use = new Map();
  let typed = 0;
  for (const f of doc?.features || []) {
    const g = f.geometry, p = f.properties || {}, lines = g?.type === 'LineString' ? [g.coordinates] : g?.type === 'MultiLineString' ? g.coordinates : [], type = pick(p, TYPE), cls = roadClass(type);
    if (type !== undefined) typed++;
    if (cls < 0) continue;
    for (const line of lines) {
      if (line.length < 2) continue;
      for (const c of line) {
        if (!(Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90)) throw new Error('The positions are not longitude and latitude. Save the file in EPSG:4326, then try again.');
        bounds.west = Math.min(bounds.west, c[0]); bounds.east = Math.max(bounds.east, c[0]); bounds.south = Math.min(bounds.south, c[1]); bounds.north = Math.max(bounds.north, c[1]);
      }
      list.push({ line: line.map(c => [c[0], c[1]]), cls, name: String(pick(p, NAME) ?? 'Unnamed') });
    }
  }
  if (!list.length) throw new Error('The file contains no road lines.');
  // A junction is a point that two or more roads use, or the end of a road.
  for (const { line } of list) line.forEach((c, i) => { const k = key(c); use.set(k, (use.get(k) || 0) + (i === 0 || i === line.length - 1 ? 2 : 1)); });
  const roads = [];
  list.forEach(({ line, cls, name }, n) => {
    let from = 0;
    for (let i = 1; i < line.length; i++) if (i === line.length - 1 || use.get(key(line[i])) > 1) {
      const part = line.slice(from, i + 1); from = i;
      if (metres(...part[0], ...part[part.length - 1]) > 0 || part.length > 2) roads.push({ ufi: `${n}-${i}`, a: key(part[0]), b: key(part[part.length - 1]), line: part, cls, name, track: cls === 7 });
    }
  });
  return { roads, bounds, typed: typed > 0 };
}
