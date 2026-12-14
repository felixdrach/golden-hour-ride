// Houses while riding, for a route whose map has not come yet: the map server is asked for small squares (about 500 m),
// the one the rider stands in first, then the next ones along the road ahead. Each square's houses go into the picture as
// soon as they arrive (index.html: addHousesLive), long before the whole map is fetched and the course built again.
import { overpass, footprint, height, kindOf, colourOf } from './builder.js';
import { llToUtm, utmToLl } from './geo.js';

// the busiest server last: it lets each address ask only two things at a time
// kumi is a pool: a broken machine in it answers with an error, the next try often reaches a good one
const SERVERS = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const SQ = 500;                        // the squares, in metres
const AHEAD = 4000, BEHIND = 600;      // how far along the road they are fetched

export function start({ real, st, at, mkPose, LEN, addHouses, onCount = () => {}, onReady = () => {} }) {
  const [o0, o1] = real.origin, zone = real.zone;
  const local = (lat, lon) => { const [E, N] = llToUtm(lat, lon, zone); return [E - o0, o1 - N]; };
  const ll = (x, z) => utmToLl(x + o0, o1 - z, zone);
  // the houses there already (say the shipped ones standing in), so none is put in twice
  const seen = new Set(), key = (x, z) => Math.round(x / 6) * 100003 + Math.round(z / 6);
  const have = new Map();                   // houses the course already has, per square: such squares need no asking
  for (const b of real.osm.buildings || []) { seen.add(key(b[0], b[1])); const k = Math.floor(b[0] / SQ) + ',' + Math.floor(b[1] / SQ); have.set(k, (have.get(k) || 0) + 1); }
  const done = new Set(), busy = new Set(), ids = new Set(), pose = mkPose();
  let total = 0, running = 0;

  const squaresAhead = () => {
    const out = [], s0 = st.s;
    for (let d = -BEHIND; d <= AHEAD; d += SQ / 2) {
      let s = s0 + d; if (real.loop !== false) s = ((s % LEN) + LEN) % LEN; else if (s < 0 || s > LEN) continue;
      at(s, pose);
      const k = Math.floor(pose.p.x / SQ) + ',' + Math.floor(pose.p.z / SQ);
      if ((have.get(k) || 0) >= 5) done.add(k);
      if (!done.has(k) && !busy.has(k) && !out.some(o => o.k === k)) out.push({ k, d: Math.abs(d) + (d < 0 ? 400 : 0), i: Math.floor(pose.p.x / SQ), j: Math.floor(pose.p.z / SQ) });
    }
    return out.sort((a, b) => a.d - b.d);
  };

  const fetchSquare = async q => {
    busy.add(q.k); running++;
    try {
      const x0 = q.i * SQ - 20, x1 = (q.i + 1) * SQ + 20, z0 = q.j * SQ - 20, z1 = (q.j + 1) * SQ + 20;
      const [la1, lo0] = ll(x0, z0), [la0, lo1] = ll(x1, z1);         // (z grows to the south)
      const box = `${Math.min(la0, la1).toFixed(6)},${Math.min(lo0, lo1).toFixed(6)},${Math.max(la0, la1).toFixed(6)},${Math.max(lo0, lo1).toFixed(6)}`;
      const els = await overpass(`[out:json][timeout:25];(way["building"](${box});relation["building"](${box}););out geom;`, () => {}, 30000, 2, SERVERS);
      const list = [];
      for (const e of els) {
        if (ids.has(e.type + e.id)) continue; ids.add(e.type + e.id);
        const t = e.tags || {};
        let rings = [];
        if (e.type === 'way' && e.geometry && e.geometry.length >= 4) rings = [e.geometry.map(p => local(p.lat, p.lon))];
        else if (e.type === 'relation') rings = (e.members || []).filter(m => m.type === 'way' && m.geometry && m.geometry.length >= 4)
          .sort((a, b) => (a.role === 'inner') - (b.role === 'inner')).map(m => m.geometry.map(p => local(p.lat, p.lon)));
        if (!rings.length) continue;
        const h = height(t), kind = kindOf(t), bc = colourOf(t['building:colour'] || t.colour), rc = colourOf(t['roof:colour']), rs = { flat: 1, hipped: 2, gabled: 3, half_hipped: 2, skillion: 3 }[t['roof:shape']] || 0;
        for (let [x, z, w, d, ang, whole] of footprint(rings)) {
          if (w < d) { [w, d] = [d, w]; ang += Math.PI / 2; }
          if (w > 150 || w < 2 || d < 2 || seen.has(key(x, z))) continue;
          seen.add(key(x, z));
          list.push([+x.toFixed(1), +z.toFixed(1), +w.toFixed(1), +d.toFixed(1), +ang.toFixed(3), +h.toFixed(1), (!whole || h < 3.5 || d > 22) ? 0 : 1, kind, bc, rc, rs]);
        }
      }
      total += addHouses(list) || 0;
      done.add(q.k); onCount(total, done.size);
      if (done.size >= 4) onReady();          // the squares round you are in: the full map may start
    } catch (err) {
      console.warn('houses square', q.k, err.message);              // tried again on the next look round
    } finally { busy.delete(q.k); running--; }
  };

  let fails = 0;
  const look = () => {
    if (!squaresAhead().length) onReady();
    for (const q of squaresAhead()) { if (running >= 2) break; fetchSquare(q); }
  };
  look();
  const timer = setInterval(look, 3000);
  return { stop: () => clearInterval(timer) };
}
