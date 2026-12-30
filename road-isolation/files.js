// Reads GeoJSON, KML, KMZ and zipped shapefiles in the browser. The file does not leave the device.
const MAX = 40e6;
export async function readFile(file) {
  if (file.size > MAX) throw new Error('The file is larger than 40 MB. Use a smaller file.');
  const name = file.name.toLowerCase();
  if (/\.(geo)?json$/.test(name)) { try { return JSON.parse(await file.text()); } catch { throw new Error('The file is not valid GeoJSON.'); } }
  if (name.endsWith('.kml')) return kml(await file.text());
  const buffer = await file.arrayBuffer();
  if (name.endsWith('.kmz')) return kml(await unzip(buffer, /\.kml$/i));
  if (name.endsWith('.zip')) {
    const shp = (await import('../vendor/shpjs/shp.esm.min.js')).default;
    let r; try { r = await shp(buffer); } catch (e) { throw new Error(`The shapefile did not open (${e.message}). The zip must contain the .shp, .dbf and .prj files.`); }
    return { type: 'FeatureCollection', features: [r].flat().flatMap(c => c.features) };
  }
  throw new Error('The app cannot read this type of file. Use GeoJSON, KML, KMZ or a zipped shapefile.');
}
export function kml(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('The KML file is not valid.');
  const all = (n, tag) => [...n.getElementsByTagNameNS('*', tag)];
  const coords = n => (all(n, 'coordinates')[0]?.textContent || '').trim().split(/\s+/).filter(Boolean).map(t => t.split(',').slice(0, 2).map(Number));
  const features = [], add = (type, coordinates) => features.push({ type: 'Feature', properties: {}, geometry: { type, coordinates } });
  for (const p of all(doc, 'Polygon')) add('Polygon', [...all(p, 'outerBoundaryIs'), ...all(p, 'innerBoundaryIs')].map(coords).filter(r => r.length > 2));
  for (const l of all(doc, 'LineString')) add('LineString', coords(l));
  for (const p of all(doc, 'Point')) add('Point', coords(p)[0]);
  if (!features.length) throw new Error('The KML file contains no areas, lines or points.');
  return { type: 'FeatureCollection', features };
}
export async function unzip(buffer, pattern) {
  const v = new DataView(buffer), b = new Uint8Array(buffer);
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('The KMZ file is not valid.');
  for (let i = 0, p = v.getUint32(end + 16, true), n = v.getUint16(end + 10, true); i < n; i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true), nl = v.getUint16(p + 28, true), at = v.getUint32(p + 42, true);
    if (pattern.test(new TextDecoder().decode(b.subarray(p + 46, p + 46 + nl)))) {
      const s = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), data = b.subarray(s, s + size);
      return method ? new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : new TextDecoder().decode(data);
    }
    p += 46 + nl + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  throw new Error('The KMZ file contains no KML file.');
}
