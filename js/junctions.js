// Who has priority where the route meets other roads. For every node of the map the route runs over and where three or
// more roads meet: the roads leaving it (arms), the two the priority road runs along (`pair`), and whether the rider
// comes from one that has to give way. Told by the map where it says so (priority_road, stop and give-way signs), else
// by the roads' class, then by the same number or name going on, then by the straightest way through. Small streets of
// the same class with nothing mapped have no priority road at all: right before left.
// Pure data in, data out (no page), so it can be checked with node.
export const CLS = { motorway: 8, trunk: 8, primary: 7, secondary: 6, tertiary: 5, unclassified: 4, residential: 3, road: 3, living_street: 2, service: 1, track: 0, cycleway: 0, path: 0 };
export const rankOf = t => { const hw = t.highway || '', b = hw.replace(/_link$/, ''); return (CLS[b] ?? 0) - (b !== hw ? 0.5 : 0); };
const weight = t => /_link$/.test(t.highway || '') ? 2.4 : rankOf(t);          // for who has priority: a slip road gives way to the road it joins, whatever its class
const UNPAVED = /^(gravel|fine_gravel|compacted|unpaved|dirt|earth|ground|grass|grass_paver|sand|mud|pebblestone|wood|woodchips)$/;
const minor = t => (t.highway === 'track' && !/^(asphalt|concrete|paved)/.test(t.surface || '')) || UNPAVED.test(t.surface || '');
const nkey = p => p.lat.toFixed(7) + ',' + p.lon.toFixed(7);
const REACH = 48;                                       // how far each arm is kept, metres

// ways: the map's drivable ways (with geometry), nodes: its signs and lights, toXZ(lat, lon): metres, x east and z south
// line: the route as [x, z] points, step: metres between them. skip(x, z): not here (a roundabout's own arms)
export function findJunctions({ ways, nodes = [], line, step, toXZ, skip = () => false, look }) {
  const at = new Map(), xz = new Map();
  const pos = p => { const k = nkey(p); let v = xz.get(k); if (!v) xz.set(k, v = toXZ(p.lat, p.lon)); return v; };
  for (const e of ways) e.geometry.forEach((p, i) => { const k = nkey(p); (at.get(k) || at.set(k, []).get(k)).push([e, i]); });
  const signAt = new Map(); for (const n of nodes) signAt.set(nkey(n), n.tags || {});
  const armsAt = k => { const out = []; for (const [e, i] of at.get(k) || []) { if (i > 0) out.push([e, i, -1]); if (i < e.geometry.length - 1) out.push([e, i, 1]); } return out; };
  // the route's points in 30 m squares
  const B = 30, bins = new Map(); line.forEach((p, k) => { const q = Math.floor(p[0] / B) + '_' + Math.floor(p[1] / B); (bins.get(q) || bins.set(q, []).get(q)).push(k); });
  const segD = (x, z, k) => { const a = line[k], b = line[k + 1]; if (!b) return 1e9; const vx = b[0] - a[0], vz = b[1] - a[1], L = vx * vx + vz * vz || 1, t = Math.max(0, Math.min(1, ((x - a[0]) * vx + (z - a[1]) * vz) / L)); return Math.hypot(x - a[0] - t * vx, z - a[1] - t * vz); };
  // the times the route passes a point: the nearest line index of each pass
  const passes = (x, z) => {
    const ks = [], bx = Math.floor(x / B), bz = Math.floor(z / B);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const k of bins.get((bx + a) + '_' + (bz + b)) || []) if (segD(x, z, k) < 4) ks.push(k);
    ks.sort((a, b) => a - b); const out = [];
    for (let i = 0; i < ks.length;) { let j = i, best = ks[i]; while (j + 1 < ks.length && ks[j + 1] - ks[j] <= 3) { j++; if (segD(x, z, ks[j]) < segD(x, z, best)) best = ks[j]; } out.push(best); i = j + 1; }
    return out;
  };
  // an arm walked out from the node: its line (every point of the map), the sign that stops who comes in along it
  const walk = ([e, i, d]) => {
    const pts = [pos(e.geometry[i])], used = new Set([e]); let run = 0, sign = 0, lights = false, w = e, q = i, dir = d;
    while (run < REACH) {
      q += dir;
      if (q < 0 || q >= w.geometry.length) {                       // the piece ends: on into the next, straight on
        const k = nkey(w.geometry[q - dir]), a = pts[pts.length - 2], b = pts[pts.length - 1], dl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; let best = null, bc = 0.5;
        for (const [o, oi, od] of armsAt(k)) { if (used.has(o)) continue; const c = pos(o.geometry[oi + od]), ol = Math.hypot(c[0] - b[0], c[1] - b[1]) || 1, cs = ((b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1])) / dl / ol; if (cs > bc) { bc = cs; best = [o, oi, od]; } }
        if (!best) break;
        [w, q, dir] = best; used.add(w); continue;
      }
      const p = pos(w.geometry[q]), l = pts[pts.length - 1], s = Math.hypot(p[0] - l[0], p[1] - l[1]);
      const t = signAt.get(nkey(w.geometry[q])), away = t && (t.direction === 'forward' ? dir > 0 : t.direction === 'backward' ? dir < 0 : false);     // (a sign for those driving away from here is not for this junction)
      if (t && !away && run + s <= 30) { if (t.highway === 'stop') sign = 2; else if (t.highway === 'give_way') sign = sign || 1; else if (t.highway === 'traffic_signals') lights = true; }
      if (s > 0) { const f = Math.min(1, (REACH - run) / s); pts.push([l[0] + (p[0] - l[0]) * f, l[1] + (p[1] - l[1]) * f]); }
      run += s;
      if (armsAt(nkey(w.geometry[q])).length > 2 && run > 44) break;
    }
    const t = e.tags || {}, far = pts[pts.length - 1], near = (() => { let r = 0; for (let n = 1; n < pts.length; n++) { r += Math.hypot(pts[n][0] - pts[n - 1][0], pts[n][1] - pts[n - 1][1]); if (r >= 10) return pts[n]; } return far; })();
    const dl = Math.hypot(near[0] - pts[0][0], near[1] - pts[0][1]) || 1;
    return { e, t, pts, len: run, sign, lights, u: [(near[0] - pts[0][0]) / dl, (near[1] - pts[0][1]) / dl], rank: minor(t) ? 0 : weight(t), prio: /^(designated|yes|yes_unposted)$/.test(t.priority_road || '') };
  };
  const straight = (a, b) => -(a.u[0] * b.u[0] + a.u[1] * b.u[1]);       // 1: b goes straight on from a
  const same = (a, b) => (a.t.ref && a.t.ref === b.t.ref ? 2 : 0) + (a.t.name && a.t.name === b.t.name ? 1 : 0);
  const pairs = (list, f) => { let best = null, bs = -1e9; for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) { const s = f(list[i], list[j]); if (s > bs) { bs = s; best = [list[i], list[j]]; } } return best; };
  // the two arms of the priority road, or null (right before left); sure: the map says so
  const decide = (arms, came) => {
    const fit = (a, b) => same(a, b) + straight(a, b);
    const pr = arms.filter(a => a.prio); if (pr.length >= 2) return { pair: pairs(pr, fit), sure: true };
    const free = arms.filter(a => !a.sign);
    if (free.length === 2 && free.length < arms.length && Math.max(...arms.map(a => a.rank)) - Math.min(free[0].rank, free[1].rank) < 3) return { pair: free, sure: true };
    const c = free.length >= 2 ? free : arms, top = Math.max(...c.map(a => a.rank)), first = c.filter(a => a.rank === top);
    if (first.length === 2) return { pair: first };
    if (first.length === 1) {                                         // the bigger road ends or changes its class here
      if (top < 4) { const n2 = Math.max(...c.filter(a => a !== first[0]).map(a => a.rank)); if (n2 >= 2 && c.filter(a => a.rank === n2).length > 1) return { pair: null }; }
      const rest = c.filter(a => a !== first[0]); let best = null, bs = -1e9;
      for (const a of rest) { const s = a.rank * 0.8 + fit(first[0], a); if (s > bs) { bs = s; best = a; } }
      return { pair: [first[0], best] };
    }
    if (top < 5) {                                                    // small streets, all alike
      if (top <= 1) return { pair: pairs(first, fit) };               // (drives and field tracks: nobody marks anything)
      return { pair: null };
    }
    return { pair: pairs(first, (a, b) => fit(a, b) * 2 + (came && (a === came || b === came) ? 0.3 : 0)) };
  };

  const out = [], seen = new Set();
  for (const [k, l] of at) {
    if (l.length === 1 && l[0][1] > 0 && l[0][1] < l[0][0].geometry.length - 1) continue;
    const raw = armsAt(k); if (raw.length < 3) continue;
    const [x, z] = pos(l[0][0].geometry[l[0][1]]), ps = passes(x, z); if (!ps.length || skip(x, z)) continue;
    const nt = signAt.get(k) || {}; if (nt.highway === 'mini_roundabout') continue;
    const arms = raw.map(walk).filter(a => a.len > 4 && (a.t.highway !== 'cycleway' || true));
    for (const kp of ps) {
      // which arms the route comes in and goes out on: the ones it lies on, 6 to 24 m from the node
      const lies = (a, sg) => { let s = 0, n = 0, run = 0; for (let q = 1; q < a.pts.length; q++) { const p = a.pts[q - 1], r = a.pts[q], d = Math.hypot(r[0] - p[0], r[1] - p[1]), m = Math.max(1, Math.ceil(d / 3)); for (let f = 1; f <= m; f++) { const rr = run + d * f / m; if (rr < 6 || rr > 24) continue; const X = p[0] + (r[0] - p[0]) * f / m, Z = p[1] + (r[1] - p[1]) * f / m; let b = 1e9; for (let g = 0; g <= 32 / step; g++) b = Math.min(b, segD(X, Z, sg > 0 ? kp + g : kp - g - 0)); s += b; n++; } run += d; } return n ? s / n : 1e9; };
      const pick = (sg, not) => { let best = null, bd = 3; for (const a of arms) { if (a === not) continue; const d = lies(a, sg); if (d < bd) { bd = d; best = a; } } return best; };
      const I = pick(-1), O = pick(1, I); if (!I || !O) continue;
      const lights = nt.highway === 'traffic_signals' || arms.some(a => a.lights);
      const { pair, sure } = decide(arms, I);
      const others = arms.filter(a => a !== I && a !== O), flat = a => a.pts.flat().map(v => +v.toFixed(1));
      const dir = [+(-I.u[0]).toFixed(3), +(-I.u[1]).toFixed(3)], base = [+x.toFixed(1), +z.toFixed(1)];
      if (!pair) { out.push([...base, 1, 0, dir]); continue; }
      const mi = pair.includes(I), mo = pair.includes(O);
      if (mi && mo) { if (I.rank >= 4.5 && !lights && others.some(a => a.rank >= 2.5 && !a.prio)) out.push([...base, 0, sure ? 1 : 0, dir]); continue; }
      if (Math.max(pair[0].rank, pair[1].rank) <= 1) continue;
      // the rider gives way coming in on a street that has to (not from a drive or a track: nothing is painted there), and not at lights
      const give = mi || lights || I.rank < 2 ? 0 : I.sign === 2 ? 2 : 1;
      const id = k + '|' + pair.map(a => a.e.id + '_' + Math.round(Math.atan2(a.u[1], a.u[0]) * 5)).sort().join('|');
      const first = !seen.has(id); seen.add(id);
      out.push([...base, 2, give, dir, first ? 1 : 0, lights ? 1 : 0, ...pair.map(a => { const v = look(a.t, x, z); return [v.w, v.f, flat(a), a === I || a === O ? 1 : 0]; })]);
    }
  }
  return out;
}

// A sign or light mapped on the route: is it for the rider? By its direction where mapped, else by where its junction
// is: just ahead (for the rider) or just behind (for those coming toward them).
export function facesRider(t, x, z, wayDir, line, kp, step, nodesXZ) {
  if (t.direction === 'forward') return wayDir >= 0;
  if (t.direction === 'backward') return wayDir <= 0;
  const u = [line[Math.min(line.length - 1, kp + 1)][0] - line[Math.max(0, kp - 1)][0], line[Math.min(line.length - 1, kp + 1)][1] - line[Math.max(0, kp - 1)][1]], l = Math.hypot(u[0], u[1]) || 1;
  let ahead = 1e9, behind = 1e9;
  for (const [a, b] of nodesXZ) { const dx = a - x, dz = b - z, d = Math.hypot(dx, dz); if (d > 40) continue; const s = (dx * u[0] + dz * u[1]) / l; if (Math.abs(s) < d * 0.6 && d > 3) continue; if (s >= -1) ahead = Math.min(ahead, d); else behind = Math.min(behind, d); }
  return !(behind < 40 && behind < ahead);
}
