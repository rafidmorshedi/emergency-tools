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
export const MAX_ROADS = 40000;
export async function loadRoads(b) {
  const doc = await get(`&typeNames=open-data-platform:tr_road&count=${MAX_ROADS}&propertyName=geom,ufi,class_code,feature_type_code,road_status,vehicular_access,from_ufi,to_ufi,ezi_road_name_label&bbox=${box(b)},EPSG:4326`, 'road data');
  if (doc.features.length >= MAX_ROADS) throw new Error('This area has too many roads. Zoom in to a smaller area.');
  return doc;
}
export async function loadAddresses(b) {
  const doc = await get(`&typeNames=open-data-platform:address&count=150000&propertyName=geom,locality_name,is_primary&bbox=${box(b)},EPSG:4326`, 'address data');
  if (doc.features.length >= 150000) throw new Error('This area has too many addresses. Zoom in to a smaller area.');
  return doc;
}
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
export const loadFire = ids => get(`&typeNames=open-data-platform:fire_history&propertyName=geom,season,name&CQL_FILTER=${encodeURIComponent(`IN (${ids.map(i => `'${i}'`).join()})`)}`, 'fire area');
