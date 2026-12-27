// Pure roster planning. No I/O here so it can be unit-tested.
//
// planWeek plans several days at once (the week ahead), planRoster one day.
//
// planWeek input:
//   days:   [{ key, hours: [14, 15, ...], headcount: (hour) => n,
//              locked:  Map<hour, id[]>  people who must keep the hour (volunteered, assigned,
//                                         under way, or already over); they count toward totals
//              current: Map<hour, id[]>  auto picks already in place; kept when it costs nothing }]
//   people: [{ id, name, open, recent, byDay: Map<key, { free: Set<hour>, load }> }]
//             open   = their open (working) hours in the window; hours are shared out in
//                      proportion to it, so a part-timer gets fewer (Tyler's 10% rule)
//             recent = on-call hours they had in the week before the window
//             load   = calls already booked that day
//   maxPerDay:      soft cap on one person's hours in a day (Infinity = none)
//   maxPerDayHard:  never plan more than this per person per day; the hour stays open instead
//   maxConsecutive: preferred cap on back-to-back hours
// output: Map<key, { assignments: Map<hour, id[]>, gaps: [{ hour, missing }] }>
//
// Priorities, strictly in this order:
//   1. cover as many hours as possible within maxPerDayHard: an hour is only left empty when
//      everyone free for it is at that limit
//   2. nobody over maxPerDay hours in a day, unless they're the only one free
//   3. share the window's hours in proportion to each person's open hours (round robin)
//   4. whoever had fewer on-call hours the week before gets the spare hour
//   5. keep what is already booked (no needless reshuffles)
//   6. lighter call load that day
// Then, without changing anyone's hours per day: avoid runs longer than maxConsecutive,
// keep existing bookings, and prefer fewer handoffs.
const W_CAP = 1e12;
const W_EVEN = 1e7;
const W_RECENT = 1e4; // recent is capped below W_EVEN / W_RECENT
const W_KEEP = 100;
const MAX_LOAD = 99;
const MAX_RECENT = Math.floor(W_EVEN / W_RECENT) - 1;

export function planWeek({ days, people, maxPerDay = Infinity, maxPerDayHard = Infinity, maxConsecutive = 3 }) {
  const lockedAt = (d, h) => d.locked?.get(h) || [];
  const keeps = (d, h, id) => (d.current?.get(h) || []).includes(id);
  const totalHours = days.reduce((n, d) => n + d.hours.length, 0);
  // Share of the work: open hours relative to the most open person (clamped so a tiny
  // schedule can't make someone's hours free).
  const maxOpen = Math.max(1, ...people.map((p) => p.open || 0));
  const share = new Map(people.map((p) => [p.id, Math.min(1, Math.max(0.1, (p.open || maxOpen) / maxOpen))]));

  // Hours each person already has: per day and over the window (locked ones).
  const dayBase = new Map();
  const weekBase = new Map(people.map((p) => [p.id, 0]));
  for (const d of days) {
    for (const ids of d.locked?.values() || []) {
      for (const id of ids) {
        dayBase.set(`${d.key}|${id}`, (dayBase.get(`${d.key}|${id}`) || 0) + 1);
        weekBase.set(id, (weekBase.get(id) || 0) + 1);
      }
    }
  }

  // Min-cost max-flow: source -> (day, hour) -> (person, day) -> person -> sink.
  // Arc costs rise with each extra unit, so the cheapest full cover is the fairest one.
  const S = 0, T = 1;
  let n = 2;
  const graph = [[], []];
  const node = () => { graph.push([]); return n++; };
  const edge = (u, v, cap, cost) => {
    graph[u].push({ v, cap, cost, rev: graph[v].length });
    graph[v].push({ v: u, cap: 0, cost: -cost, rev: graph[u].length - 1 });
    return graph[u][graph[u].length - 1];
  };
  const personNode = new Map(people.map((p) => [p.id, node()]));
  const picks = []; // [{ day, hour, id, e }]
  for (const d of days) {
    const pdNode = new Map();
    for (const p of people) {
      const today = p.byDay?.get(d.key);
      if (!today || !d.hours.some((h) => today.free.has(h))) continue;
      const pd = node();
      pdNode.set(p.id, pd);
      const have = dayBase.get(`${d.key}|${p.id}`) || 0;
      const load = Math.min(Math.max(0, today.load || 0), MAX_LOAD);
      for (let k = 1; k <= d.hours.length && have + k <= maxPerDayHard; k++) edge(pd, personNode.get(p.id), 1, (have + k > maxPerDay ? W_CAP * (have + k - maxPerDay) : 0) + load);
    }
    for (const h of d.hours) {
      const open = Math.max(0, d.headcount(h) - lockedAt(d, h).length);
      if (!open) continue;
      const hn = node();
      edge(S, hn, open, 0);
      for (const p of people) {
        if (!pdNode.has(p.id) || !p.byDay.get(d.key).free.has(h) || lockedAt(d, h).includes(p.id)) continue;
        picks.push({ day: d, hour: h, id: p.id, e: edge(hn, pdNode.get(p.id), 1, keeps(d, h, p.id) ? 0 : W_KEEP) });
      }
    }
  }
  for (const p of people) {
    const recent = Math.min(Math.max(0, p.recent || 0), MAX_RECENT) * W_RECENT;
    for (let k = 1; k <= totalHours; k++) {
      edge(personNode.get(p.id), T, 1, Math.round(((weekBase.get(p.id) || 0) + k) * W_EVEN / share.get(p.id)) + recent);
    }
  }
  minCostMaxFlow(graph, S, T);

  const out = new Map();
  for (const d of days) out.set(d.key, { assignments: new Map(d.hours.map((h) => [h, [...lockedAt(d, h)]])), flexible: new Set() });
  for (const { day, hour, id, e } of picks) {
    if (e.cap !== 0) continue;
    const o = out.get(day.key);
    o.assignments.get(hour).push(id);
    o.flexible.add(`${hour}|${id}`);
  }
  for (const d of days) {
    const o = out.get(d.key);
    const free = new Map(people.map((p) => [p.id, p.byDay?.get(d.key)?.free || new Set()]));
    smooth(o.assignments, d.hours, people, { maxConsecutive, keeps: (h, id) => keeps(d, h, id), flexible: o.flexible, freeAt: free });
    const gaps = [];
    for (const h of d.hours) {
      const missing = d.headcount(h) - o.assignments.get(h).length;
      if (missing > 0) gaps.push({ hour: h, missing });
    }
    out.set(d.key, { assignments: o.assignments, gaps });
  }
  return out;
}

// One day. people: [{ id, name, free: Set<hour>, load, recent }]; output { assignments, gaps }.
export function planRoster({ hours, people, headcount, maxConsecutive = 3, maxPerDay = Infinity, locked = new Map(), current = new Map() }) {
  const key = 'day';
  return planWeek({
    days: [{ key, hours, headcount, locked, current }],
    people: people.map((p) => ({ ...p, byDay: new Map([[key, { free: p.free, load: p.load }]]) })),
    maxPerDay,
    maxConsecutive,
  }).get(key);
}

// Successive shortest paths (Bellman-Ford, graphs here are tiny).
function minCostMaxFlow(graph, s, t) {
  for (;;) {
    const dist = graph.map(() => Infinity);
    const via = graph.map(() => null);
    dist[s] = 0;
    for (let changed = true, i = 0; changed && i < graph.length; i++) {
      changed = false;
      for (let u = 0; u < graph.length; u++) {
        if (dist[u] === Infinity) continue;
        for (const e of graph[u]) {
          if (e.cap > 0 && dist[u] + e.cost < dist[e.v]) { dist[e.v] = dist[u] + e.cost; via[e.v] = e; changed = true; }
        }
      }
    }
    if (dist[t] === Infinity) return;
    for (let v = t; v !== s;) {
      const e = via[v];
      e.cap -= 1;
      const back = graph[v][e.rev];
      back.cap += 1;
      v = back.v;
    }
  }
}

// Swap two people's hours when it shortens over-long runs, keeps more existing bookings or
// cuts handoffs. Hour counts per person never change here, so fairness is untouched.
function smooth(assignments, hours, people, { maxConsecutive, keeps, flexible, freeAt }) {
  const score = () => {
    let over = 0, moved = 0, handoffs = 0;
    for (const p of people) {
      let run = 0;
      for (const h of hours) {
        if (assignments.get(h).includes(p.id)) {
          run = assignments.get(h - 1)?.includes(p.id) ? run + 1 : 1;
          if (run > maxConsecutive) over++;
        } else run = 0;
      }
    }
    for (const h of hours) {
      for (const id of assignments.get(h)) if (flexible.has(`${h}|${id}`) && !keeps(h, id)) moved++;
      if (assignments.has(h - 1) && !assignments.get(h).some((id) => assignments.get(h - 1).includes(id))) handoffs++;
    }
    return [over, moved, handoffs];
  };
  const better = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  let best = score();
  for (let improved = true, rounds = 0; improved && rounds < 200; rounds++) {
    improved = false;
    for (const h1 of hours) for (const h2 of hours) {
      if (h2 <= h1) continue;
      for (const a of [...assignments.get(h1)]) for (const b of [...assignments.get(h2)]) {
        if (a === b || !flexible.has(`${h1}|${a}`) || !flexible.has(`${h2}|${b}`)) continue;
        if (!freeAt.get(a)?.has(h2) || !freeAt.get(b)?.has(h1)) continue;
        if (assignments.get(h2).includes(a) || assignments.get(h1).includes(b)) continue;
        const swap = () => {
          const s1 = assignments.get(h1), s2 = assignments.get(h2);
          const [x, y] = s1.includes(a) ? [a, b] : [b, a];
          s1[s1.indexOf(x)] = y; s2[s2.indexOf(y)] = x;
          for (const [h, from, to] of [[h1, x, y], [h2, y, x]]) { flexible.delete(`${h}|${from}`); flexible.add(`${h}|${to}`); }
        };
        swap();
        const next = score();
        if (better(next, best) < 0) { best = next; improved = true; } else swap();
      }
    }
  }
}

// Best replacement for one hour after someone drops out.
export function pickReplacement({ hour, people, exclude = [] }) {
  return people
    .filter((p) => p.free.has(hour) && !exclude.includes(p.id))
    .sort((a, b) => (a.load - b.load) || a.name.localeCompare(b.name))[0] || null;
}
