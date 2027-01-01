// The start screen, shown before the ride is loaded. Start shows what you are about to ride (route, workout, trainer or
// demo) and has the one Start button. Routes and Training are where you choose: a tap shows the details, "Choose" takes
// it and goes back to Start. Rides is your history, Settings is you, the picture and the sound. Nothing is built or
// connected until Start (planning a new route builds that route, of course).
import * as store from './store.js';
import { cloud, rideSum, fetchRoute, forgetRoute, pushRides, forgetRide, rateRide, pushSettings, getForm, lastForm } from './cloud.js';
import { ftpLog, setFtp, putFtp, dropFtp, day as isoDay, FTP_LO, FTP_HI } from './ftplog.js';
import * as AN from './analysis.js';
import { feelRow, feelTxt, feelCol, FEEL_MIN } from './feel.js';
import { WORKOUTS, expand, allRides, uploadPending, uploadOne, uploadAgain, deleteRide, loadOwn, pedalled, warmSteps, WARM_TEXT } from './training.js';
import { utmToLl } from './geo.js';
import { prepare } from './prepare.js';
import * as RV from './rideview.js';
import { EVEN_KEY } from './evenlegs.js';
import { lines as loadLines } from './loadlog.js';
import * as G from './group.js';
import * as BTS from './btshare.js';
import * as OWN from './mywo.js';
import { suggest } from './suggest.js';
const BLE = BTS.bluetooth;

const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tip = (t, r) => `<span class="i${r ? ' r' : ''}" data-tip="${esc(t)}">i</span>`;
const day = iso => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return `${h}:${String(m).padStart(2, '0')}`; };
const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} return null; };
const K = k => 'golden-hour-ride-' + k;
const zoneCol = f => f >= 1.05 ? '#ff7b54' : f >= 0.88 ? '#ffb347' : f >= 0.7 ? '#53d17a' : '#5aa9ff';

// whether the start screen comes first on this load: not after a reload in the middle of a ride, not for a link to a route
export function wanted() {
  const q = new URLSearchParams(location.search);
  if (q.has('scenery')) return false;
  try { const r = JSON.parse(sessionStorage.getItem(K('resume')) || 'null'); if (r && Date.now() - r.t < 120000) return false; } catch {}
  // the page went in the middle of a ride on this route (a reload by mistake, the browser put the tab to sleep): the start
  // screen comes, with "Carry on with this ride" chosen, instead of a fresh ride at the start line
  try {
    const L = JSON.parse(localStorage.getItem(K('last')) || 'null');
    if (L && L.logT && L.course === q.get('course') && (L.dist > 50 || L.secs > 60) && Date.now() - L.at < 45 * 60e3) return true;
  } catch {}
  return q.has('home') || !q.has('course');
}

export async function run() {
  let LAST = null; try { LAST = JSON.parse(ls(K('last')) || 'null'); } catch {}
  let SAVED = []; try { SAVED = await Promise.race([store.listCourses(), new Promise((_, no) => setTimeout(no, 4000))]); } catch {}
  const BUNDLED = (window.RIDE_COURSE_LIST || []).filter(b => !b.vintage);
  const mine = SAVED.filter(c => !BUNDLED.some(b => b.id === c.id));
  const COURSES = [...BUNDLED.filter(b => b.default), ...mine.filter(c => c.fav), ...BUNDLED.filter(b => !b.default), ...mine.filter(c => !c.fav)]
    .map(c => { const s = SAVED.find(x => x.id === c.id); return s ? { ...c, km: s.km || c.km, climb: s.climb || c.climb, places: s.places, last: s.last } : c; });
  for (const r of cloud.routes) if (!COURSES.some(c => c.id === r.id)) COURSES.push({ id: r.id, name: r.meta.name, km: r.meta.km, climb: r.meta.climb, places: r.meta.places, away: true });
  const gone = cloud.gone || new Set();
  const own = c => !BUNDLED.some(b => b.id === c.id);

  // what you are about to ride: kept in this browser, so it is still there after a Strava sign-in or tomorrow
  let NEXT = {}; try { NEXT = JSON.parse(ls(K('next')) || '{}') || {}; } catch {}
  const q = new URLSearchParams(location.search);
  const pick = id => COURSES.find(c => c.id === id && !c.away && !gone.has(c.id));
  const sel = {
    course: (pick(q.get('course')) || pick(NEXT.course) || (LAST && pick(LAST.course)) || COURSES.find(c => !c.away) || { id: 'valley' }).id,
    from: NEXT.from || 'last', workout: WORKOUTS.some(w => w.id === NEXT.workout) ? NEXT.workout : null,
    mode: NEXT.mode === 'demo' ? 'demo' : 'trainer',
  };
  // the chosen route is got ready in the background as soon as it is chosen (js/prepare.js); another choice calls it off
  let prep = null;
  let FR = null, frSig = '', frMsg = '', frWho = null, frTimer = null;        // friends (below)
  const invited = new Set();
  let GRP = null, grpTimer = null;          // riding together (below): { code, room, err, acq, build, wantStart, sentRoute, restore }
  const keep = () => { ls(K('next'), JSON.stringify(sel)); if (prep && prep.key !== prepKey()) ensurePrep(); };
  const devs = { trainer: null, hr: null };
  const course = () => COURSES.find(c => c.id === sel.course) || { id: sel.course, name: sel.course };
  const lastAt = () => { const c = course(); return LAST && LAST.course === c.id && LAST.s > 100 && (!c.km || LAST.s < c.km * 1000 - 100) ? LAST.s : null; };
  const FTP = () => +(ls(K('ftp')) || 250);
  // the ride you were on before the page went (a new version, the browser closed): carry on with it, the same recording
  const contOf = () => LAST && LAST.logT && LAST.course === sel.course && (LAST.dist > 50 || LAST.secs > 60) && Date.now() - LAST.at < 45 * 60e3 ? LAST : null;
  if (contOf()) sel.from = 'cont';
  // the workout that was under way in that ride (the tab was closed, a new version): still chosen, carried on at its minute
  // (after "Remove" it stays off: the start writes no workout at all, a removal writes null)
  const WO_NOW = (() => { try { const w = JSON.parse(ls(K('workout-now')) || 'null'); return w && Date.now() - w.at < 45 * 60e3 && WORKOUTS.some(x => x.id === w.id) ? w : null; } catch { return null; } })();
  if (contOf() && WO_NOW && !('workout' in NEXT)) sel.workout = WO_NOW.id;
  const ownStart = () => { const cont = sel.from === 'cont' ? contOf() : null; return (cont ? cont.s : sel.from !== 'start' ? lastAt() : null) || 0; };
  // in a group the start is the group's (where its host starts, or where the others are now for one who comes later)
  const startS = () => { if (!GRP || !GRP.room) return ownStart(); const u = grpJoinU() ?? GRP.room.startU ?? 0, km = course().km || (GRP.room.route && GRP.room.route.km) || 0; return Math.max(0, ((u % 1) + 1) % 1 * km * 1000); };
  const prepKey = () => sel.course + '@' + Math.round(startS() / 500);
  function ensurePrep() {
    if (course().away) { if (prep) { prep.cancel(); prep = null; } showPrep(); return; }      // (built here first: see buildAway)
    const k = prepKey(); if (prep && prep.key === k) return;
    if (prep) prep.cancel();
    const p = prepare(sel.course, startS(), showPrep); prep = { key: k, ...p }; showPrep();
  }
  // the Start button says how far it is; it starts only once the start is ready (or you choose to start anyway)
  function showPrep() {
    const go = $('s-go'), bar = $('s-prep'), b = BUILD[sel.course];
    if (go && b) {                       // the chosen route is still being built here: how far, and the Start button waits
      go.disabled = true; go.classList.add('wait'); go.textContent = b.err ? 'The route could not be built' : `Building the route ${Math.round(b.pct)} %`;
      if (bar) { bar.hidden = false; bar.querySelector('i').style.width = b.pct + '%'; bar.querySelector('span').textContent = b.err ? `Could not build it: ${b.err}. Choose it again under Routes to try again.` : b.line; bar.querySelector('button').hidden = true; }
      return;
    }
    if (!go || !prep) return;
    const st = prep.state, ready = st.ready;
    go.disabled = !ready; go.classList.toggle('wait', !ready);
    go.textContent = ready ? '▶︎ Start' : `Getting ready ${st.pct} %`;
    if (bar) {
      bar.hidden = ready;
      bar.querySelector('i').style.width = st.pct + '%';
      bar.querySelector('span').textContent = st.line + (st.step && !st.failed ? ' · ' + st.step : '') + (st.left && !st.failed ? ` (${st.left})` : '');
      const any = bar.querySelector('button'); any.hidden = !st.slow;
    }
    grpButton();
    if (ready && fillMap) fillMap();
  }
  let fillMap = null;
  // a route planned on another device, built here: it goes on whatever page you are on (no reload at the end); the start
  // screen shows how far it is, and Start waits for it, then for the usual getting ready
  const BUILD = {};
  function buildAway(c) {
    if (BUILD[c.id] && !BUILD[c.id].err) return;
    const b = BUILD[c.id] = { pct: 1, line: 'Getting the route…' };
    const step = t => {
      t = String(t); const m = t.match(/tile (\d+) of (\d+)/), a = t.match(/area (\d+) of (\d+)/);
      const p = m ? 10 + 50 * m[1] / m[2] : a ? 60 + 30 * a[1] / a[2] : /^(Finding|Routing)/.test(t) ? 5 : /^Terrain/.test(t) ? 10 : /^Map/.test(t) ? 60 : /^Shaping/.test(t) ? 92 : /^Placing/.test(t) ? 96 : 0;
      b.pct = Math.min(99, Math.max(b.pct, p));
      if (!t.startsWith('  ')) b.line = t.slice(0, 90);
      buildShow();
    };
    fetchRoute(c.id, step).then(async () => {
      delete BUILD[c.id];
      if (gone.has(c.id)) { await store.deleteCourse(c.id).catch(() => {}); return; }      // (deleted meanwhile)
      const rec = await store.getCourse(c.id).catch(() => null);
      c.away = false; if (rec && rec.info) { c.km = rec.info.km || c.km; c.climb = rec.info.climb || c.climb; }
      if (sel.course === c.id) ensurePrep();
      buildShow(true);
    }).catch(err => { b.err = err.message || String(err); buildShow(); });
  }
  // how far: on the Start button, on the route's tile and its page; once built, the page you are on drawn again
  function buildShow(done) {
    if (done && ['start', 'routes', 'route'].includes(view)) return show(view, arg);
    showPrep();
    for (const el of home.querySelectorAll('[data-bpct]')) { const b = BUILD[el.dataset.bpct]; if (b) el.textContent = b.err ? 'could not be built: ' + b.err : `building here ${Math.round(b.pct)} %`; }
  }
  const bTxt = id => { const b = BUILD[id]; return b ? `<span data-bpct="${esc(id)}">${b.err ? 'could not be built: ' + esc(b.err) : `building here ${Math.round(b.pct)} %`}</span>` : ''; };

  const css = document.createElement('style');
  css.textContent = `
  #home { position: fixed; inset: 0; z-index: 40; overflow: auto; color: #fff; font: 14px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;
    background: radial-gradient(120% 80% at 70% 0%, #4a3423 0%, #1d1712 45%, #0e0c0a 100%); }
  #home * { box-sizing: border-box; }
  #home .app { padding: 0 32px 24px; min-height: 100%; }
  #home .glass { background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.08); border-radius: 18px; }
  #home nav.top { display: flex; align-items: center; gap: 20px; padding: 16px 0; max-width: 1120px; margin: 0 auto; }
  #home nav .tabs { flex: 1; display: flex; justify-content: center; gap: 4px; } #home nav .who { display: flex; align-items: center; gap: 8px; }
  #home .logo { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 15px; white-space: nowrap; }
  #home .logo img { width: 28px; height: 28px; border-radius: 8px; }
  #home nav .tabs button { all: unset; display: flex; gap: 6px; align-items: center; padding: 8px 15px; border-radius: 999px; color: #cfc6bc; cursor: pointer; font-size: 14px; }
  #home nav .gear { all: unset; cursor: pointer; width: 34px; height: 34px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: 16px; color: #cfc6bc; }
  #home nav .gear:hover, #home nav .tabs button:hover { background: rgba(255,255,255,.06); }
  #home nav button.on, #home nav .gear.on { background: rgba(255,207,143,.14); color: #ffcf8f; }
  #home .me { display: flex; gap: 8px; align-items: center; font-size: 13px; }
  #home .av { all: unset; cursor: pointer; width: 32px; height: 32px; border-radius: 50%; background: linear-gradient(135deg,#8a9bb0,#4b5563); display: flex; align-items: center; justify-content: center; font-weight: 600; flex: none; }
  #home .ver { font-size: 11px; opacity: .45; font-weight: 400; }
  #home .me small { display: block; font-size: 11px; color: #fc6b2c; }
  #home button.svb { all: unset; cursor: pointer; font-size: 13px; color: #fff; background: #fc4c02; padding: 9px 12px; border-radius: 9px; font-weight: 600; }
  #home main { max-width: 1120px; margin: 0 auto; width: 100%; min-width: 0; display: flex; flex-direction: column; gap: 16px; padding-bottom: 20px; }
  #home #h-body { display: flex; flex-direction: column; gap: 16px; }
  #home h1 { font-size: 26px; font-weight: 500; margin: 4px 0 2px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; } #home .sub { opacity: .65; margin: 0 0 4px; }
  #home h3 { margin: 0 0 10px; font-size: 12px; letter-spacing: .14em; font-weight: 600; opacity: .85; display: flex; justify-content: space-between; align-items: center; gap: 10px; }
  #home h3 button, #home .link { all: unset; cursor: pointer; color: #ffcf8f; letter-spacing: 0; font-weight: 500; font-size: 13px; }
  #home .sec { padding: 16px; }
  #home .b { all: unset; white-space: nowrap; cursor: pointer; font-size: 14px; color: #fff; padding: 10px 16px; border-radius: 11px; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.2); text-align: center; }
  #home .b.pri { background: #ffcf8f; color: #1b140c; border-color: #ffcf8f; font-weight: 600; }
  #home [hidden] { display: none !important; }
  #home tr.open { cursor: pointer; } #home tr.open:hover td { background: rgba(255,255,255,.04); }
  #home .col { display: flex; flex-direction: column; gap: 16px; }
  ${RV.CSS}${AN.CSS}
  #home .b.pri.wait { background: rgba(255,207,143,.25); color: #ffe7c6; cursor: default; font-weight: 500; }
  #home .startbar { flex-wrap: wrap; } #home .startbar .prep { flex-basis: 100%; }
  #home .prep { display: flex; flex-direction: column; gap: 6px; font-size: 12px; opacity: .85; }
  #home .prep .bar { height: 4px; border-radius: 3px; background: rgba(255,255,255,.12); overflow: hidden; } #home .prep .bar i { display: block; height: 100%; width: 0; background: #ffcf8f; transition: width .4s; }
  #home .prep button { align-self: flex-start; }
  #home .b.red { border-color: rgba(255,120,100,.5); color: #ffb0a0; }
  #home .back { all: unset; cursor: pointer; color: #ffcf8f; font-size: 14px; }
  #home .seg { display: inline-flex; flex-wrap: wrap; gap: 4px; background: rgba(255,255,255,.05); padding: 3px; border-radius: 10px; }
  #home .seg button { all: unset; cursor: pointer; font-size: 13px; padding: 7px 11px; border-radius: 8px; }
  #home .seg button.on { background: #ffcf8f; color: #1b140c; font-weight: 600; }
  /* start */
  #home .plan { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  #home .card { padding: 16px; display: flex; flex-direction: column; gap: 10px; min-width: 0; }
  #home .card .head { display: flex; flex-wrap: wrap; row-gap: 8px; justify-content: space-between; align-items: center; font-size: 12px; letter-spacing: .14em; font-weight: 600; opacity: .85; }
  #home .card .name { font-size: 18px; font-weight: 500; } #home .card .info { opacity: .7; font-size: 13px; }
  #home .card svg { display: block; width: 100%; height: auto; }
  #home .with { grid-column: 1 / -1; }
  #home .card .head .seg { letter-spacing: 0; font-weight: 500; }
  #home .mapseg button { font-size: 11px; padding: 4px 8px; } #home .card .head > span { display: flex; gap: 10px; align-items: center; }
  #home .devrows .row { padding: 8px 0; }
  #home .withrow { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; justify-content: space-between; }
  #home .dev { display: flex; align-items: center; gap: 8px; } #home .dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
  #home .pill { all: unset; cursor: pointer; font-size: 13px; padding: 8px 12px; border-radius: 9px; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.16); }
  #home .pill.ok { border-color: #53d17a; color: #9be7b0; }
  #home .wattin { all: unset; width: 56px; text-align: right; font-size: 16px; border-bottom: 1px solid rgba(255,255,255,.4); padding: 2px 4px; }
  #home .startbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; }
  /* the Start bar stays in sight at the bottom, however long the page is; the last ride is one slim row */
  #home .startbar { position: sticky; bottom: 12px; z-index: 2; background: #221b15; box-shadow: 0 6px 24px rgba(0,0,0,.5); }
  #home .lastride { padding: 10px 14px; } #home .lastride h3 { margin: 0 0 6px; }
  #home .lastride .facts { display: flex !important; flex-wrap: wrap; gap: 6px 18px; }
  #home .lastride .fact { background: none; padding: 0; } #home .lastride .fact b { display: inline; font-size: 15px; margin-right: 5px; } #home .lastride .fact span { font-size: 12px; }
  #home .startbar .info { opacity: .75; font-size: 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #home .note { font-size: 12px; opacity: .6; }
  /* lists */
  #home .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 16px; }
  #home .tile { all: unset; cursor: pointer; position: relative; background: rgba(255,255,255,.04); border-radius: 16px; padding: 8px 8px 12px; font-size: 12px; min-width: 0; border: 1px solid rgba(255,255,255,.08); }
  #home .tile:hover { border-color: rgba(255,255,255,.2); } #home .tile.cur { border-color: #ffcf8f; }
  #home .tile svg { display: block; width: 100%; height: auto; } #home .tile .ph { height: 90px; border-radius: 10px; background: rgba(255,255,255,.04); }
  #home .tile b { display: block; font-size: 15px; font-weight: 500; margin: 9px 4px 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #home .tile span { opacity: .7; margin: 0 4px; } #home .tile small { display: block; opacity: .55; margin: 3px 4px 0; }
  #home .tile .badge { position: absolute; top: 14px; left: 14px; background: #ffcf8f; color: #1b140c; font-weight: 700; font-size: 11px; padding: 2px 7px; border-radius: 6px; }
  #home .tile.new { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; border: 1px dashed rgba(255,207,143,.5); color: #ffcf8f; font-size: 14px; min-height: 150px; }
  #home .wgroup { margin: 18px 0 8px; font-size: 11px; letter-spacing: .12em; opacity: .6; } #home .wgroup:first-child { margin-top: 0; }
  /* details */
  #home .detail { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 16px; }
  #home .detail .big svg { display: block; width: 100%; height: auto; }
  #home .facts { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  #home .fact { background: rgba(255,255,255,.05); border-radius: 10px; padding: 10px; } #home .fact b { display: block; font-size: 18px; font-weight: 500; } #home .fact span { font-size: 12px; opacity: .6; }
  #home .acts { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
  /* rides, settings */
  #home table { width: 100%; border-collapse: collapse; font-size: 13px; } #home td { padding: 8px 6px; border-top: 1px solid rgba(255,255,255,.07); white-space: nowrap; }
  #home td.m { opacity: .7; max-width: 240px; overflow: hidden; text-overflow: ellipsis; } #home td.sv { color: #fc4c02; font-weight: 700; }
  #home .row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 0; border-top: 1px solid rgba(255,255,255,.07); flex-wrap: wrap; }
  #home .row:first-of-type { border-top: 0; }
  #home .fdot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 8px; background: #9aa3ad; } #home .fdot.hard { background: #53d17a; } #home .fdot.easy { background: #ffd166; } #home .fdot.rest { background: #5aa9ff; }
  #home .fh { padding: 0 0 6px 12px; } #home .fh .row { flex-wrap: nowrap; } #home .fh .row > :first-child { min-width: 62px; font-weight: 500; }
  #home .fh-d { flex: 1; font-size: 13px; opacity: .9; } #home .fh small { opacity: .6; margin-left: 6px; }
  #home .fh input { font: inherit; font-size: 16px; color: #fff; color-scheme: dark; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.14); border-radius: 8px; padding: 5px 7px; } #home #fh-w { width: 58px; box-sizing: border-box; }
  #home .fh button, #home #fh-o { all: unset; cursor: pointer; font-size: 13px; padding: 7px 11px; border-radius: 9px; background: rgba(255,255,255,.08); } #home .fh button:focus-visible, #home #fh-o:focus-visible { outline: 2px solid #ffcf8f; }
  #home .num { display: flex; gap: 6px; align-items: center; } #home .num b { min-width: 64px; text-align: center; font-weight: 500; }
  #home .num button { all: unset; cursor: pointer; width: 34px; height: 34px; border-radius: 9px; background: rgba(255,255,255,.08); text-align: center; line-height: 34px; font-size: 17px; }
  #home input[type=range] { accent-color: #ffcf8f; width: 180px; }
  #home .empty { opacity: .6; padding: 6px 0; }
  /* a hint: the (i) shows its text on hover, or on a tap on a phone */
  #home .i { display: inline-flex; width: 16px; height: 16px; border-radius: 50%; border: 1px solid rgba(255,255,255,.35); font: 600 10px/1 system-ui, sans-serif; align-items: center; justify-content: center;
    color: #cfc6bc; position: relative; cursor: help; letter-spacing: 0; vertical-align: 1px; flex: none; text-transform: none; }
  #home .i:hover::after, #home .i.show::after { content: attr(data-tip); position: absolute; left: -10px; top: 22px; width: 250px; padding: 10px 12px; border-radius: 10px; background: #2a221b;
    border: 1px solid rgba(255,255,255,.15); font: 400 12.5px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif; color: #eee; z-index: 6; box-shadow: 0 8px 24px rgba(0,0,0,.5); text-align: left; white-space: normal; }
  #home .i.r:hover::after, #home .i.r.show::after { left: auto; right: -10px; }
  /* Ride: the route big on the left; the start point, workout and trainer on the right, then Start */
  #home .hero { display: grid; grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr); overflow: hidden; }
  #home .hmap { position: relative; min-height: 340px; background: #26332a; }
  #home .hmap .pic svg { position: absolute; left: 0; top: 0; width: 100%; height: calc(100% - 56px); }
  #home .hmap .pic svg + svg { top: auto; bottom: 0; height: 56px; }
  #home .hmap .over { position: absolute; left: 20px; bottom: 68px; right: 20px; text-shadow: 0 1px 8px rgba(0,0,0,.6); pointer-events: none; }
  #home .hmap .over b { display: block; font-size: 24px; font-weight: 500; } #home .hmap .over .link { pointer-events: auto; }
  #home .hmap .ms { position: absolute; right: 12px; top: 12px; } #home .hmap .ms .seg { background: rgba(20,16,12,.8); }
  #home .hmap .pic { position: absolute; inset: 0; }
  #home .hmap .shade { position: absolute; left: 0; right: 0; bottom: 56px; height: 130px; background: linear-gradient(rgba(15,12,9,0), rgba(15,12,9,.88)); pointer-events: none; }
  #home .hside { padding: 22px 24px; display: flex; flex-direction: column; min-width: 0; }
  #home .pick { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 13px 0; border-bottom: 1px solid rgba(255,255,255,.07); flex-wrap: wrap; }
  #home .pick .l { font-size: 11px; letter-spacing: .12em; opacity: .6; margin-bottom: 3px; display: flex; align-items: center; gap: 6px; }
  #home .pick .v { font-size: 16px; } #home .pick .sub2 { font-size: 13px; opacity: .7; margin-top: 4px; }
  #home .pick .seg button { font-size: 12px; padding: 5px 9px; }
  #home .gobox { margin-top: auto; padding-top: 18px; display: flex; flex-direction: column; gap: 8px; }
  #home .b.big { display: block; font-size: 17px; padding: 15px; border-radius: 14px; }
  #home .gobox .note { text-align: center; }
  #home .slim { padding: 12px 16px; display: flex; align-items: center; justify-content: space-between; gap: 8px 14px; flex-wrap: wrap; font-size: 14px; }
  #home .slim .k { font-size: 12px; letter-spacing: .14em; font-weight: 600; opacity: .75; margin-right: 8px; }
  /* lists: one line per workout */
  #home .wrow { display: grid; grid-template-columns: 120px minmax(0, 1fr) auto; gap: 16px; align-items: center; padding: 12px 18px; border-top: 1px solid rgba(255,255,255,.06); cursor: pointer; }
  #home .wrow:first-child { border-top: 0; } #home .wrow:hover { background: rgba(255,255,255,.03); } #home .wrow svg { display: block; width: 100%; height: 34px; }
  #home .wrow .t { min-width: 0; } #home .wrow .t div { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 13px; opacity: .65; }
  #home .wrow.cur { background: rgba(255,207,143,.06); }
  #home .tile .more { all: unset; cursor: pointer; position: absolute; right: 12px; top: 12px; width: 28px; height: 28px; border-radius: 50%; background: rgba(20,16,12,.75); text-align: center; line-height: 26px; font-size: 16px; color: #fff; }
  /* Together: one slim row on Start, the whole lobby and the friends on their own page */
  #home .tstrip { padding: 10px 16px; display: flex; align-items: center; justify-content: space-between; gap: 8px 14px; flex-wrap: wrap; font-size: 14px; }
  #home .tstrip .k { font-size: 12px; letter-spacing: .14em; font-weight: 600; opacity: .85; margin-right: 8px; }
  #home .tstrip > span { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; } #home .tstrip .inv { color: #ffcf8f; }
  #home .tstrip .b { padding: 6px 12px; font-size: 13px; }
  #home .nb { font-style: normal; margin-left: auto; background: #fc6b2c; color: #fff; border-radius: 9px; font-size: 11px; padding: 1px 7px; font-weight: 600; }
  #home .tabbar .nb { position: absolute; margin: -4px 0 0 -6px; padding: 0 5px; font-size: 10px; }
  #home .tabbar { display: none; }
  @media (max-width: 900px) {
    #home .app { padding: 0 12px 90px; }
    #home nav .tabs { display: none; } #home nav.top { padding: 12px 2px; } #home nav .who { margin-left: auto; }
    #home .plan, #home .detail, #home .hero { grid-template-columns: 1fr; } #home .plan > *, #home .detail > * { min-width: 0; }
    #home .hmap { min-height: 230px; } #home .hside { padding: 6px 18px 18px; } #home .hmap .over b { font-size: 20px; }
    #home .wrow { grid-template-columns: 84px minmax(0, 1fr) auto; gap: 12px; padding: 12px; }
    #home .i:hover::after, #home .i.show::after { width: 220px; }
    #home .facts { grid-template-columns: 1fr 1fr !important; }
    #home .hide-s { display: none; }
    #home .startbar { position: sticky; bottom: calc(76px + env(safe-area-inset-bottom)); z-index: 1; background: #221b15; box-shadow: 0 6px 24px rgba(0,0,0,.5); }
    #home .tiles { grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
    #home .tabbar { display: flex; position: fixed; left: 0; right: 0; bottom: 0; justify-content: space-around; padding: 8px 4px calc(10px + env(safe-area-inset-bottom));
      background: #14110e; border-top: 1px solid rgba(255,255,255,.12); z-index: 2; }
    #home .tabbar button { all: unset; cursor: pointer; font-size: 11px; text-align: center; opacity: .75; min-width: 56px; } #home .tabbar button.on { color: #ffcf8f; opacity: 1; }
    #home .tabbar b { display: block; font-weight: 400; } #home .tabbar .ic { width: 24px; height: 24px; }
  }
  #home .ic { width: 18px; height: 18px; display: inline-block; vertical-align: -3px; }` + OWN.CSS;
  document.head.append(css);

  const home = document.createElement('div'); home.id = 'home';
  // (drawn, not letters: a phone would show coloured emoji)
  const svg = d => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${d}</svg>`;
  const BIN = svg('<path d="M4.5 7h15 M9.5 7V4.5h5V7 M6.5 7l1 12.5h9l1-12.5 M10 10.5v5.5 M14 10.5v5.5"/>'), GEAR = svg('<path d="M4 7.5h7 M16 7.5h4 M4 16.5h4 M13 16.5h7"/><circle cx="13.5" cy="7.5" r="2.5"/><circle cx="10.5" cy="16.5" r="2.5"/>');
  const TABS = [['start', svg('<path d="M7 4.5v15l12-7.5z"/>'), 'Ride'], ['routes', svg('<path d="M9 4 3.5 6.5v13L9 17l6 2.5 5.5-2.5V4L15 6.5z M9 4v13 M15 6.5v13"/>'), 'Routes'], ['train', svg('<path d="M13 3 5 13.5h6L10 21l8-10.5h-6z"/>'), 'Workouts'], ['tog', svg('<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c0-3.6 2.6-5.6 6-5.6s6 2 6 5.6 M15.5 5.6a3.2 3.2 0 0 1 0 5.8 M17.5 14.4c2.2.7 3.5 2.5 3.5 5.1"/>'), 'Together'], ['rides', svg('<path d="M4 4v16h16 M7.5 15l4-4.5 3 2.5 5-6.5"/>'), 'History']], VIEWS = [...TABS.map(t => t[0]), 'set'];
  home.innerHTML = `<div class="app">
    <nav class="top"><div class="logo"><img src="assets/icons/icon-192.png" alt="">Golden Hour Ride <span class="ver">${esc((window.RIDE_BUILD || '').split(' · ')[0])}</span></div>
      <div class="tabs">${TABS.map(([id, ic, l]) => `<button data-tab="${id}">${l}${id === 'tog' ? '<i class="nb" hidden></i>' : ''}</button>`).join('')}</div>
      <div class="who"><span class="me" id="h-me"></span><button class="gear" data-tab="set" title="Settings" aria-label="Settings">${GEAR}</button></div></nav>
    <main><div id="h-body"></div></main></div>
    <div class="tabbar">${TABS.map(([id, ic, l]) => `<button data-tab="${id}"><b>${ic}${id === 'tog' ? '<i class="nb" hidden></i>' : ''}</b>${l}</button>`).join('')}</div>`;
  document.body.append(home); document.body.classList.add('home');
  for (const ev of ['keydown', 'keyup', 'keypress']) home.addEventListener(ev, e => e.stopPropagation());
  const $ = id => document.getElementById(id), body = () => $('h-body');

  let resolve, planner = null, view = 'start', arg = null;
  const done = new Promise(r => { resolve = r; });
  const TAB_OF = { route: 'routes', plan: 'routes', workout: 'train', edit: 'train', ride: 'rides' };
  const show = (v, a = null) => {
    if (planner && v !== 'plan') planner.togglePlanner({});
    view = v; arg = a;
    for (const b of home.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === (TAB_OF[v] || v));
    // a view that fails says so (with what failed) instead of staying empty
    try { ({ start: drawStart, tog: drawTogether, routes: drawRoutes, route: drawRoute, plan: drawPlan, train: drawTrain, workout: drawWorkout, edit: drawEdit, rides: drawRides, ride: drawRide, set: drawSet })[v](a); }
    catch (err) {
      console.error('start screen', v, err);
      body().innerHTML = `<div class="glass sec"><h3>THIS PAGE DID NOT DRAW</h3><p>${esc(err.message)}</p><p class="note">${esc(String(err.stack || '').split('\n').slice(0, 4).join(' · '))}</p>
        <div class="acts"><button class="b pri" id="h-reset">Reset the choice and try again</button></div></div>`;
      $('h-reset').onclick = () => { ls(K('next'), null); ls(K('lastride'), null); location.href = '?home'; };
    }
    home.scrollTop = 0;
  };
  home.addEventListener('click', e => {
    const i = e.target.closest('.i');                    // a hint: a tap shows it (phones have no hover), another tap hides it
    for (const x of home.querySelectorAll('.i.show')) if (x !== i) x.classList.remove('show');
    if (i) { i.classList.toggle('show'); e.stopPropagation(); return; }
    const t = e.target.closest('[data-tab]'); if (t) show(t.dataset.tab);
  });

  /* ---------- pictures of a route: the line and the heights, worked out once and kept ---------- */
  async function thumb(id) {
    try { const c = JSON.parse(ls(K('thumb3-' + id)) || 'null'); if (c) return c; } catch {}
    const r = await store.getCourse(id).catch(() => null);
    let C = r && r.course;
    // a route that came with the app is not in the store: its file, once (the picture is kept after that)
    if (!C && (window.RIDE_COURSE_LIST || []).some(b => b.id === id && !b.vintage)) {
      window.RIDE_COURSES = window.RIDE_COURSES || {};
      if (!window.RIDE_COURSES[id]) await new Promise(ok => { const el = document.createElement('script'); el.src = `assets/${id}.js?v=4`; el.onload = el.onerror = ok; document.head.append(el); });
      C = window.RIDE_COURSES[id];
    }
    const road = C && C.road;
    if (!road || road.length < 4) return null;
    const step = Math.max(1, Math.floor(road.length / 120)), pts = [], el = [], ll = [];
    for (let i = 0; i < road.length; i += step) {
      pts.push([Math.round(road[i][0]), Math.round(road[i][2])]); el.push(Math.round(road[i][1]));
      if (C.origin && C.zone) { const [la, lo] = utmToLl(road[i][0] + C.origin[0], C.origin[1] - road[i][2], C.zone); ll.push([+la.toFixed(5), +lo.toFixed(5)]); }
    }
    const t = { pts, el, ll: ll.length ? ll : null }; ls(K('thumb3-' + id), JSON.stringify(t)); return t;
  }
  // the map under the route: plain, OpenStreetMap or CyclOSM, the same choice as the minimap while riding
  const MAPKEY = K('minimap-map'), MAPS = { osm: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, cycle: (z, x, y) => `https://a.tile-cyclosm.openstreetmap.fr/cyclosm/${z}/${x}/${y}.png` };
  const mapStyle = () => { const m = ls(MAPKEY); return m === 'plain' || MAPS[m] ? m : 'cycle'; };
  const styleSeg = id => `<div class="seg mapseg" id="${id}">${[['plain', 'Plain'], ['osm', 'Map'], ['cycle', 'Cycle']].map(([k, l]) => `<button data-ms="${k}" class="${mapStyle() === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const wireSeg = (id, redraw) => { const el = $(id); if (el) for (const b of el.querySelectorAll('button')) b.onclick = e => { e.stopPropagation(); ls(MAPKEY, b.dataset.ms); redraw(); }; };
  const routeMap = (t, w, h, at) => t.ll && mapStyle() !== 'plain' ? tileSvg(t, w, h, at) : mapSvg(t, w, h, at);
  function tileSvg(t, w, h, at) {
    const M = ([la, lo], z) => { const n = 256 * 2 ** z, s = Math.sin(la * Math.PI / 180); return [(lo + 180) / 360 * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n]; };
    let z = 17, xs, ys;
    for (; z > 3; z--) { const p = t.ll.map(q => M(q, z)); xs = p.map(q => q[0]); ys = p.map(q => q[1]); if (Math.max(...xs) - Math.min(...xs) < w - 30 && Math.max(...ys) - Math.min(...ys) < h - 30) break; }
    const pp = t.ll.map(q => M(q, z)), ox = (Math.min(...xs) + Math.max(...xs)) / 2 - w / 2, oy = (Math.min(...ys) + Math.max(...ys)) / 2 - h / 2, uid = 'c' + Math.random().toString(36).slice(2, 8);
    let tiles = '';
    for (let tx = Math.floor(ox / 256); tx <= Math.floor((ox + w) / 256); tx++) for (let ty = Math.floor(oy / 256); ty <= Math.floor((oy + h) / 256); ty++)
      tiles += `<image href="${MAPS[mapStyle()](z, tx, ty)}" x="${tx * 256 - ox}" y="${ty * 256 - oy}" width="256" height="256"/>`;
    const P = q => `${(q[0] - ox).toFixed(1)},${(q[1] - oy).toFixed(1)}`, m = at != null ? pp[Math.min(pp.length - 1, Math.round(at * (pp.length - 1)))] : null;
    return `<svg viewBox="0 0 ${w} ${h}"><clipPath id="${uid}"><rect width="${w}" height="${h}" rx="10"/></clipPath><g clip-path="url(#${uid})"><rect width="${w}" height="${h}" fill="#ddd"/>${tiles}
      <path d="M${pp.map(P).join(' L')}" fill="none" stroke="#1b140c" stroke-width="6" stroke-linejoin="round" opacity=".35"/><path d="M${pp.map(P).join(' L')}" fill="none" stroke="#ff6a2b" stroke-width="3.5" stroke-linejoin="round"/>
      <circle cx="${P(pp[0]).split(',')[0]}" cy="${P(pp[0]).split(',')[1]}" r="5" fill="#53d17a" stroke="#fff" stroke-width="1.5"/>${m ? `<circle cx="${(m[0] - ox).toFixed(1)}" cy="${(m[1] - oy).toFixed(1)}" r="6" fill="#ffcf8f" stroke="#1b140c" stroke-width="2"/>` : ''}
      <text x="${w - 6}" y="${h - 6}" text-anchor="end" font-size="9" fill="#333">© OpenStreetMap${mapStyle() === 'cycle' ? ', CyclOSM' : ''}</text></g></svg>`;
  }
  const mapSvg = (t, w, h, at) => {
    const xs = t.pts.map(p => p[0]), zs = t.pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const sc = Math.min((w - 20) / Math.max(1, x1 - x0), (h - 20) / Math.max(1, z1 - z0)), ox = (w - (x1 - x0) * sc) / 2, oz = (h - (z1 - z0) * sc) / 2;
    const P = ([x, z]) => [(ox + (x - x0) * sc).toFixed(1), (oz + (z - z0) * sc).toFixed(1)];
    const m = at != null ? P(t.pts[Math.min(t.pts.length - 1, Math.round(at * (t.pts.length - 1)))]) : null;
    return `<svg viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" rx="10" fill="#26332a"/><path d="M${t.pts.map(p => P(p).join(',')).join(' L')}" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/>
      <circle cx="${P(t.pts[0])[0]}" cy="${P(t.pts[0])[1]}" r="4.5" fill="#53d17a"/>${m ? `<circle cx="${m[0]}" cy="${m[1]}" r="5" fill="#ffcf8f" stroke="#1b140c" stroke-width="1.5"/>` : ''}</svg>`;
  };
  const profSvg = (t, w, h, at) => {
    const lo = Math.min(...t.el), hi = Math.max(lo + 20, ...t.el), n = t.el.length - 1, Y = e => h - 2 - (e - lo) / (hi - lo) * (h - 8);
    return `<svg viewBox="0 0 ${w} ${h}"><path d="M0,${h} ${t.el.map((e, i) => `L${(i / n * w).toFixed(1)},${Y(e).toFixed(1)}`).join(' ')} L${w},${h} Z" fill="#ffcf8f" fill-opacity=".3" stroke="#ffcf8f" stroke-width="1.2"/>
      ${at != null ? `<rect x="${(at * w).toFixed(1)}" y="0" width="1.5" height="${h}" fill="#fff"/>` : ''}</svg>`;
  };
  const routeLine = c => [c.km ? (+c.km).toFixed(1) + ' km' : '', c.climb ? Math.round(c.climb) + ' m climbing' : ''].filter(Boolean).join(' · ');

  /* ---------- workout pictures and numbers ---------- */
  const woSvg = (w, W, H, labels) => {
    const steps = expand(w), T = steps.reduce((a, s) => a + s[0], 0), top = Math.max(1.3, ...steps.map(s => s[1])) * 1.05; let x = 0;
    const bars = steps.map(([d, f]) => { const bw = d / T * W, bh = f / top * (H - (labels ? 14 : 2));
      const r = `<rect x="${x.toFixed(2)}" y="${(H - bh).toFixed(1)}" width="${Math.max(0.6, bw - 0.4).toFixed(2)}" height="${bh.toFixed(1)}" fill="${zoneCol(f)}" opacity=".85"/>`; x += bw; return r; }).join('');
    const ftpY = H - 1 / top * (H - (labels ? 14 : 2));
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${bars}${labels ? `<line x1="0" x2="${W}" y1="${ftpY}" y2="${ftpY}" stroke="#fff" stroke-dasharray="4 4" opacity=".5"/>
      <text x="4" y="${ftpY - 4}" fill="#fff" font-size="11" opacity=".8">FTP ${FTP()} W</text>` : ''}</svg>`;
  };
  const woStats = w => {
    const steps = expand(w), T = steps.reduce((a, s) => a + s[0], 0);
    const avg = steps.reduce((a, [d, f]) => a + d * f, 0) / T, load = steps.reduce((a, [d, f]) => a + d * f * f, 0) / 36;
    const zones = [['Easy', f => f < 0.7], ['Endurance', f => f >= 0.7 && f < 0.88], ['Sweet spot / threshold', f => f >= 0.88 && f < 1.05], ['Above FTP', f => f >= 1.05]]
      .map(([n, t]) => [n, steps.filter(s => t(s[1])).reduce((a, s) => a + s[0], 0)]);
    return { T, avg, load, zones };
  };

  /* ---------- START: what you are about to ride, and the one Start button ---------- */
  function drawStart() {
    const c = course(), at = lastAt(), w = sel.workout && WORKOUTS.find(x => x.id === sel.workout), demoW = +(ls(K('demo-w')) || 180), cont = contOf();
    let lr = null; try { lr = JSON.parse(ls(K('lastride')) || 'null'); } catch {}
    if (lr && Date.now() - lr.at > 12 * 3600e3) lr = null;
    if (lr) for (const k of ['secs', 'km', 'up', 'pw']) lr[k] = Number.isFinite(+lr[k]) ? +lr[k] : 0;   // (a ride saved with gaps must not stop the page)
    if (lr && lr.secs < 60 && lr.km < 0.1) lr = null;                 // (nothing ridden: no row for it)
    // where you set off: carry on with the ride before, on from where you stopped, or from the start (in a group: the group's)
    const froms = [cont ? ['cont', `Carry on (${(cont.dist / 1000).toFixed(1)} km, ${Math.round((cont.secs || 0) / 60)} min)`] : null, at ? ['last', `On from km ${(at / 1000).toFixed(1)}`] : null, ['start', 'From the start']].filter(Boolean);
    const from = froms.find(f => f[0] === sel.from) || froms[froms.length - 1];
    body().innerHTML = `<div><h1>Your next ride</h1></div>
      <div class="glass slim" id="s-feel" hidden></div>
      ${cloud.ok && cloud.form ? '<div class="glass slim" id="s-form"></div>' : ''}
      ${sugOn ? '<div class="glass slim" id="s-sug"></div>' : ''}
      <div class="glass hero">
        <div class="hmap"><div class="pic" id="s-map"></div><div class="ms">${styleSeg('s-ms')}</div></div>
        <div class="hside">
          <div class="pick"><div style="min-width:0"><div class="l">ROUTE</div><div class="v">${esc(c.name)}</div>
            <div class="sub2">${BUILD[c.id] ? bTxt(c.id) + ' · ' : ''}${routeLine(c)} · ${GRP && GRP.room ? 'where the group starts' : esc(from[1].replace(/^On from/, 'on from').replace(/^From the start/, 'from the start').replace(/^Carry on/, 'carry on'))}</div>
            ${!GRP && froms.length > 1 ? `<div class="seg" id="s-from" style="margin-top:8px">${froms.filter(f => f !== from).map(([k, l]) => `<button data-f="${k}">${esc(l)}</button>`).join('')}</div>` : ''}</div>
            <button class="link" data-tab="routes">Change</button></div>
          <div class="pick"><div style="min-width:0"><div class="l">WORKOUT ${tip('No workout: a free ride, the road sets the resistance (or set a power to hold while riding). With a workout the trainer holds the power of each step for you (ERG).')}</div>
            <div class="v">${w ? `${esc(w.name)} <span class="note">· ${Math.round(woStats(w).T / 60)} min${w.test ? '' : ` at FTP ${FTP()} W`}</span>` : 'Free ride'}</div></div>
            <span class="dev">${w ? '<button class="link" id="s-nowo" title="Ride without a workout">✕</button>' : ''}<button class="link" data-tab="train">${w ? 'Change' : 'Add'}</button></span></div>
          <div class="pick"><div style="min-width:0"><div class="l">RIDE WITH</div>
            ${sel.mode === 'demo' ? `<div class="v dev">Demo at <input class="wattin" id="s-demow" type="number" min="50" max="600" step="10" value="${demoW}"> W</div>` : '<div class="v"><div id="s-trainer" class="dev"></div></div>'}
            <div class="sub2 dev">♥︎ <span id="s-hr" class="dev"></span></div></div>
            <div class="seg" id="s-mode"><button data-m="trainer" class="${sel.mode === 'trainer' ? 'on' : ''}">Trainer</button><button data-m="demo" class="${sel.mode === 'demo' ? 'on' : ''}" title="No trainer: you ride at a set power">Demo</button></div></div>
          <div class="gobox"><button class="b pri big" id="s-go">▶︎ Start</button>
            <div class="prep" id="s-prep" hidden><div class="bar"><i></i></div><span></span><button class="link" id="s-any" hidden>Start anyway: the rest comes while you ride</button></div>
            ${strava ? '' : '<div class="note"><button class="link" id="s-sv">Sign in with Strava</button> to upload your rides by themselves</div>'}</div>
        </div></div>
      <div class="glass tstrip" id="s-tog"></div>
      ${lr ? `<div class="glass slim"><span><span class="k">LAST RIDE</span>${esc(lr.name || lr.course)}</span>
        <span class="dev">${clock(lr.secs)} h · ${lr.km.toFixed(1)} km · ${Math.round(lr.up)} m · ${Math.round(lr.pw)} W${lr.hr ? ` · ♥︎ ${Math.round(lr.hr)}` : ''} ·
          <b style="font-weight:500;color:${lr.strava ? '#fc4c02' : '#cfc6bc'}">${lr.strava ? '✓ Strava' : lr.demo ? 'demo' : strava ? 'uploading…' : '<button class="link" id="lr-sv">Sign in to upload</button>'}</b>
          <button class="link" id="lr-x" title="Hide">✕</button></span></div>` : ''}`;
    fillMap = () => thumb(c.id).then(t => { const u = at && c.km && sel.from === 'last' ? at / (c.km * 1000) : null; const box = $('s-map'); if (t && box && view === 'start') { const W = Math.max(300, Math.round(box.clientWidth)), H = Math.max(150, Math.round(box.clientHeight) - 56); box.innerHTML = routeMap(t, W, H, u) + profSvg(t, W, 56, u); fillMap = null; } });
    fillMap();
    wireSeg('s-ms', drawStart);
    if ($('s-from')) for (const b of $('s-from').querySelectorAll('button')) b.onclick = () => { sel.from = b.dataset.f; keep(); drawStart(); };
    if (w) $('s-nowo').onclick = () => { sel.workout = null; keep(); drawStart(); };
    for (const b of $('s-mode').querySelectorAll('button')) b.onclick = () => { sel.mode = b.dataset.m; keep(); drawStart(); };
    if ($('s-demow')) $('s-demow').onchange = e => { ls(K('demo-w'), Math.max(50, Math.min(600, +e.target.value || 180))); drawStart(); };
    deviceRow('trainer', $('s-trainer')); deviceRow('hr', $('s-hr'));
    if ($('lr-x')) $('lr-x').onclick = () => { ls(K('lastride'), null); drawStart(); };
    if ($('lr-sv')) $('lr-sv').onclick = signIn;
    wireStartBar();
    tSig = ''; drawStrip(); askFeel(); drawForm(); drawSug();
  }
  // a workout for today (js/suggest.js). Its row is there from the start once you have rides, like the one above
  let sugOn = ls(K('sug')) === '1', sugNow = null;
  async function drawSug() {
    const mins = w => woStats(w).T / 60;
    const put = s => { const box = $('s-sug'); if (!box) return; const w = s && s.id && WORKOUTS.find(x => x.id === s.id);
      if (s === undefined) { box.innerHTML = '<span><span class="k">SUGGESTED</span><span class="note">Looking at your last rides…</span></span>'; return; }
      box.innerHTML = `<span><span class="k">SUGGESTED</span>${w ? `${s.rest ? 'Rest day, or ' : ''}${esc(w.name)} <span class="note">· ${Math.round(mins(w))} min · ${esc(s.why)}</span>` : `<span class="note">${esc(s ? s.why : 'Nothing yet: it needs a ride or two first')}</span>`}</span>
        <span class="dev">${w ? sel.workout === w.id ? '<span class="note">✓ Chosen</span>' : '<button class="link" id="s-sugw">Choose</button>' : ''}${tip('Worked out from your rides in this app: a day between hard ones, at most three a week, and the kind you have not done for longest next.' + (cloud.form ? ' The word on your form above counts first.' : ' Sport outside the app is not known here.'), true)}</span>`;
      if ($('s-sugw')) $('s-sugw').onclick = () => { sel.workout = w.id; keep(); drawStart(); }; };
    put(sugNow || undefined);
    const work = async () => { const f = lastForm(), list = await allSums(); return [list.some(x => !x.demo), suggest(list, WORKOUTS, { ftp: FTP(), mins, advice: f && f.date === isoDay() ? f.advice : null })]; };
    const [any, s] = await work().catch(() => [false, null]);
    if (any !== sugOn) { sugOn = any; ls(K('sug'), any ? '1' : null); if (!any && $('s-sug')) $('s-sug').remove(); }      // (the row itself comes with the next look at this page: nothing jumps in)
    sugNow = s; if (view === 'start') put(s);
    if (cloud.form && !lastForm()) getForm().then(async f => { if (f) { const q = (await work())[1]; sugNow = q; if (view === 'start') put(q); } }).catch(() => {});
  }
  // how fresh you are today, from all your sport (brain2): a line to choose the ride by. Its place is there from the start, so
  // nothing moves under your finger when it comes
  function drawForm() {
    const put = (f, wait) => { const box = $('s-form'); if (!box) return; const ok = f && f.date === isoDay();
      const n = ok ? [['Fitness', f.fitness], ['fatigue', f.fatigue], ['freshness', f.freshness]].filter(x => x[1] != null).map(x => x[0] + ' ' + String(x[1]).replace('-', '−')).join(', ') : '';
      box.innerHTML = `<span><span class="k">TODAY</span>${ok ? `<i class="fdot ${f.advice}"></i>${esc(f.text)}${f.low ? ' <span class="note">· still a rough guess</span>' : ''}` : `<span class="note">${wait ? 'Looking up your form…' : 'No word on your form right now'}</span>`}</span>
        ${tip((n ? n + '. ' : '') + 'From all your sport, worked out in brain2: how much you have trained lately, not a medical reading.', true)}`; };
    if (!$('s-form')) return;
    put(lastForm(), true); getForm().then(f => put(f || lastForm(), false));
  }
  // the ride just over (finished, or left and too long ago to carry on): one question, one tap; ✕ and it does not come back
  async function askFeel() {
    const r = (await allRides().catch(() => [])).filter(x => x.samples && x.samples.t.length >= FEEL_MIN && pedalled(x)).sort((a, b) => a.id < b.id ? 1 : -1)[0], box = $('s-feel');
    if (!r || !box || view !== 'start' || r.feelAt || ls(K('feel-skip')) === r.id) return;
    const cont = contOf(), end = r.samples.t[r.samples.t.length - 1];
    if (Date.now() - end > 12 * 3600e3 || (!r.finished && ((cont && cont.logT === r.id) || Date.now() - end < 10 * 60e3))) return;
    const c = cloud.rides.find(x => x && x.id === r.id); if (c && c.feelAt) return;       // (said on another device)
    box.innerHTML = `<span><span class="k">HOW DID IT FEEL?</span>${esc((COURSES.find(x => x.id === r.course) || {}).name || r.name || r.course)} · ${Math.round(r.samples.t.length / 60)} min</span><button class="link" id="fe-x" title="Don't ask for this ride">✕</button><div id="fe-row" style="flex: 1 0 100%"></div>`;
    box.hidden = false;
    $('fe-x').onclick = () => { ls(K('feel-skip'), r.id); box.hidden = true; };
    feelRow($('fe-row'), null, async v => {
      const ok = await rateRide(r.id, v);
      if (ok && box.isConnected) box.innerHTML = `<span><span class="k">SAVED</span>${feelTxt(v)}</span><button class="link" id="fe-see">See the ride</button>`;
      if (ok && $('fe-see')) $('fe-see').onclick = () => show('ride', r.id);
      return ok;
    });
  }
  // the Start bar (on Start and on Together): what you ride, and the one Start button
  function startBar() {
    const c = course(), w = sel.workout && WORKOUTS.find(x => x.id === sel.workout), demoW = +(ls(K('demo-w')) || 180);
    return `<div class="glass startbar"><span class="info">${strava ? '' : '<button class="link" id="s-sv">Not on Strava: sign in</button> · '}${esc(c.name)}${w ? ' · ' + esc(w.name) : ''} · ${sel.mode === 'demo' ? `demo at ${demoW} W` : 'trainer'}</span><button class="b pri" id="s-go">▶︎ Start</button>
        <div class="prep" id="s-prep" hidden><div class="bar"><i></i></div><span></span><button class="link" id="s-any" hidden>Start anyway: the rest comes while you ride</button></div></div>`;
  }
  function wireStartBar() {
    if ($('s-sv')) $('s-sv').onclick = signIn;
    ensurePrep(); showPrep();
    $('s-any').onclick = () => { if (prep) prep.state.ready = true; $('s-go').disabled = false; $('s-go').click(); };
    $('s-go').onclick = () => {
      if (prep && !prep.state.ready) return;
      if (GRP) return grpStart();
      goRide(null);
    };
  }
  // the page you are on, drawn again (a group opened or left, the host's route came)
  const redraw = () => { if (view === 'tog') drawTogether(); else if (view === 'start') drawStart(); else drawStrip(); };

  /* ---------- TOGETHER: the group (lobby) and the friends on a page of their own; Start shows one slim row of it ---------- */
  function drawTogether() {
    body().innerHTML = `<div><h1>Ride together ${tip("With friends, by a five-letter code or a link; no account needed. Everyone rides the host's route and sets off together.")}</h1></div>
      <div class="glass card" id="s-grp"></div>
      <div class="glass card" id="s-fr" hidden></div>
      ${GRP ? startBar() : ''}`;
    if (GRP) wireStartBar();
    drawGroup(); drawFriends(true); drawStrip();
  }
  const draftOn = () => { try { return sessionStorage.getItem('ghr-draft') !== '0'; } catch { return true; } };
  let tSig = '';
  function drawStrip() {
    const inGrp = GRP && GRP.room ? GRP.code : null;
    const invites = FR && FR.invites ? FR.invites.filter(i => i.code !== inGrp) : [], asks = FR && FR.asks ? FR.asks.length : 0;
    for (const nb of home.querySelectorAll('.nb')) { nb.textContent = invites.length + asks; nb.hidden = !(invites.length + asks); }
    const box = $('s-tog'); if (!box) return;
    let left, right = '';
    if (GRP && GRP.room) {
      const r = GRP.room, n = r.members.length, rd = r.members.filter(m => m.ready).length;
      left = `Group <b>${esc(GRP.code)}</b> · ${n} rider${n === 1 ? '' : 's'}${r.started ? ', riding' : `, ${rd} ready`} · ${(GRP.mode || r.mode) === 'free' ? 'Own pace' : 'Stay together'} · Draft ${draftOn() ? 'on' : 'off'}${GRP.err ? ` · <span style="color:#ffb08a">${esc(GRP.err)}</span>` : ''}`;
    } else if (GRP) left = `Group <b>${esc(GRP.code)}</b> · ${GRP.goneSince ? 'looking for the group…' : 'joining…'}`;
    else {
      const fr = FR && FR.friends ? FR.friends : [], on = fr.filter(f => f.online).length, riding = FR && FR.groups ? FR.groups.filter(g => !g.mine).length : 0;
      left = GRP_MSG ? `<span class="note" style="opacity:.85">${esc(GRP_MSG)}</span>` : `Ride with friends${on ? ` · ${on} friend${on === 1 ? '' : 's'} online` : ''}${riding ? ` · ${riding} group${riding === 1 ? "" : "s"} open` : ''}`;
    }
    if (invites.length) right += `<span class="inv">✉︎ <b>${esc(invites[0].name)}</b> invites you</span><button class="b pri" data-join="${esc(invites[0].code)}">Join</button>`;
    if (asks) right += `<button class="link" data-tab="tog">${asks} friend request${asks === 1 ? '' : 's'}</button>`;
    right += `<button class="link" data-tab="tog">${GRP ? 'Open ›' : 'Start or join a group ›'}</button>`;
    const h = `<span><span class="k">TOGETHER</span><span>${left}</span></span><span>${right}</span>`;
    if (h === tSig) return; tSig = h;
    box.innerHTML = h;
    box.onclick = e => { const t = e.target.closest('[data-join]'); if (t) frJoin(t.dataset.join); };
  }
  // off to the ride (with the group's details when riding together)
  function goRide(group) {
      if (prep) { prep.cancel(); prep = null; }          // what is not in yet is fetched while riding
      if (planner) planner.togglePlanner({});
      const W = Math.max(50, Math.min(600, +(ls(K('demo-w')) || 180)));
      try { history.replaceState(null, '', '?course=' + encodeURIComponent(sel.course)); } catch {}
      const wo = sel.workout; delete sel.workout; keep();          // a workout is for this ride; the route and the trainer or demo stay
      home.remove(); css.remove(); document.body.classList.remove('home');
      const cont = sel.from === 'cont' ? contOf() : null;
      if (!cont || wo !== (WO_NOW && WO_NOW.id)) ls(K('workout-now'), null);   // the workout under way carries on only with the same ride and the same workout
      clearInterval(frTimer); frTimer = null;
      if (group) { clearInterval(grpTimer); grpTimer = null; }
      G.remember(group ? { ...group, course: sel.course } : null);
      if (group) return resolve({ course: sel.course, s: startS(), cont: null, workout: wo, demo: sel.mode === 'demo' ? W : null, trainer: devs.trainer, hr: devs.hr, group });
      resolve({ course: sel.course, s: cont ? cont.s : sel.from !== 'start' ? lastAt() : null, cont: cont ? { logT: cont.logT, secs: cont.secs, dist: cont.dist } : null, workout: wo, demo: sel.mode === 'demo' ? W : null, trainer: devs.trainer, hr: devs.hr });
  }

  /* ---------- RIDE TOGETHER: a group by a five-letter code or a link; the host's route comes to everyone and is got
     ready here, the host starts, everyone sets off together (js/group.js, js/groupride.js, serve.py) ---------- */
  const ME = G.riderId();
  const isHost = () => !!(GRP && GRP.room && GRP.room.host === ME);
  const builtin = id => id === 'valley' || (window.RIDE_COURSE_LIST || []).some(b => b.id === id);
  // where the others are now (a group already riding): you start there
  function grpJoinU() {
    const r = GRP && GRP.room; if (!r || !r.go || Date.now() < r.go - 1000) return null;
    const ps = r.members.filter(m => m.id !== ME && m.phase === 'ride' && m.age < 6 && m.st && m.st.p != null).map(m => m.st.p);
    return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : null;
  }
  async function grpNew() {
    const name = grpName(); if (!name) return;
    const c = course(), km = c.km || 0, route = await G.routeFor(c.id, c, builtin(c.id));
    if (!route) { grpMsg('This route cannot be shared yet (it has no track). Choose another one, or plan it again.'); return; }
    grpMsg('Opening a group…');
    const startU = km ? Math.min(0.999, ownStart() / (km * 1000)) : 0;
    const r = await G.call('new', { id: ME, name, route, startU, mode: 'together' });
    if (!r.ok || !r.j || !r.j.code) { grpMsg(r.status ? 'The server said no: ' + ((r.j && r.j.error) || r.status) : 'The server cannot be reached just now (it may be waking up: try again in a minute).'); return; }
    GRP = { code: r.j.code, room: r.j, sentRoute: c.id }; grpRun(); redraw();
  }
  // join a group (a code typed in, a link, the group this tab was in); quiet: no message when it has gone
  async function grpOpen(code, ask = true, quiet = false) {
    if (ask && !grpName()) return;
    GRP = { code, room: null }; grpRun();
    if (quiet) GRP.quiet = true;
  }
  function grpLeave() {
    if (GRP) G.call(GRP.code, { id: ME, leave: true });
    clearInterval(grpTimer); grpTimer = null; GRP = null; G.remember(null);
    try { history.replaceState(null, '', '?home'); } catch {}
    ensurePrep(); redraw();
  }
  function grpRun() { clearInterval(grpTimer); grpBeat(); grpTimer = setInterval(grpBeat, 1500); }
  let grpBusy = false;
  async function grpBeat() {
    if (!GRP || grpBusy) return; grpBusy = true;
    const g = GRP;
    try {
      const body = { id: ME, name: G.riderName() || 'Rider', phase: 'lobby', pct: prep ? prep.state.pct : 0, ready: !!(prep && prep.state.ready && g.room && g.room.route && sel.course === g.room.route.id) };
      if (isHost()) {
        body.mode = g.mode || g.room.mode;
        if (g.sentRoute !== sel.course && !g.room.started) {           // the host chose another route: it goes to everyone
          const c = course(), route = await G.routeFor(c.id, c, builtin(c.id));
          if (route) { body.route = route; body.startU = c.km ? Math.min(0.999, ownStart() / (c.km * 1000)) : 0; g.sentRoute = c.id; }
        }
        if (g.wantStart) body.start = true;
      }
      if (g.restore) body.restore = g.restore;
      const r = await G.call(g.code, body);
      if (GRP !== g) return;
      if (r.ok && r.j && r.j.members) {
        g.room = r.j; g.err = null; g.quiet = false; g.restore = null;
        g.room.now0 = r.j.now - (r.sent + r.got) / 2;                   // the server's clock against ours
        if (g.room.go) g.room.go -= g.room.now0;                        // (go in our clock from here on)
        if (g.room.started) g.wantStart = false;
        if (!isHost()) grpRoute();
        if (g.room.started) grpMaybeGo();
      } else if (r.status === 404 && r.j && r.j.gone) {
        // the server forgot the group (a restart): the host brings it back; for the others it is gone after a while
        if (isHost() && g.room && g.room.route) {
          const c = course(), route = await G.routeFor(c.id, c, builtin(c.id));
          g.restore = { host: ME, route: route || g.room.route, startU: g.room.startU, mode: g.room.mode, started: null, go: null };
        } else if ((g.goneSince ||= Date.now()) < Date.now() - 12000) {          // (a few beats: after a server restart the group is back within seconds)
          clearInterval(grpTimer); grpTimer = null; GRP = null; G.remember(null);
          if (!g.quiet) grpMsg(`There is no group ${g.code} (any more). Check the code, or start a group of your own.`);
          return redraw();
        }
      } else if (r.status === 409) { grpLeave(); grpMsg((r.j && r.j.error) || 'This group is full.'); return; }
      else g.err = r.status ? 'The server had a problem (' + r.status + ')' : 'reconnecting…';
      if (r.ok) g.goneSince = 0;
    } finally { grpBusy = false; }
    drawGroup(); grpButton(); drawFriends(); drawStrip();
  }
  // a guest: the host's route, here (one that came with the app or is here already at once; another is built from its track)
  async function grpRoute() {
    const r = GRP.room.route; if (!r || !r.id || GRP.acq === r.id) return;
    if (sel.course === r.id && (pick(r.id) || builtin(r.id))) return;
    if (pick(r.id) || builtin(r.id)) { sel.course = r.id; keep(); ensurePrep(); if (view === 'start' || view === 'tog') redraw(); return; }
    const g = GRP; g.acq = r.id; g.build = 'Getting the route…';
    try {
      if (await store.getCourse(r.id).catch(() => null)) { /* there already (built in this browser before) */ }
      else {
        const t = await G.call(g.code + '/route', undefined, 15000);
        if (!t.ok || !t.j || !t.j.track) throw new Error('the host has not sent it yet');
        const m = t.j.meta || {}, { buildCourse } = await import('./builder.js');
        await buildCourse({ places: m.resolved, names: m.places, loop: m.loop !== false, name: m.name || r.name, id: r.id, quality: 'quick', track: t.j.track },
          msg => { if (GRP === g) { g.build = 'Building the route: ' + String(msg).slice(0, 70); drawGroup(); } });
      }
      if (GRP !== g) return;
      if (!COURSES.some(c => c.id === r.id)) COURSES.push({ id: r.id, name: r.name, km: r.km, climb: r.climb });
      for (const c of COURSES) if (c.id === r.id) c.away = false;
      gone.delete(r.id);
      sel.course = r.id; sel.from = 'start'; keep(); ensurePrep(); g.build = null;
    } catch (err) { if (GRP === g) g.build = 'Could not build the route: ' + err.message + ' (trying again)'; }
    finally { if (GRP === g) g.acq = null; }
    if (view === 'start' || view === 'tog') redraw();
  }
  function grpStart() {                          // the host's Start; Start for one who comes when the group is already riding
    if (!GRP || !GRP.room || !prep || !prep.state.ready) return;
    if (GRP.room.started) return grpMaybeGo(true);
    if (!isHost()) return;
    GRP.wantStart = true; grpBeat(); grpButton();
  }
  // the ride has started: off you go as soon as the route is ready here (or the wait has been long: the rest comes while riding)
  const grpLate = () => { const r = GRP && GRP.room; return !!(r && r.started && r.go && Date.now() > r.go + 3000); };
  function grpMaybeGo(asked) {
    const g = GRP, r = g.room; if (!r.route || sel.course !== r.route.id || g.going || (grpLate() && !asked)) return;
    if (!prep) ensurePrep();
    if (!(prep && (prep.state.ready || prep.state.slow || prep.state.failed))) return;
    g.going = true;
    const ju = grpJoinU();
    goRide({ code: g.code, mode: r.mode, startU: r.startU, route: r.route, host: r.host, started: r.started, go: r.go ? r.go + r.now0 : null, off: r.now0, joinU: ju });
  }
  function grpName() {
    const el = $('g-name'), n = (el ? el.value : G.riderName()).trim();
    if (!n) { grpMsg('Your name first: the others see it next to you.'); if (el) el.focus(); return ''; }
    G.setRiderName(n); return n;
  }
  function grpMsg(t) { const m = $('g-msg'); if (m) m.textContent = t; else GRP_MSG = t; }
  let GRP_MSG = '';
  // the Start button in a group: the host starts the ride; the others wait for it (and then set off by themselves)
  function grpButton() {
    const go = $('s-go'); if (!go || !GRP || !GRP.room || !prep) return;
    const r = GRP.room, ready = prep.state.ready, hostName = ((r.members.find(m => m.id === r.host) || {}).name) || 'the host';
    if (grpLate()) { go.disabled = !ready; go.classList.toggle('wait', !ready); go.textContent = ready ? '▶︎ Join the ride' : `Getting ready ${prep.state.pct} %`; return; }
    if (r.started) { go.disabled = true; go.classList.add('wait'); go.textContent = ready ? 'Setting off…' : `Getting ready ${prep.state.pct} %`; return; }
    if (isHost()) { if (ready) { go.textContent = GRP.wantStart ? 'Starting…' : '▶︎ Start the group ride'; go.disabled = !!GRP.wantStart; } return; }
    if (ready) { go.disabled = true; go.classList.add('wait'); go.textContent = `Ready · ${hostName} starts the ride`; }
  }

  /* ---------- FRIENDS (signed in with Strava): their groups (join with one tap), invitations, requests, who you rode
     with; your friend link. Asked for every 15 s while the start screen is open. ---------- */
  async function frPoll() {
    const r = await G.friends();
    if (r.status === 401) FR = { out: true };
    else if (r.status === 503) FR = { none: true };                   // a server without the database (local, say)
    else if (r.ok && r.j && r.j.me) {
      FR = r.j;
      if (!G.riderName() && FR.me.name) G.setRiderName(G.firstName(FR.me.name));
      const t = G.pendingFriend();
      if (t) {                                                         // a friend link opened before signing in
        G.pendingFriend(null);
        const o = await G.friendOp({ op: 'link', token: t });
        frMsg = o.ok ? `You and ${frWho || 'your friend'} are friends now.` : ((o.j && o.j.error) || 'That friend link did not work.');
        return frPoll();
      }
    } else return;                                                     // (the network: keep what we had)
    drawFriends(); drawStrip();
  }
  function frStart() { frPoll(); clearInterval(frTimer); frTimer = setInterval(frPoll, 15000); }
  async function frJoin(code) {
    if (GRP && GRP.code === code) return;
    if (GRP) { G.call(GRP.code, { id: ME, leave: true }); clearInterval(grpTimer); grpTimer = null; GRP = null; }
    if (!G.riderName() && FR && FR.me) G.setRiderName(G.firstName(FR.me.name) || 'Rider');
    G.friendOp({ op: 'dismiss', code });
    grpOpen(code, false); redraw();
  }
  function drawFriends(force) {
    const box = $('s-fr'); if (!box) return;
    if (!FR || FR.none) { box.hidden = true; return; }
    const inGrp = GRP && GRP.room ? GRP.code : null;
    const sig = JSON.stringify([FR, frMsg, frWho, inGrp, [...invited]]);
    if (!force && sig === frSig) return; frSig = sig;
    box.hidden = false;
    const btn = (cls, data, label) => `<button class="${cls}" ${data}>${label}</button>`;
    const row = (l, r) => `<div class="row"><span>${l}</span><span class="dev">${r}</span></div>`;
    let h = `<div class="head">FRIENDS ${FR.out ? '' : '<button class="link" id="f-link">Your friend link</button>'}</div>`;
    if (frMsg) h += `<div class="note" style="opacity:.9;color:#ffcf8f">${esc(frMsg)}</div>`;
    if (FR.out) {
      h += `<div class="info">${frWho ? `Sign in with Strava, and ${esc(frWho)} is your friend.` : 'Sign in with Strava to have friends here: you see when they ride, and join or invite them with one tap.'}</div>
        <div><button class="svb" id="f-sv">Sign in with Strava</button></div>`;
      box.innerHTML = h; $('f-sv').onclick = signIn; return;
    }
    const groups = FR.groups.filter(g => !g.mine && g.code !== inGrp && !FR.invites.some(i => i.code === g.code));
    h += '<div class="devrows">';
    for (const i of FR.invites) if (i.code !== inGrp) h += row(`✉︎ <b>${esc(i.name)}</b> invites you: ${esc(i.route || 'a ride')}`, btn('b pri', `data-join="${esc(i.code)}"`, 'Join') + btn('link', `data-dis="${esc(i.code)}"`, '✕'));
    for (const g of groups) h += row(`<b>${esc(g.friends.join(', '))}</b> ${g.started ? 'riding' : 'getting ready'}: ${esc(g.route || '')} · ${g.riders} rider${g.riders === 1 ? '' : 's'}`, btn('b', `data-join="${esc(g.code)}"`, 'Join'));
    for (const a of FR.asks) h += row(`<b>${esc(a.name)}</b> wants to be friends`, btn('b pri', `data-acc="${a.id}"`, 'Accept') + btn('link', `data-dec="${a.id}"`, 'No'));
    for (const x of FR.suggest) h += row(`You rode with <b>${esc(x.name)}</b>`, FR.sent.includes(x.id) ? '<span class="note">asked</span>' : btn('b', `data-add="${x.id}"`, 'Add friend') + btn('link', `data-dec="${x.id}"`, '✕'));
    for (const f of FR.friends) {
      const state = f.group && f.group === inGrp ? 'in your group' : f.group ? 'riding' : f.online ? 'online' : '';
      const inv = inGrp && f.group !== inGrp ? (invited.has(f.id + inGrp) ? '<span class="note">invited ✓</span>' : btn('b', `data-inv="${f.id}"`, 'Invite')) : '';
      h += row(`<span class="dot" style="background:${f.online ? '#53d17a' : '#666'}"></span> ${esc(f.name)}`, `<span class="note">${state}</span>${inv}`);
    }
    h += '</div>';
    if (!FR.friends.length) h += '<p class="note">No friends here yet. Send them your friend link: whoever opens it is your friend at once. People you ride with in a group are suggested here too.</p>';
    box.innerHTML = h;
    $('f-link').onclick = async () => { const link = G.friendLinkOf(FR.link); frMsg = (await G.share(link, 'Ride with me', 'Be my friend on Golden Hour Ride')) ? 'Your friend link is copied: send it to your friends.' : link; drawFriends(true); };
    box.onclick = async e => {
      const t = e.target.closest('button'); if (!t) return;
      const d = t.dataset;
      if (d.join) return frJoin(d.join);
      if (d.dis) { FR.invites = FR.invites.filter(i => i.code !== d.dis); drawFriends(true); return G.friendOp({ op: 'dismiss', code: d.dis }); }
      const op = d.acc ? ['accept', d.acc] : d.dec ? ['decline', d.dec] : d.add ? ['add', d.add] : d.inv ? ['invite', d.inv] : null;
      if (!op) return;
      t.disabled = true;
      const r = await G.friendOp({ op: op[0], id: +op[1], code: inGrp });
      if (op[0] === 'invite' && r.ok) invited.add(op[1] + inGrp);
      frMsg = r.ok ? '' : ((r.j && r.j.error) || 'That did not work just now.');
      frPoll(); drawFriends(true);
    };
  }
  function drawGroup() {
    const box = $('s-grp'); if (!box) return;
    if (GRP && document.activeElement && document.activeElement.tagName === 'INPUT' && box.contains(document.activeElement)) return;   // (not while typing)
    if (!GRP) {
      box.innerHTML = `<div class="head">START OR JOIN A GROUP</div>
        <div class="withrow"><label class="dev">Your name <input class="wattin" id="g-name" style="width:130px;text-align:left" maxlength="24" value="${esc(G.riderName())}"></label>
          <button class="b" id="g-new">Start a group on this route</button>
          <span class="dev"><input class="wattin" id="g-code" style="width:84px;text-align:center;text-transform:uppercase" maxlength="5" placeholder="CODE" autocomplete="off"><button class="b" id="g-join">Join</button></span></div>
        <p class="note" id="g-msg">${esc(GRP_MSG)}</p>`;
      GRP_MSG = '';
      $('g-new').onclick = grpNew;
      const join = () => { const c = $('g-code').value.trim().toUpperCase(); if (!G.codeOk(c)) return grpMsg('A code is five letters, like KTRWZ.'); if (grpName()) grpOpen(c); redraw(); };
      $('g-join').onclick = join; $('g-code').onkeydown = e => { if (e.key === 'Enter') join(); };
      $('g-name').onchange = () => { if ($('g-name').value.trim()) G.setRiderName($('g-name').value); };
      return;
    }
    const r = GRP.room, host = isHost();
    if (!r) { box.innerHTML = `<div class="head">RIDE TOGETHER · ${esc(GRP.code)} <button class="link" id="g-leave">Leave</button></div><div class="info">${GRP.err ? esc(GRP.err) : GRP.goneSince ? 'Looking for the group…' : 'Joining…'}</div>`; $('g-leave').onclick = grpLeave; return; }
    const state = m => m.phase === 'ride' ? (m.age < 6 ? 'riding' : 'gone quiet') : m.age > 6 ? 'gone quiet' : m.ready ? '✓ ready' : `getting ready ${m.pct} %`;
    box.innerHTML = `<div class="head">RIDE TOGETHER · ${esc(GRP.code)} <span><button class="link" id="g-share">Copy the link</button> <button class="link" id="g-leave">Leave</button></span></div>
      <div class="withrow"><div><div class="name">${esc((r.route && r.route.name) || '')}</div><div class="info">${r.route && r.route.km ? (+r.route.km).toFixed(1) + ' km' : ''}${r.startU > 0.001 && r.route && r.route.km ? ' · from km ' + (r.startU * r.route.km).toFixed(1) : ''}${GRP.err ? ' · <span style="color:#ffb08a">' + esc(GRP.err) + '</span>' : ''}</div></div>
        <div class="seg" id="g-mode">${[['together', 'Stay together'], ['free', 'Everyone at their own pace']].map(([k, l]) => `<button data-m="${k}" class="${(GRP.mode || r.mode) === k ? 'on' : ''}"${host ? '' : ' disabled'}>${l}</button>`).join('')}</div></div>
      <div class="row" style="border-top:1px solid rgba(255,255,255,.07)"><span class="dev">Draft for you ${tip('Close behind a wheel there is less air to push (up to about 40 %), on the trainer too. Only for you: the others choose for themselves. Also in the ride menu.')}</span><div class="seg" id="g-draft"><button data-d="1" class="${draftOn() ? 'on' : ''}">On</button><button data-d="0" class="${draftOn() ? '' : 'on'}">Off</button></div></div>
      ${GRP.build ? `<div class="note">${esc(GRP.build)}</div>` : ''}
      ${G.riderName() ? '' : `<div class="withrow"><label class="dev">Your name <input class="wattin" id="g-name" style="width:130px;text-align:left" maxlength="24"></label><button class="b" id="g-nameok">OK</button></div>`}
      <div class="devrows">${r.members.map(m => `<div class="row"><span class="dev"><span class="dot" style="background:${G.colourOf(m.id)}"></span>${esc(m.name)}${m.id === ME ? ' (you)' : ''}${m.id === r.host ? ' · host' : ''}</span><span class="note" style="opacity:.85">${state(m)}</span></div>`).join('')}</div>
      <p class="note" id="g-msg">${grpLate() ? 'The group is already riding: Start puts you in with them.' : r.started ? 'Starting: everyone sets off together.' : host ? `Send the code <b>${esc(GRP.code)}</b> or the link to your friends. Start once everyone is ready.` : 'The route gets ready here meanwhile; the host starts the ride.'}</p>`;
    $('g-leave').onclick = grpLeave;
    if ($('g-nameok')) $('g-nameok').onclick = () => { if (grpName()) { $('g-nameok').blur(); drawGroup(); grpBeat(); } };
    $('g-share').onclick = async () => {
      const link = G.linkOf(GRP.code);
      try { if (navigator.share && /iPhone|iPad|Android/.test(navigator.userAgent)) await navigator.share({ title: 'Ride with me', text: 'Golden Hour Ride, group ' + GRP.code, url: link }); else { await navigator.clipboard.writeText(link); $('g-share').textContent = '✓ Copied'; } }
      catch { $('g-msg').textContent = link; }
    };
    for (const b of $('g-draft').querySelectorAll('button')) b.onclick = () => { try { sessionStorage.setItem('ghr-draft', b.dataset.d); } catch {} drawGroup(); drawStrip(); };
    if (host) for (const b of $('g-mode').querySelectorAll('button')) b.onclick = () => { GRP.mode = b.dataset.m; drawGroup(); grpBeat(); };
  }

  /* ---------- devices: picked here (the browser needs the tap), joined at Start ---------- */
  async function remembered(key) {
    if (!BLE || !BLE.getDevices) return null;
    let id = ls(key); try { id = JSON.parse(id).id || id; } catch {}
    try { return (await BLE.getDevices()).find(d => d.id === id) || null; } catch { return null; }
  }
  async function deviceRow(which, box) {
    if (!box) return;
    if (!BLE) { box.innerHTML = which === 'trainer' ? '<span class="note">Bluetooth needs Chrome or Edge (iPhone: the Bluefy browser)</span>' : '<span class="note">–</span>'; return; }
    // still joined from the ride before (the outer page holds it): rides on with it unless another one is chosen here
    const held = BTS.kept(which === 'trainer' ? 'trainer' : 'sensor'), dev = devs[which];
    const known = held ? null : await remembered(K(which === 'trainer' ? 'trainer' : 'sensor'));
    box.innerHTML = `<span class="dot" style="background:${dev || held || known ? '#53d17a' : '#777'}"></span><button class="pill${dev || held || known ? ' ok' : ''}">${dev ? '✓ ' + esc(dev.name || 'chosen') : held ? '✓ ' + esc(held.name || 'connected') + ' · connected' : known ? esc(known.name || 'known') + ' · joins at Start' : 'Choose…'}</button>`;
    box.querySelector('button').onclick = async () => {
      const FTMS = '00001826-0000-1000-8000-00805f9b34fb';
      try {
        devs[which] = await BLE.requestDevice(which === 'trainer'
          ? { filters: [{ services: ['cycling_power'] }, { services: [FTMS] }], optionalServices: ['cycling_power', FTMS] }
          : { filters: [{ services: ['heart_rate'] }, { services: ['cycling_speed_and_cadence'] }], optionalServices: ['heart_rate', 'cycling_speed_and_cadence'] });
      } catch {}
      deviceRow(which, box);
    };
  }

  /* ---------- ROUTES: all routes; a tap shows the route ---------- */
  function drawRoutes() {
    const list = COURSES.filter(c => !gone.has(c.id));
    body().innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h1>Routes ${tip('A tap on a route takes it for your next ride. The ⋯ shows the map, the heights, where you stopped, and Delete.')}</h1><button class="b pri" id="r-new">＋ New route</button></div>
      <div class="tiles">${list.map(c => `<div class="glass tile${c.id === sel.course ? ' cur' : ''}" data-c="${esc(c.id)}"><div class="m"><div class="ph"></div></div><button class="more" data-d="${esc(c.id)}" title="Details">⋯</button>
        ${c.id === sel.course ? '<span class="badge">CHOSEN</span>' : ''}<b>${esc(c.name)}</b><span>${routeLine(c)}</span>${c.away ? `<small>${BUILD[c.id] ? bTxt(c.id) : '☁︎ planned on another device: built here first'}</small>` : ''}</div>`).join('')}</div>`;
    for (const el of body().querySelectorAll('[data-c]')) {
      const c = COURSES.find(x => x.id === el.dataset.c);
      el.onclick = e => {
        if (e.target.closest('[data-d]') || c.away) return show('route', c.id);          // (one from another device is built on its page first)
        sel.course = c.id; sel.from = 'last'; keep(); show('start');
      };
      if (!c.away) thumb(c.id).then(t => { if (t && el.isConnected) el.querySelector('.m').innerHTML = mapSvg(t, 260, 110) + profSvg(t, 260, 24); });
    }
    $('r-new').onclick = () => show('plan');
  }
  function drawRoute(id) {
    const c = COURSES.find(x => x.id === id); if (!c) return show('routes');
    const chosen = c.id === sel.course, at = LAST && LAST.course === c.id && c.km ? LAST.s / (c.km * 1000) : null;
    body().innerHTML = `<div><button class="back" data-tab="routes">‹ Routes</button><h1>${esc(c.name)}</h1><p class="sub">${routeLine(c)}${c.places && c.places.length ? ' · ' + esc(c.places.join(' → ')) : ''}</p></div>
      <div class="detail"><div class="glass sec big"><div style="text-align:right;margin-bottom:8px">${styleSeg('d-ms')}</div><div id="d-pic"><div class="ph" style="height:260px;border-radius:10px;background:rgba(255,255,255,.04)"></div></div></div>
        <div class="glass sec"><div class="facts">
          <div class="fact"><b>${c.km ? (+c.km).toFixed(1) : '–'} km</b><span>distance</span></div><div class="fact"><b>${c.climb ? Math.round(c.climb) : '–'} m</b><span>climbing</span></div>
          <div class="fact"><b>${c.last ? new Date(c.last).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '–'}</b><span>last ridden here</span></div>
          <div class="fact"><b>${at != null && at > 0 ? 'km ' + (LAST.s / 1000).toFixed(1) : '–'}</b><span>where you stopped</span></div></div>
          ${c.away ? `<p class="note">${BUILD[c.id] ? bTxt(c.id) + '. It goes on while you do other things.' : 'Planned on another device. It is built here once (about a minute, it goes on while you do other things), then you can ride it.'}</p>` : ''}
          <div class="acts">${chosen && !(BUILD[c.id] && BUILD[c.id].err) ? '<button class="b pri" data-tab="start">✓ Chosen · back to Ride</button>' : `<button class="b pri" id="d-pick">${c.away ? (BUILD[c.id] ? 'Try again' : 'Build here and choose') : 'Choose this route'}</button>`}
          ${own(c) ? '<button class="b red" id="d-del">Delete</button>' : ''}</div><p class="note" id="d-msg"></p></div></div>`;
    thumb(c.id).then(t => { if (t && $('d-pic')) $('d-pic').innerHTML = routeMap(t, 560, 340, at) + '<div style="height:10px"></div>' + profSvg(t, 560, 90, at); else if ($('d-pic')) $('d-pic').innerHTML = '<p class="note">The picture appears after the first ride on this route.</p>'; });
    wireSeg('d-ms', () => drawRoute(id));
    if ($('d-pick')) $('d-pick').onclick = async () => {
      if (c.away) { sel.course = c.id; sel.from = 'start'; keep(); buildAway(c); show('start'); return; }
      sel.course = c.id; sel.from = 'last'; keep(); show('start');
    };
    if ($('d-del')) $('d-del').onclick = async () => {
      const b = $('d-del'); if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Really delete? Tap again'; return; }
      if (prep && sel.course === c.id) { prep.cancel(); prep = null; }      // its preparation must not write the route back
      if (!c.away) await store.deleteCourse(c.id).catch(() => {});
      await forgetRoute(c.id); gone.add(c.id);
      if (chosen) { sel.course = (COURSES.find(x => !x.away && !gone.has(x.id)) || { id: 'valley' }).id; keep(); }
      show('routes');
    };
  }
  function drawPlan() {
    body().innerHTML = `<div><button class="back" data-tab="routes">‹ Routes</button><h1>New route</h1><p class="sub">Places along the way, a GPX file, or a ride or route from Strava. Building takes about a minute.</p></div>
      <div class="glass sec" id="p-box"></div>`;
    import('./planner.js').then(p => { if (view !== 'plan') return; planner = p; const sv = svBack; svBack = false;
      p.togglePlanner({ embed: $('p-box'), strava: sv, onClose: () => { planner = null; if (view === 'plan') show('routes'); },
        onBuilt: id => { sel.course = id; sel.from = 'start'; keep(); location.href = '?home'; } }); });
  }

  /* ---------- TRAINING: the workouts in groups; a tap shows the workout ---------- */
  function drawTrain() {
    const LEN = [['', 'Any length'], ['s', 'Up to 50 min'], ['m', '50 to 70 min'], ['l', 'Over 70 min']], fits = w => { const m = woStats(w).T / 60; return !woLen || (woLen === 's' ? m <= 50 : woLen === 'm' ? m > 50 && m <= 70 : m > 70); };
    const shown = WORKOUTS.filter(fits), groups = [...new Set([...shown.filter(w => w.own), ...shown].map(w => w.group || 'Workouts'))];
    const row = w => `<div class="wrow${w.id === sel.workout ? ' cur' : ''}" data-w="${w.id}">${woSvg(w, 220, 48, false)}<div class="t"><b style="font-weight:500">${esc(w.name)}</b> ${w.name.endsWith(Math.round(woStats(w).T / 60) + ' min') ? '' : `<span class="note">· ${Math.round(woStats(w).T / 60)} min</span>`}<div>${esc(w.about || '')}</div></div>
      ${w.id === sel.workout ? '<button class="b pri" data-un="1">✓ Chosen</button>' : `<button class="b" data-pick="${w.id}">Choose</button>`}</div>`;
    body().innerHTML = `<div><h1>Workouts <span class="note" style="font-size:13px;opacity:.6">FTP ${FTP()} W</span> ${tip('A good week is mostly easy: about four of every five hours in the easy and endurance zones, and two (at most three) hard sessions. Your FTP sets the power of every step: change it in Settings, or ride the Ramp test.')}</h1></div>
      <div class="glass" style="overflow:hidden"><div class="wrow${sel.workout ? '' : ' cur'}" data-free="1"><div class="note" style="text-align:center">—</div><div class="t"><b style="font-weight:500">Free ride</b><div>The road sets the resistance</div></div>${sel.workout ? '<button class="b" data-un="1">Choose</button>' : '<button class="b pri">✓ Chosen</button>'}</div></div>
      <div class="wadd"><div class="seg">${LEN.map(([k, t]) => `<button data-len="${k}" class="${k === woLen ? 'on' : ''}">${t}</button>`).join('')}</div><button class="b" data-new="1">+ New workout</button><button class="b" data-imp="1">Import .zwo</button><input type="file" id="w-file" accept=".zwo,.xml,application/xml,text/xml" multiple hidden></div>
      ${woMsg ? `<p class="note" role="status" style="margin:0">${esc(woMsg)}</p>` : ''}
      ${groups.map(g => `<div class="wgroup">${esc(g.toUpperCase())}</div><div class="glass" style="overflow:hidden">${shown.filter(w => (w.group || 'Workouts') === g).map(row).join('')}</div>`).join('')}`;
    body().onclick = e => {
      if (view !== 'train') return;
      const t = e.target.closest('[data-pick],[data-un],[data-w],[data-free],[data-len],[data-new],[data-imp]'); if (!t) return;
      if (t.dataset.len != null) { woLen = t.dataset.len; return drawTrain(); }
      if (t.dataset.new) return show('edit', null);
      if (t.dataset.imp) return $('w-file').click();
      if (t.dataset.pick) { sel.workout = t.dataset.pick; keep(); return show('start'); }
      if (t.dataset.un || t.dataset.free) { sel.workout = null; keep(); return show('start'); }
      show('workout', t.dataset.w);
    };
    woMsg = '';
    $('w-file').onchange = async e => {
      const ok = [], bad = []; let id = null;
      for (const f of [...e.target.files].slice(0, 50)) try {
        if (f.size > 500000) throw new Error('This file is too big for a workout.');
        const q = OWN.parseZwo(await f.text()); id = OWN.newId();
        if (!OWN.saveOwn({ id, ...q })) throw new Error('No room for more workouts: delete some first.');
        ok.push(q.name + (q.left ? ` (${q.left} part${q.left > 1 ? 's' : ''} could not be read and ${q.left > 1 ? 'are' : 'is'} missing)` : ''));
      } catch (err) { bad.push(f.name + ': ' + err.message); }
      loadOwn(); sendSet(); woMsg = [ok.length ? 'Added: ' + ok.join(', ') + '.' : '', ...bad].filter(Boolean).join(' '); woLen = '';
      if (view !== 'train') return; if (ok.length === 1 && !bad.length && !/missing/.test(woMsg)) { woMsg = ''; show('workout', id); } else drawTrain();
    };
  }
  let woLen = '', woMsg = '';
  /* ---------- your own workout: put together part by part ---------- */
  function drawEdit(id) {
    const old = id && WORKOUTS.find(x => x.id === id), blocks = (old && old.blocks ? old.blocks : OWN.FRESH).map(b => ({ ...b })), own = old && old.own;
    body().innerHTML = `<div><button class="back" id="e-back">‹ ${own ? esc(old.name) : 'Workouts'}</button><h1>${own ? 'Change workout' : 'New workout'}</h1></div>
      <div class="glass sec"><input class="wname" id="e-name" maxlength="60" placeholder="Name" aria-label="Name" value="${own ? esc(old.name) : ''}"></div>
      <div class="glass sec"><div id="e-pic"></div><p class="note" id="e-sum" style="margin:10px 0 0"></p></div>
      <div class="glass sec"><h3>PARTS ${tip('Times in minutes, or as 0:30 for thirty seconds. Power in % of your FTP, so the workout grows with you.')}</h3><div id="e-rows"></div></div>
      <div class="acts"><button class="b pri" id="e-save">Save</button>${own ? '<button class="b" id="e-del">Delete</button>' : ''}</div><p class="note" id="e-msg" role="status"></p>`;
    const look = () => { const bad = OWN.check(blocks), w = { steps: bad ? [] : OWN.stepsOf(blocks) };
      $('e-save').disabled = !!bad; $('e-pic').innerHTML = bad ? '' : woSvg(w, 880, 130, true); const s = bad ? null : woStats(w);
      $('e-sum').textContent = bad || `${clock(s.T)} h · average ${Math.round(s.avg * FTP())} W · training load (TSS) ${Math.round(s.load)}`; };
    OWN.editor($('e-rows'), blocks, FTP(), look); look();
    $('e-back').onclick = () => own ? show('workout', id) : show('train');
    $('e-save').onclick = () => { const nid = own ? id : OWN.newId();
      if (!OWN.saveOwn({ id: nid, name: $('e-name').value, blocks })) { $('e-msg').textContent = 'Could not be saved: no room for more workouts. Delete some first.'; return; }
      loadOwn(); sendSet(); show('workout', nid); };
    if (own) $('e-del').onclick = e => { const b = e.target; if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Really delete?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = 'Delete'; } }, 4000); return; }
      OWN.dropOwn(id); loadOwn(); sendSet(); if (sel.workout === id) { sel.workout = null; keep(); } show('train'); };
  }
  function drawWorkout(id) {
    const w = WORKOUTS.find(x => x.id === id); if (!w) return show('train');
    const s = woStats(w), chosen = sel.workout === w.id, F = FTP();
    body().innerHTML = `<div><button class="back" data-tab="train">‹ Workouts</button><h1>${esc(w.name)}</h1><p class="sub">${esc(w.about || '')}</p></div>
      ${w.goal ? `<div class="glass sec"><h3>WHAT IT TRAINS</h3><div style="font-size:15px;line-height:1.5">${esc(w.goal)}</div>${w.warm && WARM_TEXT[w.warm] ? `<p class="note" style="margin:10px 0 0;font-size:13px">Warm-up: ${esc(WARM_TEXT[w.warm])}</p>` : ''}</div>` : ''}
      <div class="glass sec">${woSvg(w, 880, 170, true)}</div>
      <div class="detail"><div class="glass sec"><div class="facts">
          <div class="fact"><b>${clock(s.T)} h</b><span>duration</span></div>
          <div class="fact"><b>${w.test ? '–' : Math.round(s.avg * F) + ' W'}</b><span>average at FTP ${F} W</span></div>
          <div class="fact"><b>${w.test ? '–' : Math.round(s.load)}</b><span>training load (TSS)</span></div>
          <div class="fact"><b>${w.test === 'ramp' ? 'until you stop' : w.test || expand(w).some(x => x[2] && x[2].free && !x[2].easy) ? 'all out' : Math.round(Math.max(...expand(w).map(x => x[1])) * F) + ' W'}</b><span>${w.test === 'ramp' ? 'ramp' : 'hardest step'}</span></div></div></div>
        <div class="glass sec"><h3>TIME IN EACH ZONE</h3>${s.zones.map(([n, t]) => `<div class="row"><span>${n}</span><span>${t ? clock(t) + ' h' : '–'}</span></div>`).join('')}
          <div class="acts">${chosen ? '<button class="b pri" data-tab="start">✓ Chosen · back to Ride</button><button class="b" id="w-un">Remove</button>' : '<button class="b pri" id="w-pick">Choose this workout</button>'}${w.own ? '<button class="b" id="w-ed">Change</button>' : ''}</div></div></div>`;
    if ($('w-ed')) $('w-ed').onclick = () => show('edit', w.id);
    if ($('w-pick')) $('w-pick').onclick = () => { sel.workout = w.id; keep(); show('start'); };
    if ($('w-un')) $('w-un').onclick = () => { sel.workout = null; keep(); show('train'); };
  }

  /* ---------- RIDES: this browser's, and those from your other devices ---------- */
  // every ride in a few numbers: this browser's, and from the cloud those of your other devices
  async function allSums() {
    const own = (await allRides().catch(() => [])).filter(r => r.samples && r.samples.t.length >= 30).map(r => { const s = rideSum(r), c = cloud.rides.find(x => x && x.id === r.id); return c && (c.feelAt || 0) > (s.feelAt || 0) ? { ...s, feel: c.feel, feelAt: c.feelAt } : s; });
    return [...own, ...cloud.rides.filter(c => c && !own.some(o => o.id === c.id))].filter(x => x && x.secs);
  }
  async function ridesTable(box, n, weekOnly) {
    const local = new Set((await allRides().catch(() => [])).map(r => r.id));
    let list = (await allSums()).map(x => ({ ...x, here: local.has(x.id), km: +x.km || 0, up: +x.up || 0, pw: +x.pw || 0 })).sort((a, b) => a.id < b.id ? 1 : -1);
    const wk = list.filter(r => new Date(r.id) > Date.now() - 7 * 864e5);
    const sum = wk.length ? `<div class="facts" style="grid-template-columns:repeat(4,1fr);margin-bottom:10px">
      <div class="fact"><b>${wk.length}</b><span>rides</span></div><div class="fact"><b>${wk.reduce((a, x) => a + x.km, 0).toFixed(0)} km</b><span>distance</span></div>
      <div class="fact"><b>${clock(wk.reduce((a, x) => a + x.secs, 0))} h</b><span>time</span></div><div class="fact"><b>${Math.round(wk.reduce((a, x) => a + x.up, 0))} m</b><span>climbing</span></div></div>` : '';
    if (weekOnly) list = list.slice(0, n);
    const rows = list.slice(0, n).map(x => `<tr class="open" data-ride="${esc(x.id)}"><td>${day(x.id)}</td><td class="m">${esc((COURSES.find(c => c.id === x.course) || {}).name || x.name || x.course)}${x.demo ? ' <span style="opacity:.6">· demo</span>' : ''}${x.feel ? ` <span style="font-size:12px;white-space:nowrap;color:${feelCol(x.feel)}">· ${feelTxt(x.feel)}</span>` : ''}</td>
      <td>${clock(x.secs)}</td><td>${x.km.toFixed(1)} km</td><td class="m hide-s">${Math.round(x.up)} m</td><td class="hide-s">${Math.round(x.pw)} W</td>
      <td class="hide-s" style="color:#ff8a80">${x.hr ? '♥︎ ' + Math.round(x.hr) : ''}</td><td class="sv">${x.strava ? '✓ Strava' : x.here ? `<button class="pill" data-up="${esc(x.id)}">↑ to Strava</button>` : '<span style="opacity:.6;color:#fff;font-weight:400">☁︎ other device</span>'}</td><td><button class="pill" data-del="${esc(x.id)}" title="Delete this ride" aria-label="Delete this ride">${BIN}</button></td></tr>`).join('');
    if (!box.isConnected) return;
    box.innerHTML = sum + (rows ? `<table>${rows}</table>` : '<div class="empty">Your rides show up here once you have ridden.</div>');
    for (const tr of box.querySelectorAll('tr[data-ride]')) tr.onclick = e => { if (!e.target.closest('button')) show('ride', tr.dataset.ride); };
    for (const b of box.querySelectorAll('[data-del]')) b.onclick = async () => {   // twice: once to ask, once to delete
      if (!b.dataset.sure) { b.dataset.sure = '1'; b.textContent = 'Delete?'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.innerHTML = BIN; } }, 4000); return; }
      await deleteRide(b.dataset.del).catch(() => {}); await forgetRide(b.dataset.del);
      try { const lr = JSON.parse(ls(K('lastride')) || 'null'); if (lr && lr.id === b.dataset.del) ls(K('lastride'), null); } catch {}
      b.closest('tr').remove();
    };
    for (const b of box.querySelectorAll('[data-up]')) b.onclick = async () => {        // not signed in: sign in first (it is kept)
      if (!strava) { signIn(); return; }
      b.disabled = true; b.textContent = 'uploading…';
      const ok = await uploadOne(b.dataset.up);
      if (ok) { try { const lr = JSON.parse(ls(K('lastride')) || 'null'); if (lr && lr.id === b.dataset.up) { lr.strava = true; ls(K('lastride'), JSON.stringify(lr)); } } catch {} b.outerHTML = '✓ Strava'; }
      else { b.disabled = false; b.textContent = 'failed: try again'; }
    };
  }
  // one ride again: from this browser (every second of it) or, ridden elsewhere, from the cloud
  async function drawRide(id) {
    const name = x => esc((COURSES.find(c => c.id === x.course) || {}).name || x.name || x.course || 'Ride');
    body().innerHTML = `<div><button class="back" data-tab="rides">‹ History</button><h1 id="rv-h">Ride</h1><p class="sub" id="rv-sub"></p></div><div class="glass sec" id="rv-feel" hidden><h3>HOW DID IT FEEL?</h3><div></div></div><div id="rv" class="col"><div class="glass sec note">Loading the ride…</div></div>`;
    let r = (await allRides().catch(() => [])).find(x => x.id === id);
    if (!r || !r.samples) r = await cloud.trace(id).catch(() => null);
    if (view !== 'ride' || arg !== id || !$('rv')) return;
    if (!r || !r.samples || r.samples.t.length < 2) { $('rv').innerHTML = '<div class="glass sec note">The seconds of this ride are on the device it was ridden on, and not in the cloud yet: open it there once and they come over.</div>'; return; }
    $('rv-h').innerHTML = name(r); $('rv-sub').textContent = new Date(r.samples.t[0]).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + (r.strava ? ' · ✓ on Strava' : '');
    const cf = cloud.rides.find(x => x && x.id === id), said = cf && (cf.feelAt || 0) > (r.feelAt || 0) ? cf.feel : r.feel;      // (the newer answer)
    $('rv-feel').hidden = false; feelRow($('rv-feel').lastElementChild, said, v => rateRide(id, v));
    // on Strava with wrong numbers (deleted there to correct it): sent again from this browser, which has its seconds
    if (r.strava && (await allRides().catch(() => [])).some(x => x.id === id)) {
      const b = document.createElement('button'); b.className = 'link'; b.textContent = 'Send to Strava again';
      b.title = 'Delete the ride on Strava first, then send it again: it goes up with the numbers of this version'; b.style.marginLeft = '10px';
      b.onclick = async () => {
        b.disabled = true; b.textContent = 'sending…';
        const k = await uploadAgain(id);
        b.textContent = k === 'ok' ? '✓ sent again' : k === 'still' ? 'Strava still has it: delete it there first' : k === 'signin' ? 'sign in with Strava first' : 'failed: try again';
        b.disabled = k === 'ok';
      };
      if ($('rv-sub')) $('rv-sub').append(b);
    }
    const wo = r.workout && (r.workout.steps ? r.workout : WORKOUTS.find(w => w.id === r.workout.id));     // (your own: as it was then)
    const sums = await allSums(), lrs = sums.filter(x => x.lr != null), sum = sums.find(x => x.id === id) || rideSum(r);
    if (view !== 'ride' || arg !== id || !$('rv')) return;
    RV.drawRide($('rv'), r, { lrs, sums, sum, warm: wo ? warmSteps(wo) : 0, tileUrl: mapStyle() === 'plain' ? null : MAPS[mapStyle()], workout: wo, ftp: FTP(), expand, zoneCol, esc });
  }
  function drawRides() {
    body().innerHTML = `<div><h1>History ${tip('Your rides from all your devices. Rides on the trainer go to Strava by themselves once you are signed in.')}</h1></div><div id="an"></div><div class="glass sec" id="rd"></div>`;
    allSums().then(l => { if (view === 'rides' && $('an')) AN.drawTrends($('an'), l, { ftp: FTP(), tip, esc, open: id => show('ride', id) }); }).catch(e => console.warn('trends:', e));
    ridesTable($('rd'), 200, false);
  }

  /* ---------- SETTINGS: you, the picture and sound, your account ---------- */
  let strava = null; try { strava = JSON.parse(ls(K('strava')) || 'null'); } catch {}
  // settings changed here go to your other devices soon after, not only once a ride has started
  let setT = null; const sendSet = () => { clearTimeout(setT); setT = setTimeout(() => pushSettings(), 1500); };
  addEventListener('pagehide', () => pushSettings(true));
  let ftpOpen = false, ftpMsg = '';
  const ftpRows = () => { const l = ftpLog(), t = isoDay();
    return `<div class="fh">${l.map(e => `<div class="row"><b>${e.ftp} W</b><span class="fh-d">from <input type="date" data-fd="${e.from}" value="${e.from}" min="2000-01-01" max="${t}" aria-label="${e.ftp} W from">${e.from ? '' : '<small>no date yet</small>'}</span>${l.length > 1 ? `<button data-fx="${e.from}" aria-label="Remove ${e.ftp} W">✕</button>` : '<i></i>'}</div>`).reverse().join('') || '<p class="note">No FTP set yet.</p>'}
      <div class="row"><span><input type="number" id="fh-w" min="${FTP_LO}" max="${FTP_HI}" inputmode="numeric" placeholder="W" aria-label="FTP in watts"></span><span class="fh-d">from <input type="date" id="fh-d" min="2000-01-01" max="${t}" aria-label="From"></span><button id="fh-add">Add</button></div>
      ${ftpMsg ? `<p class="note" role="status">${ftpMsg}</p>` : ''}</div>`; };
  function drawSet() {
    const F = [['FTP', 'ftp', 250, 5, 80, 500, 'W'], ['Max heart rate', 'hrmax', 185, 1, 120, 230, 'bpm'], ['Weight (you and the bike)', 'mass', 80, 1, 40, 200, 'kg']];
    const coarse = matchMedia('(pointer: coarse)').matches;
    const S = [['Picture detail', 'quality', coarse ? 'medium' : 'high', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]],
      ['Weather', 'weather', 'day', [['day', 'Day'], ['golden', 'Golden hour'], ['overcast', 'Overcast'], ['rain', 'Rain'], ['mist', 'Mist'], ['starry', 'Night']]],
      ['Season', 'season', 'summer', [['spring', 'Spring'], ['summer', 'Summer'], ['autumn', 'Autumn'], ['winter', 'Winter']]]];
    let snd = {}; try { snd = JSON.parse(ls(K('sound')) || '{}') || {}; } catch {}
    body().innerHTML = `<div><h1>Settings <span class="note" style="font-size:12px">${esc(window.RIDE_BUILD || '')}</span></h1></div>
      <div class="glass sec"><h3>YOU</h3>${F.map(([l, k, def, d], i) => `<div class="row"><span class="dev">${l}${i === 0 ? ' ' + tip("Don't know your FTP? Workouts → Ramp test.") : ''}</span><div class="num"><button data-f="${i}" data-d="-${d}">−</button><b>${+(ls(K(k)) || def)} ${F[i][6]}</b><button data-f="${i}" data-d="${d}">+</button></div></div>${i === 0 ? `<div class="row fh-t"><span class="note">Each FTP with the day it holds from</span><button id="fh-o" aria-expanded="${ftpOpen}">${ftpOpen ? 'Hide' : 'History'}</button></div>${ftpOpen ? ftpRows() : ''}` : ''}`).join('')}
        <div class="row"><span class="dev">Even legs ${tip('In every ride and workout: a short hint when your power has been uneven between left and right for 20 seconds, at most every 3 minutes. Needs a trainer that sends left/right values.')}</span><div class="seg">${[['0', 'Off'], ['1', 'On']].map(([o, t]) => `<button data-even="${o}" class="${(ls(EVEN_KEY) === '1') === (o === '1') ? 'on' : ''}">${t}</button>`).join('')}</div></div>
</div>
      <div class="glass sec"><h3>PICTURE &amp; SOUND</h3>${S.map(([l, k, def, opts], i) => { const v = ls(K(k)) || def;
        return `<div class="row">${l}<div class="seg">${opts.map(([o, t]) => `<button data-s="${i}" data-o="${o}" class="${o === v ? 'on' : ''}">${t}</button>`).join('')}</div></div>`; }).join('')}
        <div class="row">Volume<input type="range" id="st-vol" min="0" max="1" step="0.05" value="${snd.master ?? 0.9}"></div></div>
      <div class="glass sec"><h3><span class="dev">LOADING LOG ${tip('What the loading did lately (start screen, stretches while riding, houses). Copy it and send it when something did not come.')}</span><button id="st-logcp">Copy</button></h3><pre id="st-log" style="max-height:260px;overflow:auto;font-size:11px;white-space:pre-wrap;opacity:.8;margin:0">${esc(loadLines().slice(-80).reverse().join('\n') || 'Nothing yet.')}</pre></div>
      <div class="glass sec"><h3>ACCOUNT</h3><div class="row"><span>Strava</span>${strava ? `<span>${esc(strava.name || 'signed in')}${cloud.ok ? ' · routes, rides and settings on all your devices' : ''}</span>` : '<button class="svb" id="st-sv">Sign in with Strava</button>'}</div></div>`;
    for (const b of body().querySelectorAll('[data-f]')) b.onclick = () => { const [, k, def, , lo, hi] = F[+b.dataset.f]; const v = Math.max(lo, Math.min(hi, +(ls(K(k)) || def) + +b.dataset.d)); if (k === 'ftp') { setFtp(v); ftpMsg = ''; } else ls(K(k), v); sendSet(); drawSet(); };
    const taken = 'Pick a day up to today that has no FTP yet.';
    $('fh-o').onclick = () => { ftpOpen = !ftpOpen; ftpMsg = ''; drawSet(); };
    // (change fires while a date is still being typed: only taken once the field is left)
    for (const e of body().querySelectorAll('[data-fd]')) e.onblur = () => { const was = e.dataset.fd, x = ftpLog().find(o => o.from === was); if (!x || !e.value || e.value === was) { e.value = was; return; }
      ftpMsg = putFtp(x.ftp, e.value, was) ? '' : taken; sendSet(); setTimeout(() => { if (view === 'set') drawSet(); }, 200); };
    for (const b of body().querySelectorAll('[data-fx]')) b.onclick = () => { dropFtp(b.dataset.fx); ftpMsg = ''; sendSet(); drawSet(); };
    if ($('fh-add')) $('fh-add').onclick = () => { const w = +$('fh-w').value; ftpMsg = !(w >= FTP_LO && w <= FTP_HI) ? `Watts from ${FTP_LO} to ${FTP_HI}.` : putFtp(w, $('fh-d').value) ? '' : taken; sendSet(); drawSet(); };
    for (const b of body().querySelectorAll('[data-s]')) b.onclick = () => { ls(K(S[+b.dataset.s][1]), b.dataset.o); sendSet(); drawSet(); };
    for (const b of body().querySelectorAll('[data-even]')) b.onclick = () => { ls(EVEN_KEY, b.dataset.even); sendSet(); drawSet(); };
    $('st-vol').oninput = e => { let o = {}; try { o = JSON.parse(ls(K('sound')) || '{}') || {}; } catch {} o.master = +e.target.value; ls(K('sound'), JSON.stringify(o)); };
    if ($('st-sv')) $('st-sv').onclick = signIn;
    $('st-logcp').onclick = async e => { try { await navigator.clipboard.writeText(loadLines().join('\n')); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Could not copy'; } };
  }
  const signIn = () => { top.location.href = '/strava/login?back=' + encodeURIComponent('/?home'); };
  function drawMe() {
    const me = strava ? (strava.name || 'You') : cloud.ok ? (cloud.user.name || 'You') : null;
    $('h-me').innerHTML = me ? `<button class="av" data-tab="set" title="${esc(me)}${cloud.ok ? ' · on all your devices' : ' · signed in with Strava'}">${esc(me[0].toUpperCase())}</button>` : '<button class="svb" id="h-sv"><span class="hide-s">Sign in with </span>Strava</button>';
    if ($('h-sv')) $('h-sv').onclick = signIn;
  }


  // back from Strava after allowing it to read your rides (the planner's "From Strava" asked): straight back to that list
  let svBack = false;
  if (new URLSearchParams(location.search).get('plan') === 'strava') {
    svBack = true; try { history.replaceState(null, '', location.pathname + location.search.replace(/&plan=strava\b|\bplan=strava&?/, '')); } catch {}
  }
  drawMe();
  // a link to a group (?group=CODE), or the group this tab was in (back from the ride to the start screen): straight into it
  { const t = q.get('friend');                // a friend link: kept until you are signed in, then used
    if (t) { G.pendingFriend(t); try { history.replaceState(null, '', location.pathname + '?home'); } catch {}
      G.api('/api/friendname?t=' + encodeURIComponent(t)).then(r => { if (r.ok && r.j) { frWho = r.j.name; if (FR && FR.out) drawFriends(true); } }); }
    frStart(); }
  { const c = (q.get('group') || '').toUpperCase(), cur = G.current(); if (G.codeOk(c)) grpOpen(c, false); else if (cur && G.codeOk(cur.code)) grpOpen(cur.code, false, true); }
  const tab0 = q.get('tab');
  show(svBack ? 'plan' : G.codeOk((q.get('group') || '').toUpperCase()) || q.get('friend') || tab0 === 'tog' ? 'tog' : VIEWS.includes(tab0) ? tab0 : 'start');
  pushRides().catch(() => {});            // rides of this browser to your other devices (also those ridden before signing in)
  // finished trainer rides not on Strava yet (say you signed in afterwards) go up from here too
  if (strava) uploadPending(rec => { try { const lr = JSON.parse(ls(K('lastride')) || 'null'); if (lr && lr.id === rec.id) { lr.strava = true; ls(K('lastride'), JSON.stringify(lr)); } } catch {} if (view === 'start') drawStart(); })
    .then(() => { try { const lr = JSON.parse(ls(K('lastride')) || 'null'); if (lr && !lr.strava && !lr.demo && view === 'start') { lr.demo = false; drawStart(); } } catch {} });
  addEventListener('ghr-cloud', () => { drawMe(); if (view === 'start' || view === 'rides') show(view, arg); });
  return done;
}
