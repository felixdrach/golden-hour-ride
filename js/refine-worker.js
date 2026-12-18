// Builds a quick course again at survey quality, in the background while it is being ridden.
// The page starts it (index.html) and hears how far it has got; the finished course replaces the quick one.
import { buildCourse, MAP_VERSION } from './builder.js';
import { getCourse } from './store.js';
import { utmToLl } from './geo.js';

onmessage = async e => {
  // start: asked by the start screen (js/prepare.js), which needs only the start: survey heights for the first 800 m,
  // only the squares within 400 m of the road, and the map round them (the houses come in squares of their own).
  // While riding the route then comes in stretches of 2.5 km ahead of the rider, each put into the ride as it comes
  // (index.html asks again after each); squares and map areas already saved are never asked for again; the rest of the route follows while riding
  const { id, focus = 0, start = false } = e.data;
  try {
    const rec = await getCourse(id);
    if (!rec || ((rec.info.quality || 'survey') === 'survey' && rec.osm?.buildings?.length && (rec.info.mapVersion || 1) >= MAP_VERSION)) return postMessage({ done: true, already: true });
    // the routed line it was built on (stored since map version 3); older routes are routed again, and only if the
    // routing server is down rebuilt along a curve smoothed through the stored road (every 15 m; only worked out when
    // needed: for a long route it takes a while, and each stretch while riding would pay it again)
    const c = rec.course, fallback = !rec.track && c?.road?.length && c.origin && c.zone ? smoothLine(c.road, rec.loop).map(([x, z]) => utmToLl(x + c.origin[0], c.origin[1] - z, c.zone)) : undefined;
    // a quick course that came without its map (the map servers were slow when it was planned): first the map on the
    // quick heights, which takes a minute or two, so the houses are there long before the survey heights are
    if (!start && rec.info.quality === 'quick' && !rec.osm?.buildings?.length) {
      postMessage({ log: 'Map: houses and woods for the next few km first, survey heights after…' });
      // the houses are what one misses most: if the map servers dropped part of it, once more right away (after 20 s)
      let r;
      for (let go = 0; go < 2; go++) {
        if (go) { postMessage({ log: 'Map: part did not load, asking again…' }); await new Promise(ok => setTimeout(ok, 20000)); }
        r = await buildCourse({ places: rec.resolved, names: rec.places, loop: rec.loop, id, quality: 'quick', track: rec.track, fallback, focus, near: 2500, hurry: false, status: st => postMessage({ status: st }) },
          msg => postMessage({ log: msg }), () => {});
        if (!(r.warnings || []).some(w => /did not load/.test(w))) break;
      }
      const now = await getCourse(id);
      if (now?.osm?.buildings?.length) return postMessage({ done: true, warnings: r.warnings, quality: 'quickmap' });
      postMessage({ log: 'Map: the map servers did not answer, on with the survey heights…' });     // (never a reload for nothing)
    }
    // a shipped course is built again along its own road, not routed afresh
    const { warnings, quality, fetched } = await buildCourse({ places: rec.resolved, names: rec.places, loop: rec.loop, id, quality: 'survey', track: rec.track || (rec.bundled ? fallback : undefined), fallback, focus, near: start ? 800 : ['quick', 'part'].includes(rec.info.quality) ? 2500 : 0, ...(start ? { mapNear: 800, mapWait: 25000, hurry: false, corridor: 400 } : { next: true }), status: st => postMessage({ status: st }) },
      msg => postMessage({ log: msg }), (n, total) => postMessage({ tile: n, total }));
    postMessage({ done: true, warnings, quality, fetched });
  } catch (err) { postMessage({ error: err.message }); }
};

// Centripetal Catmull-Rom through the stored road points, a point every metre or so: the curve the ride draws.
function smoothLine(road, loop) {
  const p = road.map(([x, , z]) => [x, z]), n = p.length, out = [];
  const pt = i => p[loop ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
  for (let i = 0; i < (loop ? n : n - 1); i++) {
    const P0 = pt(i - 1), P1 = pt(i), P2 = pt(i + 1), P3 = pt(i + 2);
    const tj = (a, b) => Math.max(1e-4, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t1 = tj(P0, P1), t2 = t1 + tj(P1, P2), t3 = t2 + tj(P2, P3);
    const steps = Math.max(1, Math.round(Math.hypot(P2[0] - P1[0], P2[1] - P1[1])));
    for (let s = 0; s < steps; s++) {
      const t = t1 + (t2 - t1) * s / steps, L = (A, B, ta, tb) => [0, 1].map(k => ((tb - t) * A[k] + (t - ta) * B[k]) / (tb - ta));
      const A1 = L(P0, P1, 0, t1), A2 = L(P1, P2, t1, t2), A3 = L(P2, P3, t2, t3);
      const B1 = L(A1, A2, 0, t2), B2 = L(A2, A3, t1, t3);
      out.push(L(B1, B2, t1, t2));
    }
  }
  out.push(loop ? p[0] : p[n - 1]);
  return out;
}
