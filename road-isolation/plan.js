// Recovery plan: which crew assesses and clears which blocked road, and in which order.
// Each job is one blocked road section. A crew drives to it on open roads only, assesses it, clears it,
// and leaves at the other end. Then all crews can use it. This is a crew scheduling and routing problem.
// The exact answer is not practical, so the code builds good orders and improves them.
import { SPEED, Sets, accessNode, components, hours } from '../shared/network.js';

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
  const order = priorities(jobs, weight, c => reach.has(c)), needed = new Set(order);
  let use = jobs.map((_, i) => i);
  if (!settings.all) use = use.filter(i => needed.has(i));
  if (!use.length) return { jobs: [], crews: [], isolated, events: [], needed: 0, notReached: 0, hours: 0 };

  // Terminals are the ends of the jobs and the crew bases. Travel times on open roads are calculated one time.
  const terminals = new Set(settings.bases);
  for (const i of use) { terminals.add(jobs[i].a); terminals.add(jobs[i].b); }
  const byComp = new Map(), near = new Map(), at = new Map();
  for (const t of terminals) { const c = comp(t); if (!byComp.has(c)) byComp.set(c, new Set()); byComp.get(c).add(t); at.set(t, []); }
  let k = 0;
  for (const t of terminals) {
    const mates = byComp.get(comp(t));
    if (mates.size > 1) {
      const { dist } = drive(net, t, id => !blocks.has(id), mates);
      near.set(t, [...mates].filter(m => m !== t && dist.has(m)).map(m => [m, dist.get(m)]));
    } else near.set(t, []);
    if (++k % 10 === 0) onProgress(0.4 * k / terminals.size, `Travel times: ${k} of ${terminals.size}`);
  }
  for (const i of use) { at.get(jobs[i].a).push(i); if (jobs[i].b !== jobs[i].a) at.get(jobs[i].b).push(i); }

  const critical = order, used = new Set(use);
  function decode(seq, pull) {
    const rank = new Float64Array(jobs.length).fill(seq.length);
    seq.forEach((j, i) => { rank[j] = i; });
    for (const i of use) if (!needed.has(i)) rank[i] += 1 + net.edges[jobs[i].edge].cls / 4;
    const crews = Array.from({ length: settings.crews }, (_, c) => ({ pos: settings.bases[c % settings.bases.length], free: 0, travel: 0, work: 0, jobs: [] }));
    const taken = new Uint8Array(jobs.length), open = new Uint8Array(jobs.length), finish = new Float64Array(jobs.length).fill(Infinity), pending = new Heap();
    let left = use.length;
    while (left) {
      const crew = crews.reduce((a, b) => (b.free < a.free ? b : a));
      if (crew.free === Infinity) break;
      while (pending.size && pending.a[0][0] <= crew.free) open[pending.pop()[1]] = 1;
      let best = -1, score = Infinity, go = 0, end = 0;
      const dist = new Map([[crew.pos, 0]]), done = new Set(), q = new Heap();
      q.push(0, crew.pos);
      while (q.size) {
        const [d, n] = q.pop();
        if (done.has(n)) continue;
        if (d >= score) break;
        done.add(n);
        for (const i of at.get(n)) {
          if (!taken[i]) { const v = d + pull * rank[i]; if (v < score) { score = v; best = i; go = d; end = n; } } else if (open[i]) {
            const j = jobs[i], m = j.a === n ? j.b : j.a, nd = d + hours(net.edges[j.edge]);
            if (nd < (dist.get(m) ?? Infinity)) { dist.set(m, nd); q.push(nd, m); }
          }
        }
        for (const [m, t] of near.get(n)) if (d + t < (dist.get(m) ?? Infinity)) { dist.set(m, d + t); q.push(d + t, m); }
      }
      if (best < 0) { crew.free = pending.size ? pending.a[0][0] : Infinity; continue; }
      const j = jobs[best], start = crew.free + go;
      taken[best] = 1; left--;
      finish[best] = start + j.hours;
      crew.jobs.push({ job: best, leave: crew.free, start, finish: finish[best], from: crew.pos, enter: end });
      crew.travel += go; crew.work += j.hours; crew.free = finish[best]; crew.pos = end === j.a ? j.b : j.a;
      pending.push(finish[best], best);
    }
    return { crews, finish, left, ...reconnect(finish) };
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
    const travel = p.crews.reduce((s, c) => s + c.travel, 0), miss = p.left * 1000;
    if (settings.goal === 'travel') return travel + 0.05 * p.hours + 0.02 * p.wait + miss;
    if (settings.goal === 'balance') return p.wait + 0.5 * travel / settings.crews + 0.05 * p.hours + miss;
    return p.wait + 0.01 * travel + 0.01 * p.hours + miss;
  };
  const t0 = performance.now(), simple = decode(critical, 0), PULLS = [10, 1, 0.3, 0.1, 0.03, 0.01];
  let seq = [...critical], pull = 0, plan = simple, value = goal(simple);
  for (const p of PULLS) { const d = decode(critical, p), v = goal(d); if (v < value - 1e-9) { plan = d; value = v; pull = p; } }
  let seed = 7;
  const rnd = n => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor(seed / 2 ** 32 * n); };
  let tries = PULLS.length + 1;
  if (seq.length > 1) for (let stuck = 0; stuck < 400; tries++) {
    const spent = performance.now() - t0;
    if (spent > budget) break;
    if (tries % 5 === 0) onProgress(0.4 + 0.6 * Math.max(spent / budget, stuck / 400), `${tries} plans compared`);
    const next = [...seq], n = 1 + rnd(Math.min(4, next.length - 1)), from = rnd(next.length - n + 1), cut = next.splice(from, n);
    next.splice(rnd(next.length + 1), 0, ...cut);
    const p = rnd(4) ? pull : PULLS[rnd(PULLS.length)], d = decode(next, p), v = goal(d);
    if (v < value - 1e-9) { seq = next; pull = p; plan = d; value = v; stuck = 0; } else stuck++;
  }
  return finishPlan(plan, simple, tries);

  function finishPlan(p, first, count) {
    // Real driving paths. At each departure, only roads that are open at that time are used.
    const crews = p.crews.map(c => ({
      travel: c.travel, work: c.work, jobs: c.jobs.map(x => {
        const usable = id => !blocks.has(id) || p.finish[jobOf.get(id)] <= x.leave + 1e-9;
        const { via } = drive(net, x.from, usable, new Set([x.enter])), path = [];
        for (let n = x.enter; n !== x.from && via.has(n);) { const [m, id] = via.get(n); path.unshift([id, net.edges[id].a === m]); n = m; }
        return { ...x, path, km: path.reduce((s, [id]) => s + net.edges[id].len / 1000, 0) };
      })
    }));
    const sum = q => ({ wait: q.mean, back: q.back, travel: q.crews.reduce((s, c) => s + c.travel, 0), hours: q.hours });
    return { jobs: jobs.map((j, i) => ({ ...j, needed: needed.has(i), used: used.has(i), finish: p.finish[i] })), crews, isolated, back: p.back, events: p.events, hours: p.hours, needed: needed.size, notReached: p.left, plan: sum(p), nearest: sum(first), tries: count };
  }
}

// First order: again and again, take the path that gives back the most addresses for each hour of work.
export function priorities(jobs, weightIn, isOn) {
  const weight = new Map(weightIn), on = new Set(), links = new Map(), order = [], done = new Set();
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
    for (const i of path) { if (!done.has(i)) order.push(i); done.add(i); onEdge[i] = 0; for (const c of [jobs[i].ca, jobs[i].cb]) { on.add(c); weight.set(c, 0); } }
  }
}
