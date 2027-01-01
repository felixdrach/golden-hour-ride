// Across devices: once you are signed in with Strava, your settings, the list of your rides and your planned routes are
// kept on the server (serve.py, a Postgres database at Neon) as well as in this browser. At the start the newer settings win;
// rides and routes from your other devices show up on the start screen (a route from elsewhere is built here on first use).
import * as store from './store.js';
import { allRides, stravaAccess, patchRide, loadOwn } from './training.js';
import { climbed } from './climb.js';
import { leftShare } from './evenlegs.js';
import { powerSeconds, freshPulse, powerBest, woKey } from './analysis.js';
import { climbSums } from './climbs.js';
import { OWN_KEY, merge as mergeOwn } from './mywo.js';

const KEYS = ['ftp', 'ftplog', 'hrmax', 'mass', 'demo-w', 'weather', 'sunclock', 'liveweather', 'season', 'sound', 'radio', 'traffic', 'news', 'ghost', 'houses', 'last', 'jersey', 'bike', 'evenlegs', 'myworkouts']
  .map(k => 'golden-hour-ride-' + k);                     // not the picture detail: a phone and a 4K screen want different ones
const AT = 'golden-hour-ride-cloud-at', SNAP = 'golden-hour-ride-cloud-snap', SENT = 'golden-hour-ride-cloud-rides2';   // (2: since the seconds of each ride go up too)
export const cloud = { ok: false, user: null, rides: [], routes: [] };
// a ride ridden on another device, every second of it (null: not up yet, or not signed in)
cloud.trace = async id => { if (!cloud.ok) return null; const r = await get('/api/trace/' + encodeURIComponent(id), 10000); return r.ok ? r.json() : null; };

const snap = () => { const o = {}; for (const k of KEYS) { const v = localStorage.getItem(k); if (v != null && v.length < (k === OWN_KEY ? 60000 : 4000)) o[k] = v; } return o; };
async function get(url, ms = 3000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { signal: c.signal, credentials: 'same-origin' }); } finally { clearTimeout(t); }
}
const post = (url, obj) => fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

async function login() {           // this browser is signed in with Strava but has no cookie yet: the server asks Strava who it is
  const access = await stravaAccess().catch(() => null);           // (renewed first when it has run out)
  if (!access) return false;
  let tok = {}; try { tok = JSON.parse(localStorage.getItem('golden-hour-ride-strava') || '{}') || {}; } catch {}
  const r = await post('/api/login', { access, refresh: tok.refresh }).catch(() => null);
  return !!(r && r.ok);
}

// at the very start, before the ride reads its settings (at most a few seconds; without the server it just goes on)
export async function pull(ms = 3000) {
  if (!/^https?:$/.test(location.protocol)) return false;
  let r = await get('/api/sync', ms).catch(() => null);
  if (r && r.status === 401 && await login()) r = await get('/api/sync', ms).catch(() => null);
  if (!r || !r.ok) return false;
  const j = await r.json().catch(() => null); if (!j) return false;
  Object.assign(cloud, { ok: true, user: { id: j.id, name: j.name }, form: !!j.form, rides: j.rides || [], routes: (j.routes || []).filter(x => !x.gone) });
  cloud.gone = new Set((j.routes || []).filter(x => x.gone).map(x => x.id));
  // signed in with Strava once (on any device): this browser gets the sign-in back, a fresh access token follows on first use
  try { if (j.strava && j.strava.refresh && !localStorage.getItem('golden-hour-ride-strava'))
    localStorage.setItem('golden-hour-ride-strava', JSON.stringify({ access: '', expires: 0, refresh: j.strava.refresh, name: j.strava.name || j.name || '' })); } catch {}
  const s = j.settings;
  try {
    if (s && s.data && s.at > +(localStorage.getItem(AT) || 0)) {
      const mine = localStorage.getItem(OWN_KEY), both = mine && mergeOwn(mine, s.data[OWN_KEY]);      // (your own workouts of both devices, not only the newer list)
      for (const k of KEYS) if (typeof s.data[k] === 'string') localStorage.setItem(k, s.data[k]);
      localStorage.setItem(AT, String(s.at)); localStorage.setItem(SNAP, JSON.stringify(snap()));
      if (both && both !== s.data[OWN_KEY]) localStorage.setItem(OWN_KEY, both);                         // (something only this one had: goes up with the next settings)
      loadOwn();
    } else if (!s) pushSettings();
  } catch {}
  return true;
}

export function pushSettings(beacon) {
  if (!cloud.ok) return;
  const data = snap(), cur = JSON.stringify(data);
  if (cur === localStorage.getItem(SNAP)) return;
  const at = Date.now(), body = JSON.stringify({ data, at });
  const done = () => { try { localStorage.setItem(SNAP, cur); localStorage.setItem(AT, String(at)); } catch {} };
  if (beacon) { if (navigator.sendBeacon('/api/settings', new Blob([body], { type: 'application/json' }))) done(); return; }
  post('/api/settings', { data, at }).then(r => { if (r.ok) done(); }).catch(() => {});
}

// a ride in a few numbers: what the start screen lists (the full ride stays in the browser it was ridden in)
export function rideSum(r) {
  const S = r.samples, n = S && S.t ? S.t.length : 0; if (!n) return null;
  const up = climbed(S, r.step || 1); let pw = 0, hr = 0, hn = 0;
  for (let i = 0; i < n; i++) {
    pw += S.p[i] || 0; if (S.hr[i] != null) { hr += S.hr[i]; hn++; }
  }
  const lr = leftShare(r);
  return { ...(lr != null ? { lr } : {}), ph: powerSeconds(r), hp: freshPulse(r), pc: powerBest(r), cl: climbSums(r), ...(r.workout ? { wo: woKey(r.workout) } : {}), ...(r.feelAt ? { feel: r.feel || null, feelAt: r.feelAt } : {}), id: r.id, course: r.course, name: r.name, secs: n, km: (S.d[n - 1] - S.d[0]) / 1000, up, pw: pw / n, hr: hn ? hr / hn : null,
    ...(r.strava && r.strava.activity ? { sva: r.strava.activity } : {}), demo: !(S.tr && S.tr.reduce((a, v) => a + v, 0) > S.tr.length * 0.8), strava: !!r.strava };
}

// today's word on your form from brain2 (serve.py asks it; only where that is set up): null when there is none. Kept for ten minutes
let formAt = 0, formNow = null;
export const lastForm = () => formNow;
export async function getForm() {
  if (!cloud.ok || !cloud.form) return null;
  if (formNow && Date.now() - formAt < 600e3) return formNow;
  const r = await get('/api/form', 80000).catch(() => null), j = r && r.ok ? await r.json().catch(() => null) : null;
  if (j && j.form) { formNow = j.form; formAt = Date.now(); return formNow; }
  return null;
}

export async function pushRides() {
  if (!cloud.ok) return;
  let sent = {}; try { sent = JSON.parse(localStorage.getItem(SENT) || '{}'); } catch {}
  const all = (await allRides().catch(() => [])).filter(r => r.samples && r.samples.t.length >= 30).sort((a, b) => a.id < b.id ? 1 : -1);
  let n = 0;
  for (const r of all) {
    // how it felt, said on another device since: taken over here
    const c = cloud.rides.find(x => x && x.id === r.id);
    if (c && (c.feelAt || 0) > (r.feelAt || 0)) { const f = { feel: c.feel || null, feelAt: c.feelAt }; Object.assign(r, f); await patchRide(r.id, f).catch(() => {}); }
    const old = r.samples.t.length + (r.strava ? 's' : ''), sig = old + 'e' + (r.feelAt ? 'f' + r.feelAt : '');      // (c: climbing without skips, js/climb.js; d: with ph and hp, e: with pc, js/analysis.js, and cl, js/climbs.js; f: how it felt)
    if (sent[r.id] === sig) continue;
    if (n++ >= 20) break;
    const sum = rideSum(r), ok = await post('/api/ride', sum).then(x => x.ok).catch(() => false);
    if (!ok) break;
    if (typeof sent[r.id] === 'string' && sent[r.id].replace(/[cde](f\d+)?$/, '') === old) { sent[r.id] = sig; const i = cloud.rides.findIndex(x => x.id === r.id); if (i >= 0) cloud.rides[i] = sum; continue; }   // (its seconds are up already: only the new numbers)
    // every second of it as well, so the ride can be looked at on another device (js/rideview.js)
    let samples = r.samples, step = 1;          // a very long ride goes up as every 2nd second (the server takes 1.5 MB at most)
    while (JSON.stringify(samples).length > 1.3e6) samples = Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, Array.isArray(v) ? v.filter((_, i) => i % 2 === 0) : v])), step *= 2;
    if (!(await post('/api/trace', { id: r.id, course: r.course, name: r.name, workout: r.workout || null, strava: !!r.strava, step, samples }).then(x => x.ok).catch(() => false))) break;
    sent[r.id] = sig;
    const i = cloud.rides.findIndex(x => x.id === r.id); if (i >= 0) cloud.rides[i] = sum; else cloud.rides.unshift(sum);
  }
  try { localStorage.setItem(SENT, JSON.stringify(sent)); } catch {}
}

// how a ride felt (1–5, null: taken back): kept with the ride in this browser and, signed in, for the other devices too.
// A ride from another device is only in the cloud: false when it could not be saved there
export async function rateRide(id, feel) {
  const f = { feel, feelAt: Date.now() }, here = await patchRide(id, f).catch(() => false);
  const i = cloud.rides.findIndex(x => x && x.id === id);
  if (here) { if (i >= 0) Object.assign(cloud.rides[i], f); pushRides().catch(() => {}); return true; }
  if (i < 0 || !cloud.ok) return false;
  const sum = { ...cloud.rides[i], ...f }; if (!(await post('/api/ride', sum).then(x => x.ok).catch(() => false))) return false;
  cloud.rides[i] = sum; return true;
}

async function pushRoute(id, gone) {
  if (gone) { await post('/api/route', { id, meta: {}, gone: true }).catch(() => {}); cloud.routes = cloud.routes.filter(x => x.id !== id); return; }
  const r = await store.getCourse(id).catch(() => null);
  if (!r || r.bundled || r.info.bundled || !r.track) return;
  const k = Math.max(1, Math.ceil(r.track.length / 4000));
  const meta = { name: r.info.name, short: r.info.short, km: r.info.km, climb: r.info.climb, places: r.places, resolved: r.resolved, loop: r.loop !== false, created: r.created };
  const ok = await post('/api/route', { id, meta, track: r.track.filter((p, i) => i % k === 0 || i === r.track.length - 1) }).then(x => x.ok).catch(() => false);
  if (ok) { cloud.routes = cloud.routes.filter(x => x.id !== id); cloud.routes.push({ id, meta, at: Date.now() }); }
}
async function pushRoutes() {
  if (!cloud.ok) return;
  const mine = (await store.listCourses().catch(() => [])).filter(c => !c.bundled && /^my-/.test(c.id));
  for (const c of mine) {
    const have = cloud.routes.find(x => x.id === c.id);
    if (!have || (have.meta && have.meta.name !== c.name)) await pushRoute(c.id);
  }
}

// a route planned on another device: built here from its track (quick heights first, the survey follows while riding)
export async function fetchRoute(id, log = () => {}) {
  const r = await get('/api/route/' + encodeURIComponent(id), 15000); if (!r.ok) throw new Error('the server did not have that route');
  const { meta, track } = await r.json();
  const { buildCourse } = await import('./builder.js');
  await buildCourse({ places: meta.resolved, names: meta.places, loop: meta.loop, name: meta.name, id, quality: 'quick', track }, log);
  return id;
}

export function init({ st }) {
  st.cloud = cloud;
  const retry = setInterval(async () => {              // the Strava token may only just have been refreshed
    if (cloud.ok) { clearInterval(retry); return; }
    if (st.stravaSignedIn && st.stravaSignedIn() && await pull(8000)) { clearInterval(retry); pushRoutes(); pushRides(); window.dispatchEvent(new Event('ghr-cloud')); }
  }, 20000);
  setTimeout(() => { pushRoutes(); pushRides(); }, 8000);
  setInterval(() => { pushSettings(); pushRides(); }, 60000);
  addEventListener('pagehide', () => pushSettings(true));
  addEventListener('ghr-route', e => { if (cloud.ok) pushRoute(e.detail.id, e.detail.gone); });
}

// a route deleted on the start screen (before the ride, so init() is not listening yet)
export async function forgetRoute(id) {
  if (!cloud.ok) return;
  await post('/api/route', { id, meta: {}, gone: true }).catch(() => {});
  cloud.routes = cloud.routes.filter(x => x.id !== id); (cloud.gone ||= new Set()).add(id);
}

// a ride deleted on the start screen: gone on the other devices too
export async function forgetRide(id) {
  cloud.rides = cloud.rides.filter(x => x.id !== id);
  if (cloud.ok) await post('/api/ride', { id, gone: true }).catch(() => {});
}
