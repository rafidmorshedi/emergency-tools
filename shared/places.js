// Place search with a list that is part of the app. No text goes to a server.
const plain = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const country = (() => { try { const d = new Intl.DisplayNames(['en'], { type: 'region' }); return c => d.of(c); } catch { return c => c; } })();
let places = null;
// Gives [{ name, lat, lon }], or throws an error with a text for the user.
export async function findPlaces(text) {
  const t = text.trim(), at = t.match(/^(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)$/);
  if (!t) return [];
  if (at) { const lat = Number(at[1]), lon = Number(at[2]); if (Math.abs(lat) > 80 || Math.abs(lon) > 180) throw new Error('This position is not valid. Write the latitude first, then the longitude.'); return [{ name: t, lat, lon, exact: true }]; }
  if (!places) {
    const r = await fetch(new URL('../vendor/geonames/places.tsv', import.meta.url)).catch(() => null);
    if (!r?.ok) throw new Error('The place list did not load. Try again.');
    places = (await r.text()).split('\n').map(l => l.split('\t')); for (const p of places) p.key = plain(p[0]);
  }
  const [name, ...more] = t.split(',').map(plain), fits = p => more.every(m => !m || plain(country(p[1]) || '').startsWith(m) || p[1].toLowerCase() === m || p[2].toLowerCase() === m);
  const hit = [...places.filter(p => p.key === name && fits(p)), ...places.filter(p => p.key !== name && p.key.startsWith(name) && fits(p))].slice(0, 6);
  if (!hit.length) throw new Error('No place found. The list has places with more than approximately 1,000 people. You can also move the map to the place.');
  return hit.map(p => ({ name: [p[0], p[2], country(p[1])].filter(Boolean).join(', '), lat: +p[3], lon: +p[4] }));
}
