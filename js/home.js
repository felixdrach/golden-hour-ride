// The start screen: shown before the ride is loaded, and it sets nothing going by itself. You pick a route, look at your
// rides, set yourself up (FTP, heart rate, weight), choose the trainer and strap, the picture and the sound: all of that is
// only noted. The ride is built when you press Set off (index.html waits for run() to answer). Planning a route builds one.
import * as store from './store.js';
import { cloud, rideSum, fetchRoute, forgetRoute } from './cloud.js';
import { WORKOUTS, expand, allRides } from './training.js';

const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const day = iso => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return `${h}:${String(m).padStart(2, '0')}`; };
const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch {} return null; };
const K = k => 'golden-hour-ride-' + k;

// whether the start screen comes first on this load: not after a reload in the middle of a ride, not for a link to a route
export function wanted() {
  const q = new URLSearchParams(location.search);
  if (q.has('scenery')) return false;
  try { const r = JSON.parse(sessionStorage.getItem(K('resume')) || 'null'); if (r && Date.now() - r.t < 120000) return false; } catch {}
  return q.has('home') || !q.has('course');
}

export async function run() {
  const q = new URLSearchParams(location.search);
  let LAST = null; try { LAST = JSON.parse(ls(K('last')) || 'null'); } catch {}
  let SAVED = []; try { SAVED = await Promise.race([store.listCourses(), new Promise((_, no) => setTimeout(no, 4000))]); } catch {}
  const BUNDLED = (window.RIDE_COURSE_LIST || []).filter(b => !b.vintage);
  const mine = SAVED.filter(c => !BUNDLED.some(b => b.id === c.id));
  const COURSES = [...BUNDLED.filter(b => b.default), ...mine.filter(c => c.fav), ...BUNDLED.filter(b => !b.default), ...mine.filter(c => !c.fav)]
    .map(c => { const s = SAVED.find(x => x.id === c.id && x.km); return s ? { ...c, km: s.km, climb: s.climb } : c; });
  for (const r of cloud.routes) if (!COURSES.some(c => c.id === r.id)) COURSES.push({ id: r.id, name: r.meta.name, km: r.meta.km, climb: r.meta.climb, away: true });
  const gone = cloud.gone || new Set();
  const CUR = COURSES.find(c => c.id === q.get('course')) || (LAST && COURSES.find(c => c.id === LAST.course && !c.away)) || COURSES.find(c => !c.away) || { id: 'valley', name: 'Valley' };
  const here = LAST && LAST.course === CUR.id && LAST.s > 100 && (!CUR.km || LAST.s < CUR.km * 1000 - 100) ? LAST.s : null;
  const devs = { trainer: null, hr: null };

  const css = document.createElement('style');
  css.textContent = `
  #home { position: fixed; inset: 0; z-index: 40; overflow: auto; color: #fff; font: 14px/1.35 system-ui, -apple-system, 'Segoe UI', sans-serif;
    background: radial-gradient(120% 80% at 70% 0%, #4a3423 0%, #1d1712 45%, #0e0c0a 100%); }
  #home .app { display: grid; grid-template-columns: 200px minmax(0,1fr) 300px; gap: 16px; padding: 16px; min-height: 100%; box-sizing: border-box; }
  #home .glass { background: rgba(255,255,255,.045); border: 1px solid rgba(255,255,255,.1); border-radius: 16px; }
  #home nav { padding: 14px 10px; display: flex; flex-direction: column; gap: 3px; position: sticky; top: 16px; height: calc(100vh - 32px); box-sizing: border-box; }
  #home .logo { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 15px; margin: 2px 6px 16px; }
  #home .logo img { width: 30px; height: 30px; border-radius: 8px; }
  #home nav button { all: unset; display: flex; gap: 10px; align-items: center; padding: 10px 12px; border-radius: 10px; color: #ddd; cursor: pointer; }
  #home nav button.on { background: rgba(255,207,143,.16); color: #ffcf8f; } #home nav .sp { flex: 1; }
  #home .me { display: flex; gap: 10px; align-items: center; padding: 10px; border-radius: 12px; background: rgba(255,255,255,.05); }
  #home .av { width: 32px; height: 32px; border-radius: 50%; background: linear-gradient(135deg,#8a9bb0,#4b5563); display: flex; align-items: center; justify-content: center; font-weight: 600; flex: none; }
  #home .me small { display: block; font-size: 11px; color: #fc6b2c; } #home button.svb { all: unset; cursor: pointer; font-size: 13px; color: #fff; background: #fc4c02; padding: 8px 12px; border-radius: 9px; font-weight: 600; }
  #home main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  #home .hero { display: flex; gap: 18px; padding: 16px; align-items: center; }
  #home .hero .tx { flex: 1; min-width: 0; } #home .hero h2 { margin: 2px 0 4px; font-weight: 500; font-size: 22px; }
  #home .k { font-size: 11px; letter-spacing: .14em; color: #ffcf8f; } #home .meta { font-size: 13px; opacity: .75; margin-bottom: 12px; }
  #home .btns { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  #home .b { all: unset; box-sizing: border-box; font-size: 14px; color: #fff; padding: 11px 16px; border-radius: 12px; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.2); cursor: pointer; text-align: center; }
  #home .b.go { background: #ffcf8f; color: #1b140c; border-color: #ffcf8f; font-weight: 600; font-size: 15px; padding: 12px 22px; }
  #home .b input { all: unset; width: 44px; text-align: right; border-bottom: 1px solid rgba(255,255,255,.4); }
  #home h3 { margin: 0 0 10px; font-size: 12px; letter-spacing: .14em; font-weight: 600; opacity: .9; display: flex; justify-content: space-between; gap: 10px; }
  #home h3 em { font-style: normal; letter-spacing: 0; font-weight: 500; color: #ffcf8f; } #home h3 button { all: unset; cursor: pointer; color: #ffcf8f; letter-spacing: 0; font-weight: 500; }
  #home .sec { padding: 14px 16px; }
  #home .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 12px; }
  #home .tile { all: unset; box-sizing: border-box; position: relative; background: rgba(255,255,255,.05); border-radius: 12px; padding: 8px; font-size: 12px; cursor: pointer; min-width: 0; }
  #home .tile.cur { outline: 2px solid #ffcf8f; } #home .tile svg { display: block; width: 100%; height: auto; }
  #home .tile .m:empty { height: 80px; border-radius: 10px; background: rgba(255,255,255,.04); }
  #home .tile b { display: block; font-size: 13px; font-weight: 500; margin: 6px 0 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #home .tile span { opacity: .7; } #home .tile.new { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; border: 1px dashed rgba(255,207,143,.5); color: #ffcf8f; font-size: 13px; min-height: 120px; }
  #home .tile .del { position: absolute; top: 12px; right: 12px; width: 28px; height: 28px; border-radius: 8px; background: rgba(0,0,0,.55); text-align: center; line-height: 28px; font-size: 13px; opacity: .85; }
  #home .tile .del.sure { width: auto; padding: 0 10px; background: #c0392b; opacity: 1; font-weight: 600; }
  #home .tile .del:hover { opacity: 1; }
  #home table { width: 100%; border-collapse: collapse; font-size: 13px; } #home td { padding: 7px 6px; border-top: 1px solid rgba(255,255,255,.07); white-space: nowrap; }
  #home td.m { opacity: .7; max-width: 220px; overflow: hidden; text-overflow: ellipsis; } #home td.sv { color: #fc4c02; font-weight: 700; }
  #home aside { display: flex; flex-direction: column; gap: 14px; }
  #home .row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 0; border-top: 1px solid rgba(255,255,255,.07); font-size: 13px; flex-wrap: wrap; }
  #home .row:first-of-type { border-top: 0; }
  #home .pill { all: unset; cursor: pointer; font-size: 12px; padding: 7px 10px; border-radius: 9px; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.16); }
  #home .pill.ok { border-color: #53d17a; color: #9be7b0; }
  #home .seg { display: flex; flex-wrap: wrap; gap: 4px; justify-content: flex-end; }
  #home .seg button { all: unset; cursor: pointer; font-size: 12px; padding: 6px 9px; border-radius: 8px; background: rgba(255,255,255,.06); }
  #home .seg button.on { background: #ffcf8f; color: #1b140c; font-weight: 600; }
  #home input[type=range] { accent-color: #ffcf8f; width: 150px; }
  #home .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 7px; }
  #home .num { display: flex; gap: 6px; align-items: center; } #home .num b { min-width: 60px; text-align: center; font-weight: 500; }
  #home .num button { all: unset; cursor: pointer; width: 32px; height: 32px; border-radius: 9px; background: rgba(255,255,255,.08); text-align: center; line-height: 32px; font-size: 17px; }
  #home .note { font-size: 11px; opacity: .6; margin-top: 6px; }
  #home .wo { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
  #home .wo .tile small { display: block; opacity: .6; margin-top: 3px; white-space: normal; }
  #home .wgroup { margin: 14px 0 8px; font-size: 11px; letter-spacing: .12em; opacity: .6; } #home .wgroup:first-child { margin-top: 0; }
  #home .empty { opacity: .6; font-size: 13px; padding: 6px 0; }
  #home .tabbar, #home .mtop { display: none; }
  #home [data-view]:not(.show) { display: none !important; }
  @media (max-width: 900px) {
    #home .app { grid-template-columns: 1fr; padding: 12px 10px 86px; gap: 12px; }
    #home nav { display: none; } #home aside { display: contents; } #home aside > * { order: 5; }
    #home .hero { flex-direction: column; align-items: stretch; } #home .hero .rmap { display: none; }
    #home .hide-s { display: none; }
    #home .tabbar { display: flex; position: fixed; left: 0; right: 0; bottom: 0; justify-content: space-around; padding: 8px 4px calc(10px + env(safe-area-inset-bottom));
      background: #14110e; border-top: 1px solid rgba(255,255,255,.12); z-index: 2; }
    #home .tabbar button { all: unset; cursor: pointer; font-size: 11px; text-align: center; opacity: .75; min-width: 56px; } #home .tabbar button.on { color: #ffcf8f; opacity: 1; }
    #home .tabbar b { display: block; font-size: 19px; font-weight: 400; }
    #home .mtop { display: flex; align-items: center; gap: 10px; }
  }`;
  document.head.append(css);

  const home = document.createElement('div'); home.id = 'home';
  const VIEWS = [['start', '⌂', 'Start'], ['routes', '🗺', 'Routes'], ['rides', '📈', 'Rides'], ['train', '⚡', 'Training'], ['set', '⚙', 'Settings']];
  home.innerHTML = `<div class="app">
    <nav class="glass"><div class="logo"><img src="assets/icons/icon-192.png" alt="">Golden Hour Ride</div>
      ${VIEWS.map(([id, ic, l]) => `<button data-go="${id}">${ic} ${l}</button>`).join('')}<div class="sp"></div><div class="me" id="h-me"></div></nav>
    <main>
      <div class="mtop"><div class="logo" style="margin:0;flex:1"><img src="assets/icons/icon-192.png" alt="">Golden Hour Ride</div><div id="h-mtop"></div></div>
      <div class="glass hero" data-view="start train" id="h-hero"></div>
      <div class="glass sec" data-view="plan"><h3>PLAN A ROUTE</h3><div id="h-planner"></div></div>
      <div class="glass sec" data-view="start routes"><h3>MY ROUTES <button data-go="routes" id="h-all">all ›</button></h3><div class="tiles" id="h-routes"></div></div>
      <div class="glass sec" data-view="train"><h3>WORKOUTS <em>the trainer holds the power (ERG)</em></h3><div id="h-wo"></div></div>
      <div class="glass sec" data-view="start rides"><h3>RECENT RIDES <em id="h-week"></em></h3><div id="h-rides"></div></div>
    </main>
    <aside data-view="start set">
      <div class="glass sec"><h3>YOU</h3><div id="h-you"></div></div>
      <div class="glass sec"><h3>DEVICES</h3><div id="h-dev"></div></div>
      <div class="glass sec"><h3>PICTURE &amp; SOUND</h3><div id="h-view"></div></div>
    </aside></div>
    <div class="tabbar">${VIEWS.map(([id, ic, l]) => `<button data-go="${id}"><b>${ic}</b>${l}</button>`).join('')}</div>`;
  document.body.append(home); document.body.classList.add('home');
  for (const ev of ['keydown', 'keyup', 'keypress']) home.addEventListener(ev, e => e.stopPropagation());
  const $ = id => document.getElementById(id);

  let view = 'start', workout = null, resolve, planner = null;
  const done = new Promise(r => { resolve = r; });
  const show = v => {
    if (planner && v !== 'plan') { planner.togglePlanner({}); }
    view = v;
    for (const el of home.querySelectorAll('[data-view]')) el.classList.toggle('show', el.dataset.view.split(' ').includes(v));
    for (const b of home.querySelectorAll('[data-go]')) b.classList.toggle('on', b.dataset.go === v || (v === 'plan' && b.dataset.go === 'routes'));
    $('h-all').hidden = v === 'routes';
    drawHero(); drawRoutes(); drawRides(); home.scrollTop = 0;
  };
  home.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) show(g.dataset.go); });

  /* ---- set off: the button that starts the ride ---- */
  const go = (s, extra = {}) => { home.remove(); css.remove(); document.body.classList.remove('home'); resolve({ s, workout, trainer: devs.trainer, hr: devs.hr, ...extra }); };
  function drawHero() {
    const demoW = +(ls(K('demo-w')) || 180), wo = workout && WORKOUTS.find(w => w.id === workout);
    $('h-hero').innerHTML = `<div class="rmap" id="h-heromap" style="width:230px;flex:none"></div><div class="tx"><div class="k">${here ? 'RIDE ON' : 'YOUR ROUTE'}</div>
      <h2>${esc(CUR.name)}</h2><div class="meta">${CUR.km ? (+CUR.km).toFixed(1) + ' km' : ''}${CUR.climb ? ' · ' + Math.round(CUR.climb) + ' m up' : ''}${here ? ` · last time at km ${(here / 1000).toFixed(1)}` : ''}${wo ? ` · with <b style="color:#ffcf8f">${esc(wo.name)}</b>` : ''}</div>
      <div class="btns"><button class="b go" id="h-go">▶ ${here ? 'Ride on' : 'Set off'}</button>${here ? '<button class="b" id="h-fresh">From the start</button>' : ''}
      ${view === 'train' ? '' : `<button class="b" data-go="train">⚡ ${wo ? 'Other workout…' : 'With a workout…'}</button>`}${wo ? '<button class="b" id="h-nowo">No workout</button>' : ''}
      <span class="b" id="h-demo">Demo at <input id="h-demow" type="number" min="50" max="600" step="10" value="${demoW}"> W</span></div></div>
      <div class="rmap hide-s" id="h-heroprof" style="width:240px;flex:none"></div>`;
    $('h-go').onclick = () => go(here);
    if (here) $('h-fresh').onclick = () => go(null);
    if (wo) $('h-nowo').onclick = () => { workout = null; drawHero(); drawWorkouts(); };
    $('h-demow').onclick = e => e.stopPropagation();
    $('h-demo').onclick = () => { const w = Math.max(50, Math.min(600, +$('h-demow').value || 180)); ls(K('demo-w'), w); go(here, { demo: w }); };
    thumb(CUR.id).then(t => { if (t && $('h-heromap')) { $('h-heromap').innerHTML = mapSvg(t, 230, 120); $('h-heroprof').innerHTML = profSvg(t, 240, 64); } });
  }

  /* ---- route pictures: the line and the heights, worked out once and kept ---- */
  async function thumb(id) {
    try { const c = JSON.parse(ls(K('thumb2-' + id)) || 'null'); if (c) return c; } catch {}
    const r = await store.getCourse(id).catch(() => null), road = r && r.course && r.course.road;
    if (!road || road.length < 4) return null;
    const step = Math.max(1, Math.floor(road.length / 80)), pts = [], el = [];
    for (let i = 0; i < road.length; i += step) { pts.push([Math.round(road[i][0]), Math.round(road[i][2])]); el.push(Math.round(road[i][1])); }
    const t = { pts, el }; ls(K('thumb2-' + id), JSON.stringify(t)); return t;
  }
  function mapSvg(t, w, h) {
    const xs = t.pts.map(p => p[0]), zs = t.pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const sc = Math.min((w - 16) / Math.max(1, x1 - x0), (h - 16) / Math.max(1, z1 - z0)), ox = (w - (x1 - x0) * sc) / 2, oz = (h - (z1 - z0) * sc) / 2;
    const P = ([x, z]) => [(ox + (x - x0) * sc).toFixed(1), (oz + (z - z0) * sc).toFixed(1)];
    return `<svg viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" rx="10" fill="#26332a"/><path d="M${t.pts.map(p => P(p).join(',')).join(' L')}" fill="none" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/>
      <circle cx="${P(t.pts[0])[0]}" cy="${P(t.pts[0])[1]}" r="4" fill="#ffcf8f"/></svg>`;
  }
  function profSvg(t, w, h) {
    const lo = Math.min(...t.el), hi = Math.max(lo + 20, ...t.el), n = t.el.length - 1;
    const d = `M0,${h} ` + t.el.map((e, i) => `L${(i / n * w).toFixed(1)},${(h - 2 - (e - lo) / (hi - lo) * (h - 6)).toFixed(1)}`).join(' ') + ` L${w},${h} Z`;
    return `<svg viewBox="0 0 ${w} ${h}"><path d="${d}" fill="#ffcf8f" fill-opacity=".32" stroke="#ffcf8f" stroke-width="1.2"/></svg>`;
  }
  // a tap picks the route for Set off (a route from another device is built here first); the bin deletes your own routes
  function drawRoutes() {
    const box = $('h-routes'), list = COURSES.filter(c => !gone.has(c.id)).slice(0, view === 'routes' ? 99 : 4);
    box.innerHTML = list.map(c => `<button class="tile${c.id === CUR.id ? ' cur' : ''}" data-c="${esc(c.id)}"><div class="m"></div><div class="p"></div><b>${esc(c.name)}</b>
      <span>${c.km ? (+c.km).toFixed(1) + ' km' : ''}${c.climb ? ' · ' + Math.round(c.climb) + ' m' : ''}${c.away ? ' · ☁ from another device' : ''}</span>
      ${BUNDLED.some(b => b.id === c.id) ? '' : '<span class="del" title="Delete this route">🗑</span>'}</button>`).join('') +
      `<button class="tile new" data-go="plan"><div style="font-size:26px">＋</div>Plan a route<span style="opacity:.7;color:#fff">or open a GPX file</span></button>`;
    for (const el of box.querySelectorAll('[data-c]')) {
      const c = COURSES.find(x => x.id === el.dataset.c), del = el.querySelector('.del');
      if (del) del.onclick = async e => {
        e.stopPropagation();
        if (!del.classList.contains('sure')) { del.classList.add('sure'); del.textContent = 'Delete?'; setTimeout(() => { if (del.isConnected) { del.classList.remove('sure'); del.textContent = '🗑'; } }, 4000); return; }
        if (!c.away) await store.deleteCourse(c.id).catch(() => {});
        await forgetRoute(c.id); gone.add(c.id);
        if (c.id === CUR.id) { location.href = '?home'; return; }
        drawRoutes();
      };
      el.onclick = async () => {
        if (c.id === CUR.id) { show('start'); return; }
        if (c.away) {
          if (el.dataset.busy) return; el.dataset.busy = '1'; const sp = el.querySelector('span');
          try { await fetchRoute(c.id, t => { sp.textContent = String(t).slice(0, 60); }); }
          catch (err) { sp.textContent = 'Could not build it: ' + err.message; delete el.dataset.busy; return; }
        }
        location.href = '?home&course=' + encodeURIComponent(c.id);
      };
      if (!c.away) thumb(c.id).then(t => { if (t) { el.querySelector('.m').innerHTML = mapSvg(t, 168, 80); el.querySelector('.p').innerHTML = profSvg(t, 168, 22); } });
    }
    if (view === 'plan' && !planner) import('./planner.js').then(p => { if (view !== 'plan' || planner) return; planner = p;
      p.togglePlanner({ embed: $('h-planner'), onClose: () => { planner = null; if (view === 'plan') show('routes'); } }); });
  }

  /* ---- rides: this browser's, and those from your other devices ---- */
  async function drawRides() {
    const local = (await allRides().catch(() => [])).filter(r => r.samples && r.samples.t.length >= 30).map(r => ({ ...rideSum(r), here: true }));
    const list = [...local, ...cloud.rides.filter(c => !local.some(l => l.id === c.id))].filter(x => x && x.secs).sort((a, b) => a.id < b.id ? 1 : -1);
    const wk = list.filter(r => new Date(r.id) > Date.now() - 7 * 864e5);
    $('h-week').textContent = wk.length ? `This week: ${wk.length} ride${wk.length > 1 ? 's' : ''} · ${wk.reduce((a, x) => a + x.km, 0).toFixed(0)} km · ${clock(wk.reduce((a, x) => a + x.secs, 0))} h · ${Math.round(wk.reduce((a, x) => a + x.up, 0))} m up` : '';
    const rows = list.slice(0, view === 'rides' ? 80 : 5).map(x => `<tr><td>${day(x.id)}</td><td class="m">${esc((COURSES.find(c => c.id === x.course) || {}).name || x.name || x.course)}${x.demo ? ' <span style="opacity:.6">· demo</span>' : ''}</td>
      <td>${clock(x.secs)}</td><td>${x.km.toFixed(1)} km</td><td class="m hide-s">${Math.round(x.up)} m</td><td class="hide-s">${Math.round(x.pw)} W</td>
      <td class="hide-s" style="color:#ff8a80">${x.hr ? '♥ ' + Math.round(x.hr) : ''}</td><td class="sv">${x.strava ? '✓ Strava' : x.here ? '' : '<span style="opacity:.6;color:#fff;font-weight:400">☁</span>'}</td></tr>`).join('');
    $('h-rides').innerHTML = rows ? `<table>${rows}</table>` : '<div class="empty">Your rides show up here once you have ridden.</div>';
  }

  /* ---- workouts, in groups: picking one only notes it for Set off ---- */
  function drawWorkouts() {
    const FTP = +(ls(K('ftp')) || 250), groups = [...new Set(WORKOUTS.map(w => w.group || 'Workouts'))];
    $('h-wo').innerHTML = groups.map(g => `<div class="wgroup">${esc(g.toUpperCase())}</div><div class="wo">` + WORKOUTS.filter(w => (w.group || 'Workouts') === g).map(w => {
      const steps = expand(w), T = steps.reduce((a, s) => a + s[0], 0); let x = 0;
      const bars = steps.map(([d, f]) => { const bw = d / T * 220, bh = Math.min(1.5, f) / 1.5 * 40, c = f >= 1.05 ? '#ff7b54' : f >= 0.88 ? '#ffb347' : f >= 0.7 ? '#53d17a' : '#5aa9ff';
        const r = `<rect x="${x.toFixed(1)}" y="${(42 - bh).toFixed(1)}" width="${Math.max(0.6, bw - 0.3).toFixed(1)}" height="${bh.toFixed(1)}" fill="${c}" opacity=".8"/>`; x += bw; return r; }).join('');
      return `<button class="tile${w.id === workout ? ' cur' : ''}" data-w="${w.id}"><svg viewBox="0 0 220 42" preserveAspectRatio="none">${bars}</svg><b>${esc(w.name)}</b>
        <span>${Math.round(T / 60)} min${w.test ? '' : ` · at FTP ${FTP} W`}</span>${w.about ? `<small>${esc(w.about)}</small>` : ''}</button>`;
    }).join('') + '</div>').join('');
    for (const el of $('h-wo').querySelectorAll('[data-w]')) el.onclick = () => { workout = workout === el.dataset.w ? null : el.dataset.w; drawWorkouts(); drawHero(); };
  }

  /* ---- you ---- */
  function drawYou() {
    const F = [['FTP', 'ftp', 250, 5, 80, 500, 'W'], ['Max HR', 'hrmax', 185, 1, 120, 230, 'bpm'], ['Weight (with bike)', 'mass', 80, 1, 40, 200, 'kg']];
    $('h-you').innerHTML = F.map(([l, k, def, d, lo, hi, u], i) => `<div class="row">${l}<div class="num"><button data-f="${i}" data-d="-${d}">−</button><b>${+(ls(K(k)) || def)} ${u}</b><button data-f="${i}" data-d="${d}">+</button></div></div>`).join('');
    for (const b of $('h-you').querySelectorAll('[data-f]')) b.onclick = () => {
      const [, k, def, , lo, hi] = F[+b.dataset.f]; ls(K(k), Math.max(lo, Math.min(hi, +(ls(K(k)) || def) + +b.dataset.d))); drawYou(); drawWorkouts();
    };
  }

  /* ---- devices: picked here (the browser needs the tap), joined once the ride is up ---- */
  let strava = null; try { strava = JSON.parse(ls(K('strava')) || 'null'); } catch {}
  async function remembered(key) {
    if (!navigator.bluetooth || !navigator.bluetooth.getDevices) return null;
    let id = ls(key); try { id = JSON.parse(id).id || id; } catch {}
    try { return (await navigator.bluetooth.getDevices()).find(d => d.id === id) || null; } catch { return null; }
  }
  async function drawDevices() {
    const [kt, kh] = await Promise.all([remembered(K('trainer')), remembered(K('sensor'))]);
    const row = (name, dev, known, id) => `<div class="row"><span><span class="dot" style="background:${dev || known ? '#53d17a' : '#777'}"></span>${name}</span>
      <button class="pill${dev || known ? ' ok' : ''}" data-dev="${id}">${dev ? '✓ ' + esc(dev.name || 'picked') : known ? esc(known.name || 'known') + ' · joins by itself' : 'Choose…'}</button></div>`;
    $('h-dev').innerHTML = row('Trainer', devs.trainer, kt, 'trainer') + row('Heart rate / cadence', devs.hr, kh, 'hr') +
      `<div class="row"><span><span class="dot" style="background:${strava ? '#fc4c02' : '#777'}"></span>Strava</span>${strava ? `<span style="opacity:.8">${esc(strava.name || 'signed in')}</span>` : '<button class="svb" id="h-sv2">Sign in</button>'}</div>
      <div class="note">${navigator.bluetooth ? 'Trainer and strap are joined when you set off.' : 'Bluetooth needs Chrome or Edge (on the iPhone: the Bluefy browser).'}</div>`;
    for (const b of $('h-dev').querySelectorAll('[data-dev]')) b.onclick = async () => {
      if (!navigator.bluetooth) return;
      const which = b.dataset.dev, FTMS = '00001826-0000-1000-8000-00805f9b34fb';
      try {
        devs[which] = await navigator.bluetooth.requestDevice(which === 'trainer'
          ? { filters: [{ services: ['cycling_power'] }, { services: [FTMS] }], optionalServices: ['cycling_power', FTMS] }
          : { filters: [{ services: ['heart_rate'] }, { services: ['cycling_speed_and_cadence'] }], optionalServices: ['heart_rate', 'cycling_speed_and_cadence'] });
      } catch {}
      drawDevices();
    };
    const me = strava ? (strava.name || 'You') : cloud.ok ? (cloud.user.name || 'You') : null;
    const sv = () => { location.href = '/strava/login?back=' + encodeURIComponent(location.pathname + location.search); };
    $('h-me').innerHTML = me ? `<div class="av">${esc(me[0].toUpperCase())}</div><div>${esc(me)}<small>${cloud.ok ? 'on all your devices' : 'signed in with Strava'}</small></div>` : '<button class="svb" id="h-sv">Sign in with Strava</button>';
    $('h-mtop').innerHTML = me ? `<div class="av">${esc(me[0].toUpperCase())}</div>` : '<button class="svb" id="h-sv3">Strava</button>';
    for (const id of ['h-sv', 'h-sv2', 'h-sv3']) if ($(id)) $(id).onclick = sv;
  }

  /* ---- picture and sound: kept for the ride, nothing is rebuilt ---- */
  function drawView() {
    const coarse = matchMedia('(pointer: coarse)').matches;
    const S = [['Picture detail', 'quality', coarse ? 'medium' : 'high', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]],
      ['Weather', 'weather', 'day', [['day', 'Day'], ['golden', 'Golden hour'], ['overcast', 'Overcast'], ['rain', 'Rain'], ['mist', 'Mist'], ['starry', 'Night']]],
      ['Season', 'season', 'summer', [['spring', 'Spring'], ['summer', 'Summer'], ['autumn', 'Autumn'], ['winter', 'Winter']]]];
    let snd = {}; try { snd = JSON.parse(ls(K('sound')) || '{}') || {}; } catch {}
    $('h-view').innerHTML = S.map(([l, k, def, opts], i) => { const v = ls(K(k)) || def;
      return `<div class="row">${l}<div class="seg">${opts.map(([o, t]) => `<button data-s="${i}" data-o="${o}" class="${o === v ? 'on' : ''}">${t}</button>`).join('')}</div></div>`; }).join('') +
      `<div class="row">Volume<input type="range" id="h-vol" min="0" max="1" step="0.05" value="${snd.master ?? 0.9}"></div>`;
    for (const b of $('h-view').querySelectorAll('[data-s]')) b.onclick = () => { ls(K(S[+b.dataset.s][1]), b.dataset.o); drawView(); };
    $('h-vol').oninput = e => { let o = {}; try { o = JSON.parse(ls(K('sound')) || '{}') || {}; } catch {} o.master = +e.target.value; ls(K('sound'), JSON.stringify(o)); };
  }

  drawYou(); drawDevices(); drawView(); drawWorkouts(); show('start');
  addEventListener('ghr-cloud', () => { drawRides(); drawDevices(); });
  return done;
}
