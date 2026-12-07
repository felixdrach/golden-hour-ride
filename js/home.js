// The start screen: what comes before the ride. Ride on (the route and spot of last time), your routes, your rides,
// the workouts, and the settings you would otherwise only reach while riding: you, your devices, the view and sound.
// It lies over the ride (the road is drawn blurred behind it) and goes once you set off; Ride → Start screen brings it back.
import * as store from './store.js';
import { extras } from './hovermenu.js';

const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const day = iso => new Date(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}:${String(m).padStart(2, '0')}` : `0:${String(m).padStart(2, '0')}`; };

export async function init(ctx) {
  const { st, $, COURSE, COURSE_INFO, COURSES, LAST, START, LEN, CLOUD } = ctx;
  const cloud = CLOUD ? CLOUD.cloud : { ok: false, rides: [], routes: [] };
  const OPEN_KEY = 'golden-hour-ride-home';
  const css = document.createElement('style');
  css.textContent = `
  #home { position: fixed; inset: 0; z-index: 18; overflow: auto; color: #fff; background: rgba(10,9,8,.45); backdrop-filter: blur(14px) brightness(.6); -webkit-backdrop-filter: blur(14px) brightness(.6); }
  body.home #ctl, body.home #rbar, body.home #minimap, body.home #minimap-open, body.home #refine, body.home #startcard, body.home #hud, body.home .tpanel { visibility: hidden; }
  #home .app { display: grid; grid-template-columns: 200px minmax(0,1fr) 300px; gap: 16px; padding: 16px; min-height: 100%; box-sizing: border-box; }
  #home .glass { background: rgba(18,15,12,.62); border: 1px solid rgba(255,255,255,.12); border-radius: 16px; }
  #home nav { padding: 14px 10px; display: flex; flex-direction: column; gap: 3px; position: sticky; top: 16px; height: calc(100vh - 32px); box-sizing: border-box; }
  #home .logo { display: flex; align-items: center; gap: 10px; font-weight: 600; font-size: 15px; margin: 2px 6px 16px; }
  #home .logo img { width: 30px; height: 30px; border-radius: 8px; }
  #home nav button { all: unset; display: flex; gap: 10px; align-items: center; padding: 10px 12px; border-radius: 10px; font-size: 14px; color: #ddd; cursor: pointer; }
  #home nav button.on { background: rgba(255,207,143,.16); color: #ffcf8f; }
  #home nav .sp { flex: 1; }
  #home .me { display: flex; gap: 10px; align-items: center; padding: 10px; border-radius: 12px; background: rgba(255,255,255,.05); font-size: 14px; }
  #home .av { width: 32px; height: 32px; border-radius: 50%; background: linear-gradient(135deg,#8a9bb0,#4b5563); display: flex; align-items: center; justify-content: center; font-weight: 600; flex: none; }
  #home .me small { display: block; font-size: 11px; color: #fc6b2c; } #home .me button.sv { all: unset; cursor: pointer; font-size: 12px; color: #fff; background: #fc4c02; padding: 6px 10px; border-radius: 8px; }
  #home main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
  #home .hero { display: flex; gap: 18px; padding: 16px; align-items: center; }
  #home .hero .tx { flex: 1; min-width: 0; } #home .hero h2 { margin: 2px 0 4px; font-weight: 500; font-size: 22px; }
  #home .k { font-size: 11px; letter-spacing: .14em; color: #ffcf8f; } #home .meta { font-size: 13px; opacity: .75; margin-bottom: 12px; }
  #home .btns { display: flex; gap: 8px; flex-wrap: wrap; }
  #home .b { all: unset; box-sizing: border-box; font-size: 14px; color: #fff; padding: 11px 16px; border-radius: 12px; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.2); cursor: pointer; text-align: center; }
  #home .b.go { background: #ffcf8f; color: #1b140c; border-color: #ffcf8f; font-weight: 600; font-size: 15px; padding: 12px 22px; }
  #home h3 { margin: 0 0 10px; font-size: 12px; letter-spacing: .14em; font-weight: 600; opacity: .9; display: flex; justify-content: space-between; gap: 10px; }
  #home h3 em { font-style: normal; letter-spacing: 0; font-weight: 500; color: #ffcf8f; } #home h3 button { all: unset; cursor: pointer; color: #ffcf8f; letter-spacing: 0; font-weight: 500; }
  #home .sec { padding: 14px 16px; }
  #home .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 12px; }
  #home .tile { all: unset; box-sizing: border-box; background: rgba(255,255,255,.05); border-radius: 12px; padding: 8px; font-size: 12px; cursor: pointer; min-width: 0; }
  #home .tile.cur { outline: 2px solid #ffcf8f; } #home .tile svg { display: block; width: 100%; height: auto; }
  #home .tile b { display: block; font-size: 13px; font-weight: 500; margin: 6px 0 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  #home .tile span { opacity: .7; } #home .tile.new { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; border: 1px dashed rgba(255,207,143,.5); color: #ffcf8f; font-size: 13px; min-height: 120px; }
  #home table { width: 100%; border-collapse: collapse; font-size: 13px; } #home td { padding: 7px 6px; border-top: 1px solid rgba(255,255,255,.07); white-space: nowrap; }
  #home td.m { opacity: .7; max-width: 220px; overflow: hidden; text-overflow: ellipsis; } #home td.sv { color: #fc4c02; font-weight: 700; } #home td button { all: unset; cursor: pointer; font-size: 12px; padding: 4px 8px; border-radius: 7px; background: rgba(255,255,255,.08); }
  #home aside { display: flex; flex-direction: column; gap: 14px; }
  #home .row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 8px 0; border-top: 1px solid rgba(255,255,255,.07); font-size: 13px; flex-wrap: wrap; }
  #home .row:first-of-type { border-top: 0; } #home .row > .hpop, #home .row > #radiopop, #home .row > #trafficpop { flex-basis: 100%; }
  #home .pill { all: unset; cursor: pointer; font-size: 12px; padding: 7px 10px; border-radius: 9px; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.16); max-width: 170px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #home .dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 7px; }
  #home .num { display: flex; gap: 6px; align-items: center; } #home .num b { min-width: 60px; text-align: center; font-weight: 500; }
  #home .num button { all: unset; cursor: pointer; width: 32px; height: 32px; border-radius: 9px; background: rgba(255,255,255,.08); text-align: center; line-height: 32px; font-size: 17px; }
  #home .wo { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
  #home .empty { opacity: .6; font-size: 13px; padding: 6px 0; }
  #home .tabbar { display: none; }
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
    #home .mtop { display: flex !important; }
  }
  #home .mtop { display: none; align-items: center; gap: 10px; }`;
  document.head.append(css);

  const home = document.createElement('div'); home.id = 'home'; home.hidden = true;
  const VIEWS = [['start', '⌂', 'Start'], ['routes', '🗺', 'Routes'], ['rides', '📈', 'Rides'], ['train', '⚡', 'Training'], ['set', '⚙', 'Settings']];
  home.innerHTML = `<div class="app">
    <nav class="glass"><div class="logo"><img src="assets/icons/icon-192.png" alt="">Golden Hour Ride</div>
      ${VIEWS.map(([id, ic, l]) => `<button data-go="${id}">${ic} ${l}</button>`).join('')}<div class="sp"></div><div class="me" id="h-me"></div></nav>
    <main>
      <div class="mtop"><div class="logo" style="margin:0;flex:1"><img src="assets/icons/icon-192.png" alt="">Golden Hour Ride</div><div class="av" id="h-av">?</div></div>
      <div class="glass hero" data-view="start" id="h-hero"></div>
      <div class="glass sec" data-view="start routes"><h3>MY ROUTES <button data-go="routes" class="hide-routes">all ›</button></h3><div class="tiles" id="h-routes"></div></div>
      <div class="glass sec" data-view="start rides"><h3>RECENT RIDES <em id="h-week"></em></h3><div id="h-rides"></div></div>
      <div class="glass sec" data-view="train"><h3>WORKOUTS <em>the trainer holds the power (ERG)</em></h3><div class="wo" id="h-wo"></div></div>
    </main>
    <aside data-view="start set">
      <div class="glass sec"><h3>YOU</h3><div id="h-you"></div></div>
      <div class="glass sec"><h3>DEVICES</h3><div id="h-dev"></div></div>
      <div class="glass sec"><h3>VIEW &amp; SOUND</h3><div id="h-view"></div></div>
    </aside></div>
    <div class="tabbar">${VIEWS.map(([id, ic, l]) => `<button data-go="${id}"><b>${ic}</b>${l}</button>`).join('')}</div>`;
  document.body.append(home);

  let view = 'start';
  const show = v => {
    view = v;
    for (const el of home.querySelectorAll('[data-view]')) el.classList.toggle('show', el.dataset.view.split(' ').includes(v));
    for (const b of home.querySelectorAll('[data-go]')) b.classList.toggle('on', b.dataset.go === v);
    const all = home.querySelector('.hide-routes'); if (all) all.hidden = v === 'routes';
    if (v === 'routes' || v === 'start') drawRoutes(); if (v === 'rides' || v === 'start') drawRides();
    home.scrollTop = 0;
  };
  home.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) show(g.dataset.go); });

  const open = () => { home.hidden = false; document.body.classList.add('home'); st.hold = true; try { sessionStorage.setItem(OPEN_KEY, '1'); } catch {} refresh(); show(view); };
  const close = () => { home.hidden = true; document.body.classList.remove('home'); try { sessionStorage.removeItem(OPEN_KEY); } catch {}
    if (!document.getElementById('startcard')) st.hold = false; };
  st.openHome = open;

  /* ---- ride on: this course, from the spot of last time or from the start ---- */
  const here = LAST && LAST.course === COURSE && LAST.s > 100 && LAST.s < LEN - 100 ? LAST.s : null;
  const setOff = from => { if (from != null) { st.s = from; st.dist = 0; } close(); };
  function drawHero() {
    const lastRide = LAST && LAST.course === COURSE;
    $('h-hero').innerHTML = `<div class="rmap" id="h-heromap" style="width:230px;flex:none"></div><div class="tx"><div class="k">${lastRide ? 'RIDE ON' : 'THIS ROUTE'}</div>
      <h2>${esc(COURSE_INFO.name)}</h2><div class="meta">${COURSE_INFO.km ? COURSE_INFO.km.toFixed(1) + ' km' : ''}${COURSE_INFO.climb ? ' · ' + Math.round(COURSE_INFO.climb) + ' m up' : ''}${here ? ` · last time at km ${(here / 1000).toFixed(1)}` : ''}</div>
      <div class="btns"><button class="b go" id="h-go">▶ ${here ? 'Ride on' : 'Set off'}</button>${here ? '<button class="b" id="h-fresh">From the start</button>' : ''}
      <button class="b" data-go="train">⚡ With a workout…</button><button class="b" id="h-demo">Demo (${+(localStorage.getItem('golden-hour-ride-demo-w') || 180)} W)</button></div></div>
      <div class="rmap" id="h-heroprof" style="width:260px;flex:none"></div>`;
    $('h-go').onclick = () => setOff(here);
    if (here) $('h-fresh').onclick = () => setOff(START);
    $('h-demo').onclick = () => { setOff(here); const d = $('sc-demo'); if (d) d.click(); };
    thumb(COURSE).then(t => { if (!t) return; $('h-heromap').innerHTML = mapSvg(t, 230, 120); $('h-heroprof').innerHTML = profSvg(t, 260, 64); });
  }

  /* ---- route pictures: the line and the heights, worked out once and kept ---- */
  const TH_KEY = id => 'golden-hour-ride-thumb2-' + id;
  async function thumb(id) {
    try { const c = JSON.parse(localStorage.getItem(TH_KEY(id)) || 'null'); if (c) return c; } catch {}
    let road = null;
    if (window.RIDE_COURSES && window.RIDE_COURSES[id] && window.RIDE_COURSES[id].road) road = window.RIDE_COURSES[id].road;
    else { const r = await store.getCourse(id).catch(() => null); road = r && r.course && r.course.road; }
    if (!road || road.length < 4) return null;
    const n = 80, step = Math.max(1, Math.floor(road.length / n)), pts = [], el = [];
    for (let i = 0; i < road.length; i += step) { pts.push([Math.round(road[i][0]), Math.round(road[i][2])]); el.push(Math.round(road[i][1])); }
    const t = { pts, el };
    try { localStorage.setItem(TH_KEY(id), JSON.stringify(t)); } catch {}
    return t;
  }
  function mapSvg(t, w, h) {
    const xs = t.pts.map(p => p[0]), zs = t.pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
    const sc = Math.min((w - 16) / Math.max(1, x1 - x0), (h - 16) / Math.max(1, z1 - z0)), ox = (w - (x1 - x0) * sc) / 2, oz = (h - (z1 - z0) * sc) / 2;
    const P = ([x, z]) => `${(ox + (x - x0) * sc).toFixed(1)},${(oz + (z - z0) * sc).toFixed(1)}`;
    return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="10" fill="#26332a"/><path d="M${t.pts.map(P).join(' L')}" fill="none" stroke="#fff" stroke-width="2.2" stroke-linejoin="round"/>
      <circle cx="${P(t.pts[0]).split(',')[0]}" cy="${P(t.pts[0]).split(',')[1]}" r="4" fill="#ffcf8f"/></svg>`;
  }
  function profSvg(t, w, h) {
    const lo = Math.min(...t.el), hi = Math.max(lo + 20, ...t.el), n = t.el.length - 1;
    const d = `M0,${h} ` + t.el.map((e, i) => `L${(i / n * w).toFixed(1)},${(h - 2 - (e - lo) / (hi - lo) * (h - 6)).toFixed(1)}`).join(' ') + ` L${w},${h} Z`;
    return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><path d="${d}" fill="#ffcf8f" fill-opacity=".32" stroke="#ffcf8f" stroke-width="1.2"/></svg>`;
  }
  async function drawRoutes() {
    const gone = cloud.gone || new Set();
    const list = [...COURSES.filter(c => c.id !== 'valley' && !c.vintage && !gone.has(c.id)),
      ...cloud.routes.filter(r => !COURSES.some(c => c.id === r.id)).map(r => ({ id: r.id, name: r.meta.name, km: r.meta.km, climb: r.meta.climb, away: true }))], box = $('h-routes');
    const max = view === 'routes' ? 99 : 4;
    box.innerHTML = list.slice(0, max).map(c => `<button class="tile${c.id === COURSE ? ' cur' : ''}" data-c="${esc(c.id)}"><div class="m"></div><div class="p"></div><b>${esc(c.name)}</b>
      <span>${c.km ? c.km.toFixed(1) + ' km' : ''}${c.climb ? ' · ' + Math.round(c.climb) + ' m' : ''}${c.away ? ' · ☁ from another device' : ''}</span></button>`).join('') +
      `<button class="tile new" id="h-plan"><div style="font-size:26px">＋</div>Plan a route<span style="opacity:.7;color:#fff">or open a GPX file</span></button>`;
    for (const el of box.querySelectorAll('[data-c]')) {
      const away = cloud.routes.some(r => r.id === el.dataset.c) && !COURSES.some(c => c.id === el.dataset.c);
      el.onclick = async () => {
        if (el.dataset.c === COURSE) { show('start'); return; }
        if (away) {                       // planned on another device: built here first (about a minute)
          if (el.dataset.busy) return; el.dataset.busy = '1'; const sp = el.querySelector('span');
          try { await CLOUD.fetchRoute(el.dataset.c, t => { sp.textContent = String(t).slice(0, 60); }); }
          catch (err) { sp.textContent = 'Could not build it: ' + err.message; delete el.dataset.busy; return; }
        }
        try { sessionStorage.setItem(OPEN_KEY, '1'); } catch {} location.href = '?course=' + encodeURIComponent(el.dataset.c);
      };
      if (!away) thumb(el.dataset.c).then(t => { if (t) { el.querySelector('.m').innerHTML = mapSvg(t, 168, 80); el.querySelector('.p').innerHTML = profSvg(t, 168, 22); } });
    }
    $('h-plan').onclick = async () => { const p = await import('./planner.js'); p.togglePlanner({}); };
  }

  /* ---- rides: from the ride log in this browser ---- */
  const rideSumLocal = r => {
    const S = r.samples, n = S.t.length; if (!n) return null;
    let up = 0, ref = null, pw = 0, hr = 0, hn = 0;
    for (let i = 0; i < n; i++) { const a = S.alt[i]; if (a != null) { if (ref == null) ref = a; else if (a > ref + 2) { up += a - ref; ref = a; } else if (a < ref - 2) ref = a; }
      pw += S.p[i] || 0; if (S.hr[i] != null) { hr += S.hr[i]; hn++; } }
    return { secs: n, km: (S.d[n - 1] - S.d[0]) / 1000, up, pw: pw / n, hr: hn ? hr / hn : null, demo: !(S.tr && S.tr.reduce((a, v) => a + v, 0) > S.tr.length * 0.8) };
  };
  async function drawRides() {
    const all = st.allRides ? (await st.allRides().catch(() => [])) : [];
    const local = all.filter(r => r.samples && r.samples.t.length >= 30).map(r => ({ ...rideSumLocal(r), id: r.id, course: r.course, name: r.name, strava: !!r.strava, here: true }));
    const list = [...local, ...cloud.rides.filter(c => !local.some(l => l.id === c.id))].sort((a, b) => a.id < b.id ? 1 : -1);
    const weekAgo = Date.now() - 7 * 864e5, wk = list.filter(r => new Date(r.id) > weekAgo);
    $('h-week').textContent = wk.length ? `This week: ${wk.length} rides · ${wk.reduce((a, x) => a + x.km, 0).toFixed(0)} km · ${clock(wk.reduce((a, x) => a + x.secs, 0))} h · ${Math.round(wk.reduce((a, x) => a + x.up, 0))} m up` : '';
    const rows = list.slice(0, view === 'rides' ? 60 : 5).map(x => { const r = x; if (!x || !x.secs) return '';
      const name = (COURSES.find(c => c.id === r.course) || {}).name || r.name || r.course;
      return `<tr><td>${day(r.id)}</td><td class="m">${esc(name)}${x.demo ? ' <span style="opacity:.6">· demo</span>' : ''}</td><td>${clock(x.secs)}</td><td>${x.km.toFixed(1)} km</td>
        <td class="m hide-s">${Math.round(x.up)} m</td><td class="hide-s">${Math.round(x.pw)} W</td><td class="hide-s" style="color:#ff8a80">${x.hr ? '♥ ' + Math.round(x.hr) : ''}</td>
        <td class="sv">${r.strava ? '✓ Strava' : !r.here ? '<span style="opacity:.6;color:#fff;font-weight:400">☁</span>' : st.stravaSignedIn && st.stravaSignedIn() ? `<button data-up="${esc(r.id)}">to Strava</button>` : ''}</td></tr>`; }).join('');
    $('h-rides').innerHTML = rows ? `<table>${rows}</table>` : '<div class="empty">Your rides show up here once you have ridden.</div>';
    for (const b of $('h-rides').querySelectorAll('[data-up]')) b.onclick = async () => { b.textContent = '…'; await st.stravaUpload(b.dataset.up); drawRides(); };
  }

  /* ---- workouts ---- */
  function drawWorkouts() {
    const FTP = st.ftpNow ? st.ftpNow() : 250;
    $('h-wo').innerHTML = (st.workouts || []).map(w => {
      const T = w.steps.reduce((a, s) => a + s[0], 0); let x = 0;
      const bars = w.steps.map(([d, f]) => { const bw = d / T * 220, bh = Math.min(1.4, f) / 1.4 * 40, c = f >= 1.05 ? '#ff7b54' : f >= 0.88 ? '#ffb347' : f >= 0.7 ? '#53d17a' : '#5aa9ff';
        const r = `<rect x="${x.toFixed(1)}" y="${(42 - bh).toFixed(1)}" width="${Math.max(0.6, bw - 0.5).toFixed(1)}" height="${bh.toFixed(1)}" fill="${c}" opacity=".8"/>`; x += bw; return r; }).join('');
      return `<button class="tile" data-w="${w.id}"><svg viewBox="0 0 220 42" width="220" height="42" preserveAspectRatio="none">${bars}</svg><b>${esc(w.name)}</b><span>${w.mins} min · at FTP ${FTP} W</span></button>`;
    }).join('');
    for (const el of $('h-wo').querySelectorAll('[data-w]')) el.onclick = () => { setOff(here); st.startWorkout(el.dataset.w); };
  }

  /* ---- you: FTP, max HR, weight (the same fields as in the Trainer menu) ---- */
  function drawYou() {
    const fields = [['FTP', '#ftp input', 5, 'W'], ['Max HR', '#maxhr input', 1, 'bpm'], ['Weight (with bike)', '#wval', 1, 'kg']];
    $('h-you').innerHTML = fields.map(([l, sel, d, u], i) => { const inp = document.querySelector(sel); return inp ? `<div class="row">${l}<div class="num"><button data-f="${i}" data-d="-${d}">−</button><b>${inp.value} ${u}</b><button data-f="${i}" data-d="${d}">+</button></div></div>` : ''; }).join('');
    for (const b of $('h-you').querySelectorAll('[data-f]')) b.onclick = () => { const [, sel] = fields[+b.dataset.f], inp = document.querySelector(sel);
      inp.value = Math.round(+inp.value + +b.dataset.d); inp.dispatchEvent(new Event('change')); inp.dispatchEvent(new Event('input')); drawYou(); drawWorkouts(); };
  }
  /* ---- devices ---- */
  function drawDevices() {
    const bt = $('bt'), hr = $('hrbtn'), sv = $('stravabtn');
    const row = (col, name, state, id) => `<div class="row"><span><span class="dot" style="background:${col}"></span>${esc(name)}</span><button class="pill" data-dev="${id}">${esc(state)}</button></div>`;
    $('h-dev').innerHTML =
      row(st.trainer ? '#53d17a' : st.autoJoin ? '#ffd166' : '#777', 'Trainer', st.trainer ? 'connected' : st.autoJoin ? 'looking…' : (bt ? bt.textContent : 'Connect'), 'bt') +
      (hr ? row(/^Sensor:/.test(hr.textContent) ? '#53d17a' : '#777', 'Heart rate / cadence', /^Sensor:/.test(hr.textContent) ? hr.textContent.replace('Sensor: ', '') : 'Connect', 'hr') : '') +
      (sv ? row(st.stravaSignedIn && st.stravaSignedIn() ? '#fc4c02' : '#777', 'Strava', st.stravaSignedIn && st.stravaSignedIn() ? sv.textContent.replace('Strava: ', '') : 'Sign in', 'sv') : '');
    for (const b of $('h-dev').querySelectorAll('[data-dev]')) b.onclick = () => {
      if (b.dataset.dev === 'bt') bt.click(); else if (b.dataset.dev === 'hr') hr.click(); else if (st.stravaSignedIn && !st.stravaSignedIn()) st.stravaConnect(); else listUnder(sv, b.closest('.row'));
    };
    const me = st.stravaSignedIn && st.stravaSignedIn() ? (sv.textContent.replace(/^Strava: /, '').replace(/ \(manual\)$/, '') || 'You') : cloud.ok ? (cloud.user.name || 'You') : null;
    $('h-me').innerHTML = me ? `<div class="av">${esc(me[0])}</div><div>${esc(me)}<small>${cloud.ok ? 'signed in · on all your devices' : 'signed in with Strava'}</small></div>` : `<button class="sv" id="h-sv">Sign in with Strava</button>`;
    $('h-av').textContent = me ? me[0] : '?';
    if (!me && $('h-sv')) $('h-sv').onclick = () => st.stravaConnect && st.stravaConnect();
  }
  /* ---- view and sound: the same controls as in the ride's menu, their lists opened here ---- */
  function listUnder(el, row) {
    const x = extras.get(el); if (!x) { el.click(); return; }
    const was = !x.pop.hidden && x.pop.parentNode === row;
    for (const o of extras.values()) if (o.pop.classList.contains('inline') && o !== x) o.hide();
    if (was) { x.hide(); return; }
    x.pop.classList.add('inline'); row.append(x.pop); x.open();
  }
  function drawView() {
    const items = [['detail', 'Picture detail'], ['wx', 'Weather'], ['season', 'Season'], ['houses', 'Houses'], ['sunclock', 'Sun'], ['sound', 'Sound'], ['radio', 'Radio'], ['trafficbtn', 'Traffic']];
    $('h-view').innerHTML = items.filter(([id]) => $(id)).map(([id, l]) => `<div class="row" data-r="${id}">${l}<button class="pill" data-v="${id}">${esc($(id).textContent.replace(/^[^:]*:\s*/, ''))} ▾</button></div>`).join('');
    for (const b of $('h-view').querySelectorAll('[data-v]')) b.onclick = e => { e.stopPropagation(); const el = $(b.dataset.v); if (extras.get(el)) listUnder(el, b.closest('.row')); else { el.click(); setTimeout(drawView, 300); } };
  }
  function refresh() { drawHero(); drawYou(); drawDevices(); drawView(); drawWorkouts(); }
  setInterval(() => { if (!home.hidden) { drawDevices(); } }, 2000);
  addEventListener('ghr-cloud', () => { if (!home.hidden) { drawRoutes(); drawRides(); drawDevices(); } });

  // the ride menu gets its way back here
  const back = document.createElement('button'); back.id = 'homebtn'; back.textContent = '⌂ Start screen'; back.title = 'Routes, rides, workouts and settings';
  back.onclick = () => open(); $('ctl').append(back);

  return { open, show };
}
