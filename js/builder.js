// Builds a ride course in the browser, from place names to a finished course, the same way
// tools/build_course_de.py does it: OpenStreetMap routing, the German 1 m terrain survey (DGM1) from
// hoehendaten.de, and buildings, woods, bridges and side roads from OpenStreetMap.
import { findJunctions, facesRider, rankOf } from './junctions.js';
import { fetchAbroadTile } from './dem-abroad.js';
import { llToUtm, utmToLl, haversine, readGeoTiff, readGeoTiffAny, llToLv95, halve, Terrain, b64ToBytes, bytesToB64 } from './geo.js';
import * as store from './store.js';
import { get, getJSON, sleep } from './net.js';

const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const OSRM = 'https://routing.openstreetmap.de/routed-car/route/v1/driving/';
const DGM_API = 'https://api.hoehendaten.de:14444/v1/rawtif';
// kumi.systems answers fast and has room; overpass-api.de lets each address ask two things at a time; private.coffee answered
// with a broken database (Dec 2026) and is left out
const OVERPASS = ['https://overpass.kumi.systems/api/interpreter', 'https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter'];
const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/';
const STEP = 5, CELL = 10, MARGIN = 900, CORRIDOR = 1100;
const AREA = 1000, AREA_KEEP = 60 * 86400e3;      // the map is asked for in 1 km areas, each kept in the browser so long
let pruned = false, prunedTr = false;
// a short fingerprint of a map query: a changed query does not take the answers saved for the old one
const hash = t => { let h = 0; for (let k = 0; k < t.length; k++) h = (h * 31 + t.charCodeAt(k)) | 0; return (h >>> 0).toString(36); };

/* ---------- places ---------- */
export async function findPlace(q) {
  const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) return { lat: +m[1], lon: +m[2], label: `${(+m[1]).toFixed(5)}, ${(+m[2]).toFixed(5)}` };
  const r = await getJSON(`${NOMINATIM}?format=jsonv2&limit=1&addressdetails=1&countrycodes=de,at,ch,li,it,fr,si&accept-language=de&q=${encodeURIComponent(q)}`);
  if (!r.length) throw new Error(`“${q}” was not found (Germany, Austria, Switzerland, Italy, France, Slovenia)`);
  return { lat: +r[0].lat, lon: +r[0].lon, cc: (r[0].address && r[0].address.country_code) || '', label: r[0].display_name.split(',').slice(0, 3).join(',') };
}

// a place's name for a point (the start of a GPX route): the village or town it lies in, and its country
export async function placeAt(lat, lon) {
  try {
    const r = await getJSON(`${NOMINATIM.replace(/search$/, 'reverse')}?format=jsonv2&zoom=14&addressdetails=1&accept-language=de&lat=${lat}&lon=${lon}`);
    const a = r.address || {};
    return { lat, lon, cc: a.country_code || '', name: a.village || a.town || a.city || a.suburb || a.hamlet || r.name || `${lat.toFixed(4)}, ${lon.toFixed(4)}` };
  } catch { return { lat, lon, cc: '', name: `${lat.toFixed(4)}, ${lon.toFixed(4)}` }; }
}
// A route from a GPX file (Komoot, Strava, Garmin and the like): its track (or route) points, its name, and whether it
// comes back to where it starts
export function readGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('that is not a GPX file');
  let pts = [...doc.querySelectorAll('trkpt')]; if (pts.length < 2) pts = [...doc.querySelectorAll('rtept')];
  const ll = pts.map(p => [+p.getAttribute('lat'), +p.getAttribute('lon')]).filter(([a, b]) => isFinite(a) && isFinite(b));
  if (ll.length < 2) throw new Error('the file has no track in it');
  const out = [ll[0]];                                  // drop points closer than 2 m (recorded tracks repeat them standing still)
  for (const p of ll) if (haversine(out[out.length - 1], p) > 2) out.push(p);
  const nm = (doc.querySelector('trk > name') || doc.querySelector('metadata > name') || doc.querySelector('rte > name') || {}).textContent || '';
  return { ll: out, name: nm.trim(), loop: haversine(out[0], out[out.length - 1]) < 250 };
}

// A ride recorded on Strava (its GPS streams), to be ridden again here: the points while standing (at lights, at the
// baker's) and the GPS wobble there dropped, and short turnarounds (a wrong turn and back, circling while waiting) cut
// out. Anything longer than 400 m out and back is kept: a climb up to a viewpoint and down again was ridden on purpose.
export function readRide(st) {
  const ll = st && st.latlng && st.latlng.data, dist = st && st.distance && st.distance.data;
  if (!Array.isArray(ll) || ll.length < 2) throw new Error('that ride has no GPS track');
  const pts = [ll[0]]; let at = dist ? dist[0] : 0;
  for (let i = 1; i < ll.length; i++) {
    const p = ll[i]; if (!Array.isArray(p) || !isFinite(p[0]) || !isFinite(p[1])) continue;
    const moved = haversine(pts[pts.length - 1], p);
    const nx = ll[i + 1];                                                // a lone GPS jump, straight back after: dropped
    if (moved > 150 && Array.isArray(nx) && haversine(pts[pts.length - 1], nx) < 60) continue;
    if (moved > 5 && (!dist || dist[i] - at > 4)) { pts.push(p); at = dist ? dist[i] : 0; }
  }
  if (pts.length < 2) throw new Error('that ride has no GPS track');
  const out = cutTurnarounds(pts, 400);
  return { ll: out, loop: haversine(out[0], out[out.length - 1]) < 250 };
}
// A short way out and straight back (under `most` metres there and back) is cut, but only where the ride then goes on
// somewhere else: 30 m before it and 30 m after it lie apart. The far end of a longer way out and back (a climb to a
// viewpoint, the turning point of a whole out-and-back ride) and a hairpin are kept, as there the ride goes on back
// alongside the way it came.
function cutTurnarounds(pts, most) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
  const at = (k, dir, m) => { let j = k; while (j + dir >= 0 && j + dir < pts.length && Math.abs(cum[j] - cum[k]) < m) j += dir; return pts[j]; };
  const out = []; let i = 0;
  while (i < pts.length) {
    out.push(pts[i]);
    let skip = -1;
    for (let j = i + 1; j < pts.length && cum[j] - cum[i] < most; j++) if (cum[j] - cum[i] > 20 && haversine(pts[i], pts[j]) < 8) skip = j;
    if (skip > 0 && (skip === pts.length - 1 || haversine(at(i, -1, 30), at(skip, 1, 30)) < 25)) skip = -1;
    i = skip > 0 ? skip + 1 : i + 1;
  }
  return out;
}

/* ---------- route ---------- */
// keep: the places asked for (lat, lon), in the order the route takes them. A stretch that reaches one of them is never
// cut (an out-and-back to the place you want to ride to is the point of the route, not a detour). "Reaches" is where the
// line comes nearest that place, in turn along the route: the router stops on the road nearest the address, which for a
// house set back from the road, a works yard or a street found as a whole can be well over 80 m from the point found.
function cutSpurs(pts, keep = []) {          // the router likes to dip into a village centre and back out: cut those out-and-back stretches
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1], LIMIT = Math.min(3500, total * 0.3), out = [];
  // the point nearest each place, each searched from the one before (a place passed twice, as at the far end of a way
  // out and back, is taken where the route gets to it in its turn), and the last point of the line
  const hold = new Set([pts.length - 1]);
  for (let m = 0, from = 0; m < keep.length; m++) {
    let b = from, bd = Infinity;
    for (let k = from; k < pts.length; k++) { const d = haversine(keep[m], pts[k]); if (d < bd) { bd = d; b = k; } }
    if (m) hold.add(b); from = b;
  }
  let i = 0;
  while (i < pts.length) {
    out.push(pts[i]);
    let skip = -1;
    for (let j = i + 1; j < pts.length && cum[j] - cum[i] < LIMIT; j++) {
      const run = cum[j] - cum[i], d = haversine(pts[i], pts[j]);
      if ((run > 20 && d < 8) || (run > 150 && d < 25 && d < run * 0.06)) skip = j;
    }
    if (skip > 0) for (let k = i + 1; k <= skip && skip > 0; k++) if (hold.has(k) || keep.some(w => haversine(w, pts[k]) < 80)) skip = -1;
    i = skip > 0 ? skip + 1 : i + 1;
  }
  return out;
}

// The route as it would be built, for the planner to show before building: the places found, the line, its length, and
// how close it comes to each place (a place the road cannot reach, or found somewhere else, shows here)
export async function planRoute(names, loop, routing = 'bike', log = () => {}) {
  const places = [];
  for (const n of names) { places.push({ ...(await findPlace(n)), name: n }); await sleep(1100); }
  const r = await route(places, loop, routing, log);
  const pts = cutSpurs(r.pts, places.map(p => [p.lat, p.lon]));
  let km = 0; for (let i = 1; i < pts.length; i++) km += haversine(pts[i - 1], pts[i]) / 1000;
  const checks = places.map(p => { let off = 1e9; for (const q of pts) off = Math.min(off, haversine([p.lat, p.lon], q)); return { name: p.name, label: p.label, off: Math.round(off) }; });
  return { places, pts, km, checks };
}

// Routing: BRouter's road-bike profile ('fastbike': asphalt, quiet roads, no unpaved tracks, no roads closed to
// bicycles) by default; the car router of routing.openstreetmap.de if asked for, or if BRouter does not answer.
const BROUTER = 'https://brouter.de/brouter';
async function routeBike(wps) {
  const url = `${BROUTER}?lonlats=${wps.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join('|')}&profile=fastbike&alternativeidx=0&format=geojson`;
  const j = await getJSON(url);
  const f = j.features && j.features[0];
  if (!f || !f.geometry || !f.geometry.coordinates.length) throw new Error('no road-bike route found between those places');
  return { pts: f.geometry.coordinates.map(([lon, lat]) => [lat, lon]), distance: +(f.properties && f.properties['track-length']) || 0 };
}
async function route(places, loop, how = 'bike', log = () => {}) {
  const wps = loop ? [...places, places[0]] : places;
  if (how === 'bike') {
    try { return await routeBike(wps); }
    catch (err) { log(`  road-bike routing failed (${err.message}), taking the car router`); }
  }
  const url = OSRM + wps.map(p => `${p.lon},${p.lat}`).join(';') + '?overview=full&geometries=geojson&continue_straight=true';
  const r = await getJSON(url);
  if (!r.routes || !r.routes.length) throw new Error('no route found between those places');
  return { pts: r.routes[0].geometry.coordinates.map(([lon, lat]) => [lat, lon]), distance: r.routes[0].distance };
}

/* ---------- terrain tiles ---------- */
// Switzerland: swissALTI3D, 2 m, in 1 km squares of the Swiss grid (LV95). A UTM square is put together from the Swiss
// squares it touches, point by point through the Swiss grid. Saved like the German ones; empty where there is no data.
const SWISS_STAC = 'https://data.geo.admin.ch/api/stac/v0.9/collections/ch.swisstopo.swissalti3d/items';
const swissCache = new Map();
async function swissSquare(e, n, log) {          // one Swiss 1 km square, by its south-west corner in km
  const key = e + '-' + n; if (swissCache.has(key)) return swissCache.get(key);
  const job = (async () => {
    const items = await getJSON(`${SWISS_STAC}?limit=10&bbox=${swissBbox(e, n)}`);
    const want = (items.features || []).filter(f => f.id.endsWith(`_${e}-${n}`)).sort((a, b) => b.id.localeCompare(a.id))[0];
    if (!want) return null;
    const asset = Object.entries(want.assets || {}).find(([k]) => /_2_2056_5728\.tif$/.test(k));
    if (!asset) return null;
    const bytes = new Uint8Array(await (await get(asset[1].href)).arrayBuffer());
    return readGeoTiffAny(bytes);
  })().catch(err => { log(`  swissALTI3D ${key}: ${err.message}`); return null; });
  swissCache.set(key, job); return job;
}
function lv95ToLl(E, N) {                       // the inverse, for the search box only (a little rough is fine)
  const y = (E - 2600000) / 1e6, x = (N - 1200000) / 1e6;
  const lon = (2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y * y * y) * 100 / 36;
  const lat = (16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.014 * x * x * x) * 100 / 36;
  return [lat, lon];
}
function swissBbox(e, n) { const a = lv95ToLl(e * 1000 + 200, n * 1000 + 200), b = lv95ToLl(e * 1000 + 800, n * 1000 + 800); return [a[1], a[0], b[1], b[0]].map(v => v.toFixed(5)).join(','); }
async function fetchSwissTile(zone, i, j, log) {
  const key = `${zone}_${i}_${j}`, have = await store.getTile(key).catch(() => null);
  if (have) return have;
  const W = 500, data = new Float32Array(W * W).fill(-9999), need = new Map();
  const pt = (x, y) => { const E = i * 1000 + (x + 0.5) * 2, N = j * 1000 + 1000 - (y + 0.5) * 2; const [lat, lon] = utmToLl(E, N, zone); return llToLv95(lat, lon); };
  for (const [x, y] of [[0, 0], [W - 1, 0], [0, W - 1], [W - 1, W - 1], [W >> 1, W >> 1]]) { const [e, n] = pt(x, y); for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) need.set((Math.floor(e / 1000) + a) + '-' + (Math.floor(n / 1000) + b), [Math.floor(e / 1000) + a, Math.floor(n / 1000) + b]); }
  const sq = new Map();
  for (const [k, [e, n]] of need) sq.set(k, await swissSquare(e, n, log));
  if (![...sq.values()].some(Boolean)) { const rec = { key, empty: true, credit: '' }; await store.putTile(rec).catch(() => {}); return rec; }
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const [e, n] = pt(x, y), t = sq.get(Math.floor(e / 1000) + '-' + Math.floor(n / 1000)); if (!t) continue;
    const px = Math.floor((e - t.west) / t.res), py = Math.floor((t.north - n) / t.res);
    if (px >= 0 && py >= 0 && px < t.w && py < t.h) { const v = t.data[py * t.w + px]; if (v > -500) data[y * W + x] = v; }
  }
  const rec = { key, empty: false, credit: 'swissALTI3D © swisstopo', w: W, h: W, data, west: i * 1000, north: j * 1000 + 1000, res: 2, fresh: true };
  await store.putTile(rec).catch(() => {});
  log(`  Swiss survey: square ${key}`, true);
  return rec;
}

// The survey service allows about 20 tiles a minute: one ask every 3.1 s, counted from the start of the last ask (the
// download itself is part of the wait, not added to it)
let nextAsk = 0;
async function paced() { const w = nextAsk - Date.now(); if (w > 0) await sleep(w); nextAsk = Date.now() + 3100; }
async function fetchTile(zone, i, j, log) {
  const key = `${zone}_${i}_${j}`, have = await store.getTile(key).catch(() => null);
  if (have) return have;
  const body = JSON.stringify({ Type: 'RawTIFRequest', ID: key, Attributes: { Zone: zone, Easting: i * 1000 + 500, Northing: j * 1000 + 500 } });
  let res;
  for (let attempt = 0; ; attempt++) {
    try { await paced(); res = await getJSON(DGM_API, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body }); break; }
    catch (err) {
      if (err.status === 400) { res = { IsError: true }; break; }      // a square the survey doesn't cover (abroad, or open sea)
      if (attempt >= 3) throw err;
      log(`terrain server busy, trying again… (${err.message})`); await sleep(8000 + attempt * 8000);
    }
  }
  const a = res.Attributes || {};
  let rec = { key, empty: true, credit: '' };
  if (!res.IsError && a.RawTIFs && a.RawTIFs.length) {
    let best = null;
    for (const t of a.RawTIFs) {         // a tile on a state border comes once per state: merge them
      const g = readGeoTiff(b64ToBytes(t.Data));
      if (!best) best = g; else for (let k = 0; k < g.data.length; k++) if (!(best.data[k] > -500) && g.data[k] > -500) best.data[k] = g.data[k];
      rec.credit = [rec.credit, t.Attribution].filter(Boolean).join('; ');
    }
    rec = { ...rec, ...halve(best), empty: false };
  }
  await store.putTile(rec).catch(() => {});
  rec.fresh = true; rec.paced = true;
  return rec;
}

// Which country a point lies in, roughly: Germany has the 1 m survey (hoehendaten.de), Switzerland its own 2 m one
// (swissALTI3D); everywhere else the open terrain tiles (Austria 10 m, the rest about 30 m) are the best there is.
const inCH = (lat, lon) => lat > 45.8 && lat < 47.82 && lon > 5.95 && lon < 10.5;     // Switzerland's box (squares it doesn't cover come back empty)
// a circle through points [E, N] (least squares, Kåsa): [x, y, radius, rms distance off it], or null
export function fitCircle(u) {
  const n = u.length, mx = u.reduce((a, p) => a + p[0], 0) / n, my = u.reduce((a, p) => a + p[1], 0) / n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [E, N] of u) { const a = E - mx, b = N - my; suu += a * a; svv += b * b; suv += a * b; suuu += a * a * a; svvv += b * b * b; suvv += a * b * b; svuu += b * a * a; }
  const det = suu * svv - suv * suv; if (Math.abs(det) < 1e-9) return null;
  const c1 = (suuu + suvv) / 2, c2 = (svvv + svuu) / 2, uc = (c1 * svv - c2 * suv) / det, vc = (c2 * suu - c1 * suv) / det;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n), x = mx + uc, y = my + vc;
  const rms = Math.sqrt(u.reduce((a, [E, N]) => a + (Math.hypot(E - x, N - y) - r) ** 2, 0) / n);
  return [x, y, r, rms];
}
export function countryOf(lat, lon, cc) { return cc || 'de'; }
async function zoneFor(lat, lon, cc) {
  if (cc && cc !== 'de') return Math.floor((lon + 180) / 6) + 1;      // outside Germany: the UTM zone the point lies in      // the survey offices use UTM zone 33 in Brandenburg, Berlin, Mecklenburg-Vorpommern and Sachsen
  if (lon < 11.2) return 32;
  for (const zone of [32, 33]) {
    const [E, N] = llToUtm(lat, lon, zone), t = await fetchTile(zone, Math.floor(E / 1000), Math.floor(N / 1000), () => {});
    if (!t.empty) return zone;
  }
  return 32;
}

/* ---------- OpenStreetMap ---------- */
/* ---------- buildings from the map (shared by the course builder and the houses fetched while riding) ---------- */
export const bestBox = pts => {
  let best = null;
  for (let k = 1; k < pts.length; k++) {
    const [x1, z1] = pts[k - 1], [x2, z2] = pts[k], L = Math.hypot(x2 - x1, z2 - z1);
    if (L < 0.5) continue;
    const ux = (x2 - x1) / L, uz = (z2 - z1) / L, us = pts.map(([x, z]) => x * ux + z * uz), vs = pts.map(([x, z]) => -x * uz + z * ux);
    const w = Math.max(...us) - Math.min(...us), d = Math.max(...vs) - Math.min(...vs);
    if (!best || w * d < best[0]) { const cu = (Math.max(...us) + Math.min(...us)) / 2, cv = (Math.max(...vs) + Math.min(...vs)) / 2; best = [w * d, cu * ux - cv * uz, cu * uz + cv * ux, w, d, Math.atan2(uz, ux)]; }
  }
  return best;
};
export const footprint = rings => {
  const all = rings.flat(), b = bestBox(all); if (!b) return [];
  let [, x, z, w, d, ang] = b;
  const ux = Math.cos(ang), uz = Math.sin(ang);
  const area = rings.reduce((sum, r, k) => { let a = 0; for (let i = 1; i < r.length; i++) a += r[i - 1][0] * r[i][1] - r[i][0] * r[i - 1][1]; return sum + (k ? -1 : 1) * Math.abs(a / 2); }, 0);
  if (rings.length === 1 && area > 0.8 * w * d) return [[x, z, w, d, ang, true]];
  const uv = rings.map(r => r.map(([px, pz]) => [px * ux + pz * uz, -px * uz + pz * ux]));
  const us = uv.flat().map(p => p[0]), u0 = Math.min(...us), u1 = Math.max(...us), n = Math.max(1, Math.round((u1 - u0) / 7)), sw = (u1 - u0) / n;
  const out = [];
  for (let i = 0; i < n; i++) {
    const uc = u0 + (i + 0.5) * sw, vs = [];
    for (const r of uv) for (let k = 1; k < r.length; k++) {
      const [a1, b1] = r[k - 1], [a2, b2] = r[k];
      if ((a1 <= uc && uc < a2) || (a2 <= uc && uc < a1)) vs.push(b1 + (uc - a1) / (a2 - a1) * (b2 - b1));
    }
    vs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < vs.length; k += 2) {
      const v1 = vs[k], v2 = vs[k + 1]; if (v2 - v1 < 2) continue;
      const vc = (v1 + v2) / 2;
      out.push([uc * ux - vc * uz, uc * uz + vc * ux, sw, v2 - v1, ang, false]);
    }
  }
  return out;
};
export const height = t => {
  const hh = parseFloat(String(t.height || '').replace('m', '')); if (hh > 0) return Math.max(2.5, hh);
  const lv = parseFloat(t['building:levels']); if (lv > 0) return Math.max(2.5, lv * 3 + 1);
  if (t.building === 'church' || t.amenity === 'place_of_worship') return 14;
  if (['garage', 'garages', 'shed', 'hut', 'carport', 'roof', 'greenhouse'].includes(t.building)) return 2.6;
  return 6.5;
};
export const kindOf = t => {
  const b = t.building;
  if (['industrial', 'warehouse', 'manufacture', 'hangar', 'storage', 'factory'].includes(b) || t.industrial || t.landuse === 'industrial') return 5;
  if (b === 'church' || b === 'chapel' || b === 'cathedral' || t.amenity === 'place_of_worship') return 3;
  if (['apartments', 'commercial', 'retail', 'office', 'terrace', 'hotel', 'civic', 'public', 'school', 'townhall', 'government', 'university', 'hospital', 'dormitory', 'kindergarten'].includes(b)) return 1;
  if (['industrial', 'warehouse', 'barn', 'farm_auxiliary', 'garage', 'garages', 'shed', 'hut', 'carport', 'roof', 'greenhouse', 'stable', 'cowshed', 'agricultural', 'manufacture', 'service', 'storage_tank', 'hangar', 'sty', 'silo', 'transformer_tower'].includes(b)) return 2;
  if (b === 'farm') return 4;
  return 0;
};
const NAMES = { white: '#f4f1ea', grey: '#b5b5b2', gray: '#b5b5b2', red: '#a5442f', brown: '#7a5538', yellow: '#e8cf80', beige: '#e3d3b0', cream: '#efe4c8', black: '#3a3c40', orange: '#d9894a', green: '#8aa27a', blue: '#8fa6bd', pink: '#e2b5ab', tan: '#c9b08a' };
export const colourOf = v => !v ? '' : /^#[0-9a-f]{6}$/i.test(v) ? v : NAMES[String(v).toLowerCase()] || '';

export async function overpass(query, log, wait = 150000, rounds = 1, servers = OVERPASS, stagger = 0) {
  // The public servers are often busy. Ask the first; if it has not answered after a few seconds, ask the next one
  // as well, and so on: the first good answer wins and the others are called off.
  const ask = async (server, signal) => {
    const r = await get(server, { method: 'POST', body: new URLSearchParams({ data: query }), signal });
    if (!r.ok) throw new Error(`${r.status}`);
    const j = await r.json();
    // a busy server can answer "200 OK" with a runtime error (timeout, out of memory) and no or only some elements
    if (/error/i.test(j.remark || '')) throw new Error(j.remark);
    return j.elements || [];
  };
  // in a hurry (the quick start's 15 s) the servers are asked almost at once: there is no time to wait for a slow one
  const STAGGER = stagger || (wait < 30000 ? 1500 : Math.min(10000, wait / 3));
  for (let round = 0; round < rounds; round++) {
    const stop = new AbortController(), timer = setTimeout(() => stop.abort(), wait);
    try {
      return await new Promise((ok, no) => {
        let left = servers.length, next = 0, nudge = 0;
        const start = () => {
          if (next >= servers.length || stop.signal.aborted) return;
          const server = servers[next++];
          clearTimeout(nudge); nudge = setTimeout(start, STAGGER);
          ask(server, stop.signal).then(ok, err => {
            if (!stop.signal.aborted) log(`map server ${new URL(server).host} did not answer (${String(err.message || err).slice(0, 60)}), trying another…`);
            if (--left === 0 || (next >= servers.length && left === 0)) no(err);
            else if (!stop.signal.aborted) start();
          });
        };
        stop.signal.addEventListener('abort', () => { clearTimeout(nudge); no(new Error('timed out')); });
        start();
      });
    } catch (err) {
      if (round + 1 < rounds) await sleep(30000);
    } finally { clearTimeout(timer); stop.abort(); }
  }
  throw new Error('OpenStreetMap (Overpass) did not answer; try again in a few minutes');
}

/* ---------- quick terrain: the open Terrarium tiles (about 6 m a pixel here; SRTM and national surveys) ---------- */
// Good enough to ride on straight away; the survey's 1 m terrain follows in the background (see refine below).
async function quickTerrain(minLat, minLon, maxLat, maxLon, zone, log, keys = null) {
  const Z = 14, n = 2 ** Z;
  const tx = lon => (lon + 180) / 360 * n, ty = lat => { const r = lat * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * n; };
  const jobs = [], tiles = new Map(), seen = new Set();
  if (keys) for (const key of keys) {                  // only the map tiles under these 1 km survey squares (i_j in km)
    const [i, j] = key.split('_').map(Number);
    for (const [E, N] of [[0, 0], [1000, 0], [0, 1000], [1000, 1000], [500, 500]]) {
      const [lat, lon] = utmToLl(i * 1000 + E, j * 1000 + N, zone), x = Math.floor(tx(lon)), y = Math.floor(ty(lat)), k = x + '_' + y;
      if (!seen.has(k)) { seen.add(k); jobs.push([x, y]); }
    }
  }
  else for (let x = Math.floor(tx(minLon)); x <= Math.floor(tx(maxLon)); x++) for (let y = Math.floor(ty(maxLat)); y <= Math.floor(ty(minLat)); y++) jobs.push([x, y]);
  log(`Terrain (quick preview): ${jobs.length} map tiles…`);
  // each map tile is kept in the browser once read (256 KB): the next build of the route (while riding, every 2.5 km)
  // reads it from there instead of fetching and decoding it again
  const one = async ([x, y]) => {
    const key = `tr_${Z}_${x}_${y}`, have = await store.getTile(key).catch(() => null);
    if (have && have.h) { tiles.set(x + '_' + y, have.h); return; }
    const blob = await (await get(`${TERRARIUM}${Z}/${x}/${y}.png`)).blob();
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = new OffscreenCanvas(256, 256), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(bmp, 0, 0);
    const px = g.getImageData(0, 0, 256, 256).data, h = new Float32Array(65536);
    for (let k = 0; k < 65536; k++) h[k] = px[k * 4] * 256 + px[k * 4 + 1] + px[k * 4 + 2] / 256 - 32768;
    tiles.set(x + '_' + y, h);
    store.putTile({ key, at: Date.now(), h }).catch(() => {});
  };
  for (let k = 0; k < jobs.length; k += 8) await Promise.all(jobs.slice(k, k + 8).map(one));
  if (!prunedTr) { prunedTr = true; store.pruneKind('tr_', 600).catch(() => {}); }
  const pix = (X, Y) => { const t = tiles.get((X >> 8) + '_' + (Y >> 8)); return t ? t[(Y & 255) * 256 + (X & 255)] : null; };
  return {
    tiles,
    at(E, N) {
      const [lat, lon] = utmToLl(E, N, zone), X = tx(lon) * 256 - 0.5, Y = ty(lat) * 256 - 0.5, x = Math.floor(X), y = Math.floor(Y), u = X - x, v = Y - y;
      const a = pix(x, y), b = pix(x + 1, y), c = pix(x, y + 1), d = pix(x + 1, y + 1);
      if (a === null || b === null || c === null || d === null) return null;
      return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
    },
  };
}

/* ---------- the build ---------- */
// quality 'quick': open terrain tiles, ready in a minute or less. quality 'survey': the 1 m state survey, a tile
// every 3 seconds. A quick course is built again at survey quality in the background, under the same id.
// Bumped when the way the map is laid out changes; a route built with an older one is rebuilt in the background
// on its next ride (2: houses up to 700 m from the road, footprints cut into boxes, buildings with courtyards;
// 3: rebuilt along the routed line again, as 2's rebuild from the 15 m road took the route's own bends for side roads;
// 4: each building says what kind it is, so towns and villages can be drawn differently; pitched roofs up to 22 m deep).
export const MAP_VERSION = 23;   // 23: the roads' class and who has priority at the junctions, 22: the line every 5 m in tight bends, 21: roundabouts mapped in pieces, the arms of a roundabout, 20: edge lines only on mountain roads abroad, road profile smoothed on coarse terrain, 5: guard rails, 6: kerbs, 7: road facts (markings, pavements), street lamps, fences, land use, 8: traffic lights and signs, 9: streams and tree rows, 10: road width, speed limits, paths alongside, power lines, town signs, 11: pedestrian crossings, 12: car parks, roundabouts, 13: lane arrows, mini roundabouts, 14: side roads 450 m, 15: railways, bridges over the route, tunnels, wider main roads, 16: side roads followed across junctions, ponds, squares, 17: banks beside the road at 1 m, 18: no pavements out of town, no centre line on small country roads, 19: the ground in 1 km tiles along the route, any length

export async function buildCourse({ names, places: given, loop = true, name, id: keepId, quality = 'survey', track, fallback, focus = 0, near = 0, hurry = true, routing = 'bike', mapNear = 0, mapWait = 0, corridor = 0, next = false, status = () => {} }, log = () => {}, progress = () => {}) {
  let quick = quality === 'quick';
  const t0 = performance.now();
  let places = given;
  if (!places) {
    log('Finding the places…');
    places = [];
    for (const n of names) { places.push({ ...(await findPlace(n)), name: n }); log(`  ${n} → ${places[places.length - 1].label}`); await sleep(1100); }
  }
  names = places.map(p => p.name || p.label);
  if (places.length < 2) throw new Error('give at least two places');

  // A route being rebuilt keeps its own routed line where it has one. Otherwise it is routed along the roads; the
  // line has to follow the mapped roads closely, or their bends are taken for side roads. Only if the routing
  // server is down does a rebuild fall back on the line smoothed through its stored road.
  let ll = track;
  if (!ll) {
    log(routing === 'bike' ? 'Routing for a road bike (BRouter)…' : 'Routing along the roads…');
    try { ll = cutSpurs((await route(places, loop, routing, log)).pts, places.map(p => [p.lat, p.lon])); }
    catch (err) { if (!fallback) throw err; log(`  routing failed (${err.message}), keeping the stored line`); ll = fallback; }
  }
  const COUNTRY = countryOf(places[0].lat, places[0].lon, places[0].cc);
  const zone = await zoneFor(places[0].lat, places[0].lon, COUNTRY);
  const utm = ll.map(p => llToUtm(p[0], p[1], zone));
  const line = [utm[0]]; let carry = 0;               // resample every 5 m
  for (let k = 1; k < utm.length; k++) {
    const a = utm[k - 1], b = utm[k], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!L) continue;
    let d = STEP - carry;
    for (; d <= L; d += STEP) line.push([a[0] + (b[0] - a[0]) * d / L, a[1] + (b[1] - a[1]) * d / L]);
    carry = L - (d - STEP);
  }
  if (line.length < 60) throw new Error('that route is too short');
  log(`  ${(line.length * STEP / 1000).toFixed(1)} km`);
  const warnings = [], twice = new Set();
  for (let i = 0; i < line.length; i += 4) for (let j = i + 24; j < line.length; j += 4)
    if (Math.min(j - i, line.length - j + i) * STEP > 120 && Math.hypot(line[i][0] - line[j][0], line[i][1] - line[j][1]) < 20) twice.add((i * STEP / 1000).toFixed(1));
  if (twice.size) warnings.push(`the route passes the same place twice (near km ${[...twice].slice(0, 6).join(', ')}): add or change a place so it doesn't double back`);

  // the terrain square, and the 1 km tiles near the route
  const Es = line.map(p => p[0]), Ns = line.map(p => p[1]);
  const minE = Math.min(...Es), maxE = Math.max(...Es), minN = Math.min(...Ns), maxN = Math.max(...Ns);
  // The ground is kept in tiles of 1 km along the route (those within 1.1 km of it), not as one square, so a route may be
  // as long as you like. The local origin sits on a whole kilometre, so a local tile is a survey tile.
  const size = Math.ceil((Math.max(maxE - minE, maxN - minN) + 2 * MARGIN) / 200) * 200, HALF = size / 2;
  const cE = Math.round((minE + maxE) / 2 / 1000) * 1000, cN = Math.round((minN + maxN) / 2 / 1000) * 1000;
  // what is loaded first: the places nearest the rider, ahead of him before behind him (behind counts 2.5 times as far)
  const score = k => { const d = k * STEP - focus; return d >= 0 ? d : -d * 2.5; };
  const squaresNear = R => {
    const want = new Map();
    for (let k = 0; k < line.length; k += 10) {
      const [E, N] = line[k];
      for (let i = Math.floor((E - R) / 1000); i <= Math.floor((E + R) / 1000); i++)
        for (let j = Math.floor((N - R) / 1000); j <= Math.floor((N + R) / 1000); j++) {
          const dx = Math.max(i * 1000 - E, 0, E - (i + 1) * 1000), dy = Math.max(j * 1000 - N, 0, N - (j + 1) * 1000);
          if (Math.hypot(dx, dy) < R) { const key = i + '_' + j, sc = score(k); if (!(want.get(key) <= sc)) want.set(key, sc); }
        }
    }
    return want;
  };
  const want = squaresNear(CORRIDOR);
  let terrain = new Terrain();
  let keys = [...want.entries()].sort((a, c) => a[1] - c[1]).map(e => e[0]);
  const credits = new Set();
  // every survey square of this route is already saved in the browser: no need for the quick stage, the full build takes no longer
  if (quick && keys.length && (await Promise.all(keys.map(k => store.getTile(`${zone}_${k}`).catch(() => null)))).every(Boolean)) {
    quick = false; quality = 'survey'; log('The survey heights for this route are already saved: building at full quality.');
  }
  // near: a first survey build of only what lies close ahead of the rider (the rest on the quick terrain), so the
  // ride gets the 1 m survey in a minute instead of after all of it; the whole route follows in a second build
  let part = false, roughOnly = false, from = 0;
  if (near && !quick) {
    const have = await Promise.all(keys.map(k => store.getTile(`${zone}_${k}`).then(Boolean, () => false)));
    // corridor: the start screen's build takes only the squares close to the road (what one sees round the start);
    // the wider band follows with the build while riding
    const close = corridor ? squaresNear(corridor) : null, sc = close || want;
    // the window starts where the saved squares end (the first one missing, from the rider on): each build while riding
    // so takes the next stretch, and a way out and back or a second lap finds its squares saved and asks for none again
    // (next: the builds while riding; the start screen's window stays at the rider, saved or not)
    if (next) from = Math.min(...keys.filter((k, n) => !have[n] && sc.has(k)).map(k => sc.get(k)), Infinity);
    if (from === Infinity) from = 0;
    const inWin = keys.filter((k, n) => have[n] || sc.get(k) < from + near);
    if (keys.length - inWin.length > 6) { keys = inWin; part = true; log(`First the ${keys.length - have.filter(Boolean).length} squares ahead (${have.filter(Boolean).length} saved), the rest of the route next`); }
  }
  // status: what this build is for and how far it is, for the line the ride shows (plain counts, no guessed percentages).
  // stretch: metres along the route this build makes detailed (to: null = all of it)
  const LENm = line.length * STEP;
  status({ stage: 'stretch', from: part ? focus + from : focus, to: part ? Math.min(LENm, focus + from + near) : quick && near ? Math.min(LENm, focus + (mapNear || near * 1.5)) : null, len: LENm });
  let rough = null;
  if (part) {
    rough = await quickTerrain(0, 0, 0, 0, zone, log, [...want.keys()]);
    credits.add('Mapzen Terrain Tiles on AWS Open Data (SRTM and national surveys)');
  }
  if (quick) {
    terrain = await quickTerrain(0, 0, 0, 0, zone, log, [...want.keys()]);
    credits.add('Mapzen Terrain Tiles on AWS Open Data (SRTM and national surveys)');
  } else log(`Terrain: ${keys.length} tiles of 1 km² from the survey…`);
  let fresh = 0, tFirst = 0;
  const toGet = quick ? 0 : (await Promise.all(keys.map(k => store.getTile(`${zone}_${k}`).then(t => !t, () => true)))).filter(Boolean).length;
  if (toGet) status({ stage: 'heights', done: 0, total: toGet });
  for (let n = 0; n < (quick ? 0 : keys.length); n++) {
    const [i, j] = keys[n].split('_').map(Number);
    const [tla, tlo] = utmToLl(i * 1000 + 500, j * 1000 + 500, zone);
    let t = inCH(tla, tlo) ? await fetchSwissTile(zone, i, j, log).catch(err => { log(`  swissALTI3D: ${err.message}`); return { empty: true }; }) : { empty: true };
    if (t.empty && COUNTRY === 'de') t = await fetchTile(zone, i, j, log);
    if (t.empty && COUNTRY !== 'de') t = await fetchAbroadTile(zone, i, j, log).catch(err => { log(`  survey abroad: ${err.message}`); return { empty: true }; });
    if (t.fresh && t.quick) { fresh++; log(`  tile ${n + 1} of ${keys.length} (${Math.round((n + 1) / keys.length * 100)} %)`, true); }
    else if (t.fresh) {
      fresh++; if (!tFirst) tFirst = Date.now() - 3100;
      // the time left from how fast the squares have come so far (at least the service's 3.1 s each)
      const left = (keys.length - n - 1) * Math.max(3.1, (Date.now() - tFirst) / 1000 / fresh);
      log(`  tile ${n + 1} of ${keys.length} (${Math.round((n + 1) / keys.length * 100)} %)${left > 1 ? ` (about ${left < 90 ? Math.round(left / 5) * 5 + ' s' : Math.round(left / 60) + ' min'} left)` : ''}`, true);
      if (!t.paced && n < keys.length - 1) await sleep(3100);          // (the German survey paces itself: fetchTile)
    }
    if (!t.empty) { terrain.set(i, j, t); if (t.credit) t.credit.split('; ').forEach(c => credits.add(c)); }
    progress(n + 1, keys.length);
    if (t.fresh && toGet) status({ stage: 'heights', done: Math.min(fresh, toGet), total: toGet });
  }
  if (!quick) log(`  ${keys.length - fresh} tiles were already saved, ${fresh} downloaded`);
  // squares without a survey (abroad): the open terrain tiles fill them
  let filled = false;
  if (!quick && !part && (terrain.tiles.size < keys.length || COUNTRY !== 'de')) {      // (abroad a survey may cover only part of a square)
    rough = await quickTerrain(0, 0, 0, 0, zone, log, [...want.keys()]);
    credits.add('Mapzen Terrain Tiles on AWS Open Data (SRTM and national surveys)');
    filled = true;
  }
  if (!terrain.tiles.size && !rough) throw new Error('no terrain data for this route');
  // where the heights are only the open ~30 m terrain (abroad, or before the survey comes): the road's profile needs far more smoothing
  let fineAt = () => !quick;
  if (part || filled) { const sv = terrain; fineAt = (E, N) => sv.at(E, N) !== null; terrain = { tiles: sv.tiles, at: (E, N) => { const h = sv.at(E, N); return h !== null ? h : rough.at(E, N); } }; }

  // OpenStreetMap: buildings, woods, trees, hedges; and the roads, for bridges and junctions
  const [sLat, wLon] = utmToLl(cE - HALF, cN - HALF, zone), [nLat, eLon] = utmToLl(cE + HALF, cN + HALF, zone);
  const [s2, w2] = utmToLl(cE - HALF, cN + HALF, zone), [n2, e2] = utmToLl(cE + HALF, cN - HALF, zone);
  const bb = [Math.min(sLat, n2), Math.min(wLon, w2), Math.max(nLat, s2), Math.max(eLon, e2)].map(v => v.toFixed(5)).join(',');
  const rA = utmToLl(minE - 250, minN - 250, zone), rB = utmToLl(maxE + 250, maxN + 250, zone);
  const rbb = [rA[0], rA[1], rB[0], rB[1]].map(v => v.toFixed(5)).join(',');
  log('Map: roads, bridges, buildings and woods from OpenStreetMap…');
  let ways = [], els = [], mapOk = false, asked = 0, ringQ = Promise.resolve([]), ringDeadline = Infinity;
  const mapAsk = { done: 0, total: 0 };          // the map areas to ask for (saved ones not counted), both kinds together
  {
    const mkRoads = box => `[out:json][timeout:120];(way["highway"]["highway"!~"^(footway|path|steps|pedestrian|bridleway|corridor|elevator|proposed|construction|platform)$"](${box});way["highway"="footway"]["footway"="sidewalk"](${box});way["highway"~"^(footway|path)$"]["bicycle"~"^(designated|yes)$"](${box}););out tags geom;`;
    const mkMap = box => `[out:json][timeout:180];(way["building"](${box});relation["building"](${box});way["natural"="wood"](${box});way["landuse"="forest"](${box});relation["natural"="wood"](${box});relation["landuse"="forest"](${box});node["natural"="tree"](${box});node["highway"="street_lamp"](${box});way["waterway"~"^(river|stream|brook|canal)$"](${box});way["natural"="tree_row"](${box});way["amenity"="parking"]["parking"!~"^(underground|multi-storey|rooftop)$"](${box});way["power"~"^(line|minor_line)$"](${box});way["railway"~"^(rail|light_rail|narrow_gauge|tram)$"](${box});way["natural"="water"](${box});way["waterway"="riverbank"](${box});way["landuse"~"^(reservoir|basin)$"](${box});way["highway"="pedestrian"]["area"="yes"](${box});way["place"="square"](${box});way["area:highway"~"^(footway|pedestrian)$"](${box});way["amenity"~"^(marketplace|fuel)$"](${box});way["landuse"="garages"](${box});node["traffic_sign"~"(city_limit|DE:310)"](${box});node["highway"~"^(traffic_signals|stop|give_way|crossing|mini_roundabout)$"](${box});way["barrier"~"^(hedge|wall|retaining_wall|guard_rail|kerb|fence)$"](${box});way["landuse"~"^(farmland|meadow|orchard|vineyard|residential|grass|allotments|cemetery|farmyard)$"](${box});way["natural"~"^(scrub|heath|grassland)$"](${box});way["leisure"~"^(park|garden|pitch)$"](${box});node["place"~"^(city|town|village|suburb|hamlet)$"](${box}););out geom;`;
    // both at once; the quick build waits 25 s at most, and the survey build in the background fetches them again
    // A long route covers a big square, far too much for one request to the public map servers (they give up on it).
    // So the map is asked for in 1 km areas along the route, a few at a time, and put together. Each area's answer is
    // kept in this browser (60 days): the next build of the route, a way back past the same place, another route through
    // it, all take it from there instead of asking again.
    let partial = false;
    const lim = part || (quick && near) ? from + (mapNear || near * 1.5) : Infinity;     // the stretch this build is for
    const areas = R => {
      const best = new Map();                                            // 1 km square -> how soon the rider gets there
      for (let k = 0; k < line.length; k += 20) {
        const [E, N] = line[k], sc = score(k);
        for (let a = Math.floor((E - R) / AREA); a <= Math.floor((E + R) / AREA); a++)
          for (let b = Math.floor((N - R) / AREA); b <= Math.floor((N + R) / AREA); b++) { const key = a + '_' + b; if (!(best.get(key) <= sc)) best.set(key, sc); }
      }
      return [...best.entries()].sort((p, q) => p[1] - q[1]).map(([key, sc]) => {
        const [a, b] = key.split('_').map(Number);
        const c2 = [[a, b], [a + 1, b], [a, b + 1], [a + 1, b + 1]].map(([x, y]) => utmToLl(x * AREA + (x > a ? 60 : -60), y * AREA + (y > b ? 60 : -60), zone));
        return { key, sc, box: [Math.min(...c2.map(q => q[0])), Math.min(...c2.map(q => q[1])), Math.max(...c2.map(q => q[0])), Math.max(...c2.map(q => q[1]))].map(v => v.toFixed(5)).join(',') };
      });
    };
    // until: a time limit (the quick build); what has come by then is kept, the rest comes with the survey build
    const chunked = async (all, mk, what, until = Infinity) => {
      const got = new Map(), kind = `ov_${hash(mk('B'))}_${zone}_`;
      // saved areas come along whatever stretch this is for (they cost nothing); of the others only this stretch's
      const saved = await Promise.all(all.map(a => store.getTile(kind + a.key).then(t => t && Date.now() - t.at < AREA_KEEP ? t.els : null, () => null)));
      const boxes = [];
      all.forEach((a, n) => { if (saved[n]) for (const e of saved[n]) got.set(e.type + e.id, e); else if (a.sc < lim) boxes.push(a); });
      if (saved.some(Boolean)) log(`Map: ${what}, ${saved.filter(Boolean).length} areas saved, ${boxes.length} to ask for…`);
      mapAsk.total += boxes.length; if (mapAsk.total) status({ stage: 'map', ...mapAsk });
      let next = 0, done = 0, failed = 0;
      const run = async () => {
        while (next < boxes.length && Date.now() < until - 3000) {
          const { box, key } = boxes[next++], left = until - Date.now();
          try {
            const els = await overpass(mk(box), () => {}, Math.min(90000, left), until === Infinity ? 2 : 1, OVERPASS, mapWait ? 4000 : 0);
            for (const e of els) got.set(e.type + e.id, e);
            asked++;
            store.putTile({ key: kind + key, at: Date.now(), els }).catch(() => {});
          } catch { failed++; }
          log(`Map: ${what}, area ${++done} of ${boxes.length}…`);
          mapAsk.done++; status({ stage: 'map', ...mapAsk });
        }
      };
      await Promise.all(mapWait ? [run(), run(), run()] : [run(), run()]);      // the start screen: three at a time
      if (!pruned) { pruned = true; store.pruneKind('ov_', 1500).catch(() => {}); }
      if (next < boxes.length) partial = true;
      if (failed && failed === done) throw new Error('OpenStreetMap (Overpass) did not answer; try again in a few minutes');
      if (failed) partial = true;
      return [...got.values()];
    };
    const big = size > 3000;
    // The roundabouts of the whole route, from the first build on: the way round each one is part of the road's line,
    // and that cannot change while riding, so they cannot wait for the map that comes in stretches. One small ask per
    // 10 km of route (only the rings themselves), each kept in the browser like the map areas.
    ringQ = (async () => {
      const out = new Map(), SEG = 2000;
      for (let k = 0; k < line.length - 1; k += SEG) {
        let e0 = Infinity, e1 = -Infinity, n0 = Infinity, n1 = -Infinity;
        for (let q = k; q < Math.min(line.length, k + SEG + 1); q++) { const [E, N] = line[q]; e0 = Math.min(e0, E); e1 = Math.max(e1, E); n0 = Math.min(n0, N); n1 = Math.max(n1, N); }
        const a = utmToLl(Math.floor((e0 - 100) / 500) * 500, Math.floor((n0 - 100) / 500) * 500, zone), b = utmToLl(Math.ceil((e1 + 100) / 500) * 500, Math.ceil((n1 + 100) / 500) * 500, zone);
        const box = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])].map(v => v.toFixed(4)).join(',');
        const key = 'ov_ring_' + hash(box), had = await store.getTile(key).then(t => t && Date.now() - t.at < AREA_KEEP ? t.els : null, () => null);
        let els = had;
        if (!els) {
          try { els = await overpass(`[out:json][timeout:60];way["junction"~"^(roundabout|circular)$"]["highway"](${box});out tags geom;`, () => {}, 40000, 1); store.putTile({ key, at: Date.now(), els }).catch(() => {}); }
          catch { els = []; }
        }
        for (const e of els) out.set(e.id, e);
      }
      return [...out.values()];
    })().catch(() => []);
    // The first, quick build (the planner's) only waits 15 s, for the roads of the first few kilometres (bridges, widths):
    // you set off on the ground and the road, and the map follows while you ride, the part ahead of you first (the
    // background build is asked for the next 4 km, then the next 3 km at survey detail, then all of it)
    const until = hurry ? Date.now() + 15000 : mapWait ? Date.now() + mapWait : Infinity;      // mapWait: the start screen's build waits so long at most
    ringDeadline = until;
    const both = quick && hurry ? Promise.all([chunked(areas(300).slice(0, 6), mkRoads, 'roads', until), Promise.resolve([])])
      : quick ? Promise.all([chunked(areas(300), mkRoads, 'roads', until), chunked(areas(800), mkMap, 'houses and woods', until)])
      // (the time limit only for the start screen's build: the build while riding takes its time, it must not end up without its map)
      // (the start screen's build: houses and woods only in a 400 m band, what one sees round the start; the houses
      // themselves come in squares of their own, and the wider band with the first stretch while riding)
      : big ? Promise.all([chunked(areas(300), mkRoads, 'roads', mapWait ? until : Infinity), chunked(areas(corridor ? Math.max(300, corridor) : 800), mkMap, 'houses and woods', mapWait ? until : Infinity)])
      : Promise.all([overpass(mkRoads(rbb), log, 150000, 2), overpass(mkMap(bb), log, 150000, 2)]);
    try {
      [ways, els] = await both;
      mapOk = (!partial || quick) && !(quick && hurry);
      if (partial) warnings.push('part of the map did not load: it is fetched again on the next ride');
    } catch (err) {
      both.catch(() => {});
      warnings.push(err.message + (quick ? ' – buildings, woods, bridges and side roads come with the survey heights' : ' – the course has no buildings, woods, bridges or side roads'));
    }
  }

  // road heights from the survey: the flattest point across the road
  const hts = line.map(([E, N], k) => {
    const a = line[Math.max(0, k - 1)], b = line[Math.min(line.length - 1, k + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const pe = -(b[1] - a[1]) / L, pn = (b[0] - a[0]) / L;
    let best = null;
    for (let off = -6; off <= 6; off++) {
      const h0 = terrain.at(E + pe * (off - 2), N + pn * (off - 2)), h1 = terrain.at(E + pe * off, N + pn * off), h2 = terrain.at(E + pe * (off + 2), N + pn * (off + 2));
      if (h0 === null || h1 === null || h2 === null) continue;
      const flat = Math.abs(h2 - h0) + Math.abs(off) * 0.02;
      if (!best || flat < best[0]) best = [flat, h1];
    }
    return best ? best[1] : null;
  });
  const firstH = hts.find(h => h !== null);
  if (firstH === undefined) throw new Error('no heights along the route');
  for (let k = 0; k < hts.length; k++) if (hts[k] === null) hts[k] = k ? hts[k - 1] : firstH;

  // bridges: OpenStreetMap says where the route is on one; the road runs straight from end to end there
  const DRIVE = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service', 'track', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'cycleway', 'road']);
  const segs = [];
  for (const e of ways) {
    const t = e.tags || {};
    if (DRIVE.has(t.highway) && t.bridge && t.bridge !== 'no' && e.geometry) {
      const u = e.geometry.map(p => llToUtm(p.lat, p.lon, zone));
      for (let k = 1; k < u.length; k++) segs.push([u[k - 1], u[k]]);
    }
  }
  const onB = line.map(([E, N], k) => {
    const a = line[Math.max(0, k - 1)], b = line[Math.min(line.length - 1, k + 1)], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, dE = (b[0] - a[0]) / L, dN = (b[1] - a[1]) / L;
    return segs.some(([p, q]) => {
      const vx = q[0] - p[0], vy = q[1] - p[1], L2 = vx * vx + vy * vy;
      if (L2 < 1) return false;
      const t = Math.max(0, Math.min(1, ((E - p[0]) * vx + (N - p[1]) * vy) / L2));
      return Math.hypot(E - p[0] - t * vx, N - p[1] - t * vy) < 4 && Math.abs(vx * dE + vy * dN) / Math.sqrt(L2) > 0.85;
    });
  });
  // tunnels on the route: the survey heights are the hill above, so the road runs straight from portal to portal
  const tsegs = [];
  for (const e of ways) {
    const t = e.tags || {};
    if (DRIVE.has(t.highway) && t.tunnel && t.tunnel !== 'no' && t.tunnel !== 'building_passage' && e.geometry) {
      const u = e.geometry.map(p => llToUtm(p.lat, p.lon, zone));
      for (let k = 1; k < u.length; k++) tsegs.push([u[k - 1], u[k]]);
    }
  }
  const onT = line.map(([E, N]) => tsegs.some(([p, q]) => {
    const vx = q[0] - p[0], vy = q[1] - p[1], L2 = vx * vx + vy * vy; if (L2 < 1) return false;
    const t = Math.max(0, Math.min(1, ((E - p[0]) * vx + (N - p[1]) * vy) / L2));
    return Math.hypot(E - p[0] - t * vx, N - p[1] - t * vy) < 4;
  }));
  const tunnelSpans = [];
  for (let k = 0; k < onT.length; k++) if (onT[k]) {
    let j = k; while (j + 1 < onT.length && onT[j + 1]) j++;
    if (j - k >= 3) {
      const a = Math.max(0, k - 1), b = Math.min(hts.length - 1, j + 1);
      for (let m = a + 1; m < b; m++) hts[m] = hts[a] + (hts[b] - hts[a]) * (m - a) / (b - a);
      tunnelSpans.push([k, j]);
    }
    k = j;
  }
  const spans = [], nearBridge = new Uint8Array(line.length);
  for (let k = 0; k < onB.length; k++) if (onB[k]) {
    let j = k; while (j + 1 < onB.length && onB[j + 1]) j++;
    const a = Math.max(0, k - 2), b = Math.min(hts.length - 1, j + 2);
    for (let m = a + 1; m < b; m++) hts[m] = hts[a] + (hts[b] - hts[a]) * (m - a) / (b - a);
    for (let m = a; m <= b; m++) nearBridge[m] = 1;
    spans.push([k, j]); k = j;
  }
  // smoothing: median of 5, then two passes of a 35 m moving average. On the coarse open terrain that is not enough: its
  // ~30 m cells put a road cut into a steep slope (a pass's hairpins) half up the slope, and the profile jumps by 20-35 %
  // over a few metres. There: a median over 200 m and two passes of a 300 m moving average, which keeps the climb and
  // its real changes of gradient over a few hundred metres. Bridges and tunnels were made straight before.
  const smooth01 = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const median = (a, R) => a.map((_, k) => { const w = a.slice(Math.max(0, k - R), k + R + 1).sort((x, y) => x - y); return w[w.length >> 1]; });
  const mean = (a, R) => { const c = new Float64Array(a.length + 1); for (let k = 0; k < a.length; k++) c[k + 1] = c[k] + a[k];
    return a.map((_, k) => { const i = Math.max(0, k - R), j = Math.min(a.length, k + R + 1); return (c[j] - c[i]) / (j - i); }); };
  let med = median(hts, 2);
  for (let pass = 0; pass < 2; pass++) med = mean(med, 3);
  const coarse = line.map(([E, N]) => fineAt(E, N) ? 0 : 1);
  // abroad the route's line (from the router) may lie a few metres off a hairpin, half up its bank: where the survey
  // profile leaves a 300 m smoothing by more than 3 m it is taken back towards it (a real ramp is not that short)
  if (COUNTRY !== 'de' && !coarse.every(Boolean)) {
    let wide = median(hts, Math.round(60 / STEP));
    for (let pass = 0; pass < 2; pass++) wide = mean(wide, Math.round(150 / STEP));
    const off = mean(med.map((v, k) => smooth01(3, 8, Math.abs(v - wide[k]))), Math.round(40 / STEP));
    med = med.map((v, k) => v + (wide[k] - v) * Math.min(1, off[k] * 1.5));
  }
  if (coarse.some(Boolean)) {
    const R = Math.round(150 / STEP);
    let wide = median(hts, Math.round(100 / STEP));
    for (let pass = 0; pass < 2; pass++) wide = mean(wide, R);
    const wgt = mean(coarse, Math.round(50 / STEP));          // blended over 100 m where survey and open terrain meet
    med = med.map((v, k) => v + (wide[k] - v) * wgt[k]);
  }
  const H = med;
  let climb = 0; for (let k = 1; k < H.length; k++) climb += Math.max(0, H[k] - H[k - 1]);
  log(`  climb ${Math.round(climb)} m${spans.length ? `, ${spans.length} bridge${spans.length > 1 ? 's' : ''}` : ''}`);

  // the ground, in the 1 km tiles along the route: heights every 10 m (101 a side, edges shared with the neighbours),
  // a gap in the survey filled in from round it
  log('Shaping the ground…'); status({ stage: 'build' });
  await sleep(0);
  const TV = 101, gtiles = new Map();                   // local tile key "li_lj" -> { li, lj, h }
  for (const key of want.keys()) {
    const [i, j] = key.split('_').map(Number), li = i - cE / 1000, lj = cN / 1000 - j - 1;
    gtiles.set(li + '_' + lj, { li, lj, h: null, lu: new Uint8Array(TV * TV), wood: new Uint8Array(TV * TV) });
  }
  let lo = Infinity, hi = -Infinity;
  for (const t of gtiles.values()) {
    const g = new Float32Array(TV * TV).fill(NaN);
    for (let iz = 0; iz < TV; iz++) for (let ix = 0; ix < TV; ix++) {
      const E = cE + t.li * 1000 + ix * CELL, N = cN - (t.lj * 1000 + iz * CELL); let sum = 0, n = 0;
      for (const [dx, dz] of [[-2.5, -2.5], [2.5, -2.5], [-2.5, 2.5], [2.5, 2.5]]) { const h = terrain.at(E + dx, N + dz); if (h !== null) { sum += h; n++; } }
      if (n) g[iz * TV + ix] = sum / n;
    }
    for (let pass = 0, holes = 1; holes && pass < 300; pass++) {
      holes = 0; const next = g.slice();
      for (let k = 0; k < g.length; k++) if (Number.isNaN(g[k])) {
        const x = k % TV; let sum = 0, n = 0;
        for (const q2 of [x > 0 ? k - 1 : -1, x < TV - 1 ? k + 1 : -1, k - TV, k + TV]) if (q2 >= 0 && q2 < g.length && !Number.isNaN(g[q2])) { sum += g[q2]; n++; }
        if (n) next[k] = sum / n; else holes++;
      }
      g.set(next);
    }
    for (let k = 0; k < g.length; k++) { if (Number.isNaN(g[k])) g[k] = H[0]; if (g[k] < lo) lo = g[k]; if (g[k] > hi) hi = g[k]; }
    t.h = g;
  }
  const tileOf = (x, z) => gtiles.get(Math.floor(x / 1000) + '_' + Math.floor(z / 1000));

  const road = [];
  for (let k = 0; k < line.length - 1; k += 3) road.push([+(line[k][0] - cE).toFixed(2), +H[k].toFixed(2), +(-(line[k][1] - cN)).toFixed(2)]);
  // Where the road bends tightly (a turn at a junction, a hairpin, a tight corner in a village), the points every 15 m
  // would cut the bend: the ride's curve through them runs across the corner. There the line's own points every 5 m go
  // in between: [first road point, last road point, x, z, x, z, …] (the two points between each pair of road points).
  const fine = [];
  {
    const n = road.length, tight = new Uint8Array(n);
    const turn = k => { const a = line[k - 3], b = line[k], c = line[k + 3], ux = b[0] - a[0], uy = b[1] - a[1], vx = c[0] - b[0], vy = c[1] - b[1]; return Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)); };
    for (let k = 3; k + 3 < Math.min(line.length, 3 * n); k++) if (turn(k) > 0.3) { const r = Math.floor(k / 3); for (let q = r - 1; q <= r + 2; q++) if (q >= 1 && q < n - 2) tight[q] = 1; }
    for (let r = 1; r < n; r++) {
      if (!tight[r]) continue;
      let e = r; while (e + 1 < n && tight[e + 1]) e++;
      const out = [r, e + 1];
      for (let k = 3 * r + 1; k < 3 * (e + 1); k++) if (k % 3 && k < line.length) out.push(+(line[k][0] - cE).toFixed(2), +(-(line[k][1] - cN)).toFixed(2));
      if (3 * (e + 1) < line.length) fine.push(out);
      r = e;
    }
  }
  // The ground beside the road at 1 m survey detail: for each road point, 35 heights across from 34 m left to 34 m right,
  // every 2 m, relative to the road (in 5 cm; -32768 where the survey has none). The 10 m ground grid smooths away the
  // banks of a cutting or an embankment; with these the ride draws them as they are. Survey courses only.
  let banks = null;
  if (!quick && terrain.tiles) {
    const sAt = (E, N) => Terrain.prototype.at.call({ tiles: terrain.tiles }, E, N);
    const b = new Int16Array(road.length * 35);
    for (let r = 0; r < road.length; r++) {
      const k = Math.min(line.length - 2, r * 3), a = line[Math.max(0, k - 2)], c = line[Math.min(line.length - 1, k + 2)];
      const L = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1, pe = (c[1] - a[1]) / L, pn = -(c[0] - a[0]) / L;      // to the right of the direction of travel
      for (let j = 0; j < 35; j++) {
        const o = (j - 17) * 2, h = sAt(line[k][0] + pe * o, line[k][1] + pn * o);
        b[r * 35 + j] = h === null || nearBridge[k] ? -32768 : Math.max(-32767, Math.min(32767, Math.round((h - H[k]) * 20)));
      }
    }
    banks = bytesToB64(new Uint8Array(b.buffer));
  }
  const bridges = spans.map(([k, j]) => [line[k][0] - cE, -(line[k][1] - cN), line[j][0] - cE, -(line[j][1] - cN)].map(v => +v.toFixed(1)));
  const tunnels = tunnelSpans.map(([k, j]) => [Math.floor(k / 3), Math.ceil(j / 3)]);      // as points of the road (every 3rd line point)

  const rounds = [], ringWays = new Set();
  // the rings asked for along the whole route, beside those in the map areas (the start's build waits for them as long as for its map)
  const ringMore = await (ringDeadline < Infinity ? Promise.race([ringQ, sleep(Math.max(1500, ringDeadline - Date.now())).then(() => [])]) : ringQ);
  // roundabouts near the route: their middle and radius, so the ride can draw the island and the rest of the ring.
  // A bigger roundabout is often mapped as several pieces (one between each pair of arms): pieces that share a node
  // are put together, and a circle is fitted through all their points. A ring cut off at the edge of the map counts
  // when its pieces go at least three quarters of the way round.
  {
    const have = new Set(ways.map(e => e.id)), RW = ways.concat(ringMore.filter(e => !have.has(e.id))).filter(e => /^(roundabout|circular)$/.test((e.tags || {}).junction || '') && e.geometry && e.geometry.length >= 2 && DRIVE.has((e.tags || {}).highway));
    const up = RW.map((_, k) => k), find = k => { while (up[k] !== k) k = up[k] = up[up[k]]; return k; }, at = new Map();
    RW.forEach((e, k) => { for (const p of e.geometry) { const key = p.lat.toFixed(7) + ',' + p.lon.toFixed(7); if (at.has(key)) up[find(k)] = find(at.get(key)); else at.set(key, k); } });
    const groups = new Map(); RW.forEach((e, k) => { const g = find(k); (groups.get(g) || groups.set(g, []).get(g)).push(e); });
    for (const g of groups.values()) {
      const seen = new Set(), u = [];
      for (const e of g) for (const p of e.geometry) { const key = p.lat.toFixed(7) + ',' + p.lon.toFixed(7); if (!seen.has(key)) { seen.add(key); u.push(llToUtm(p.lat, p.lon, zone)); } }
      if (u.length < 4) continue;
      const fit = fitCircle(u); if (!fit) continue;
      const [cx, cy, r, rms] = fit;
      if (r < 6 || r > 60 || rms > Math.max(1.5, r * 0.15)) continue;
      // how far round the pieces go: the angles of the points (and between them, along each piece), in 10° steps
      const cover = new Set();
      for (const e of g) { const q = e.geometry.map(p => llToUtm(p.lat, p.lon, zone)); for (let k = 0; k + 1 < q.length; k++) for (let t = 0; t <= 1; t += 0.1) { const a = Math.atan2(q[k][1] + (q[k + 1][1] - q[k][1]) * t - cy, q[k][0] + (q[k + 1][0] - q[k][0]) * t - cx); cover.add(Math.floor((a + Math.PI) / (Math.PI / 18)) % 36); } }
      if (cover.size < 27) continue;
      let dmin = 1e9; for (let k = 0; k < line.length; k += 2) dmin = Math.min(dmin, Math.hypot(line[k][0] - cx, line[k][1] - cy));
      if (dmin > r + 15) continue;
      const t = g[0].tags || {}, wt = Math.max(...g.map(e => parseFloat((e.tags || {}).width) || 0)), ln = Math.max(...g.map(e => parseInt((e.tags || {}).lanes) || 1));
      rounds.push([+(cx - cE).toFixed(1), +(-(cy - cN)).toFixed(1), +r.toFixed(1), wt >= 4 && wt <= 14 ? wt : (ln >= 2 || t.highway === 'primary' || t.highway === 'trunk' ? 8 : 6.5)]);
      for (const e of g) ringWays.add(e);
    }
  }
  // side roads at junctions
  const BIN = 40, bins = new Map();
  line.forEach((p, k) => { const key = Math.floor(p[0] / BIN) + '_' + Math.floor(p[1] / BIN); (bins.get(key) || bins.set(key, []).get(key)).push(k); });
  const routeNear = (E, N) => {
    const bx = Math.floor(E / BIN), by = Math.floor(N / BIN); let best = [1e9, -1];
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const k of bins.get((bx + dx) + '_' + (by + dy)) || []) {
      const a = line[k], b = line[Math.min(k + 1, line.length - 1)], vx = b[0] - a[0], vy = b[1] - a[1], L2 = vx * vx + vy * vy || 1;
      const t = Math.max(0, Math.min(1, ((E - a[0]) * vx + (N - a[1]) * vy) / L2)), d = Math.hypot(E - a[0] - t * vx, N - a[1] - t * vy);
      if (d < best[0]) best = [d, k];
    }
    return best;
  };
  const WIDTH = { motorway: 8, trunk: 7.5, primary: 7, secondary: 6.5, tertiary: 6, unclassified: 5, residential: 5.5, road: 5, living_street: 4.5, service: 3.6, track: 3, cycleway: 2.6 };
  const PAVED = new Set(['asphalt', 'paved', 'concrete', 'concrete:plates', 'paving_stones', 'sett', 'chipseal']);
  const side = [];
  // How a road looks by its tags: w its width (as mapped, else from its lanes, else what roads of its class usually
  // are), f 1: no middle line, 16: the edge lines only (a mountain road abroad). steep: how steeply it climbs there
  const NOMARK = new Set(['residential', 'living_street', 'service', 'track', 'path', 'road', 'cycleway']);
  const CLASSW = { motorway: 11, trunk: 8.5, primary: 7.5, secondary: 6.5, tertiary: 6, unclassified: 5, residential: 5.5, road: 5.5, living_street: 4.5, service: 4.2, track: 4.2 };
  const roadLook = (t, steep = false) => {
    let f = t.lane_markings === 'no' || NOMARK.has(t.highway) || t.lanes === '1' ? 1 : 0;
    const cls = t.highway.replace(/_link$/, ''), big = cls === 'primary' || cls === 'trunk' || cls === 'motorway';
    let w = parseFloat(t.width) || (parseInt(t.lanes) ? parseInt(t.lanes) * (big ? 3.5 : 3.1) + (big ? 1 : 0.4) : CLASSW[cls] || 6);   // a Bundesstraße: 3.5 m lanes and a strip beyond the edge lines
    if (w < 5 && !(f & 1)) f |= 1;                // too narrow for lines
    // a country road (Kreisstraße, small road) mapped with neither lanes nor width is mostly 5.5 to 6 m without a centre line
    if ((cls === 'tertiary' || cls === 'unclassified') && !t.lanes && !t.width && t.lane_markings !== 'yes') f |= 1;
    // a mountain road south and west of the Alps' German-speaking side (Italy, France, Slovenia…): where it climbs
    // steadily and no width is mapped, mostly about 6 m with the edge lines only, no middle line (Stelvio, Gavia, Galibier)
    if (!(f & 1) && !['de', 'at', 'ch'].includes(COUNTRY) && ['secondary', 'tertiary', 'unclassified'].includes(cls) && !t.width && t.lane_markings !== 'yes' && steep) { f |= 16; w = Math.min(w, 6); }
    return { w: Math.max(4.2, Math.min(11, w)), f };
  };
  const steepAt = k => { const kk = Math.min(H.length - 1, k + 30), k0 = Math.max(0, k - 30); return Math.abs(H[kk] - H[k0]) / ((kk - k0) * STEP) > 0.05; };
  // a road that leaves the route: drives and tracks are narrower than where the route itself runs on one
  const sideLook = (t, k) => { const v = roadLook(t, k >= 0 && steepAt(k)), hw = t.highway.replace(/_link$/, ''); return { w: +(['service', 'track', 'cycleway'].includes(hw) ? Math.max(2.4, Math.min(6, parseFloat(t.width) || WIDTH[hw])) : v.w).toFixed(1), f: v.f }; };
  // A street in OpenStreetMap is cut into pieces at every junction, so a side road would stop after its first piece
  // (often 20 to 40 m). Each arm is followed on into the next piece that carries straight on, up to 450 m.
  const okWay = e => { const t = e.tags || {}, hw = (t.highway || '').replace(/_link$/, ''); return WIDTH[hw] && e.geometry && e.geometry.length > 1 && !(t.bridge && t.bridge !== 'no') && !(t.tunnel && t.tunnel !== 'no') && !(t.layer && t.layer !== '0') && !ringWays.has(e); };
  const nodeKey = p => p.lat.toFixed(7) + ',' + p.lon.toFixed(7);
  const dense = new Map(), densify = e => {
    let pts = dense.get(e); if (pts) return pts;
    const u = e.geometry.map(p => llToUtm(p.lat, p.lon, zone)); pts = [u[0]];
    for (let k = 1; k < u.length; k++) {
      const a = u[k - 1], b = u[k], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3));
      for (let m = 1; m <= n; m++) pts.push([a[0] + (b[0] - a[0]) * m / n, a[1] + (b[1] - a[1]) * m / n]);
    }
    dense.set(e, pts); return pts;
  };
  // the roundabouts' rings count as part of the route: the other arms of a roundabout start at its ring. The ring's
  // height: the route's where it runs round it, else the ground's
  const RG = rounds.map(([x, z, r, w]) => {
    const cx = x + cE, cy = cN - z; let s = 0, n = 0;
    for (let k = 0; k < line.length; k++) if (Math.hypot(line[k][0] - cx, line[k][1] - cy) < r + w / 2) { s += H[k]; n++; }
    return { cx, cy, r, w, h: n ? s / n : (terrain.at(cx, cy) ?? H[0]) };
  });
  const mainNear = (E, N) => {
    const b = routeNear(E, N); let best = [b[0], b[1], -1];
    RG.forEach((g, q) => { const v = Math.max(0, Math.abs(Math.hypot(E - g.cx, N - g.cy) - g.r) - g.w / 2) + 2; if (v < best[0]) best = [v, b[1], q]; });
    return best;
  };
  const ends = new Map();
  for (const e of ways) if (okWay(e)) for (const [nd, first] of [[e.geometry[0], true], [e.geometry[e.geometry.length - 1], false]]) {
    const k = nodeKey(nd); (ends.get(k) || ends.set(k, []).get(k)).push([e, first]);
  }
  for (const e of ways) {
    if (!okWay(e)) continue;
    const t = e.tags || {}, hw = (t.highway || '').replace(/_link$/, '');
    const pts = densify(e);
    const d = pts.map(p => mainNear(p[0], p[1]));
    if (Math.min(...d.map(x => x[0])) > 3.5) continue;
    const paved = PAVED.has(t.surface || (hw === 'track' ? 'gravel' : 'asphalt'));
    for (let m = 0; m < pts.length; m++) {
      if (d[m][0] > 3.5 || (d[m][1] >= 0 && nearBridge[d[m][1]]) || !((m > 0 && d[m - 1][0] > 3.5) || (m + 1 < pts.length && d[m + 1][0] > 3.5))) continue;
      for (const step of [-1, 1]) {
        if (m + step < 0 || m + step >= pts.length || d[m + step][0] <= 3.5) continue;
        let seq = step > 0 ? pts : pts.slice().reverse(), i = (step > 0 ? m : pts.length - 1 - m) + 1;
        let endK = nodeKey(step > 0 ? e.geometry[e.geometry.length - 1] : e.geometry[0]);
        const used = new Set([e]), arm = [seq[i - 1]];
        let run = 0, lastD = 0;
        while (run < 450) {
          if (i >= seq.length) {                         // the end of this piece: on into the one that carries straight on
            const a = arm[Math.max(0, arm.length - 4)], b = arm[arm.length - 1], dl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            let best = null, bc = 0.6;
            for (const [o, first] of ends.get(endK) || []) {
              if (used.has(o)) continue;
              const op = densify(o), sq = first ? op : op.slice().reverse(), q = sq[Math.min(3, sq.length - 1)];
              const ql = Math.hypot(q[0] - sq[0][0], q[1] - sq[0][1]) || 1, c = ((b[0] - a[0]) * (q[0] - sq[0][0]) + (b[1] - a[1]) * (q[1] - sq[0][1])) / dl / ql;
              if (c > bc) { bc = c; best = [o, sq, nodeKey(first ? o.geometry[o.geometry.length - 1] : o.geometry[0])]; }
            }
            if (!best) break;
            used.add(best[0]); seq = best[1]; endK = best[2]; i = 1; continue;
          }
          const p = seq[i], dn = mainNear(p[0], p[1])[0];
          if (dn <= 3.5) break;                          // back at the route
          arm.push(p); lastD = dn; run += 3; i++;
        }
        if (lastD < 12 || arm.length < 4) continue;
        const hj = d[m][2] >= 0 ? RG[d[m][2]].h : H[d[m][1]];
        let ys = arm.map((p, n) => { const h = terrain.at(p[0], p[1]); let f = Math.min(1, n * 3 / 25); f = f * f * (3 - 2 * f); return hj * (1 - f) + (h === null ? hj : h) * f; });
        ys = ys.map((y, n) => { if (n <= 2) return y; const w = ys.slice(Math.max(0, n - 2), n + 3); return w.reduce((s, v) => s + v, 0) / w.length; });
        const flat = [];
        arm.forEach((p, n) => flat.push(+(p[0] - cE).toFixed(1), +ys[n].toFixed(2), +(-(p[1] - cN)).toFixed(1)));
        const lk = sideLook(t, d[m][1]);
        side.push([lk.w, paved ? 0 : 1, flat, 0, Math.ceil(rankOf(t)), lk.f]);         // (the 0: not come in late, see livemerge.js)
      }
    }
  }
  // who has priority where the route meets other roads (js/junctions.js); not at the roundabouts: there the ring has it
  const xzLine = line.map(([E, N]) => [E - cE, -(N - cN)]), toXZ = (lat, lon) => { const [E, N] = llToUtm(lat, lon, zone); return [E - cE, -(N - cN)]; };
  const JW = ways.filter(e => e.geometry && e.geometry.length > 1 && DRIVE.has((e.tags || {}).highway) && !ringWays.has(e));
  const ctrlNodes = els.filter(e => e.type === 'node' && /^(traffic_signals|stop|give_way|mini_roundabout)$/.test((e.tags || {}).highway || ''));
  const junc = findJunctions({ ways: JW, nodes: ctrlNodes, line: xzLine, step: STEP, toXZ,
    skip: (x, z) => rounds.some(([a, b, r, w]) => Math.hypot(a - x, b - z) < r + w / 2 + 4),
    look: (t, x, z) => sideLook(t, routeNear(x + cE, cN - z)[1]) });
  // is a stop sign, a give-way sign or a light on the route there for the rider, or for those coming toward them?
  const crossings = junc.map(j => [j[0], j[1]]), wayOf = new Map();
  for (const e of JW) e.geometry.forEach((p, i) => { const k = nodeKey(p); if (!wayOf.has(k)) wayOf.set(k, [e, i]); });
  const forRider = e => {
    const [x, z] = toXZ(e.lat, e.lon), k = routeNear(x + cE, cN - z)[1]; if (k < 0) return true;
    const w = wayOf.get(nodeKey(e)), at = p => toXZ(p.lat, p.lon); let dir = 0;
    if (w) { const g = w[0].geometry, a = at(g[Math.max(0, w[1] - 1)]), b = at(g[Math.min(g.length - 1, w[1] + 1)]), l0 = xzLine[Math.max(0, k - 1)], l1 = xzLine[Math.min(xzLine.length - 1, k + 1)]; dir = Math.sign((b[0] - a[0]) * (l1[0] - l0[0]) + (b[1] - a[1]) * (l1[1] - l0[1])); }
    return facesRider(e.tags, x, z, dir, xzLine, k, STEP, crossings);
  };
  const SB = new Map();
  for (const [w, , f] of side) for (let k = 0; k < f.length; k += 3) { const key = Math.floor(f[k] / 20) + '_' + Math.floor(f[k + 2] / 20); (SB.get(key) || SB.set(key, []).get(key)).push([f[k], f[k + 2], w / 2]); }
  const stubGap = (x, z) => {
    let best = 1e9; const cx = Math.floor(x / 20), cz = Math.floor(z / 20);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const [sx, sz, h] of SB.get((cx + dx) + '_' + (cz + dz)) || []) best = Math.min(best, Math.hypot(x - sx, z - sz) - h);
    return best;
  };

  // other roads' bridges that cross over (or near) the route: [width, x, z, x, z, …]
  const overRoads = [];
  for (const e of ways) {
    const t = e.tags || {};
    if (!DRIVE.has(t.highway) || !t.bridge || t.bridge === 'no' || !e.geometry) continue;
    const u = e.geometry.map(p => llToUtm(p.lat, p.lon, zone));
    const near = u.map(([E, N]) => routeNear(E, N)[0]);
    if (near.filter(d => d < 4).length > u.length / 2 || Math.min(...near) > 60) continue;      // the route's own bridge, or far away
    const w = parseFloat(t.width) || (parseInt(t.lanes) ? parseInt(t.lanes) * 3.2 + 1 : ({ motorway: 12, trunk: 9, primary: 8, secondary: 7 })[t.highway.replace(/_link$/, '')] || 6);
    overRoads.push([+Math.min(30, w).toFixed(1), ...u.flatMap(([E, N]) => [+(E - cE).toFixed(1), +(-(N - cN)).toFixed(1)])]);
  }
  // buildings, woods, trees, hedges and walls
  log('Placing buildings, woods and hedges…');
  await sleep(0);
  const local = (lat, lon) => { const [E, N] = llToUtm(lat, lon, zone); return [E - cE, -(N - cN)]; };
  // routeNear only looks a bin or so around a point; further out, the route every 25 m in 250 m cells answers (to 1.5 km)
  const RC = 250, rcells = new Map();
  for (let k = 0; k < line.length; k += 5) { const x = line[k][0] - cE, z = cN - line[k][1], key = Math.floor(x / RC) * 65536 + Math.floor(z / RC); (rcells.get(key) || rcells.set(key, []).get(key)).push([x, z]); }
  const roadDist = (x, z) => {
    const d = routeNear(x + cE, cN - z)[0];
    if (d < 1e8) return d;
    let best = 1e9; const cx = Math.floor(x / RC), cz = Math.floor(z / RC);
    for (let r = 0; r <= 6 && best > r * RC; r++) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
      if (Math.max(Math.abs(a), Math.abs(b)) !== r) continue;
      for (const [px, pz] of rcells.get((cx + a) * 65536 + cz + b) || []) best = Math.min(best, Math.hypot(px - x, pz - z));
    }
    return Math.max(40, best);
  };
  const inside = (x, z, m = 0) => !!tileOf(x, z) && (!m || (!!tileOf(x + m, z) && !!tileOf(x - m, z) && !!tileOf(x, z + m) && !!tileOf(x, z - m)));
  // A footprint as one or more boxes: a plain house is one box; an L, a U or a block round a courtyard is cut into
  // strips across its length, each strip as long as the building is deep there, so no box covers the yard or the street.
  const buildings = [], woods = [], holes = [], trees = [], lines = [], towns = [], lamps = [], signs = [], landPolys = [], water = [], power = [], parking = [], rail = [], over = [], ponds = [], squares = [];
  const luClass = t => ({ farmland: 2, farmyard: 2, meadow: 3, grass: 3, orchard: 4, vineyard: 5, residential: 6, allotments: 6, cemetery: 6 })[t.landuse] || ({ scrub: 7, heath: 7, grassland: 3 })[t.natural] || ({ park: 6, garden: 6, pitch: 6 })[t.leisure] || 0;
  // what kind of building, for how it is drawn: 0 a house, 1 a town house (flats, shops, offices),
  // 2 a barn, shed, garage or works, 3 a church, 4 a farmhouse
  const addBuilding = (rings, t) => {
    const h = height(t), kind = kindOf(t), bc = colourOf(t['building:colour'] || t.colour), rc = colourOf(t['roof:colour']), rs = { flat: 1, hipped: 2, gabled: 3, half_hipped: 2, skillion: 3 }[t['roof:shape']] || 0;
    for (let [x, z, w, d, ang, whole] of footprint(rings)) {
      if (w < d) { [w, d] = [d, w]; ang += Math.PI / 2; }
      if (!inside(x, z, 40) || w > 150 || w < 2 || d < 2) continue;
      const rd = roadDist(x, z);
      if (rd > 700 || rd < d / 2 + 4.5 || stubGap(x, z) < d / 2 + 1) continue;
      buildings.push([+x.toFixed(1), +z.toFixed(1), +w.toFixed(1), +d.toFixed(1), +ang.toFixed(3), +h.toFixed(1), (!whole || h < 3.5 || d > 22) ? 0 : 1, kind, bc, rc, rs]);
    }
  };
  for (const e of els) {
    const t = e.tags || {};
    if (e.type === 'node') {
      if (t.place && t.name) { const [x, z] = local(e.lat, e.lon); if (inside(x, z)) towns.push([+x.toFixed(0), +z.toFixed(0), t.name, t.place]); }   // towns and villages, for the map
      if (t.highway === 'mini_roundabout') { const [x, z] = local(e.lat, e.lon); if (inside(x, z, 20) && roadDist(x, z) < 4) signs.push([+x.toFixed(1), +z.toFixed(1), 8]); }
      if (t.highway === 'crossing') {              // pedestrian crossings on our road: zebra (6), at lights (7); unmarked ones leave no trace
        const [x, z] = local(e.lat, e.lon), zebra = t.crossing === 'zebra' || t.crossing_ref === 'zebra' || t['crossing:markings'] === 'zebra' || t.crossing === 'marked' && t['crossing:markings'] !== 'dashes';
        const lights = t.crossing === 'traffic_signals' || t['crossing:signals'] === 'yes';
        if (inside(x, z, 20) && roadDist(x, z) < 3 && (zebra || lights)) signs.push([+x.toFixed(1), +z.toFixed(1), zebra ? 6 : 7]);
      }
      if (t.highway === 'traffic_signals' || t.highway === 'stop' || t.highway === 'give_way') { const [x, z] = local(e.lat, e.lon); if (inside(x, z, 20) && roadDist(x, z) < 3 && forRider(e)) signs.push([+x.toFixed(1), +z.toFixed(1), t.highway === 'traffic_signals' ? 1 : t.highway === 'stop' ? 2 : 3]); }
      if (t.traffic_sign && /city_limit|DE:310/.test(t.traffic_sign)) { const [x, z] = local(e.lat, e.lon); if (inside(x, z, 20) && roadDist(x, z) < 12) signs.push([+x.toFixed(1), +z.toFixed(1), 4, t.name || t['city_limit:name'] || '']); }
      if (t.highway === 'street_lamp') { const [x, z] = local(e.lat, e.lon), d = roadDist(x, z); if (inside(x, z, 20) && d > 2.4 && d < 16) lamps.push([+x.toFixed(1), +z.toFixed(1)]); }
      if (t.natural === 'tree') { const [x, z] = local(e.lat, e.lon); if (inside(x, z, 20) && roadDist(x, z) > 4.5 && stubGap(x, z) > 2) trees.push([+x.toFixed(1), +z.toFixed(1)]); }
      continue;
    }
    if (e.type === 'way' && e.geometry) {
      const pts = e.geometry.map(p => local(p.lat, p.lon));
      if (t.building && pts.length >= 4) addBuilding([pts], t);
      else if (t.natural === 'wood' || t.landuse === 'forest') { if (pts.length >= 4) woods.push(pts); }
      else if ((t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin') && pts.length >= 4) {   // ponds, lakes, wide rivers
        if (pts.some(([x, z]) => inside(x, z, 20) && roadDist(x, z) < 1500)) ponds.push(pts.flat().map(v => +v.toFixed(1)));
      }
      else if ((t.highway === 'pedestrian' || t.place === 'square' || t['area:highway'] || t.amenity === 'marketplace' || t.amenity === 'fuel' || t.landuse === 'garages') && pts.length >= 4) {   // squares, paved forecourts
        if (pts.some(([x, z]) => inside(x, z, 20) && roadDist(x, z) < 300)) squares.push(pts.flat().map(v => +v.toFixed(1)));
      }
      else if (t.amenity === 'parking' && pts.length >= 4) {     // car parks: asphalt or paving, not grass
        if (pts.some(([x, z]) => inside(x, z, 20) && roadDist(x, z) < 250)) parking.push([t.surface && !/asphalt|paved|concrete|paving|sett/.test(t.surface) ? 1 : 0, ...pts.flat().map(v => +v.toFixed(1))]);
      }
      else if (luClass(t) && pts.length >= 4) landPolys.push([luClass(t), pts]);
      else if (t.waterway) {                       // streams and rivers: a line every 6 m, and how wide the water is
        const w = t.waterway === 'river' ? 8 : t.waterway === 'canal' ? 6 : 2;
        let run = [];
        const flush = () => { if (run.length >= 4) water.push([w, ...run.map(v => +v.toFixed(1))]); run = []; };
        for (let k = 1; k < pts.length; k++) {
          const [x1, z1] = pts[k - 1], [x2, z2] = pts[k], n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 6));
          for (let m = k === 1 ? 0 : 1; m <= n; m++) {
            const x = x1 + (x2 - x1) * m / n, z = z1 + (z2 - z1) * m / n;
            if (inside(x, z, 20) && roadDist(x, z) < 900) run.push(x, z); else flush();
          }
        }
        flush();
      }
      else if (t.railway) {                        // railways: a line every 6 m; on a bridge or in a tunnel the whole piece says so
        if (t.service === 'yard' || t.service === 'siding' && !pts.some(([x, z]) => roadDist(x, z) < 200)) continue;
        const fl = (t.bridge && t.bridge !== 'no' ? 1 : 0) | (t.tunnel && t.tunnel !== 'no' ? 2 : 0) | (t.electrified === 'contact_line' ? 4 : 0) | (t.railway === 'tram' ? 8 : 0);
        if (fl & 2) continue;                      // in a tunnel: nothing to see
        let run = [];
        const flush = () => { if (run.length >= 4) rail.push([fl, ...run.map(v => +v.toFixed(1))]); run = []; };
        for (let k = 1; k < pts.length; k++) {
          const [x1, z1] = pts[k - 1], [x2, z2] = pts[k], n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 6));
          for (let m = k === 1 ? 0 : 1; m <= n; m++) {
            const x = x1 + (x2 - x1) * m / n, z = z1 + (z2 - z1) * m / n;
            if (inside(x, z, 20) && roadDist(x, z) < 1500) run.push(x, z); else flush();
          }
        }
        flush();
      }
      else if (t.power) {                          // power lines: the masts where the map has its nodes
        const big = t.power === 'line', run = [];
        for (const [x, z] of pts) if (inside(x, z, 20) && roadDist(x, z) < 1500) run.push(+x.toFixed(1), +z.toFixed(1)); else if (run.length) { if (run.length >= 4) power.push([big ? 1 : 0, ...run]); run.length = 0; }
        if (run.length >= 4) power.push([big ? 1 : 0, ...run]);
      }
      else if (t.natural === 'tree_row') {         // rows of trees as mapped: one every 8 m
        for (let k = 1; k < pts.length; k++) {
          const [x1, z1] = pts[k - 1], [x2, z2] = pts[k], n = Math.max(1, Math.round(Math.hypot(x2 - x1, z2 - z1) / 8));
          for (let m = 0; m < n; m++) { const x = x1 + (x2 - x1) * m / n, z = z1 + (z2 - z1) * m / n; if (inside(x, z, 20) && roadDist(x, z) > 4.5) trees.push([+x.toFixed(1), +z.toFixed(1)]); }
        }
      }
      else if (t.barrier === 'guard_rail') {      // only where OpenStreetMap maps one: pieces of about 4 m (a post at each), kind 2
        for (let k = 1; k < pts.length; k++) {
          const [x1, z1] = pts[k - 1], [x2, z2] = pts[k], n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 4));
          for (let m = 0; m < n; m++) {
            const ax = x1 + (x2 - x1) * m / n, az = z1 + (z2 - z1) * m / n, bx = x1 + (x2 - x1) * (m + 1) / n, bz = z1 + (z2 - z1) * (m + 1) / n, mx = (ax + bx) / 2, mz = (az + bz) / 2, d = roadDist(mx, mz);
            if (inside(mx, mz, 20) && d > 2.6 && d < 14) lines.push([ax, az, bx, bz].map(v => +v.toFixed(1)).concat(2));
          }
        }
      }
      else if (t.barrier === 'kerb') {            // only where OpenStreetMap maps one: pieces of about 6 m, kind 3
        for (let k = 1; k < pts.length; k++) {
          const [x1, z1] = pts[k - 1], [x2, z2] = pts[k], n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 6));
          for (let m = 0; m < n; m++) {
            const ax = x1 + (x2 - x1) * m / n, az = z1 + (z2 - z1) * m / n, bx = x1 + (x2 - x1) * (m + 1) / n, bz = z1 + (z2 - z1) * (m + 1) / n, mx = (ax + bx) / 2, mz = (az + bz) / 2, d = roadDist(mx, mz);
            if (inside(mx, mz, 20) && d > 2.4 && d < 10) lines.push([ax, az, bx, bz].map(v => +v.toFixed(1)).concat(3));
          }
        }
      }
      else if (['hedge', 'wall', 'retaining_wall', 'fence'].includes(t.barrier)) {
        const kind = t.barrier === 'hedge' ? 0 : t.barrier === 'fence' ? 4 : 1;
        for (let k = 1; k < pts.length; k++) {
          const [x1, z1] = pts[k - 1], [x2, z2] = pts[k], n = Math.max(1, Math.ceil(Math.hypot(x2 - x1, z2 - z1) / 6));
          for (let m = 0; m < n; m++) {
            const ax = x1 + (x2 - x1) * m / n, az = z1 + (z2 - z1) * m / n, bx = x1 + (x2 - x1) * (m + 1) / n, bz = z1 + (z2 - z1) * (m + 1) / n, mx = (ax + bx) / 2, mz = (az + bz) / 2;
            if (inside(mx, mz, 20) && roadDist(mx, mz) > 4.4 && roadDist(mx, mz) < (kind === 4 ? 120 : 400) && stubGap(mx, mz) > 1) lines.push([ax, az, bx, bz].map(v => +v.toFixed(1)).concat(kind));
          }
        }
      }
    } else if (e.type === 'relation' && t.building) {
      const rings = (e.members || []).filter(m => m.type === 'way' && m.geometry && m.geometry.length >= 4).sort((a, b) => (a.role === 'inner') - (b.role === 'inner')).map(m => m.geometry.map(p => local(p.lat, p.lon)));
      if (rings.length) addBuilding(rings, t);
    } else if (e.type === 'relation' && (t.natural === 'wood' || t.landuse === 'forest')) {
      for (const m of e.members || []) if (m.type === 'way' && m.geometry && m.geometry.length >= 3) (m.role === 'inner' ? holes : woods).push(m.geometry.map(p => local(p.lat, p.lon)));
    }
  }
  // woods and land use, rasterised into the tiles (10 m points): a polygon fills every tile it overlaps
  const fill = (poly, val, field) => {
    if (poly[0][0] !== poly[poly.length - 1][0] || poly[0][1] !== poly[poly.length - 1][1]) poly = poly.concat([poly[0]]);
    const xs0 = poly.map(p => p[0]), zs0 = poly.map(p => p[1]), x0 = Math.min(...xs0), x1 = Math.max(...xs0), z0 = Math.min(...zs0), z1 = Math.max(...zs0);
    for (let li = Math.floor(x0 / 1000); li <= Math.floor(x1 / 1000); li++) for (let lj = Math.floor(z0 / 1000); lj <= Math.floor(z1 / 1000); lj++) {
      const t = gtiles.get(li + '_' + lj); if (!t) continue;
      const into = t[field];
      for (let iz = Math.max(0, Math.ceil((z0 - lj * 1000) / CELL)); iz <= Math.min(TV - 1, Math.floor((z1 - lj * 1000) / CELL)); iz++) {
        const z = lj * 1000 + iz * CELL, xs = [];
        for (let k = 1; k < poly.length; k++) { const [xa, za] = poly[k - 1], [xb, zb] = poly[k]; if ((za <= z && z < zb) || (zb <= z && z < za)) xs.push(xa + (z - za) / (zb - za) * (xb - xa)); }
        xs.sort((a, c) => a - c);
        for (let k = 0; k + 1 < xs.length; k += 2)
          for (let ix = Math.max(0, Math.ceil((xs[k] - li * 1000) / CELL)); ix <= Math.min(TV - 1, Math.floor((xs[k + 1] - li * 1000) / CELL)); ix++) into[iz * TV + ix] = val;
      }
    }
  };
  woods.forEach(p => fill(p, 1, 'wood')); holes.forEach(p => fill(p, 0, 'wood'));
  // land use: farmland, meadow, orchard, vineyard, gardens and parks, scrub
  landPolys.sort((a, c) => ({ 6: 3, 4: 2, 5: 2, 7: 2 }[a[0]] || 1) - ({ 6: 3, 4: 2, 5: 2, 7: 2 }[c[0]] || 1)).forEach(([v, p]) => fill(p, v, 'lu'));
  const rleOf = a => { const r = []; for (let i = 0; i < a.length;) { const v = a[i]; let n = 1; while (i + n < a.length && a[i + n] === v && n < 255) n++; r.push(v, n); i += n; } return bytesToB64(Uint8Array.from(r)); };
  const bitsOf = a => { const b2 = new Uint8Array((a.length + 7) >> 3); a.forEach((v, i) => { if (v) b2[i >> 3] |= 1 << (i & 7); }); return bytesToB64(b2); };
  const tileOut = [...gtiles.values()].map(t => {
    const q2 = new Uint16Array(TV * TV), tl = Math.min(...t.h), th = Math.max(...t.h);
    for (let k = 0; k < q2.length; k++) q2[k] = Math.round((t.h[k] - tl) / (th - tl || 1) * 65535);
    return [t.li, t.lj, +tl.toFixed(2), +th.toFixed(2), bytesToB64(new Uint8Array(q2.buffer)), rleOf(t.lu), bitsOf(t.wood)];
  });
  // facts about the road we ride, one byte for every point of `road`: 1 no markings, 2 pavement on the left, 4 on the right, 8 built up
  const rmeta = new Uint8Array(road.length);
  let rwide = null, rspeed = null, rpath = null, rturn = null, rclass = null;
  {
    const wsegs = [], fsegs = [];
    for (const e of ways) {
      const t = e.tags || {}; if (!e.geometry) continue;
      const isRoad = DRIVE.has(t.highway), isWalk = (t.highway === 'footway' && t.footway === 'sidewalk') || t.highway === 'cycleway' || (['footway', 'path'].includes(t.highway) && ['designated', 'yes'].includes(t.bicycle));
      if (!isRoad && !isWalk) continue;
      const u = e.geometry.map(p => llToUtm(p.lat, p.lon, zone));
      for (let k = 1; k < u.length; k++) (isRoad ? wsegs : fsegs).push([u[k - 1][0], u[k - 1][1], u[k][0], u[k][1], t]);
    }
    const proj = (E, N, s) => { const vx = s[2] - s[0], vy = s[3] - s[1], L2 = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((E - s[0]) * vx + (N - s[1]) * vy) / L2)); return [Math.hypot(E - s[0] - t * vx, N - s[1] - t * vy), vx / Math.sqrt(L2), vy / Math.sqrt(L2), s[0] + t * vx - E, s[1] + t * vy - N]; };
    const raw = [], rawW = [], rawL = [], rawR = [], rawV = [], rawT = [], rawC = [];
    for (let r = 0; r < road.length; r++) {
      const k = Math.min(line.length - 2, r * 3), [E, N] = line[k], dE = line[k + 1][0] - E, dN = line[k + 1][1] - N, L = Math.hypot(dE, dN) || 1, ux = dE / L, uy = dN / L;
      let best = null;
      for (const s of wsegs) { const p = proj(E, N, s); if (p[0] < 6 && Math.abs(p[1] * ux + p[2] * uy) > 0.8 && (!best || p[0] < best[0])) best = [p[0], s, p[1] * ux + p[2] * uy]; }
      let f = 0;
      const wk = { l: 0, r: 0 };
      if (!best) { rawW.push(6); rawV.push(0); rawT.push(0); rawC.push(0); }
      if (best) {
        const t = best[1][4], fwd = best[2] > 0;
        const lk = roadLook(t, steepAt(k)); f |= lk.f; rawW.push(lk.w); rawC.push(1 + Math.ceil(rankOf(t)));
        const ms = parseInt(t.maxspeed); rawV.push(ms > 0 ? Math.min(25, Math.round(ms / 10)) : 0);
        // the arrows painted in the rider's lane: the right-hand lane of turn:lanes in his direction
        const tl = t.oneway === 'yes' ? t['turn:lanes'] : fwd ? t['turn:lanes:forward'] : t['turn:lanes:backward'];
        const lane = tl ? tl.split('|').pop() : '', has = k => lane.split(';').includes(k);
        rawT.push(!lane || lane === 'none' ? 0 : has('through') && has('right') ? 4 : has('through') && has('left') ? 5 : has('right') || has('slight_right') ? 3 : has('left') || has('slight_left') ? 2 : has('through') ? 1 : 0);
        const tag = (k2) => t[k2] && !['no', 'none', 'separate'].includes(t[k2]);
        const both = tag('sidewalk') && ['both', 'yes'].includes(t.sidewalk), lt = tag('sidewalk') && t.sidewalk === 'left', rt = tag('sidewalk') && t.sidewalk === 'right';
        if (both || tag('sidewalk:both') || lt && fwd || rt && !fwd || tag('sidewalk:left') && fwd || tag('sidewalk:right') && !fwd) wk.l = 1;
        if (both || tag('sidewalk:both') || rt && fwd || lt && !fwd || tag('sidewalk:right') && fwd || tag('sidewalk:left') && !fwd) wk.r = 1;
      }
      // pavements, cycle and foot paths mapped as their own ways alongside: right at the kerb (under 4.8 m from the
      // middle) they are a pavement; further out a path of their own with grass between, kept with its distance
      let pl = 0, pr = 0;
      const [x0, z0] = [E - cE, -(N - cN)]; let nb0 = 0;
      for (const bd of buildings) { if (Math.abs(bd[0] - x0) < 40 && Math.abs(bd[1] - z0) < 40 && Math.hypot(bd[0] - x0, bd[1] - z0) < 35 && ++nb0 >= 2) break; }
      for (const s of fsegs) {
        const p = proj(E, N, s); if (p[0] < 2 || p[0] > 14 || Math.abs(p[1] * ux + p[2] * uy) < 0.8) continue;
        const left = ux * p[4] - uy * p[3] > 0;
        // at the kerb it is a pavement, but out of town only if mapped as one: a cycle or foot path out there has a
        // strip of grass between it and the road
        const kerb = p[0] < 4.8 && (s[4].footway === 'sidewalk' || nb0 >= 2);
        if (kerb) { if (left) wk.l = 1; else wk.r = 1; }
        else { const dd = Math.max(p[0], 6); if (left) pl = pl ? Math.min(pl, dd) : dd; else pr = pr ? Math.min(pr, dd) : dd; }
      }
      rawL.push(pl); rawR.push(pr);
      if (wk.l) f |= 2; if (wk.r) f |= 4;
      const [x, z] = [E - cE, -(N - cN)]; let nb = 0;
      for (const bd of buildings) { if (Math.abs(bd[0] - x) < 40 && Math.abs(bd[1] - z) < 40 && Math.hypot(bd[0] - x, bd[1] - z) < 35 && ++nb >= 2) break; }
      const vmax = rawV[rawV.length - 1];
      if (vmax >= 7) f &= ~8; else if (nb >= 2 || ((f & 6) && nb >= 1) || (best && best[1][4].lit === 'yes') || (vmax && vmax <= 5)) f |= 8;     // a limit of 70 or more: out of town
      raw.push(f);
    }
    // the class: a single point that differs from both its neighbours is a stray one (another road alongside)
    rclass = Uint8Array.from(rawC, (v, r) => r && r < rawC.length - 1 && rawC[r - 1] === rawC[r + 1] ? rawC[r - 1] : v);      // 0 not known, else 1 + the class (js/junctions.js CLS)
    for (let r = 0; r < raw.length; r++) {                // no flicker: the majority of five neighbours, bit by bit (the lines: only of those on a road of the same class)
      let f = 0;
      for (const bit of [1, 2, 4, 8, 16]) { let c = 0, n = 0; for (let q = Math.max(0, r - 2); q <= Math.min(raw.length - 1, r + 2); q++) { if (bit & 17 && rclass[q] !== rclass[r]) continue; n++; if (raw[q] & bit) c++; } if (c * 2 > n) f |= bit; }
      rmeta[r] = f;
    }
    // width (in 10 cm), speed limit (in 10 km/h) and the distance of a separate path left and right (in 25 cm), smoothed
    const smooth = (a, R2) => a.map((_, r) => { const w = a.slice(Math.max(0, r - R2), r + R2 + 1); return w.reduce((x, y) => x + y, 0) / w.length; });
    const mode = (a, r) => { const c = {}; for (let q = Math.max(0, r - 2); q <= Math.min(a.length - 1, r + 2); q++) c[a[q]] = (c[a[q]] || 0) + 1; return +Object.entries(c).sort((x, y) => y[1] - x[1])[0][0]; };
    const paths = a => a.map((v, r) => { const w = a.slice(Math.max(0, r - 2), r + 3).filter(Boolean); return w.length >= 3 ? w.reduce((x, y) => x + y, 0) / w.length : 0; });
    // (where the road turns into one of another class its width changes there, not little by little)
    rwide = Uint8Array.from(rawW, (_, r) => { let s = 0, n = 0; for (const sg of [-1, 1]) for (let q = r; Math.abs(q - r) <= 3 && q >= 0 && q < rawW.length && rclass[q] === rclass[r]; q += sg) { s += rawW[q]; n++; } return Math.round(s / n * 10); });
    rspeed = Uint8Array.from(rawV, (_, r) => mode(rawV, r));
    rturn = Uint8Array.from(rawT);
    rpath = new Uint8Array(road.length * 2);
    paths(rawL).forEach((v, r) => rpath[r * 2] = Math.round(v * 4)); paths(rawR).forEach((v, r) => rpath[r * 2 + 1] = Math.round(v * 4));
  }

  const title = name || (names.length > 1 ? `${names[0]} – ${names.slice(1, loop ? undefined : -1).join(' – ')}${loop ? ' loop' : ` – ${names[names.length - 1]}`}` : names[0]);
  const course = {
    name: title, loop, tiles: tileOut, origin: [cE, cN], zone, country: COUNTRY, demMin: lo, demMax: hi, road, fine, bridges, tunnels, banks,
    credit: `Route © OpenStreetMap contributors. Heights: ${quick ? 'preview from ' : 'DGM1 via hoehendaten.de; '}${[...credits].join('; ')}.`,
  };
  const osm = { buildings, trees, lines, side, lamps, signs, water, power, parking, rounds, rail, over: overRoads, ponds, squares, rmeta: bytesToB64(rmeta), rwide: bytesToB64(rwide), rspeed: bytesToB64(rspeed), rturn: bytesToB64(rturn), rpath: bytesToB64(rpath), rclass: bytesToB64(rclass), junc, places: towns, credit: 'Buildings, woods and hedges © OpenStreetMap contributors.' };
  const id = keepId || 'my-' + Date.now().toString(36), old = keepId ? await store.getCourse(keepId).catch(() => null) : null;
  const km = +(line.length * STEP / 1000).toFixed(1);
  if (old) course.name = old.info.name;
  const saved = part ? 'part' : quality === 'survey' && !mapOk ? 'nomap' : quality;      // 'nomap': survey heights, but the map server failed; fetched again next time
  await store.putCourse({ id, info: { id, name: old ? old.info.name : title, short: old ? old.info.short : title, km, climb: Math.round(climb), start: 0, drive: 'right', quality: saved, mapVersion: MAP_VERSION, ...(old && old.info.bundled ? { bundled: true } : {}) },
    places: names, resolved: places, loop, track: ll.map(p => [+p[0].toFixed(6), +p[1].toFixed(6)]), fav: old ? old.fav : false, created: old ? old.created : Date.now(), ...(old && old.bundled ? { bundled: true } : {}), course, osm });
  log(`Done in ${Math.round((performance.now() - t0) / 1000)} s: ${km} km, ${Math.round(climb)} m of climbing.`);
  return { id, warnings, quality: saved, fetched: fresh + asked };      // fetched: squares and areas newly got (0: nothing new)
}
