// Open data from the Victorian Government (CC BY 4.0), read directly from its web feature service.
const BASE = 'https://opendata.maps.vic.gov.au/geoserver/wfs?service=WFS&version=2.0.0&request=GetFeature&outputFormat=application/json&srsName=EPSG:4326';
const box = b => [b.west, b.south, b.east, b.north].map(v => v.toFixed(5)).join();

async function get(query, what) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(BASE + query);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = await res.json();
      if (!Array.isArray(doc.features)) throw new Error('unexpected answer');
      return doc;
    } catch (e) {
      if (attempt === 2) throw new Error(`The ${what} did not load from the Vicmap server (${e.message}).`);
      await new Promise(ok => setTimeout(ok, 700 * (attempt + 1)));
    }
  }
}
// The server sends a maximum of 5,000 records for each request and does not give an error.
// Thus, this function loads all the pages and then compares the number of records with the total from the server.
async function getAll(query, what, max, onProgress = () => {}) {
  const first = await get(`${query}&sortBy=ufi&startIndex=0&count=5000`, what), size = first.features.length, total = first.numberMatched ?? first.totalFeatures;
  if (!Number.isFinite(total)) throw new Error(`The Vicmap server did not give the number of records for the ${what}.`);
  if (total > max) throw new Error(`This area has too much ${what}. Zoom in to a smaller area.`);
  onProgress(size, total);
  const pages = [], starts = [];
  for (let i = size; size && i < total; i += size) starts.push(i);
  let done = size;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let i; (i = starts.shift()) !== undefined;) { const p = await get(`${query}&sortBy=ufi&startIndex=${i}&count=${size}`, what); pages.push(p.features); done += p.features.length; onProgress(done, total); }
  }));
  const all = new Map([...first.features, ...pages.flat()].map(f => [f.id, f]));
  if (all.size !== total) throw new Error(`The ${what} is not complete: ${all.size} of ${total} records loaded. Try again.`);
  return { type: 'FeatureCollection', features: [...all.values()] };
}
export const loadRoads = (b, onProgress) => getAll(`&typeNames=open-data-platform:tr_road&propertyName=geom,ufi,class_code,feature_type_code,road_status,vehicular_access,from_ufi,to_ufi,ezi_road_name_label&bbox=${box(b)},EPSG:4326`, 'road data', 40000, onProgress);
export const loadAddresses = (b, onProgress) => getAll(`&typeNames=open-data-platform:address&propertyName=geom,ufi,locality_name,is_primary&bbox=${box(b)},EPSG:4326`, 'address data', 120000, onProgress);
// Large bushfires in the area. One fire can have more than one record, so the records are put in groups.
export async function listFires(b) {
  const cql = encodeURIComponent(`firetype='Bushfire' AND season>=1970 AND area_ha>20 AND BBOX(geom,${box(b)},'EPSG:4326')`);
  const doc = await get(`&typeNames=open-data-platform:fire_history&count=2000&propertyName=season,name,firekey,area_ha&CQL_FILTER=${cql}`, 'fire history');
  const groups = new Map();
  for (const f of doc.features) {
    const p = f.properties, name = (p.name || '').trim(), key = (p.firekey || '').trim() || name || f.id, id = `${p.season}|${key}`;
    const g = groups.get(id) || { season: p.season, name: '', ids: [], ha: 0 };
    g.name ||= name; g.ids.push(f.id); g.ha += p.area_ha || 0;
    groups.set(id, g);
  }
  return [...groups.values()].sort((x, y) => y.ha - x.ha).slice(0, 30);
}
export async function loadFire(ids) {
  const doc = await get(`&typeNames=open-data-platform:fire_history&propertyName=geom,season,name&CQL_FILTER=${encodeURIComponent(`IN (${ids.map(i => `'${i}'`).join()})`)}`, 'fire area');
  if (doc.features.length !== ids.length) throw new Error('The fire area is not complete. Try again.');
  return doc;
}
