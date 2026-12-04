// Pure roster planning. No I/O here so it can be unit-tested.
//
// input:
//   hours:      [8, 9, ..., 20]                         local hours to cover
//   people:     [{ id, name, free: Set<hour>, load, recent }]
//                 load   = calls already booked that day
//                 recent = on-call hours they had on recent days (round robin across days)
//   headcount:  (hour) => number of people wanted that hour
//   maxConsecutive: preferred cap on back-to-back hours for one person
//   locked:     Map<hour, id[]> people who must keep the hour (volunteered, assigned, under way)
//   current:    Map<hour, id[]> auto picks already in place; kept when it costs no fairness
// output: { assignments: Map<hour, id[]>, gaps: [{ hour, missing }] }
//
// Priorities, strictly in this order:
//   1. cover as many hours as possible (an hour is never left empty to be fair)
//   2. spread the day's hours as evenly as possible (round robin)
//   3. whoever had fewer on-call hours recently gets the spare hour
//   4. keep what is already booked (no needless reshuffles)
//   5. lighter call load that day
// Then, without changing anyone's number of hours: avoid runs longer than maxConsecutive,
// keep existing bookings, and prefer fewer handoffs (blocks rather than hour-by-hour flips).
const W_EVEN = 1e7;
const W_RECENT = 1e4; // recent is capped below W_EVEN / W_RECENT
const W_KEEP = 100;
const MAX_LOAD = 99;

export function planRoster({ hours, people, headcount, maxConsecutive = 3, locked = new Map(), current = new Map() }) {
  const lockedAt = (h) => locked.get(h) || [];
  const keeps = (h, id) => (current.get(h) || []).includes(id);
  const base = new Map(people.map((p) => [p.id, 0]));
  for (const h of hours) for (const id of lockedAt(h)) base.set(id, (base.get(id) || 0) + 1);

  // Min-cost max-flow: source -> hour (open seats) -> free person -> sink. Each person's
  // k-th hour costs more than their (k-1)-th, so the cheapest full cover is the most even one.
  const nodes = { S: 0, T: 1 };
  let n = 2;
  const hourNode = new Map(hours.map((h) => [h, n++]));
  const personNode = new Map(people.map((p) => [p.id, n++]));
  const graph = Array.from({ length: n }, () => []);
  const edge = (u, v, cap, cost) => {
    graph[u].push({ v, cap, cost, rev: graph[v].length });
    graph[v].push({ v: u, cap: 0, cost: -cost, rev: graph[u].length - 1 });
    return graph[u][graph[u].length - 1];
  };
  const pick = []; // [{ hour, id, e }]
  for (const h of hours) {
    const open = Math.max(0, headcount(h) - lockedAt(h).length);
    if (!open) continue;
    edge(nodes.S, hourNode.get(h), open, 0);
    for (const p of people) {
      if (!p.free.has(h) || lockedAt(h).includes(p.id)) continue;
      pick.push({ hour: h, id: p.id, e: edge(hourNode.get(h), personNode.get(p.id), 1, keeps(h, p.id) ? 0 : W_KEEP) });
    }
  }
  for (const p of people) {
    const recent = Math.min(Math.max(0, p.recent || 0), Math.floor(W_EVEN / W_RECENT) - 1);
    const tail = recent * W_RECENT + Math.min(Math.max(0, p.load || 0), MAX_LOAD);
    for (let k = 1; k <= hours.length; k++) edge(personNode.get(p.id), nodes.T, 1, (base.get(p.id) + k) * W_EVEN + tail);
  }
  minCostMaxFlow(graph, nodes.S, nodes.T);

  const assignments = new Map(hours.map((h) => [h, [...lockedAt(h)]]));
  const flexible = new Set();
  for (const { hour, id, e } of pick) {
    if (e.cap === 0) { assignments.get(hour).push(id); flexible.add(`${hour}|${id}`); }
  }
  smooth(assignments, hours, people, { maxConsecutive, keeps, flexible });

  const gaps = [];
  for (const h of hours) {
    const missing = headcount(h) - assignments.get(h).length;
    if (missing > 0) gaps.push({ hour: h, missing });
  }
  return { assignments, gaps };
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
function smooth(assignments, hours, people, { maxConsecutive, keeps, flexible }) {
  const freeAt = new Map(people.map((p) => [p.id, p.free]));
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
