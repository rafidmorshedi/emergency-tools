// Recovery plan: which crew assesses and clears which blocked road, and in which order.
// Each job is one blocked road section. A crew drives to it on open roads only, assesses it, clears it,
// and leaves at the other end. Then all crews can use it. This is a crew scheduling and routing problem.
// The exact answer is not practical, so the code builds good orders and improves them.
import { SPEED, Sets, accessNode, components, hours, metres } from '../shared/network.js';

class Heap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(k, v) {
    const a = this.a; let i = a.length; a.push([k, v]);
    while (i) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) { let c = 2 * i + 1; if (c >= a.length) break; if (c + 1 < a.length && a[c + 1][0] < a[c][0]) c++; if (a[i][0] <= a[c][0]) break; [a[i], a[c]] = [a[c], a[i]]; i = c; }
    }
    return top;
  }
}
// The same, with number arrays only. This one is for the part of the code that runs many thousands of times.
class FastHeap {
  constructor() { this.k = new Float64Array(1024); this.v = new Int32Array(1024); this.size = 0; }
  clear() { this.size = 0; }
  top() { return this.k[0]; }
  push(k, v) {
    let i = this.size++;
    if (i >= this.k.length) { const a = new Float64Array(2 * i), b = new Int32Array(2 * i); a.set(this.k); b.set(this.v); this.k = a; this.v = b; }
    const K = this.k, V = this.v;
    while (i) { const p = (i - 1) >> 1; if (K[p] <= k) break; K[i] = K[p]; V[i] = V[p]; i = p; }
    K[i] = k; V[i] = v;
  }
  pop() {
    const K = this.k, V = this.v, out = V[0], n = --this.size, k = K[n], v = V[n];
    let i = 0;
    for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && K[c + 1] < K[c]) c++; if (K[c] >= k) break; K[i] = K[c]; V[i] = V[c]; i = c; }
    K[i] = k; V[i] = v;
    return out;
  }
}
// Removes the nodes of the open network that cannot change a travel time: dead ends and points in the middle of a road.
export function compactGraph(net, blocks, keep) {
  const links = net.nodes.map(() => new Map()), link = (a, b, h) => { if (a !== b && h < (links[a].get(b) ?? Infinity)) { links[a].set(b, h); links[b].set(a, h); } };
  for (const e of net.edges) if (!blocks.has(e.id)) link(e.a, e.b, hours(e));
  const stack = net.nodes.map((_, i) => i);
  while (stack.length) {
    const n = stack.pop(), l = links[n];
    if (keep.has(n) || l.size > 2 || !l.size) continue;
    const near = [...l]; l.clear();
    for (const [m] of near) { links[m].delete(n); stack.push(m); }
    if (near.length === 2) link(near[0][0], near[1][0], near[0][1] + near[1][1]);
  }
  const nodes = net.nodes.map((_, i) => i).filter(i => keep.has(i) || links[i].size), index = new Map(nodes.map((n, i) => [n, i])), start = new Int32Array(nodes.length + 1), to = [], cost = [];
  nodes.forEach((n, i) => { for (const [m, h] of links[n]) { to.push(index.get(m)); cost.push(h); } start[i + 1] = to.length; });
  return { nodes, index, count: nodes.length, start, to: Int32Array.from(to), cost: Float64Array.from(cost) };
}
// Travel hours from one node to the others on the edges that `usable` permits.
export function drive(net, from, usable, targets) {
  const dist = new Map([[from, 0]]), via = new Map(), done = new Set(), q = new Heap();
  let left = targets ? targets.size : Infinity;
  q.push(0, from);
  while (q.size && left > 0) {
    const [d, n] = q.pop();
    if (done.has(n)) continue;
    done.add(n);
    if (targets?.has(n)) left--;
    for (const id of net.nodes[n].edges) {
      if (!usable(id)) continue;
      const e = net.edges[id], m = e.a === n ? e.b : e.a, nd = d + hours(e);
      if (nd < (dist.get(m) ?? Infinity)) { dist.set(m, nd); via.set(m, [n, id]); q.push(nd, m); }
    }
  }
  return { dist, via };
}

export function jobHours(e, blocks, s) {
  let km = 0, points = 0;
  for (const [a, b] of blocks) { const l = (b - a) * e.len / 1000; if (l === 0) points++; km += l; }
  return { km, points, work: km / s.assess + km / s.clear + points * s.point, drive: Math.max(0, e.len / 1000 - km) / SPEED[e.cls] };
}

// settings: { crews, bases: [node], assess, clear: km/h, point: hours, goal: 'people'|'balance'|'travel', all: boolean }
export function makePlan(net, addresses, blocks, settings, onProgress = () => {}, budget = 6000) {
  const base = components(net, new Map()), now = components(net, blocks);
  const comp = n => now.sets.find(n), isOn = c => now.connected.has(c);
  const jobs = [];
  for (const [id, b] of blocks) {
    const e = net.edges[id];
    if (!base.connected.has(base.sets.find(e.a))) continue;
    const h = jobHours(e, b, settings);
    jobs.push({ edge: id, a: e.a, b: e.b, ca: comp(e.a), cb: comp(e.b), on: 0, ...h, hours: h.work + h.drive });
  }
  const jobOf = new Map(jobs.map((j, i) => [j.edge, i])), weight = new Map();
  let isolated = 0;
  for (const ad of addresses) {
    if (!base.connected.has(base.sets.find(net.edges[ad.edge].a))) continue;
    const n = accessNode(net, blocks, ad);
    if (n < 0) { jobs[jobOf.get(ad.edge)].on++; isolated++; } else if (!isOn(comp(n))) { weight.set(comp(n), (weight.get(comp(n)) || 0) + 1); isolated++; }
  }
  // The work starts from the roads that the crews can reach. A different road out of the area is not a start point,
  // because the app does not know the roads outside the area.
  const reach = new Set(settings.bases.map(comp));
  const tree = { parent: new Int32Array(jobs.length).fill(-1), gain: new Float64Array(jobs.length) }, order = priorities(jobs, weight, c => reach.has(c), tree), needed = new Set(order);
  let use = jobs.map((_, i) => i);
  if (!settings.all) use = use.filter(i => needed.has(i));
  if (!use.length) return { jobs: [], crews: [], isolated, events: [], needed: 0, notReached: 0, hours: 0 };

  // The open roads as a small graph: only the job ends, the crew bases and the junctions between them stay.
  const terminals = new Set(settings.bases);
  for (const i of use) { terminals.add(jobs[i].a); terminals.add(jobs[i].b); }
  const g = compactGraph(net, blocks, terminals), T = g.index, N = g.count;
  const at = Array.from({ length: N }, () => []), endA = new Int32Array(jobs.length), endB = new Int32Array(jobs.length), through = new Float64Array(jobs.length);
  for (const i of use) { endA[i] = T.get(jobs[i].a); endB[i] = T.get(jobs[i].b); through[i] = hours(net.edges[jobs[i].edge]); at[endA[i]].push(i); if (endB[i] !== endA[i]) at[endB[i]].push(i); }
  const bases = settings.bases.map(b => T.get(b)), used = new Set(use), crewCount = settings.crews;
  const dist = new Float64Array(N), stamp = new Int32Array(N), closed = new Int32Array(N), q = new FastHeap();
  let mark = 0;
  const part = Int32Array.from(g.nodes, comp);

  // One plan. Each crew takes a group of roads and does all of it, nearest road first. Then it selects the next group.
  // A low key gives a group priority. With `rate`, the crew selects the group with the most addresses for each hour, travel included.
  function decode(grouping, keys, rate) {
    const { of, work, gain } = grouping, count = work.length, left = new Int32Array(count);
    for (const i of use) left[of[i]]++;
    const crews = Array.from({ length: crewCount }, (_, c) => ({ pos: bases[c % bases.length], free: 0, last: 0, travel: 0, work: 0, group: -1, jobs: [] }));
    const taken = new Uint8Array(jobs.length), open = new Uint8Array(jobs.length), finish = new Float64Array(jobs.length).fill(Infinity), pending = new Heap(), busy = new Uint8Array(count);
    // The number of job ends that wait in each connected part, so that a crew with no work does not search the map.
    const sets = new Sets(net.nodes.length), waits = new Int32Array(net.nodes.length);
    for (const i of use) { waits[part[endA[i]]]++; waits[part[endB[i]]]++; }
    let todo = use.length, low = Infinity;
    if (rate) for (let k = 0; k < count; k++) low = Math.min(low, keys[k] / gain[k]);
    while (todo) {
      let crew = crews[0];
      for (const c of crews) if (c.free < crew.free || (c.free === crew.free && c.last > crew.last)) crew = c;
      if (crew.free === Infinity) break;
      while (pending.size && pending.a[0][0] <= crew.free) {
        const i = pending.pop()[1], a = sets.find(part[endA[i]]), b = sets.find(part[endB[i]]);
        open[i] = 1;
        if (a !== b) { const sum = waits[a] + waits[b]; waits[sets.join(a, b)] = sum; }
      }
      if (!waits[sets.find(part[crew.pos])]) { crew.free = pending.size ? pending.a[0][0] : Infinity; continue; }
      if (crew.group >= 0 && !left[crew.group]) crew.group = -1;
      let best = -1, go = 0, end = 0;
      for (let pass = crew.group >= 0 ? 0 : 1; pass < 3 && best < 0; pass++) {
        // Pass 0: the nearest road in the group of this crew. Pass 1: a new group. Pass 2: help a different crew.
        if (pass === 1 && crew.group >= 0) { busy[crew.group]--; crew.group = -1; }
        let score = Infinity;
        mark++; q.clear(); dist[crew.pos] = 0; stamp[crew.pos] = mark; q.push(0, crew.pos);
        while (q.size) {
          const d = q.top(), n = q.pop();
          if (closed[n] === mark) continue;
          if ((pass === 1 && rate ? d * low : d) >= score) break;
          closed[n] = mark;
          const list = at[n];
          for (let x = 0; x < list.length; x++) {
            const i = list[x];
            if (!taken[i]) {
              const k = of[i];
              if (pass === 1 ? busy[k] : !pass && k !== crew.group) continue;
              const v = pass !== 1 ? d : rate ? (d + work[k]) * keys[k] / gain[k] : d + keys[k];
              if (v < score) { score = v; best = i; go = d; end = n; }
            } else if (open[i]) {
              const m = endA[i] === n ? endB[i] : endA[i], nd = d + through[i];
              if (stamp[m] !== mark || nd < dist[m]) { stamp[m] = mark; dist[m] = nd; q.push(nd, m); }
            }
          }
          for (let x = g.start[n]; x < g.start[n + 1]; x++) {
            const m = g.to[x], nd = d + g.cost[x];
            if (stamp[m] !== mark || nd < dist[m]) { stamp[m] = mark; dist[m] = nd; q.push(nd, m); }
          }
        }
      }
      if (best < 0) { crew.free = pending.size ? pending.a[0][0] : Infinity; continue; }
      const j = jobs[best], begin = crew.free + go;
      if (crew.group < 0) { crew.group = of[best]; busy[crew.group]++; }
      left[of[best]]--; taken[best] = 1; todo--; waits[sets.find(part[endA[best]])]--; waits[sets.find(part[endB[best]])]--;
      finish[best] = begin + j.hours;
      crew.jobs.push({ job: best, group: of[best], leave: crew.free, start: begin, finish: finish[best], from: crew.pos, enter: end });
      crew.travel += go; crew.work += j.hours; crew.free = crew.last = finish[best]; crew.pos = end === endA[best] ? endB[best] : endA[best];
      pending.push(finish[best], best);
    }
    return { crews, finish, left: todo, ...reconnect(finish) };
  }
  // Time at which each address gets its connection back.
  function reconnect(finish) {
    const sets = new Sets(net.nodes.length), on = new Set(), load = new Map(weight), events = [];
    for (const c of now.connected) on.add(c);
    let sum = 0, last = 0;
    const done = use.filter(i => finish[i] < Infinity).sort((a, b) => finish[a] - finish[b]);
    for (const i of done) {
      const j = jobs[i], t = finish[i], a = sets.find(j.ca), b = sets.find(j.cb), good = on.has(a) || on.has(b);
      const total = (a === b ? load.get(a) || 0 : (load.get(a) || 0) + (load.get(b) || 0)) + j.on, r = sets.join(a, b);
      if (good) { on.add(r); load.set(r, 0); if (total) { events.push({ t, count: total, job: i }); sum += total * t; } } else load.set(r, total);
      last = Math.max(last, t);
    }
    const back = events.reduce((s, e) => s + e.count, 0);
    return { events, wait: isolated ? (sum + (isolated - back) * 10 * last) / isolated : 0, mean: back ? sum / back : 0, back, hours: last };
  }
  const goal = p => {
    const travel = p.crews.reduce((s, c) => s + c.travel, 0), each = travel / crewCount, miss = p.left * 1000;
    // Each change to a different job costs the crew a few minutes, so a plan with fewer and larger jobs is better.
    const change = 0.05 * p.crews.reduce((s, c) => s + c.jobs.reduce((n, x, i) => n + (!i || x.group !== c.jobs[i - 1].group), 0), 0) / crewCount;
    if (settings.goal === 'travel') return travel + 0.02 * p.wait + 0.02 * p.hours + miss;
    if (settings.goal === 'balance') return p.wait + 0.7 * each + 0.05 * p.hours + change + miss;
    return p.wait + 0.1 * each + 0.01 * p.hours + change + miss;
  };
  const t0 = performance.now(), single = groups(0), flat = new Float64Array(single.work.length);
  const simple = decode(single, flat, false);
  // In a large plan, a list of single small streets is not practical for the crews. There, the streets are always in groups.
  const large = use.length > 150 && settings.goal !== 'travel'; // for the least travel, the nearest road first is already a good route
  let tries = 1, plan = simple, value = large ? Infinity : goal(simple), state = { grouping: single, keys: flat, rate: false };
  const attempt = (grouping, keys, rate) => {
    const d = decode(grouping, keys, rate), v = goal(d); tries++;
    if (v < value - 1e-9) { plan = d; value = v; state = { grouping, keys, rate }; return true; }
    return false;
  };
  // First: different group sizes and different strengths of the priority.
  const starts = large ? [zones(2), groups(2), zones(1), groups(1), zones(4), groups(4), zones(0.5), groups(0.5)] : [0, 0.25, 0.5, 1, 2, 4].map(cap => (cap ? groups(cap) : single)), list = [];
  for (const s of starts) {
    list.push([s, new Float64Array(s.work.length).fill(1), true]);
    for (const p of large ? [0, 0.05, 0.25, 1] : [0, 0.02, 0.05, 0.1, 0.25, 1, 20]) list.push([s, s.key.map(k => k * p), false]);
  }
  list.forEach((x, i) => { if (performance.now() - t0 < budget * 0.6) { attempt(...x); onProgress(0.05 + 0.45 * i / list.length, `${tries} plans compared`); } });
  // Then: small random changes to the priorities of the best plan.
  let seed = 7;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 2 ** 32; };
  const limit = settings.maxTries || Infinity;
  for (let stuck = 0; stuck < 600 && use.length > 1 && tries < limit; tries % 5 || onProgress(0.5 + 0.5 * Math.max((performance.now() - t0) / budget, stuck / 600), `${tries} plans compared`)) {
    if (performance.now() - t0 > budget) break;
    const { grouping, keys, rate } = state, next = keys.slice(), n = next.length, span = rate ? 0 : Math.max(0.05, keys.reduce((a, b) => Math.max(a, b), 0));
    for (let c = 1 + Math.floor(rnd() * Math.min(4, n)); c--;) {
      const k = Math.floor(rnd() * n), m = Math.floor(rnd() * n), way = rnd();
      if (rate) next[k] *= Math.exp(3 * (rnd() - 0.5)); else if (way < 0.4) next[k] = next[m] + 0.01 * (rnd() - 0.5); else if (way < 0.7) { const x = next[k]; next[k] = next[m]; next[m] = x; } else next[k] = Math.max(0, next[k] + span * (rnd() - 0.5) * (way < 0.85 ? 0.1 : 1));
    }
    stuck = attempt(grouping, next, rate) ? 0 : stuck + 1;
  }
  return finishPlan(plan, simple, tries);

  // Puts small streets that are near each other into one group, with a maximum of `cap` hours of work.
  // Roads that lead to more than `cap` hours of work stay separate, so side streets do not delay them.
  function groups(cap) {
    const size = jobs.length, total = new Float64Array(size), behind = new Float64Array(size), units = [], unitOf = new Int32Array(size).fill(-1);
    for (let i = 0; i < size; i++) { total[i] = jobs[i].hours; behind[i] = tree.gain[i] || 0; }
    for (let x = order.length - 1; x >= 0; x--) { const i = order[x], p = tree.parent[i]; if (p >= 0) { total[p] += total[i]; behind[p] += behind[i]; } }
    const trunkKids = new Map();
    for (const i of order) if (total[i] > cap && tree.parent[i] >= 0) trunkKids.set(tree.parent[i], (trunkKids.get(tree.parent[i]) || 0) + 1);
    const add = (i, trunk) => { unitOf[i] = units.length; units.push({ jobs: [i], work: jobs[i].hours, trunk, all: total[i], gain: behind[i], first: units.length }); };
    for (const i of order) {
      const p = tree.parent[i], u = p >= 0 ? units[unitOf[p]] : null;
      if (total[i] > cap) {
        if (u?.trunk && trunkKids.get(p) === 1 && u.work + jobs[i].hours <= cap) { u.jobs.push(i); u.work += jobs[i].hours; unitOf[i] = unitOf[p]; } else add(i, true);
      } else if (u && !u.trunk) { u.jobs.push(i); u.work += jobs[i].hours; unitOf[i] = unitOf[p]; } else add(i, false);
    }
    for (const i of use) if (unitOf[i] < 0) add(i, false);
    // Join the small units with their neighbours.
    const near = units.filter(u => !u.trunk), spot = u => net.nodes[jobs[u.jobs[0]].a], done = new Set(), merged = new Set();
    for (const u of near) {
      if (done.has(u) || u.work >= cap) continue;
      const need = needed.has(u.jobs[0]);
      const others = near.filter(v => v !== u && !done.has(v) && needed.has(v.jobs[0]) === need).map(v => [metres(spot(u).lon, spot(u).lat, spot(v).lon, spot(v).lat), v]).filter(x => x[0] < 400 + 600 * cap).sort((x, y) => x[0] - y[0]);
      for (const [, v] of others) if (u.work + v.work <= cap) { u.jobs.push(...v.jobs); u.work += v.work; u.all += v.all; u.gain += v.gain; done.add(v); merged.add(v); }
      done.add(u);
    }
    const keep = units.filter(u => !merged.has(u)), of = new Int32Array(size).fill(-1);
    keep.forEach((u, k) => { for (const i of u.jobs) of[i] = k; });
    // The key is the time at which the work on this group must start if the crews follow the priorities exactly.
    const key = new Float64Array(keep.length); let sum = 0;
    keep.forEach((u, k) => { key[k] = sum / crewCount + (needed.has(u.jobs[0]) ? 0 : net.edges[jobs[u.jobs[0]].edge].cls / 4); sum += u.work; });
    return { of, key, work: Float64Array.from(keep, u => Math.max(u.all, 1e-4)), gain: Float64Array.from(keep, u => u.gain + 0.01) };
  }

  // Zones for a dense town: streets that touch each other, with approximately `cap` hours of work in each zone.
  // The roads that lead to a large part of the town stay separate.
  function zones(cap) {
    const size = jobs.length, total = new Float64Array(size), behind = new Float64Array(size), of = new Int32Array(size).fill(-1), ends = new Map(), list = [];
    for (const i of use) { total[i] = jobs[i].hours; behind[i] = tree.gain[i] || 0; for (const n of [jobs[i].a, jobs[i].b]) { if (!ends.has(n)) ends.set(n, []); ends.get(n).push(i); } }
    for (let x = order.length - 1; x >= 0; x--) { const i = order[x], p = tree.parent[i]; if (p >= 0) { total[p] += total[i]; behind[p] += behind[i]; } }
    const all = use.reduce((s, i) => s + jobs[i].hours, 0), main = Math.max(3 * cap, 0.06 * all), isMain = i => needed.has(i) && total[i] > main;
    const mid = jobs.map(j => { const a = net.nodes[j.a], b = net.nodes[j.b]; return [(a.lon + b.lon) / 2, (a.lat + b.lat) / 2]; }), gap = (i, c) => metres(mid[i][0], mid[i][1], c[0], c[1]);
    const next = i => [...ends.get(jobs[i].a), ...ends.get(jobs[i].b)];
    // Grow one zone from a first road. Always add the nearest road that touches the zone.
    const grow = (first, same) => {
      const z = { jobs: [], work: 0 }, edge = new Set([first]), k = list.length; list.push(z);
      while (edge.size && z.work < cap) {
        let best = -1, far = Infinity;
        for (const i of edge) { const d = gap(i, mid[first]); if (d < far) { far = d; best = i; } }
        edge.delete(best); of[best] = k; z.jobs.push(best); z.work += jobs[best].hours;
        for (const m of next(best)) if (of[m] < 0 && isMain(m) === same && needed.has(m) === needed.has(first)) edge.add(m);
      }
    };
    for (const i of [...order, ...use.filter(i => !needed.has(i))]) if (of[i] < 0) grow(i, isMain(i));
    // A small rest joins the nearest zone of the same type that has space.
    const centre = z => mid[z.jobs[0]], small = list.map((z, k) => k).filter(k => list[k].work < 0.4 * cap).sort((a, b) => list[a].work - list[b].work);
    for (const k of small) {
      const z = list[k], kind = isMain(z.jobs[0]), need = needed.has(z.jobs[0]);
      if (kind) continue;
      let best = -1, far = 300 + 500 * cap;
      list.forEach((y, m) => { if (m === k || !y.jobs.length || y.work + z.work > 1.4 * cap || isMain(y.jobs[0]) || needed.has(y.jobs[0]) !== need) return; const d = gap(z.jobs[0], centre(y)); if (d < far) { far = d; best = m; } });
      if (best >= 0) { for (const i of z.jobs) of[i] = best; list[best].jobs.push(...z.jobs); list[best].work += z.work; z.jobs = []; }
    }
    const rank = new Map(order.map((i, r) => [i, r])), keep = list.filter(z => z.jobs.length).map(z => ({ ...z, first: z.jobs.reduce((r, i) => Math.min(r, rank.get(i) ?? 1e9), 1e9) })).sort((a, b) => a.first - b.first);
    const key = new Float64Array(keep.length); let sum = 0;
    keep.forEach((z, k) => { for (const i of z.jobs) of[i] = k; key[k] = sum / crewCount; sum += z.work; });
    const big = z => isMain(z.jobs[0]), most = (z, a) => z.jobs.reduce((m, i) => Math.max(m, a[i]), 0);
    return { of, key, work: Float64Array.from(keep, z => (big(z) ? most(z, total) : z.work)), gain: Float64Array.from(keep, z => (big(z) ? most(z, behind) : z.jobs.reduce((s, i) => s + (tree.gain[i] || 0), 0)) + 0.01) };
  }

  function finishPlan(p, first, count) {
    // Real driving paths. At each departure, only roads that are open at that time are used.
    const crews = p.crews.map(c => ({
      travel: c.travel, work: c.work, jobs: c.jobs.map(x => {
        const usable = id => !blocks.has(id) || p.finish[jobOf.get(id)] <= x.leave + 1e-9;
        const from = g.nodes[x.from], enter = g.nodes[x.enter], { via } = drive(net, from, usable, new Set([enter])), path = [];
        for (let n = enter; n !== from && via.has(n);) { const [m, id] = via.get(n); path.unshift([id, net.edges[id].a === m]); n = m; }
        return { ...x, path, km: path.reduce((s, [id]) => s + net.edges[id].len / 1000, 0) };
      })
    }));
    const sum = q => ({ wait: q.mean, back: q.back, travel: q.crews.reduce((s, c) => s + c.travel, 0), hours: q.hours });
    return { jobs: jobs.map((j, i) => ({ ...j, needed: needed.has(i), used: used.has(i), finish: p.finish[i] })), crews, isolated, back: p.back, events: p.events, hours: p.hours, needed: needed.size, notReached: p.left, plan: sum(p), nearest: sum(first), tries: count };
  }
}

// First order: again and again, take the path that gives back the most addresses for each hour of work.
// `tree` gets the job before each job (its parent) and the addresses that each job gives back.
export function priorities(jobs, weightIn, isOn, tree = { parent: [], gain: [] }) {
  const weight = new Map(weightIn), on = new Set(), opener = new Map(), links = new Map(), order = [], done = new Set();
  const add = (c, i) => { if (!links.has(c)) links.set(c, []); links.get(c).push(i); };
  jobs.forEach((j, i) => { add(j.ca, i); if (j.cb !== j.ca) add(j.cb, i); if (isOn(j.ca)) on.add(j.ca); if (isOn(j.cb)) on.add(j.cb); });
  const onEdge = jobs.map(j => j.on);
  for (;;) {
    const dist = new Map(), gain = new Map(), via = new Map(), closed = new Set(), q = new Heap();
    for (const c of on) { dist.set(c, 0); gain.set(c, 0); q.push(0, c); }
    let best = null;
    const consider = (g, d, c, last) => { if (g > 0 && (!best || g / d > best.g / best.d)) best = { g, d, c, last }; };
    while (q.size) {
      const [d, c] = q.pop();
      if (closed.has(c)) continue;
      closed.add(c);
      if (d > 0) consider(gain.get(c), d, c, -1);
      for (const i of links.get(c) || []) {
        if (done.has(i)) continue;
        const j = jobs[i], m = j.ca === c ? j.cb : j.ca, nd = d + Math.max(j.hours, 1e-6);
        if (onEdge[i]) consider(gain.get(c) + onEdge[i] + (closed.has(m) ? 0 : weight.get(m) || 0), nd, c, i);
        if (nd < (dist.get(m) ?? Infinity)) { dist.set(m, nd); gain.set(m, gain.get(c) + onEdge[i] + (weight.get(m) || 0)); via.set(m, [c, i]); q.push(nd, m); }
      }
    }
    if (!best) return order;
    const path = best.last >= 0 ? [best.last] : [];
    for (let c = best.c; via.has(c) && !on.has(c);) { const [p, i] = via.get(c); path.unshift(i); c = p; }
    for (const i of path) {
      const j = jobs[i], side = on.has(j.ca) ? j.ca : j.cb;
      order.push(i); done.add(i);
      tree.parent[i] = opener.get(side) ?? -1; tree.gain[i] = onEdge[i]; onEdge[i] = 0;
      for (const c of [j.ca, j.cb]) if (!on.has(c)) { on.add(c); opener.set(c, i); tree.gain[i] += weight.get(c) || 0; weight.set(c, 0); }
    }
  }
}
