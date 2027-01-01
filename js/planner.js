// The route planner panel: type the places, build the course, keep it, mark favourites.
import * as store from './store.js';

const CSS = `
  #planner { position: fixed; top: 64px; right: 18px; width: 380px; max-height: calc(100vh - 90px); overflow: auto; padding: 16px 18px; border-radius: 14px; z-index: 5;
    background: rgba(20,16,12,.82); border: 1px solid rgba(255,255,255,.3); backdrop-filter: blur(10px); font-size: 13px; color: #fff; letter-spacing: .02em; }
  #planner { box-sizing: border-box; }
  #planner.embed { position: static; width: auto; max-height: none; z-index: auto; background: none; border: 0; backdrop-filter: none; padding: 0; font-size: 14px; }
  #planner.embed .listpart, #planner.embed #pl-list { display: none; }
  #planner .prevmap { margin: 10px 0 6px; } #planner .found { margin: 6px 0; padding-left: 20px; font-size: 13px; } #planner .found li { margin: 3px 0; }
  #planner .found li.bad { color: #ff9a8a; } #planner .warn { color: #ffb0a0; font-size: 13px; }
  #planner.embed .top h3 { visibility: hidden; } #planner.embed .top { margin-top: -34px; }
  #planner.embed input[type=text] { font-size: 15px; padding: 10px 12px; }
  @media (max-width: 480px) { #planner { top: 8px; left: 8px; right: 8px; width: auto; max-height: calc(100vh - 16px); max-height: calc(100dvh - 16px); padding: 12px; }
    #planner .lab { width: 34px; } #planner .row { flex-wrap: wrap; } #planner .row:has(.lab) { flex-wrap: nowrap; } }
  #planner h3 { margin: 4px 0 10px; font-size: 11px; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; opacity: .75; }
  #planner .row { display: flex; gap: 6px; align-items: center; margin-bottom: 6px; }
  #planner input[type=text] { flex: 1; font: inherit; color: #fff; background: rgba(255,255,255,.1); border: 1px solid rgba(255,255,255,.3); border-radius: 8px; padding: 7px 9px; }
  #planner input[type=text]::placeholder { color: rgba(255,255,255,.45); }
  #planner button { font: inherit; color: #fff; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.35); border-radius: 999px; padding: 5px 11px; cursor: pointer; }
  #planner button:hover { background: rgba(255,255,255,.2); }
  #planner button.go { background: #c98a3b; border-color: #e7b06a; font-weight: 600; }
  #planner button:disabled { opacity: .45; cursor: default; }
  #planner .x { padding: 3px 8px; }
  #planner .lab { width: 44px; font-size: 10px; letter-spacing: .1em; text-transform: uppercase; opacity: .65; }
  #planner pre { white-space: pre-wrap; font: 12px/1.45 ui-monospace, Menlo, monospace; background: rgba(0,0,0,.25); border-radius: 8px; padding: 8px 10px; max-height: 190px; overflow: auto; margin: 10px 0 4px; }
  #planner pre:empty { display: none; }
  #planner .warn { color: #ffcf8f; }
  #planner table { width: 100%; border-collapse: collapse; }
  #planner td { padding: 6px 2px; border-top: 1px solid rgba(255,255,255,.14); vertical-align: middle; }
  #planner td.n { width: 100%; }
  #planner td.n small { display: block; opacity: .6; margin-top: 2px; }
  #planner .star { border: none; background: none; font-size: 17px; padding: 0 4px; color: #ffcf6b; }
  #planner .muted { opacity: .65; }
  #planner .top { display: flex; justify-content: space-between; align-items: center; }
  #planner #pl-sv h4 { margin: 12px 0 4px; font-size: 11px; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; opacity: .75; }
  #planner .svrow { display: flex; align-items: center; gap: 10px; padding: 6px 2px; border-top: 1px solid rgba(255,255,255,.14); }
  #planner .svrow .n { flex: 1; min-width: 0; white-space: normal; overflow-wrap: anywhere; } #planner .svrow .n small { display: block; opacity: .6; margin-top: 2px; } #planner .svrow button { flex: none; }
  #planner #pl-svr, #planner #pl-svt { max-height: 330px; overflow: auto; }
  #planner button.svb { background: #fc4c02; border-color: #ff7a40; font-weight: 600; }
`;

let panel = null, onCloseNow = null;

// embed: drawn into the start screen (a box given), without the list of routes (the start screen shows those)
export async function togglePlanner({ current, embed, onClose, onBuilt, strava }) {
  if (panel) { panel.remove(); panel = null; if (onCloseNow) { const f = onCloseNow; onCloseNow = null; f(); } return; }
  onCloseNow = onClose || null;
  if (!document.getElementById('planner-css')) { const s = document.createElement('style'); s.id = 'planner-css'; s.textContent = CSS; document.head.append(s); }
  panel = document.createElement('div'); panel.id = 'planner'; if (embed) panel.className = 'embed';
  // keys typed here must not steer the ride
  for (const ev of ['keydown', 'keyup', 'keypress']) panel.addEventListener(ev, e => e.stopPropagation());
  (embed || document.body).append(panel);
  const last = JSON.parse(localStorage.getItem('golden-hour-ride-plan') || 'null') || { names: ['Unterweissach', 'Prevorst'], loop: false };   // the default: Unterweissach up to Prevorst
  panel.innerHTML = `
    <div class="top"><h3>Plan a route</h3><button class="x" id="pl-close" aria-label="Close">✕</button></div>
    <div id="pl-places"></div>
    <div class="row"><button id="pl-add">+ Add a place</button><label style="margin-left:auto"><input type="checkbox" id="pl-loop"> back to the start</label></div>
    <div class="row"><input type="text" id="pl-name" placeholder="Name (optional)"></div>
    <div class="row"><label><input type="checkbox" id="pl-wait"> wait for the full detail before riding (a few minutes longer, with progress)</label></div>
    <div class="row"><span class="muted">Roads:</span><label><input type="radio" name="pl-how" value="bike"> road bike (quiet, paved)</label><label><input type="radio" name="pl-how" value="car"> main roads</label></div>
    <div class="row"><button class="go" id="pl-check">Check the route</button><button id="pl-build" disabled title="Check the route first">Build the course</button><span class="muted">places, addresses or “lat, lon”</span></div>
    <div id="pl-prev"></div>
    <div class="muted" style="font-size:11px">One way: at its end you turn round and ride back on the same roads, so there is no need to plan the way back. For a round trip, give three places or more, so the way back can take other roads. You can set off within a minute: the route starts on quick terrain, and the 1 m survey heights follow while you ride.</div>
    <pre id="pl-log"></pre>
    <h3 style="margin-top:16px" class="listpart">Your routes</h3>
    <div id="pl-list"></div>
    <div class="row" style="margin-top:8px"><button id="pl-import" title="A GPX file from Komoot, Strava, Garmin Connect and the like, or a route saved here">Open a route or GPX file…</button><button id="pl-strava" title="A ride you recorded on Strava, or a route you planned there">From Strava…</button><input type="file" id="pl-file" accept=".json,.gpx,application/json,application/gpx+xml" style="display:none"></div>
    <div id="pl-sv"></div>
    <div class="muted listpart" style="margin-top:10px;font-size:11px">Saved in this browser. Terrain tiles are kept too, so routes nearby build faster.</div>`;
  const $ = id => panel.querySelector('#' + id);
  $('pl-close').onclick = () => togglePlanner({});
  const esc = e => { if (e.key === 'Escape') { removeEventListener('keydown', esc); if (panel) togglePlanner({}); } };
  addEventListener('keydown', esc);                                     // Esc closes it too
  $('pl-loop').checked = false;                                         // one way unless you tick round trip
  const how0 = last.how || 'bike'; panel.querySelectorAll('input[name=pl-how]').forEach(r => { r.checked = r.value === how0; });
  const how = () => (panel.querySelector('input[name=pl-how]:checked') || {}).value || 'bike';
  const places = $('pl-places');
  const addPlace = (v = '') => {
    const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = `<span class="lab"></span><input type="text" placeholder="Town, village or address"><button class="x" aria-label="Remove">✕</button>`;
    row.querySelector('input').value = v;
    row.querySelector('button').onclick = () => { if (places.children.length > 2) { row.remove(); relabel(); } };
    row.querySelector('input').addEventListener('keydown', e => { if (e.key === 'Enter') $('pl-build').click(); });
    places.append(row); relabel();
  };
  const relabel = () => [...places.children].forEach((r, i, a) => { r.querySelector('.lab').textContent = i === 0 ? 'Start' : (i === a.length - 1 && !$('pl-loop').checked ? 'End' : 'Via'); });
  $('pl-loop').onchange = relabel;
  (last.names.length >= 2 ? last.names : ['Unterweissach', 'Prevorst']).forEach(addPlace);
  $('pl-add').onclick = () => { addPlace(); places.lastChild.querySelector('input').focus(); };

  const logBox = $('pl-log');
  const log = (msg, replace) => {
    const lines = logBox.textContent ? logBox.textContent.split('\n') : [];
    if (replace && lines.length && lines[lines.length - 1].startsWith('  tile')) lines.pop();
    lines.push(msg); logBox.textContent = lines.join('\n'); logBox.scrollTop = 1e9;
  };

  const hx = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // First the check: what was found for each place, the route on a map, its length, and a warning where it does not
  // reach a place. Only a checked route is built (any change to the places asks for a new check).
  let plan = null;
  const names = () => [...places.querySelectorAll('input')].map(i => i.value.trim()).filter(Boolean);
  const unplan = () => { plan = null; $('pl-build').disabled = true; $('pl-prev').innerHTML = ''; };
  panel.addEventListener('input', e => { if (e.target.closest('#pl-places') || e.target.id === 'pl-loop' || e.target.name === 'pl-how') unplan(); });
  panel.addEventListener('change', e => { if (e.target.id === 'pl-loop' || e.target.name === 'pl-how') unplan(); });
  $('pl-check').onclick = async () => {
    const n = names();
    if (n.length < 2) { $('pl-prev').innerHTML = '<p class="warn">Give at least two places: a start and somewhere to ride to.</p>'; return; }
    $('pl-check').disabled = true; $('pl-prev').innerHTML = '<p class="muted">Finding the places and the roads…</p>'; unplan();
    try {
      const { planRoute } = await import('./builder.js');
      const r = await planRoute(n, $('pl-loop').checked, how());
      const far = r.checks.filter(c => c.off > 150);
      $('pl-prev').innerHTML = `<div class="prevmap">${mapOf(r)}</div>
        <p><b>${r.km.toFixed(1)} km</b>${$('pl-loop').checked ? ' · back to the start' : ''}</p>
        <ol class="found">${r.checks.map(c => `<li class="${c.off > 150 ? 'bad' : ''}"><b>${hx(c.name)}</b> → ${hx(c.label)}${c.off > 150 ? ` <span>· the route stays ${c.off >= 1000 ? (c.off / 1000).toFixed(1) + ' km' : c.off + ' m'} away</span>` : ' ✓'}</li>`).join('')}</ol>
        ${far.length ? '<p class="warn">⚠ The route does not reach every place (marked red). Check the address, or add a place nearer the road; build anyway only if that is what you want.</p>' : '<p class="muted">Looks right? Then build it.</p>'}`;
      plan = { r, names: n, loop: $('pl-loop').checked, how: how() };
      $('pl-build').disabled = false;
    } catch (err) { $('pl-prev').innerHTML = `<p class="warn">⚠ ${hx(err.message)}</p>`; }
    $('pl-check').disabled = false;
  };
  // the checked route on an OpenStreetMap map: the line, the start (green) and each place (red where it is not reached)
  const mapOf = r => {
    const W = 560, H = 300, all = [...r.pts, ...r.places.map(p => [p.lat, p.lon])];
    const M = ([la, lo], z) => { const n = 256 * 2 ** z, sn = Math.sin(la * Math.PI / 180); return [(lo + 180) / 360 * n, (0.5 - Math.log((1 + sn) / (1 - sn)) / (4 * Math.PI)) * n]; };
    let z = 17, xs, ys;
    for (; z > 3; z--) { const pp = all.map(q => M(q, z)); xs = pp.map(q => q[0]); ys = pp.map(q => q[1]); if (Math.max(...xs) - Math.min(...xs) < W - 40 && Math.max(...ys) - Math.min(...ys) < H - 40) break; }
    const ox = (Math.min(...xs) + Math.max(...xs)) / 2 - W / 2, oy = (Math.min(...ys) + Math.max(...ys)) / 2 - H / 2;
    let tiles = '';
    for (let tx = Math.floor(ox / 256); tx <= Math.floor((ox + W) / 256); tx++) for (let ty = Math.floor(oy / 256); ty <= Math.floor((oy + H) / 256); ty++)
      tiles += `<image href="https://tile.openstreetmap.org/${z}/${tx}/${ty}.png" x="${tx * 256 - ox}" y="${ty * 256 - oy}" width="256" height="256"/>`;
    const P = q => { const [x, y] = M(q, z); return [(x - ox).toFixed(1), (y - oy).toFixed(1)]; };
    const step = Math.max(1, Math.floor(r.pts.length / 800)), line = r.pts.filter((_, i) => i % step === 0).map(q => P(q).join(',')).join(' L');
    const marks = r.places.map((p, i) => { const [x, y] = P([p.lat, p.lon]), bad = r.checks[i].off > 150; return `<circle cx="${x}" cy="${y}" r="6" fill="${i === 0 ? '#53d17a' : bad ? '#e5484d' : '#ffcf8f'}" stroke="#1b140c" stroke-width="2"/><text x="${+x + 9}" y="${+y + 4}" font-size="12" font-weight="700" fill="#1b140c" stroke="#fff" stroke-width="3" paint-order="stroke">${i + 1}</text>`; }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto;border-radius:10px;display:block"><rect width="${W}" height="${H}" fill="#ddd"/>${tiles}<path d="M${line}" fill="none" stroke="#ff6a2b" stroke-width="4" stroke-linejoin="round"/>${marks}<text x="${W - 6}" y="${H - 6}" text-anchor="end" font-size="9" fill="#333">© OpenStreetMap</text></svg>`;
  };

  $('pl-build').onclick = async () => {
    if (!plan) return;
    const n = plan.names;
    localStorage.setItem('golden-hour-ride-plan', JSON.stringify({ names: n, loop: plan.loop, how: plan.how }));
    $('pl-build').disabled = true; logBox.textContent = '';
    try {
      const { buildCourse } = await import('./builder.js');
      const { id, warnings, quality: built } = await buildCourse({ places: plan.r.places, track: plan.r.pts, loop: plan.loop, name: $('pl-name').value.trim(), quality: $('pl-wait').checked ? 'survey' : 'quick', routing: plan.how }, log);
      log(built === 'quick' ? 'The 1 m survey heights load in the background while you ride.' : 'Built with the 1 m survey heights.');
      for (const w of warnings) { const s = document.createElement('div'); s.className = 'warn'; s.textContent = '⚠ ' + w; logBox.append('\n'); logBox.append(s); }
      await drawList();
      const go = document.createElement('button'); go.className = 'go'; go.textContent = onBuilt ? 'Choose this route' : 'Ride it now'; go.style.marginTop = '8px';
      go.onclick = () => ride(id); logBox.after(go);
      return;                                            // built: the button stays off until the places change (no second copy)
    } catch (err) { log('Stopped: ' + err.message); }
    $('pl-build').disabled = false;
  };

  const ride = id => { if (onBuilt) { onBuilt(id); return; } const q = new URLSearchParams(location.search); q.set('course', id); location.search = q.toString(); };
  const drawList = async () => {
    const list = await store.listCourses().catch(() => []), box = $('pl-list');
    if (!list.length) { box.innerHTML = '<div class="muted">None yet: build one above.</div>'; return; }
    box.innerHTML = '<table></table>';
    const tb = box.firstChild;
    for (const c of list) {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><button class="star" title="Favourite: listed first in the course menu">${c.fav ? '★' : '☆'}</button></td>
        <td class="n"></td><td><button>${c.id === current ? 'Riding' : 'Ride'}</button></td><td><button class="x" title="Save this route as a file">⬇</button></td><td><button class="x" title="Delete">🗑</button></td>`;
      const n = tr.querySelector('.n'); n.textContent = c.name;
      const sm = document.createElement('small'); sm.textContent = `${c.km} km · ${c.climb} m up` + (c.places ? ' · ' + c.places.join(' → ') : '') + (c.last ? ' · ridden ' + new Date(c.last).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''); n.append(sm);
      n.title = 'Double-click to rename'; n.ondblclick = async () => { const v = prompt('Name for this route', c.name); if (v && v.trim()) { await store.rename(c.id, v.trim()); drawList(); } };
      const [star, rideBtn, save, del] = tr.querySelectorAll('button');
      save.onclick = async () => {
        const text = await store.exportCourse(c.id); if (!text) return;
        const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
        a.download = c.name.replace(/[^\w\-äöüÄÖÜß ]+/g, '').trim().replace(/ +/g, '-') + '.ghr.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      };
      star.onclick = async () => { await store.setFavourite(c.id, !c.fav); drawList(); };
      rideBtn.onclick = () => ride(c.id); rideBtn.disabled = c.id === current;
      del.onclick = async () => { if (confirm(`Delete “${c.name}” from this browser?`)) { await store.deleteCourse(c.id); drawList(); } };
      tb.append(tr);
    }
  };
  $('pl-import').onclick = () => $('pl-file').click();
  $('pl-file').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const text = await f.text();
    if (/\.gpx$/i.test(f.name) || /<gpx[\s>]/.test(text.slice(0, 2000))) {          // a GPX route: built along its own track
      await buildTrack(async () => {
        const { readGpx } = await import('./builder.js');
        const g = readGpx(text);
        log(`GPX: ${g.ll.length} points${g.loop ? ', a round trip' : ''}`);
        return { ...g, name: g.name || f.name.replace(/\.gpx$/i, '') };
      });
      return;
    }
    try { const r = await store.importCourse(text); await drawList(); log('Opened: ' + r.info.name); }
    catch (err) { log('Could not open that file: ' + err.message); }
  };
  // A route along a track of its own (a GPX file, a ride or route from Strava): the places named from its start, middle
  // and end, then built like any other. One at a time; id: a fixed one (a Strava ride is kept once, under its own id).
  let building = false;
  async function buildTrack(get, id) {
    if (building) return false;
    building = true; logBox.textContent = ''; $('pl-build').disabled = true; svButtons(true);
    panel.querySelectorAll('.pl-go').forEach(b => b.remove());
    try { logBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {}
    let ok = false;
    try {
      const g = await get();
      const { buildCourse, placeAt } = await import('./builder.js');
      const a = await placeAt(...g.ll[0]), mid = await placeAt(...g.ll[Math.floor(g.ll.length / 2)]);
      const places = g.loop ? [a, mid] : [a, mid, await placeAt(...g.ll[g.ll.length - 1])];
      const r = await buildCourse({ places, loop: g.loop, track: g.ll, id, name: $('pl-name').value.trim() || g.name, quality: $('pl-wait').checked ? 'survey' : 'quick' }, log);
      log(r.quality === 'quick' ? 'The 1 m survey heights load in the background while you ride.' : 'Built with the 1 m survey heights.');
      for (const w of r.warnings) { const sp = document.createElement('div'); sp.className = 'warn'; sp.textContent = '⚠ ' + w; logBox.append('\n'); logBox.append(sp); }
      await drawList();
      const go = document.createElement('button'); go.className = 'go pl-go'; go.textContent = onBuilt ? 'Choose this route' : 'Ride it now'; go.style.marginTop = '8px';
      go.onclick = () => ride(r.id); logBox.after(go); ok = true;
    } catch (err) { log('Could not build that route: ' + err.message); }
    building = false; $('pl-build').disabled = !plan; svButtons(false);
    return ok;
  }

  // ---- From Strava: your recorded rides (with GPS) and your planned routes, each built here along its own track ----
  const svBox = $('pl-sv');
  const svButtons = off => svBox.querySelectorAll('button[data-sv]').forEach(b => { b.disabled = off; });
  const fmtKm = m => (m / 1000).toFixed(m < 100000 ? 1 : 0) + ' km';
  async function svFetch(path) {               // { r } or { need } (sign in again, with reading allowed) or { err }
    let tk = null;
    try { tk = await (await import('./training.js')).stravaAccess(); } catch (e) { return { err: 'Could not reach Strava: ' + e.message }; }
    if (!tk) return { need: true };
    const r = await fetch(path, { headers: { Authorization: 'Bearer ' + tk } }).catch(() => null);
    if (!r) return { err: 'No connection to the server.' };
    if (r.status === 401 || r.status === 403) return { need: true };
    if (r.status === 429) return { err: 'Strava is busy with too many requests just now. Try again in a quarter of an hour.' };
    if (r.status === 503) return { err: 'Strava is not set up on this server.' };
    if (!r.ok) return { err: `Strava did not answer (${r.status}). Try again in a moment.` };
    return { r };
  }
  const svNeed = () => {
    svBox.innerHTML = `<h4>From Strava</h4><p>To list your rides and routes, Strava needs your OK for this app to read them (until now it could only upload).</p>
      ${embed ? '<button class="svb" id="pl-svgo">Connect with Strava</button>' : '<p class="muted">Do that on the start screen: Routes → Plan a new route → From Strava.</p>'}`;
    if (embed) $('pl-svgo').onclick = () => { top.location.href = '/strava/login?back=' + encodeURIComponent('/?home&plan=strava'); };
  };
  const RIDES = new Set(['Ride', 'GravelRide', 'MountainBikeRide', 'EBikeRide', 'EMountainBikeRide', 'Handcycle', 'Velomobile']);
  let svPage = 1, svRides = [], svRoutes = [], svMore = false, svOpen = false;
  async function svList() {
    if (svOpen) { svOpen = false; svBox.innerHTML = ''; return; }
    svOpen = true; svPage = 1; svRides = []; svRoutes = [];
    svBox.innerHTML = '<h4>From Strava</h4><p class="muted">Asking Strava…</p>';
    const [a, b] = await Promise.all([svFetch('/strava/activities?page=1'), svFetch('/strava/routes?page=1')]);
    if (!svOpen || !panel) return;
    if (a.need || b.need) return svNeed();
    if (a.err) { svBox.innerHTML = `<h4>From Strava</h4><p class="warn">⚠ ${hx(a.err)}</p>`; return; }
    const acts = await a.r.json().catch(() => []);
    svMore = Array.isArray(acts) && acts.length === 50;
    svRides = (Array.isArray(acts) ? acts : []).filter(x => RIDES.has(x.sport_type || x.type) && !x.trainer && x.map && x.map.summary_polyline);
    svRoutes = b.r ? await b.r.json().catch(() => []) : [];
    if (!Array.isArray(svRoutes)) svRoutes = [];
    await svDraw();
  }
  async function svDraw() {
    const { cloud } = await import('./cloud.js');
    const have = async id => !!(await store.getCourse(id).catch(() => null)) || !!(cloud.routes || []).some(x => x.id === id && !x.gone);
    svBox.innerHTML = `<h4>From Strava · your rides</h4><div id="pl-svr"></div>${svMore ? '<button id="pl-svmore" style="margin-top:6px">Older rides…</button>' : ''}
      <h4>From Strava · your routes</h4><div id="pl-svt"></div>`;
    const table = async (box, items, none) => {
      if (!items.length) { box.innerHTML = `<div class="muted">${none}</div>`; return; }
      box.innerHTML = '';
      for (const it of items) {
        const tr = document.createElement('div'), there = await have(it.id); tr.className = 'svrow';
        tr.innerHTML = `<div class="n"></div><button data-sv>${there ? (onBuilt ? 'Choose' : 'Ride') : 'Build'}</button>`;
        const n = tr.querySelector('.n'); n.textContent = it.name || 'Untitled';
        const sm = document.createElement('small'); sm.textContent = it.sub + (there ? ' · already in your routes' : ''); n.append(sm);
        tr.querySelector('button').onclick = () => there ? ride(it.id) : buildTrack(it.get, it.id).then(ok => { if (ok) svDraw(); });
        box.append(tr);
      }
      if (building) svButtons(true);
    };
    const day = s => { const d = new Date(String(s).slice(0, 10) + 'T12:00');      // (Strava's local time, marked as if UTC)
      return isNaN(d) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); };
    await table($('pl-svr'), svRides.map(x => ({ id: 'my-sva' + x.id, name: x.name, sub: [day(x.start_date_local), fmtKm(x.distance || 0), Math.round(x.total_elevation_gain || 0) + ' m up'].filter(Boolean).join(' · '),
      get: async () => {
        log('Strava: the track of “' + (x.name || 'your ride') + '”…');
        const q = await svFetch('/strava/activity/' + x.id);
        if (q.need) { svNeed(); throw new Error('Strava needs your OK to read your rides'); }
        if (q.err) throw new Error(q.err);
        const { readRide } = await import('./builder.js');
        const g = readRide(await q.r.json());
        log(`  ${g.ll.length} points${g.loop ? ', a round trip' : ''} (stops and short turnarounds left out)`);
        return { ...g, name: x.name };
      } })), 'No rides with GPS among your latest on Strava.');
    await table($('pl-svt'), svRoutes.filter(x => x.id_str || x.id).map(x => ({ id: 'my-svr' + (x.id_str || String(x.id)), name: x.name, sub: [fmtKm(x.distance || 0), Math.round(x.elevation_gain || 0) + ' m up'].join(' · '),
      get: async () => {
        log('Strava: the route “' + (x.name || 'your route') + '”…');
        const q = await svFetch('/strava/route/' + (x.id_str || String(x.id)));
        if (q.need) { svNeed(); throw new Error('Strava needs your OK to read your routes'); }
        if (q.err) throw new Error(q.err);
        const { readGpx } = await import('./builder.js');
        const g = readGpx(await q.r.text());
        log(`  ${g.ll.length} points${g.loop ? ', a round trip' : ''}`);
        return { ...g, name: x.name || g.name };
      } })), 'No routes saved on Strava.');
    if ($('pl-svmore')) $('pl-svmore').onclick = async () => {
      $('pl-svmore').disabled = true;
      const a = await svFetch('/strava/activities?page=' + (svPage + 1));
      if (!panel || !svOpen) return;
      if (a.need) return svNeed();
      if (a.err) { $('pl-svmore').disabled = false; log(a.err); return; }
      const acts = await a.r.json().catch(() => []); svPage++;
      svMore = Array.isArray(acts) && acts.length === 50;
      svRides.push(...(Array.isArray(acts) ? acts : []).filter(x => RIDES.has(x.sport_type || x.type) && !x.trainer && x.map && x.map.summary_polyline));
      svDraw();
    };
  }
  $('pl-strava').onclick = () => svList();
  if (strava) svList();

  store.keepStorage();
  drawList();
}
