// Better data for the route being ridden, put into it while riding (index.html: the live upgrade). The newer build of
// the same route (survey heights, the map) is merged into what the ride shows now, everywhere except round the rider:
// within `keep` metres of the stretch of road he is on (from a little behind him to 500 m ahead) everything stays as it
// is, over the next `blend` metres it goes over into the new, and beyond that it is the new. So nothing he can see close
// by moves, and the road under his wheels never changes its slope. The rest follows later, when he has ridden on.
// Pure data in, data out (no page, no three.js), so it can run in a worker and be checked with node.
import { b64ToBytes, bytesToB64 } from './geo.js';

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// how much of the new is taken at a point: 0 close to the protected stretch, 1 well away from it
export function weightField(pts, keep, blend) {
  const G = 100, grid = new Map(), key = (i, j) => i * 100003 + j;
  for (const [x, z] of pts) { const k = key(Math.floor(x / G), Math.floor(z / G)); (grid.get(k) || grid.set(k, []).get(k)).push([x, z]); }
  const reach = Math.ceil((keep + blend) / G) + 1, far = keep + blend;
  const dist = (x, z) => {
    const ci = Math.floor(x / G), cj = Math.floor(z / G); let best = Infinity;
    for (let a = -reach; a <= reach; a++) for (let b = -reach; b <= reach; b++) {
      const l = grid.get(key(ci + a, cj + b)); if (!l) continue;
      for (const [px, pz] of l) { const d = (px - x) ** 2 + (pz - z) ** 2; if (d < best) best = d; }
    }
    return Math.sqrt(best);
  };
  const w = (x, z) => { if (!pts.length) return 1; const d = dist(x, z); return d >= far ? 1 : smooth(keep, far, d); };
  w.dist = dist;
  return w;
}

// the stretch to protect, as points every 10 m: from `behind` metres behind the rider to `ahead` metres ahead along the road
// (road: the course's points every ~15 m, s: where the rider is, in metres from the start along those points)
export function stretch(road, loop, s, behind = 300, ahead = 500) {
  const cum = [0];
  for (let k = 1; k < road.length; k++) cum.push(cum[k - 1] + Math.hypot(road[k][0] - road[k - 1][0], road[k][2] - road[k - 1][2]));
  const L = cum[cum.length - 1] + (loop ? Math.hypot(road[0][0] - road[road.length - 1][0], road[0][2] - road[road.length - 1][2]) : 0);
  const pointAt = d => {
    if (loop) d = ((d % L) + L) % L; else d = Math.max(0, Math.min(cum[cum.length - 1], d));
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (cum[m] <= d) lo = m; else hi = m - 1; }
    const a = road[lo], b = road[(lo + 1) % road.length], seg = (lo + 1 < road.length ? cum[lo + 1] : L) - cum[lo], f = seg > 0 ? (d - cum[lo]) / seg : 0;
    return [a[0] + (b[0] - a[0]) * f, a[2] + (b[2] - a[2]) * f];
  };
  const out = [];
  for (let d = s - behind; d <= s + ahead; d += 10) out.push(pointAt(d));
  return out;
}

// can the new build be put into this ride at all? Only if it lies on the same line (a route built along its stored line
// keeps it; one routed afresh may not), in the same frame
export function sameLine(a, b) {
  if (!a || !b || !a.road || !b.road || a.road.length !== b.road.length) return false;
  if (!a.origin || !b.origin || a.origin[0] !== b.origin[0] || a.origin[1] !== b.origin[1] || a.zone !== b.zone) return false;
  if ((a.loop !== false) !== (b.loop !== false)) return false;
  for (let k = 0; k < a.road.length; k++) if (Math.abs(a.road[k][0] - b.road[k][0]) > 0.5 || Math.abs(a.road[k][2] - b.road[k][2]) > 0.5) return false;
  return true;
}

const TV = 101;
const decTile = t => {                     // [li, lj, lo, hi, heights, land use (runs), woods (bits)] → arrays
  const q = new Uint16Array(b64ToBytes(t[4]).buffer), h = Float32Array.from(q, v => t[2] + v / 65535 * (t[3] - t[2]));
  const r = b64ToBytes(t[5]), lu = new Uint8Array(TV * TV); for (let i = 0, k = 0; i + 1 < r.length && k < lu.length; i += 2) { lu.fill(r[i], k, k + r[i + 1]); k += r[i + 1]; }
  const wb = b64ToBytes(t[6]), wood = new Uint8Array(TV * TV); for (let k = 0; k < wood.length; k++) wood[k] = (wb[k >> 3] >> (k & 7)) & 1;
  return { h, lu, wood };
};
const encTile = (li, lj, h, lu, wood) => {
  let lo = Infinity, hi = -Infinity; for (const v of h) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (hi - lo < 0.01) hi = lo + 0.01;
  const q = Uint16Array.from(h, v => Math.round((v - lo) / (hi - lo) * 65535));
  const rl = []; for (let i = 0; i < lu.length;) { const v = lu[i]; let n = 1; while (i + n < lu.length && lu[i + n] === v && n < 255) n++; rl.push(v, n); i += n; }
  const bits = new Uint8Array((wood.length + 7) >> 3); wood.forEach((v, i) => { if (v) bits[i >> 3] |= 1 << (i & 7); });
  return [li, lj, +lo.toFixed(2), +hi.toFixed(2), bytesToB64(new Uint8Array(q.buffer)), bytesToB64(Uint8Array.from(rl)), bytesToB64(bits)];
};
// the decoded heights of a tile go back through 16 bits: equal within this, they are the same
const sameH = (a, b, lo, hi) => Math.abs(a - b) <= Math.max(0.02, (hi - lo) / 65535 * 2);

// the points of a map item (for choosing between old and new by where it lies)
const ptsOf = {
  buildings: b => [[b[0], b[1]]], trees: t => [[t[0], t[1]]], lamps: p => [[p[0], p[1]]], signs: p => [[p[0], p[1]]], junc: p => [[p[0], p[1]]], places: p => [[p[0], p[1]]],
  rounds: r => [[r[0], r[1]]],
  lines: l => { const o = []; for (let k = 0; k + 1 < l.length && k < 4; k += 2) o.push([l[k], l[k + 1]]); return o; },
  side: s => { const f = s[2], o = []; for (let k = 0; k < f.length; k += 9) o.push([f[k], f[k + 2]]); return o; },
  coords: c => { const o = []; for (let k = 0; k + 1 < c.length; k += 6) o.push([c[k], c[k + 1]]); return o; },        // a flat list x, z, x, z…
  tagged: c => ptsOf.coords(c.slice(1)),                                                                                // [flag or width, x, z, x, z…]
};
const LISTS = { buildings: 'buildings', trees: 'trees', lamps: 'lamps', signs: 'signs', junc: 'junc', places: 'places', rounds: 'rounds', lines: 'lines', side: 'side',
  ponds: 'coords', squares: 'coords', water: 'tagged', power: 'tagged', parking: 'tagged', rail: 'tagged', over: 'tagged' };
const BYTES = { rmeta: [1, 0], rwide: [1, 70], rspeed: [1, 0], rturn: [1, 0], rclass: [1, 0], rpath: [2, 0] };       // per road point: how many bytes, and the value when there is none

// cur, next: { course, osm } (course without its osm). w: weightField. Returns { course, osm, changed, complete }:
// changed tells what differs from cur (so only that is built again), complete whether it is all of next.
// rider: [x, z] where the rider is (optional). A side road or a roundabout the ride has none of yet comes in even within
// the protected stretch, as long as all of it is at least NEW_CLEAR metres from the rider: the map now comes in stretches
// while riding, and one that arrives late would otherwise leave the junctions just ahead of the rider without their roads.
const NEW_CLEAR = 250;
export function mergeCourse(cur, next, w, rider = null) {
  const C = cur.course, Nx = next.course, n = C.road.length;
  const changed = { road: false, tiles: [], banks: false, map: new Set(), bytes: false }, rest = { any: false };
  const wk = C.road.map(p => w(p[0], p[2]));
  // road heights
  const road = C.road.map((p, k) => {
    const y0 = p[1], y1 = Nx.road[k][1], f = wk[k];
    if (Math.abs(y1 - y0) < 0.005) return p;
    if (f < 1) rest.any = true;
    if (f <= 0) return p;
    changed.road = true;
    return [p[0], +(y0 + (y1 - y0) * f).toFixed(3), p[2]];
  });
  // the ground, tile by tile; a tile only partly to be changed is blended point by point
  const curT = new Map((C.tiles || []).map(t => [t[0] + '_' + t[1], t])), tiles = [];
  for (const t of Nx.tiles || []) {
    const k = t[0] + '_' + t[1], o = curT.get(k);
    if (!o) { tiles.push(t); changed.tiles.push(k); continue; }                       // a tile the ride has none of: nothing to keep
    curT.delete(k);
    if (o[4] === t[4] && o[5] === t[5] && o[6] === t[6]) { tiles.push(o); continue; }
    const x0 = t[0] * 1000, z0 = t[1] * 1000, ws = [w(x0, z0), w(x0 + 1000, z0), w(x0, z0 + 1000), w(x0 + 1000, z0 + 1000), w(x0 + 500, z0 + 500)];
    const dc = w.dist(x0 + 500, z0 + 500);
    if (dc > 900 && ws.every(v => v >= 1)) { tiles.push(t); changed.tiles.push(k); continue; }        // well away from the rider: all new
    const A = decTile(o), B = decTile(t), h = new Float32Array(TV * TV), lu = new Uint8Array(TV * TV), wood = new Uint8Array(TV * TV);
    let moved = false, left = false;
    for (let iz = 0; iz < TV; iz++) for (let ix = 0; ix < TV; ix++) {
      const q = iz * TV + ix, f = w(x0 + ix * 10, z0 + iz * 10);
      h[q] = A.h[q] + (B.h[q] - A.h[q]) * f;
      lu[q] = f >= 0.5 ? B.lu[q] : A.lu[q]; wood[q] = f >= 0.5 ? B.wood[q] : A.wood[q];
      if (f > 0 && (!sameH(A.h[q], B.h[q], t[2], t[3]) || A.lu[q] !== B.lu[q] || A.wood[q] !== B.wood[q])) moved = true;
      if (f < 1 && (!sameH(A.h[q], B.h[q], t[2], t[3]) || A.lu[q] !== B.lu[q] || A.wood[q] !== B.wood[q])) left = true;
    }
    if (left) rest.any = true;
    if (!moved) { tiles.push(o); continue; }
    tiles.push(encTile(t[0], t[1], h, lu, wood)); changed.tiles.push(k);
  }
  for (const o of curT.values()) tiles.push(o);                                        // (a tile the new build has not: kept)
  // the 1 m ground beside the road: per road point, old or new
  let banks = C.banks || null;
  if (Nx.banks && Nx.banks !== C.banks) {
    const nb = new Int16Array(b64ToBytes(Nx.banks).buffer), ob = C.banks ? new Int16Array(b64ToBytes(C.banks).buffer) : null, out = new Int16Array(n * 35);
    for (let k = 0; k < n; k++) {
      const src = wk[k] >= 0.5 ? nb : ob;
      if (src) out.set(src.subarray(k * 35, k * 35 + 35), k * 35); else out.fill(-32768, k * 35, k * 35 + 35);
      if (wk[k] < 0.5 && (!ob || ob[k * 35 + 17] !== nb[k * 35 + 17])) rest.any = true;
    }
    banks = bytesToB64(new Uint8Array(out.buffer)); changed.banks = true;
  }
  // bridges and tunnels on the route: by where they are
  const pick = (a, b, where) => {
    const old = (a || []).filter(x => where(x) < 0.5), neu = (b || []).filter(x => where(x) >= 0.5);
    if ((b || []).some(x => where(x) < 0.5 && !(a || []).some(y => JSON.stringify(y) === JSON.stringify(x)))) rest.any = true;
    return [...old, ...neu];
  };
  const bridges = pick(C.bridges, Nx.bridges, b => w((b[0] + b[2]) / 2, (b[1] + b[3]) / 2));
  const tunnels = pick(C.tunnels, Nx.tunnels, t => wk[Math.max(0, Math.min(n - 1, Math.round((t[0] + t[1]) / 2)))]);
  const setOf = l => new Set((l || []).map(x => JSON.stringify(x))), eq = (l, m) => { const a = setOf(l), b = setOf(m); return a.size === b.size && [...a].every(x => b.has(x)); };
  if (!eq(bridges, C.bridges) || !eq(tunnels, C.tunnels)) changed.road = true;

  // the map
  const O = cur.osm || {}, M = next.osm || {}, osm = { ...O };
  for (const [name, kind] of Object.entries(LISTS)) {
    const a = O[name] || [], b = M[name] || [];
    if (a === b || (!b.length && a.length)) continue;          // (a build whose map failed takes nothing away)
    const pts = ptsOf[kind], protectedAt = x => pts(x).some(([px, pz]) => w(px, pz) < 0.5);
    // what stands near the rider stays as the ride has it; elsewhere the new build's
    const keep = a.filter(protectedAt), add = b.filter(x => !protectedAt(x));
    if (rider && (name === 'side' || name === 'rounds')) {
      const start = x => name === 'side' ? [x[2][0], x[2][2]] : [x[0], x[1]];
      const clear = x => pts(x).concat([start(x)]).every(([px, pz]) => Math.hypot(px - rider[0], pz - rider[1]) >= NEW_CLEAR);
      const had = x => { const [sx, sz] = start(x); return a.some(y => { const [ax, az] = start(y); return Math.hypot(ax - sx, az - sz) < 6; }); };
      // (marked late: the ground round the rider is not pressed to it, so nothing he can see moves; the catch-up takes it in fully)
      for (const x of b) if (protectedAt(x) && !had(x) && clear(x)) add.push(name === 'side' ? [x[0], x[1], x[2], 1, ...x.slice(4)] : [x[0], x[1], x[2], x[3], 1]);
    }
    // is anything near the rider different in the new build? then there is more to do later
    const ka = new Set(keep.map(x => JSON.stringify(x))), kb = b.filter(protectedAt);
    if (kb.length !== keep.length || kb.some(x => !ka.has(JSON.stringify(x)))) rest.any = true;
    const merged = [...keep, ...add];
    if (merged.length === a.length) {               // the same things, perhaps in another order: nothing to build again
      const sa = new Set(a.map(x => JSON.stringify(x)));
      if (merged.every(x => sa.has(JSON.stringify(x)))) continue;
    }
    osm[name] = merged; changed.map.add(name);
  }
  // facts per road point (markings, width, speed limit, lane arrows, paths alongside): old near the rider, new elsewhere
  for (const [name, [per, none]] of Object.entries(BYTES)) {
    if (!M[name] || M[name] === O[name]) continue;
    const nb = b64ToBytes(M[name]), ob = O[name] ? b64ToBytes(O[name]) : null, out = new Uint8Array(n * per);
    let diff = false;
    for (let k = 0; k < n; k++) for (let e = 0; e < per; e++) {
      const q = k * per + e, ov = ob && q < ob.length ? ob[q] : none, nv = q < nb.length ? nb[q] : none;
      out[q] = wk[k] >= 0.5 ? nv : ov;
      if (out[q] !== ov) diff = true;
      if (wk[k] < 0.5 && nv !== ov) rest.any = true;
    }
    if (diff) { osm[name] = bytesToB64(out); changed.bytes = true; }
  }
  if (M.credit) osm.credit = M.credit;
  const course = { ...C, road, tiles, banks, bridges, tunnels, demMin: Math.min(C.demMin ?? Infinity, Nx.demMin ?? Infinity), demMax: Math.max(C.demMax ?? -Infinity, Nx.demMax ?? -Infinity), credit: Nx.credit || C.credit };
  if (!banks) delete course.banks;
  const any = changed.road || changed.tiles.length || changed.banks || changed.map.size || changed.bytes;
  return { course, osm, changed: { ...changed, map: [...changed.map], any: !!any }, complete: !rest.any };
}
