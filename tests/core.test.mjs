import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { decodePng } from '../shared/png.js';
import * as T from '../shared/terrain.js';
import { viewshed, getBit, words, curveDrop } from '../shared/viewshed.js';
import { area, candidateSites, chooseSites, landMask, union } from '../shared/coverage.js';
import { loadCanopy, quadkey, tallestNear } from '../shared/canopy.js';
import { encodeTile } from './png-encode.mjs';

const flat = (w, h, cell, v = 100) => ({ grid: { w, h, cell: new Float64Array(h).fill(cell) }, s: new Float32Array(w * h).fill(v) });
const opt = { tower: 30, target: 0, range: 2000 };

test('PNG decoder returns exact values for all five filters', async () => {
  const rgb = Uint8Array.from({ length: 256 * 256 * 3 }, (_, i) => (i * 7919 >> 3) & 255);
  for (let f = 0; f < 5; f++) {
    const png = encodeTile(rgb, f);
    const out = await decodePng(png.buffer.slice(png.byteOffset, png.byteOffset + png.length));
    assert.deepEqual(Buffer.from(out.rgb), Buffer.from(rgb));
  }
  await assert.rejects(decodePng(new ArrayBuffer(50)), /not a PNG/);
});

test('height code and map coordinates', () => {
  assert.equal(T.decodeHeight(128, 0, 0), 0);
  assert.equal(T.decodeHeight(130, 163, 128), 675.5);
  const g = T.makeGrid({ west: 143.3, east: 143.9, north: -38.45, south: -38.85 }, 11);
  const p = T.cellToLatLon(g, 100, 50);
  assert.deepEqual(T.latLonToCell(g, p.lat, p.lon), { c: 100, r: 50 });
  assert.equal(T.latLonToCell(g, 0, 0), null);
  // One degree of latitude is approximately 111 km.
  const rows = g.cell.reduce((a, b) => a + b, 0) / (g.bounds.north - g.bounds.south);
  assert.ok(Math.abs(rows - 111300) < 300, String(rows));
});

test('one missing tile stops the calculation', async () => {
  const g = T.makeGrid({ west: 143.3, east: 143.4, north: -38.5, south: -38.6 }, 9);
  await assert.rejects(T.loadHeights(g, () => {}, async () => ({ ok: false, status: 404 })), /did not load/);
});

test('flat ground gives a full circle with no holes', () => {
  const { grid, s } = flat(161, 161, 30);
  const b = viewshed(grid, s, s, 80, 80, opt);
  for (let r = 0; r < 161; r++) for (let c = 0; c < 161; c++)
    assert.equal(getBit(b, 161, c, r), +(30 * Math.hypot(c - 80, r - 80) <= 2000), `${c},${r}`);
});

test('a wall makes a shadow of the correct length', () => {
  const { grid, s } = flat(200, 5, 10);
  for (let r = 0; r < 5; r++) s[r * 200 + 50] = 120; // 20 m wall, 500 m from a 30 m tower
  const b = viewshed(grid, s, s, 0, 2, { ...opt, range: 1990 });
  // Similar triangles: 30 m eye, 20 m wall at 500 m, so the shadow ends at 1500 m.
  assert.equal(getBit(b, 200, 49, 2), 1);
  assert.equal(getBit(b, 200, 60, 2), 0);
  assert.equal(getBit(b, 200, 147, 2), 0);
  assert.equal(getBit(b, 200, 153, 2), 1);
});

test('Earth curvature hides low ground beyond the horizon', () => {
  const { grid, s } = flat(800, 3, 50);
  const b = viewshed(grid, s, s, 0, 1, { ...opt, range: 39000 });
  const horizon = Math.sqrt(30 / curveDrop(1)); // approximately 21 km for a 30 m tower
  assert.ok(horizon > 20000 && horizon < 22000);
  assert.equal(getBit(b, 800, Math.floor(horizon / 50) - 10, 1), 1);
  assert.equal(getBit(b, 800, Math.floor(horizon / 50) + 10, 1), 0);
});

test('trees higher than the tower block the view', () => {
  const { grid, s } = flat(101, 101, 30);
  const b = viewshed(grid, s, s.map(v => v + 40), 50, 50, opt);
  assert.ok(area(grid, b) < 30 * 30 * 30);
});

const hills = () => {
  const g = T.makeGrid({ west: 143.3, east: 143.5, north: -38.5, south: -38.62 }, 11);
  return { g, s: T.practiceHeights(g).map(v => Math.max(v, 0)) };
};

test('fast method agrees with a separate slow method on hills', () => {
  const { g, s } = hills();
  const o = { tower: 30, target: 20, range: 6000 };
  const at = (x, y) => {
    const c = Math.min(g.w - 2, Math.floor(x)), r = Math.min(g.h - 2, Math.floor(y)), u = x - c, v = y - r;
    return (s[r * g.w + c] * (1 - u) + s[r * g.w + c + 1] * u) * (1 - v) +
      (s[(r + 1) * g.w + c] * (1 - u) + s[(r + 1) * g.w + c + 1] * u) * v;
  };
  let same = 0, all = 0, fast = 0, slow = 0;
  for (const [oc, or] of [[70, 50], [30, 80], [110, 30]]) {
    const b = viewshed(g, s, s, oc, or, o), cell = g.cell[or], eye = s[or * g.w + oc] + o.tower;
    for (let r = 0; r < g.h; r++) for (let c = 0; c < g.w; c++) {
      const n = Math.hypot(c - oc, r - or), d = n * cell;
      if (!n || d > o.range) continue;
      const target = (s[r * g.w + c] + o.target - curveDrop(d) - eye) / d;
      let seen = 1;
      const steps = Math.ceil(n * 3); // sample three times in each cell
      for (let i = 1; i < steps && seen; i++) {
        const f = i / steps;
        if ((n - n * f) < 0.75) break;
        if ((at(oc + (c - oc) * f, or + (r - or) * f) - curveDrop(d * f) - eye) / (d * f) > target) seen = 0;
      }
      const q = getBit(b, g.w, c, r);
      all++; same += q === seen; fast += q; slow += seen;
    }
  }
  console.log(`agreement ${(100 * same / all).toFixed(2)} %, area ratio ${(fast / slow).toFixed(4)}, cells ${all}`);
  assert.ok(same / all > 0.97);
  assert.ok(Math.abs(fast / slow - 1) < 0.03);
});

test('site choice is never above the limit, and is near the exact best', () => {
  const ratios = [];
  for (let k = 0; k < 6; k++) {
    const g = T.makeGrid({ west: 143.3 + k, east: 143.5 + k, north: -38.5, south: -38.62 - k * 0.01 }, 10);
    const s = T.practiceHeights(g).map((v, i) => Math.max(0, v + 40 * k * Math.sin(i % g.w / (4 + k)))), land = landMask(g, s);
    const sites = candidateSites(g, s, 40);
    assert.ok(sites.length >= 25, `${sites.length} sites`);
    const sets = sites.map(p => viewshed(g, s, s, p.c, p.r, { tower: 20, target: 0, range: 5000 }).map((v, i) => v & land[i]));
    const res = chooseSites(g, sets, 4);
    let best = 0;
    for (let a = 0; a < sets.length; a++) for (let b = a + 1; b < sets.length; b++) {
      const ab = union(sets[0].length, [sets[a], sets[b]]), base = area(g, ab);
      for (let c = b + 1; c < sets.length; c++) best = Math.max(best, base + area(g, sets[c], ab));
    }
    ratios.push(res[2].area / best);
    assert.ok(res[2].area <= best + 1 && res[2].upper >= best - 1);
    for (let i = 1; i < 4; i++) assert.ok(res[i].area >= res[i - 1].area);
    assert.ok(Math.abs(area(g, union(sets[0].length, res[3].sites.map(i => sets[i]))) - res[3].area) < 1);
  }
  console.log(`three sites, chosen/exact best: ${ratios.map(r => r.toFixed(3)).join(' ')}`);
  assert.ok(Math.min(...ratios) >= 0.98);
});

test('fixed towers count first', () => {
  const { grid, s } = flat(100, 40, 30);
  const a = viewshed(grid, s, s, 20, 20, { ...opt, range: 500 }), b = viewshed(grid, s, s, 80, 20, { ...opt, range: 500 });
  const [r] = chooseSites(grid, [a, b], 1, a);
  assert.deepEqual(r.sites, [1]);
  assert.ok(Math.abs(r.area - 2 * area(grid, a)) < 1);
});

test('trees on one ridge hide only the land behind them', () => {
  const { grid, s } = flat(100, 5, 30), tops = s.slice();
  for (let r = 0; r < 5; r++) tops[r * 100 + 20] += 40;
  const b = viewshed(grid, s, tops, 0, 2, { ...opt, range: 2900 });
  assert.equal(getBit(b, 100, 19, 2), 1);
  assert.equal(getBit(b, 100, 21, 2), 0);
  assert.equal(getBit(b, 100, 90, 2), 0);
});

test('false waves in the sea are water, but low land and real islands stay', () => {
  const w = 60, h = 60, g = { w, h, cell: new Float64Array(h).fill(60) }, s = new Float32Array(w * h).fill(-1);
  const set = (c0, c1, r0, r1, v) => { for (let r = r0; r < r1; r++) for (let c = c0; c < c1; c++) s[r * w + c] = v; };
  set(0, 60, 0, 30, 80); set(0, 60, 30, 32, 2);  // hills, then a low beach that touches them
  set(0, 60, 34, 35, 1.8);                        // false wave
  set(10, 14, 45, 49, 12);                        // real island
  const m = landMask(g, s);
  assert.deepEqual([[5, 5], [5, 31], [5, 34], [11, 46], [5, 50]].map(([c, r]) => getBit(m, w, c, r)), [1, 1, 0, 1, 0]);
  const low = new Float32Array(w * h).fill(2);
  assert.equal(getBit(landMask(g, low), w, 30, 30), 1);
});

test('tree map: position, no data, and a failed connection', async () => {
  assert.equal(quadkey(3, 5, 3), '213');
  const g = T.makeGrid({ west: 143.3, east: 143.98, north: -38.45, south: -38.87 }, 11);
  const asked = [];
  const image = (width, bits, value) => ({
    getWidth: () => width, getBitsPerSample: () => bits,
    readRasters: async ({ window: [x0, y0, x1, y1] }) => {
      const out = new Uint8Array((x1 - x0) * (y1 - y0));
      for (let y = y0, i = 0; y < y1; y++) for (let x = x0; x < x1; x++) out[i++] = value(x, y);
      return [out];
    }
  });
  const open = async url => {
    asked.push(url);
    const im = [image(1024, 8, () => 99), image(512, 8, (x, y) => (x + y) % 50), image(512, 1, x => +(x < 300))];
    return { getImageCount: async () => 3, getImage: async i => im[i] };
  };
  const { height, known } = await loadCanopy(g, c => c < 400, () => {}, open);
  assert.ok(asked.length > 0 && asked.every(u => /\/chm\/[0-3]{10}\.tif$/.test(u)));
  for (const [c, r] of [[10, 10], [200, 333], [390, 700]]) {
    const x = (g.x0 + c) % 512, y = (g.y0 + r) % 512, i = r * g.w + c;
    assert.equal(known[i], +(x < 300));
    assert.equal(height[i], x < 300 ? (x + y) % 50 : 0);
  }
  assert.equal(known[5 * g.w + g.w - 1], 0); // no land there, so no file was loaded
  const none = await loadCanopy(g, () => true, () => {}, async () => null);
  assert.equal(none.known.indexOf(1), -1);
  await assert.rejects(loadCanopy(g, () => true, () => {}, async () => { throw new Error('offline'); }), /calculate without the map/);
  assert.equal(tallestNear({ w: 3, h: 1 }, Uint8Array.of(0, 0, 9))[1], 9);
});
