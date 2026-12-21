// Houses in squares of the map grid (500 m, in UTM, the same for every route), fetched from the map servers and kept in
// this browser: a route through an area ridden before has its houses at once. Used twice: on the start screen for the
// area round the start (js/prepare.js), and while riding for the squares ahead (index.html: addHousesLive).
import { overpass, footprint, height, kindOf, colourOf } from './builder.js';
import { llToUtm, utmToLl } from './geo.js';
import * as store from './store.js';

// kumi is a pool: a broken machine in it answers with an error, the next try often reaches a good one
const SERVERS = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
export const SQ = 500;                       // the squares, in metres
const FRESH = 90 * 86400e3;                  // after that a square is asked for again (houses change slowly)
const AHEAD = 4000, BEHIND = 600;            // how far along the road they are fetched while riding

// a house kept as [E, -N, w, d, ang, h, roof, kind, bc, rc, rs]: E and -N run like the ride's x and z, so a route moves
// it into its own frame by adding, and the angle stays as it is
const sqKey = (zone, i, j) => `h_${zone}_${i}_${j}`;
export const squareOf = (E, N) => [Math.floor(E / SQ), Math.floor(N / SQ)];
const pending = new Map();                   // squares being fetched now, so two askers wait for the same answer
let pruned = false;

async function cached(zone, i, j) {
  const t = await store.getTile(sqKey(zone, i, j)).catch(() => null);
  return t && Date.now() - (t.at || 0) < FRESH ? t.houses : null;
}

// fetch a block of squares in one ask (fewer asks are kinder to the servers and quicker), each kept on its own
async function fetchBlock(zone, sqs) {
  const i0 = Math.min(...sqs.map(q => q[0])), i1 = Math.max(...sqs.map(q => q[0])) + 1, j0 = Math.min(...sqs.map(q => q[1])), j1 = Math.max(...sqs.map(q => q[1])) + 1;
  const [la0, lo0] = utmToLl(i0 * SQ - 20, j0 * SQ - 20, zone), [la1, lo1] = utmToLl(i1 * SQ + 20, j1 * SQ + 20, zone);
  const [la2, lo2] = utmToLl(i0 * SQ - 20, j1 * SQ + 20, zone), [la3, lo3] = utmToLl(i1 * SQ + 20, j0 * SQ - 20, zone);
  const box = [Math.min(la0, la1, la2, la3), Math.min(lo0, lo1, lo2, lo3), Math.max(la0, la1, la2, la3), Math.max(lo0, lo1, lo2, lo3)].map(v => v.toFixed(6)).join(',');
  // a small, quick ask: a server that has not answered after 5 s gets company from the next one
  const els = await overpass(`[out:json][timeout:40];(way["building"](${box});relation["building"](${box}););out geom;`, () => {}, 45000, 2, SERVERS, 5000);
  const frame = (lat, lon) => { const [E, N] = llToUtm(lat, lon, zone); return [E, -N]; };
  const per = new Map(sqs.map(q => [q[0] + ',' + q[1], []]));
  for (const e of els) {
    const t = e.tags || {};
    let rings = [];
    if (e.type === 'way' && e.geometry && e.geometry.length >= 4) rings = [e.geometry.map(p => frame(p.lat, p.lon))];
    else if (e.type === 'relation') rings = (e.members || []).filter(m => m.type === 'way' && m.geometry && m.geometry.length >= 4)
      .sort((a, b) => (a.role === 'inner') - (b.role === 'inner')).map(m => m.geometry.map(p => frame(p.lat, p.lon)));
    if (!rings.length) continue;
    const h = height(t), kind = kindOf(t), bc = colourOf(t['building:colour'] || t.colour), rc = colourOf(t['roof:colour']), rs = { flat: 1, hipped: 2, gabled: 3, half_hipped: 2, skillion: 3 }[t['roof:shape']] || 0;
    for (let [x, z, w, d, ang, whole] of footprint(rings)) {
      if (w < d) { [w, d] = [d, w]; ang += Math.PI / 2; }
      if (w > 150 || w < 2 || d < 2) continue;
      const [i, j] = squareOf(x, -z), list = per.get(i + ',' + j);
      if (list) list.push([+x.toFixed(1), +z.toFixed(1), +w.toFixed(1), +d.toFixed(1), +ang.toFixed(3), +h.toFixed(1), (!whole || h < 3.5 || d > 22) ? 0 : 1, kind, bc, rc, rs]);
    }
  }
  const at = Date.now();
  for (const [k, houses] of per) { const [i, j] = k.split(',').map(Number); await store.putTile({ key: sqKey(zone, i, j), at, houses }).catch(() => {}); }
  if (!pruned) { pruned = true; store.pruneSquares().catch(() => {}); }
  return per;
}

// the houses of these squares: from the browser where it has them, the rest from the map servers in blocks of up to
// block × block squares (4: 2 km, two at a time; the start screen asks 2: 1 km, three at a time), nearest first.
// onSquare(i, j, houses) as each square comes; a block the servers fail is left out (the caller asks again later)
export async function loadSquares(zone, sqs, onSquare = () => {}, signal, block = 4) {
  const missing = [];
  await Promise.all(sqs.map(async ([i, j]) => {
    const k = sqKey(zone, i, j);
    if (pending.has(k)) { const r = await pending.get(k); if (signal?.aborted) return; if (r) onSquare(i, j, r); else missing.push([i, j]); return; }
    const h = await cached(zone, i, j);
    if (signal?.aborted) return;
    if (h) onSquare(i, j, h); else missing.push([i, j]);
  }));
  // the blocks are laid from the corner of what is missing (not the fixed grid): 7 × 7 squares are 4 asks, not 9
  const order = new Map(sqs.map(([i, j], n) => [i + ',' + j, n]));
  missing.sort((p, q) => order.get(p[0] + ',' + p[1]) - order.get(q[0] + ',' + q[1]));
  const i0 = Math.min(...missing.map(q => q[0])), j0 = Math.min(...missing.map(q => q[1]));
  const blocks = new Map();
  for (const [i, j] of missing) { const b = Math.floor((i - i0) / block) + ',' + Math.floor((j - j0) / block); if (!blocks.has(b)) blocks.set(b, []); blocks.get(b).push([i, j]); }
  const queue = [...blocks.values()];
  let failed = 0;
  const one = async sqsIn => {
    const p = fetchBlock(zone, sqsIn);
    for (const [i, j] of sqsIn) pending.set(sqKey(zone, i, j), p.then(per => per.get(i + ',' + j), () => null));   // (a failed block: the other asker tries again itself)
    try { const per = await p; if (!signal?.aborted) for (const [i, j] of sqsIn) onSquare(i, j, per.get(i + ',' + j)); }
    catch (err) { failed += sqsIn.length; console.warn('houses block', err.message); }
    finally { for (const [i, j] of sqsIn) pending.delete(sqKey(zone, i, j)); }
  };
  const run = async () => { while (queue.length && !signal?.aborted) await one(queue.shift()); };
  await Promise.all(block < 4 ? [run(), run(), run()] : [run(), run()]);       // small blocks (the start): three at a time
  return failed;
}

// the squares within r metres of a point (UTM)
export function squaresRound(E, N, r) {
  const out = [], [ci, cj] = squareOf(E, N), n = Math.ceil(r / SQ);
  for (let i = ci - n; i <= ci + n; i++) for (let j = cj - n; j <= cj + n; j++) {
    const dx = Math.max(i * SQ - E, 0, E - (i + 1) * SQ), dy = Math.max(j * SQ - N, 0, N - (j + 1) * SQ);
    if (Math.hypot(dx, dy) <= r) out.push([i, j, Math.hypot(dx, dy)]);
  }
  return out.sort((p, q) => p[2] - q[2]).map(([i, j]) => [i, j]);     // nearest first
}

// while riding: the squares along the road ahead, a few at a time, each one's houses into the picture as it comes
export function start({ real, st, at, mkPose, LEN, addHouses, onCount = () => {}, onReady = () => {}, onTrouble = () => {} }) {
  const [o0, o1] = real.origin, zone = real.zone;
  const seen = new Set(), key = (x, z) => Math.round(x / 6) * 100003 + Math.round(z / 6);
  const have = new Map();                   // houses the course already has, per square: such squares need no asking
  for (const b of real.osm.buildings || []) {
    seen.add(key(b[0], b[1]));
    const k = squareOf(b[0] + o0, o1 - b[1]).join(','); have.set(k, (have.get(k) || 0) + 1);
  }
  const done = new Set(), busy = new Set(), pose = mkPose();
  const later = new Map();                  // squares the servers failed: asked again after a pause that grows (not every 3 s)
  let total = 0, running = 0, stopped = false, readyAt = 0;
  const put = (i, j, houses) => {
    const list = [];
    for (const h of houses || []) {
      const x = +(h[0] - o0).toFixed(1), z = +(h[1] + o1).toFixed(1);
      if (seen.has(key(x, z))) continue; seen.add(key(x, z));
      list.push([x, z, ...h.slice(2)]);
    }
    if (list.length && !stopped) total += addHouses(list) || 0;
    done.add(i + ',' + j); onCount(total, done.size);
  };
  const squaresAhead = () => {
    const out = [], s0 = st.s;
    for (let d = -BEHIND; d <= AHEAD; d += SQ / 2) {
      let s = s0 + (st.dir < 0 ? -d : d); if (real.loop !== false) s = ((s % LEN) + LEN) % LEN; else if (s < 0 || s > LEN) continue;
      at(s, pose);
      const [i, j] = squareOf(pose.p.x + o0, o1 - pose.p.z), k = i + ',' + j;
      if ((have.get(k) || 0) >= 5) done.add(k);
      if (later.has(k) && later.get(k).at > Date.now()) continue;
      if (!done.has(k) && !busy.has(k) && !out.some(o => o.k === k)) out.push({ k, d: Math.abs(d) + (d < 0 ? 400 : 0), i, j });
    }
    return out.sort((a, b) => a.d - b.d);
  };
  const look = () => {
    if (stopped) return;
    const want = squaresAhead();
    if (!want.length || (want[0].d > 900 && !readyAt)) { readyAt = 1; onReady(); }
    if (running >= 1 || !want.length) return;
    const near = want.slice(0, 6);           // the nearest few in one go (one ask per 3 × 3 block)
    for (const q of near) busy.add(q.k);
    running++;
    loadSquares(zone, near.map(q => [q.i, q.j]), put).finally(() => {
      for (const q of near) {
        busy.delete(q.k);
        if (done.has(q.k)) later.delete(q.k);
        else { const n = (later.get(q.k)?.n || 0) + 1; later.set(q.k, { n, at: Date.now() + Math.min(300e3, 15e3 * 2 ** (n - 1)) }); }
      }
      // squares that did not come: say so, and when they are asked for again (the ride shows it, not a silent gap)
      const waits = near.filter(q => !done.has(q.k)).map(q => later.get(q.k)?.at || 0);
      if (waits.length) onTrouble(Math.max(1, Math.round((Math.min(...waits) - Date.now()) / 1000)), waits.length);
      running--;
      if (!readyAt && done.size >= 4) { readyAt = 1; onReady(); }      // the squares round you are in: the full map may start
    });
  };
  look();
  const timer = setInterval(look, 3000);
  // houses that came into the ride another way (the live upgrade put the full map in): not added a second time, and
  // squares that have them need no asking
  const know = list => {
    for (const b of list || []) {
      seen.add(key(b[0], b[1]));
      const k = squareOf(b[0] + o0, o1 - b[1]).join(','); have.set(k, (have.get(k) || 0) + 1);
    }
  };
  return { stop: () => { stopped = true; clearInterval(timer); }, know };
}
