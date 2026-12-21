// A small map of the course in the top left corner: north up, the road you have ridden this lap picked out,
// where you are and which way you face, the cars coming the other way, and the height profile underneath.
// Click it to make it bigger or smaller; it hides with everything else (H).
import { utmToLl, llToUtm } from './geo.js';
import { get } from './net.js';

const RANK = { city: 0, town: 1, suburb: 2, village: 3, hamlet: 4 };

// towns and villages: from the course data when it has them, otherwise asked of OpenStreetMap once and kept in this browser
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
async function loadPlaces(id, real) {
  if (real.osm && real.osm.places) return real.osm.places;
  if (!real.zone) return [];                                           // only the German courses carry UTM coordinates
  const key = 'golden-hour-ride-places-' + id;
  try { const c = JSON.parse(localStorage.getItem(key)); if (Array.isArray(c)) return c; } catch {}
  const [cE, cN] = real.origin, H = real.size / 2, zone = real.zone;
  const ll = [[-H, -H], [H, -H], [-H, H], [H, H]].map(([x, z]) => utmToLl(cE + x, cN - z, zone));
  const bb = [Math.min(...ll.map(p => p[0])), Math.min(...ll.map(p => p[1])), Math.max(...ll.map(p => p[0])), Math.max(...ll.map(p => p[1]))].map(v => v.toFixed(5)).join(',');
  const q = `[out:json][timeout:25];node["place"~"^(city|town|village|suburb|hamlet)$"](${bb});out;`;
  for (const server of OVERPASS) {
    try {
      const els = (await (await get(server, { method: 'POST', body: new URLSearchParams({ data: q }), signal: AbortSignal.timeout(30000) })).json()).elements || [];
      const { llToUtm } = await import('./geo.js');
      const out = els.filter(e => e.tags && e.tags.name).map(e => { const [E, N] = llToUtm(e.lat, e.lon, zone); return [Math.round(E - cE), Math.round(cN - N), e.tags.name, e.tags.place]; });
      try { localStorage.setItem(key, JSON.stringify(out)); } catch {}
      return out;
    } catch (err) { /* next server */ }
  }
  // the map servers are busy: ask the place search instead, which village each point of a coarse grid belongs to
  // (one question a second, as Nominatim asks; done once, then kept)
  const { llToUtm } = await import('./geo.js'), found = new Map(), step = Math.max(1200, real.size / 6);
  for (let x = -H + step / 2; x < H; x += step) for (let z = -H + step / 2; z < H; z += step) {
    const [lat, lon] = utmToLl(cE + x, cN - z, zone);
    try {
      const r = await (await get(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=13&accept-language=de&lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}`)).json();
      const kind = r.addresstype || r.type;
      if (r.name && RANK[kind] !== undefined && !found.has(r.name)) {
        const [E, N] = llToUtm(+r.lat, +r.lon, zone);
        found.set(r.name, [Math.round(E - cE), Math.round(cN - N), r.name, kind]);
      }
    } catch (err) { /* skip that point */ }
    await new Promise(res => setTimeout(res, 1100));
  }
  const out = [...found.values()];
  if (out.length) try { localStorage.setItem(key, JSON.stringify(out)); } catch {}
  return out;
}

// optional map behind the course: OpenStreetMap's standard map, or CyclOSM (a cycling style of the same data). Light use only:
// a few tiles per view, cached by the browser. Google's maps are not allowed to be used this way, and OpenCycleMap needs a paid key.
const MAPKEY = 'golden-hour-ride-minimap-map';
const MAPS = {
  osm: { label: 'OSM', url: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`, credit: '© OpenStreetMap contributors' },
  cycle: { label: 'Cycle', url: (z, x, y) => `https://a.tile-cyclosm.openstreetmap.fr/cyclosm/${z}/${x}/${y}.png`, credit: '© OpenStreetMap contributors, CyclOSM' },
};

const CSS = `
  #minimap-map, #minimap-zoom, #minimap-up, #minimap-size { position: absolute; right: 6px; top: 6px; z-index: 1; font: 600 10px -apple-system, Helvetica, Arial, sans-serif; letter-spacing: .04em; color: #fff;
    background: rgba(20,16,12,.65); border: 1px solid rgba(255,255,255,.4); border-radius: 999px; padding: 3px 8px; cursor: pointer; }
  #minimap-zoom { left: 6px; right: auto; }
  #minimap-size { padding: 2px 7px; font-size: 13px; line-height: 1.1; }
  #minimap-map { top: 30px; }
  #minimap-up { left: 6px; right: auto; top: 28px; }
  #minimap { position: fixed; left: 18px; top: 18px; border-radius: 14px; overflow: hidden; cursor: pointer; z-index: 2;
    background: rgba(20,16,12,.45); border: 1px solid rgba(255,255,255,.3); backdrop-filter: blur(6px); }
  #minimap canvas { display: block; }
  body.clean #minimap, body.clean #minimap-open { display: none; }
  /* folded away: only a round button with a map on it, big enough to hit while riding */
  #minimap.folded { display: none; }
  #minimap-open { position: fixed; left: 12px; top: 110px; width: 52px; height: 52px; border-radius: 50%; z-index: 2; cursor: pointer; display: none;
    background: rgba(20,16,12,.6); border: 1px solid rgba(255,255,255,.45); backdrop-filter: blur(6px); color: #fff; font-size: 24px; line-height: 50px; text-align: center; padding: 0; }
  body.minimap-folded #minimap-open { display: block; }
  @media (min-width: 641px) { #minimap-open { top: 18px; left: 18px; } body.minimap-folded #ctl { left: 90px !important; } }
  @media (max-width: 640px) { #minimap-map, #minimap-zoom, #minimap-up, #minimap-size { padding: 6px 10px; font-size: 12px; } #minimap-size { font-size: 16px; } #minimap-map { top: 40px; } #minimap-up { top: 40px; } }
  body.has-minimap #ctl { left: 240px; }
  body.has-minimap.big-minimap #ctl { left: 380px; }
`;

export function init(ctx) {
  const { P, N, LEN, st, real, COURSE_INFO } = ctx;
  let places = [];
  if (!document.getElementById('minimap-css')) { const s = document.createElement('style'); s.id = 'minimap-css'; s.textContent = CSS; document.head.append(s); }
  const box = document.createElement('div'); box.id = 'minimap'; box.title = 'Course map – click to make it bigger or smaller';
  const cv = document.createElement('canvas'); box.append(cv); document.body.append(box);
  document.body.classList.add('has-minimap');
  // three sizes: folded away (a round button), small, big; on a phone it starts folded away
  let size = localStorage.getItem('golden-hour-ride-minimap') || (matchMedia('(max-width: 640px)').matches ? 'folded' : 'small');
  if (!['folded', 'small', 'big'].includes(size)) size = 'small';
  let big = size === 'big';
  const openBtn = document.createElement('button'); openBtn.id = 'minimap-open'; openBtn.textContent = '🗺'; openBtn.title = 'Show the course map'; openBtn.setAttribute('aria-label', 'Show the course map');
  document.body.append(openBtn);
  const fold = f => { box.classList.toggle('folded', f); document.body.classList.toggle('minimap-folded', f); document.body.classList.toggle('has-minimap', !f); };
  fold(size === 'folded');
  openBtn.addEventListener('click', e => { e.stopPropagation(); size = 'small'; big = false; localStorage.setItem('golden-hour-ride-minimap', size); fold(false); szlabel(); layout(); draw(); });
  const georef = !!(real && real.zone && real.origin);                  // only the German courses carry UTM coordinates, so only they can show a map
  let mapMode = 'plain'; try { const m = localStorage.getItem(MAPKEY); if (MAPS[m]) mapMode = m; } catch {}
  const tiles = new Map(); let redo = 0;
  const tileImg = (mode, z, x, y) => {
    const k = mode + z + '/' + x + '/' + y; let t = tiles.get(k);
    if (!t) { t = { img: new Image(), ok: false }; t.img.onload = () => { t.ok = true; clearTimeout(redo); redo = setTimeout(() => { layout(); draw(); }, 150); }; t.img.src = MAPS[mode].url(z, x, y); tiles.set(k, t); }
    return t;
  };
  const mapOn = () => georef && mapMode !== 'plain';
  const dpr = Math.min(2, devicePixelRatio || 1);
  let W, MH, PH, base, g, toPx;

  // bounds of the road, and of the height profile
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of P) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }

  // zoom: 0 the whole course, 1 about 2.4 km across, 2 about 0.8 km, following you
  const ZS = [0, 1200, 400]; let zoom = 0, vcx = 0, vcz = 0;
  // heading up: the map turns so the way you ride is always at the top (only when zoomed in, as it follows you)
  let up = false; try { up = localStorage.getItem('golden-hour-ride-minimap-up') === '1'; } catch {}
  let phi = 0, headA = 0;
  const looped = !(real && real.loop === false);
  const heading = i => { const j = looped ? (i + 8) % N : Math.min(N - 1, i + 8), k = looped ? i : Math.max(0, Math.min(i, N - 9)); return Math.atan2(P[j].z - P[k].z, P[j].x - P[k].x) + (st.dir < 0 ? Math.PI : 0); };   // (turned round: the other way)
  function layout() {
    W = big ? 340 : 200; MH = W; PH = big ? 64 : 44;
    cv.width = W * dpr; cv.height = (MH + PH) * dpr; cv.style.width = W + 'px'; cv.style.height = (MH + PH) + 'px';
    document.body.classList.toggle('big-minimap', big);
    g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const S = ZS[zoom], bx0 = zoom ? vcx - S : x0, bx1 = zoom ? vcx + S : x1, bz0 = zoom ? vcz - S : z0, bz1 = zoom ? vcz + S : z1;
    const pad = zoom ? 0 : 14, sc = Math.min((W - 2 * pad) / (bx1 - bx0 || 1), (MH - 2 * pad) / (bz1 - bz0 || 1));
    const ox = (W - (bx1 - bx0) * sc) / 2, oz = (MH - (bz1 - bz0) * sc) / 2;
    let toWorld;
    if (zoom && up) {                                                     // turned so that the direction of travel points up, you a little below the middle
      const cph = Math.cos(phi), sph = Math.sin(phi), cy0 = MH * 0.64;
      toPx = (x, z) => { const rx = x - vcx, rz = z - vcz; return [W / 2 + (rx * cph - rz * sph) * sc, cy0 + (rx * sph + rz * cph) * sc]; };
      toWorld = (px, py) => { const u = (px - W / 2) / sc, v = (py - cy0) / sc; return [vcx + u * cph + v * sph, vcz - u * sph + v * cph]; };
    } else {
      toPx = (x, z) => [ox + (x - bx0) * sc, oz + (z - bz0) * sc];      // world z runs south, as the canvas does
      toWorld = (px, py) => [bx0 + (px - ox) / sc, bz0 + (py - oz) / sc];
    }
    // what doesn't move: side roads, the course, the profile
    base = document.createElement('canvas'); base.width = cv.width; base.height = cv.height;
    const b = base.getContext('2d'); b.setTransform(dpr, 0, 0, dpr, 0, 0);
    b.lineCap = b.lineJoin = 'round';
    b.save(); b.beginPath(); b.rect(0, 0, W, MH); b.clip();
    if (mapOn()) {
      const [cE, cN] = real.origin, zone = real.zone;
      const cs = [[0, 0], [W, 0], [0, MH], [W, MH]].map(([px, py]) => { const [wx, wz] = toWorld(px, py); return utmToLl(cE + wx, cN - wz, zone); });
      const lat0 = cs.reduce((a, c) => a + c[0], 0) / 4;
      let z = Math.max(8, Math.min(16, Math.round(Math.log2(156543.03 * Math.cos(lat0 * Math.PI / 180) * sc * dpr))));
      const X = (lon, zz) => (lon + 180) / 360 * 2 ** zz, Y = (lat, zz) => (1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * 2 ** zz;
      let r;
      for (;;) {
        const xs = cs.map(c => X(c[1], z)), ys = cs.map(c => Y(c[0], z));
        r = [Math.floor(Math.min(...xs)), Math.floor(Math.max(...xs)), Math.floor(Math.min(...ys)), Math.floor(Math.max(...ys))];
        if ((r[1] - r[0] + 1) * (r[3] - r[2] + 1) <= 30 || z <= 8) break;       // never more than a few tiles
        z--;
      }
      const n = 2 ** z, corner = (tx, ty) => { const lon = tx / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) * 180 / Math.PI; const [E, Nn] = llToUtm(lat, lon, zone); return toPx(E - cE, cN - Nn); };
      b.save(); b.beginPath(); b.rect(0, 0, W, MH); b.clip();
      b.fillStyle = '#d9d5cc'; b.fillRect(0, 0, W, MH);
      for (let ty = r[2]; ty <= r[3]; ty++) for (let tx = r[0]; tx <= r[1]; tx++) {
        const t = tileImg(mapMode, z, tx, ty); if (!t.ok) continue;
        const [ax, ay] = corner(tx, ty), [bx, by] = corner(tx + 1, ty), [cx, cy] = corner(tx, ty + 1);
        b.save(); b.transform((bx - ax) / 256, (by - ay) / 256, (cx - ax) / 256, (cy - ay) / 256, ax, ay); b.drawImage(t.img, -0.3, -0.3, 256.6, 256.6); b.restore();
      }
      b.fillStyle = 'rgba(20,16,12,.16)'; b.fillRect(0, 0, W, MH);          // a little dimmer, so the course reads
      b.restore();
    }
    if (!mapOn() && real && real.osm && real.osm.side) {
      b.strokeStyle = 'rgba(255,255,255,.22)'; b.lineWidth = 1.2;
      for (const [, , f] of real.osm.side) { b.beginPath(); for (let k = 0; k < f.length; k += 3) b[k ? 'lineTo' : 'moveTo'](...toPx(f[k], f[k + 2])); b.stroke(); }
    }
    for (const casing of mapOn() ? [true, false] : [false]) {
      b.strokeStyle = casing ? 'rgba(15,12,9,.85)' : mapOn() ? '#fff' : 'rgba(255,255,255,.7)'; b.lineWidth = (big ? 3.2 : 2.6) + (casing ? 2.6 : 0); b.beginPath();
      for (let i = 0; i <= N; i += 2) { const q = i >= N ? (real && real.loop === false ? N - 1 : 0) : i; b[i ? 'lineTo' : 'moveTo'](...toPx(P[q].x, P[q].z)); }
      b.stroke();
    }
    // towns and villages: a dot and the name, the bigger places first; a name that would overlap another is left out
    const taken = [];
    b.textBaseline = 'middle';
    for (const [x, z, name, kind] of [...places].sort((p, q) => RANK[p[3]] - RANK[q[3]])) {
      if (kind === 'hamlet' && !big) continue;
      const [px, py] = toPx(x, z);
      if (px < 4 || py < 4 || px > W - 4 || py > MH - 4) continue;
      const size = kind === 'city' || kind === 'town' ? (big ? 12 : 10.5) : kind === 'hamlet' ? 8.5 : (big ? 10.5 : 9);
      b.font = `${kind === 'city' || kind === 'town' ? 700 : 500} ${size}px -apple-system, Helvetica, Arial, sans-serif`;
      const w = b.measureText(name).width, h = size + 2;
      const spots = [[px + 5, py, 'left'], [px - 5, py, 'right'], [px, py - h, 'center'], [px, py + h, 'center']];
      const fit = spots.map(([lx, ly, al]) => { const x0 = al === 'left' ? lx : al === 'right' ? lx - w : lx - w / 2; return [x0, ly - h / 2, w, h, lx, ly, al]; })
        .find(([x0, y0, ww, hh]) => x0 > 2 && x0 + ww < W - 2 && y0 > 2 && y0 + hh < MH - 2 && !taken.some(t => x0 < t[0] + t[2] && x0 + ww > t[0] && y0 < t[1] + t[3] && y0 + hh > t[1]));
      b.fillStyle = 'rgba(255,255,255,.85)'; b.beginPath(); b.arc(px, py, kind === 'hamlet' ? 1.3 : kind === 'city' || kind === 'town' ? 2.6 : 1.9, 0, 6.283); b.fill();
      if (!fit) continue;
      taken.push(fit);
      b.textAlign = fit[6]; b.lineWidth = 3; b.strokeStyle = 'rgba(15,12,9,.75)'; b.strokeText(name, fit[4], fit[5]);
      b.fillStyle = kind === 'hamlet' ? 'rgba(255,255,255,.7)' : 'rgba(255,255,255,.95)'; b.fillText(name, fit[4], fit[5]);
    }
    b.textAlign = 'left'; b.textBaseline = 'alphabetic';
    if (mapOn()) { b.font = '8px -apple-system, Helvetica, Arial, sans-serif'; b.lineWidth = 2.5; b.strokeStyle = 'rgba(15,12,9,.7)'; b.strokeText(MAPS[mapMode].credit, 4, MH - 4); b.fillStyle = 'rgba(255,255,255,.9)'; b.fillText(MAPS[mapMode].credit, 4, MH - 4); }
    const [sx, sy] = toPx(P[0].x, P[0].z);                          // the start line
    b.fillStyle = '#fff'; b.fillRect(sx - 3, sy - 3, 6, 6);
    b.restore();
    // height profile
    b.fillStyle = 'rgba(0,0,0,.22)'; b.fillRect(0, MH, W, PH);
    const prof = i => MH + PH - 6 - (P[i].y - y0) / (y1 - y0 || 1) * (PH - 14);
    b.beginPath(); b.moveTo(0, MH + PH);
    for (let c = 0; c <= W; c++) b.lineTo(c, prof(Math.min(N - 1, Math.floor(c / W * N))));
    b.lineTo(W, MH + PH); b.closePath();
    b.fillStyle = 'rgba(255,255,255,.22)'; b.fill();
    b.font = '10px -apple-system, Helvetica, Arial, sans-serif'; b.fillStyle = 'rgba(255,255,255,.7)';
    b.fillText(`${Math.round(y1)} m`, 4, MH + 11); b.fillText(`${Math.round(y0)} m`, 4, MH + PH - 3);
  }
  if (georef) {                                                         // a small button in the corner: plain course, OpenStreetMap, or the cycling map
    const mb = document.createElement('button'); mb.id = 'minimap-map'; mb.title = 'Map behind the course: none, OpenStreetMap, or CyclOSM';
    const label = () => { mb.textContent = 'Map: ' + (mapMode === 'plain' ? 'off' : MAPS[mapMode].label); };
    mb.addEventListener('click', e => {
      e.stopPropagation(); mapMode = { plain: 'osm', osm: 'cycle', cycle: 'plain' }[mapMode];
      try { localStorage.setItem(MAPKEY, mapMode); } catch {}
      label(); layout(); draw();
    });
    label(); box.append(mb);
  }
  layout();
  if (real) loadPlaces(COURSE_INFO.id, real).then(p => { places = p; layout(); draw(); }).catch(() => {});
  // better heights or a fuller map went into the ride: the profile and the places drawn again
  addEventListener('ghr-world', () => {
    y0 = Infinity; y1 = -Infinity; for (const p of P) { y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    if (real && real.osm && real.osm.places && real.osm.places.length) places = real.osm.places;
    layout(); draw();
  });
  const zb = document.createElement('button'); zb.id = 'minimap-zoom'; zb.title = 'Zoom the map: whole course, a few kilometres around you, or a few hundred metres';
  const zlabel = () => { zb.textContent = ['Zoom: all', 'Zoom: 2 km', 'Zoom: 1 km'][zoom]; };
  zb.addEventListener('click', e => {
    e.stopPropagation(); zoom = (zoom + 1) % 3; zlabel();
    const i = Math.floor(((st.s % LEN) + LEN) % LEN / LEN * N) % N; vcx = P[i].x; vcz = P[i].z; headA = heading(i); phi = -Math.PI / 2 - headA; layout(); draw();
  });
  zlabel(); box.append(zb);
  const ub = document.createElement('button'); ub.id = 'minimap-up'; ub.title = 'North at the top, or the way you ride at the top (the map turns in bends)';
  const ulabel = () => { ub.textContent = up ? 'Heading ↑' : 'North ↑'; };
  ub.addEventListener('click', e => {
    e.stopPropagation(); up = !up; try { localStorage.setItem('golden-hour-ride-minimap-up', up ? '1' : '0'); } catch {}
    if (up && !zoom) { zoom = 1; zlabel(); }
    const i = Math.floor(((st.s % LEN) + LEN) % LEN / LEN * N) % N; vcx = P[i].x; vcz = P[i].z; headA = heading(i); phi = -Math.PI / 2 - headA; ulabel(); layout(); draw();
  });
  ulabel(); box.append(ub);
  const sz = document.createElement('button'); sz.id = 'minimap-size'; sz.title = 'Bigger, or (when big) fold the map away';
  const szlabel = () => { sz.textContent = big ? '✕' : '⤢'; };
  sz.addEventListener('click', e => {             // small -> big -> folded away (the round button brings it back)
    e.stopPropagation();
    if (!big) { big = true; size = 'big'; } else { big = false; size = 'folded'; fold(true); }
    localStorage.setItem('golden-hour-ride-minimap', size); szlabel(); layout(); draw();
  });
  szlabel(); box.append(sz);
  // a click on the height profile jumps to that place on the course
  // (on a phone the map is drawn scaled down: the tap is measured in the canvas's own pixels)
  const jump = e => { const r = cv.getBoundingClientRect(), x = e.clientX - r.left, y = (e.clientY - r.top) * (MH + PH) / r.height; if (y > MH) { st.s = Math.max(0, Math.min(0.9999, x / r.width)) * LEN; draw(); } };
  cv.style.cursor = 'default'; box.style.cursor = 'default'; box.addEventListener('click', jump);
  cv.addEventListener('mousemove', e => { const r = cv.getBoundingClientRect(); cv.style.cursor = e.clientY - r.top > MH ? 'pointer' : 'default'; });

  function draw() {
    g.clearRect(0, 0, W, MH + PH);
    g.drawImage(base, 0, 0, W, MH + PH);
    const i = Math.floor(((st.s % LEN) + LEN) % LEN / LEN * N) % N;
    if (zoom) {                                                           // the window follows you, and turns with you when heading up
      const a = heading(i), turned = Math.abs(Math.atan2(Math.sin(a - headA), Math.cos(a - headA)));
      if (Math.hypot(P[i].x - vcx, P[i].z - vcz) > ZS[zoom] * (up ? 0.05 : 0.3) || (up && turned > 0.04)) { vcx = P[i].x; vcz = P[i].z; headA = a; phi = -Math.PI / 2 - a; layout(); draw(); return; }
    }
    g.save(); g.beginPath(); g.rect(0, 0, W, MH); g.clip();
    // the part of the lap you have ridden
    g.lineCap = g.lineJoin = 'round';
    for (const casing of mapOn() ? [true, false] : [false]) {
      g.strokeStyle = casing ? 'rgba(15,12,9,.85)' : '#ffcf8f'; g.lineWidth = (big ? 3.6 : 3) + (casing ? 2.6 : 0); g.beginPath();
      for (let k = 0; k <= i; k += 2) g[k ? 'lineTo' : 'moveTo'](...toPx(P[k].x, P[k].z));
      g.lineTo(...toPx(P[i].x, P[i].z)); g.stroke();
    }
    // the cars
    if (st.cars) {
      g.fillStyle = 'rgba(255,255,255,.95)';
      for (const c of st.cars) if (c.car.parent && c.car.parent.visible) { const [cx, cy] = toPx(c.car.position.x, c.car.position.z); g.beginPath(); g.arc(cx, cy, 2.2, 0, 6.283); g.fill(); }
    }
    // the others riding with you (a group): a dot in each one's colour
    const dots = st.groupDots ? st.groupDots() : [];
    for (const o of dots) {
      const k = Math.floor(o.s / LEN * N) % N, [ox, oy] = toPx(P[k].x, P[k].z);
      g.globalAlpha = o.fresh ? 1 : 0.5; g.fillStyle = o.colour; g.strokeStyle = '#1a140e'; g.lineWidth = 1.5;
      g.beginPath(); g.arc(ox, oy, big ? 5.5 : 4.5, 0, 6.283); g.fill(); g.stroke(); g.globalAlpha = 1;
    }
    // you, and the way you face
    const [px, py] = toPx(P[i].x, P[i].z), j = (i + 6) % N, a = Math.atan2(P[j].z - P[i].z, P[j].x - P[i].x) + (st.dir < 0 ? Math.PI : 0) + (zoom && up ? phi : 0);
    g.save(); g.translate(px, py); g.rotate(a);
    g.fillStyle = '#ffcf8f'; g.strokeStyle = '#1a140e'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(8, 0); g.lineTo(-5, 5); g.lineTo(-2, 0); g.lineTo(-5, -5); g.closePath(); g.fill(); g.stroke();
    g.restore();
    if (zoom && up) {                                                     // where north is
      const [nx, ny] = toPx(vcx, vcz - ZS[zoom] * 0.75);
      g.font = '700 10px -apple-system, Helvetica, Arial, sans-serif'; g.textAlign = 'center'; g.lineWidth = 3; g.strokeStyle = 'rgba(15,12,9,.8)'; g.fillStyle = '#fff';
      const X = Math.max(9, Math.min(W - 9, nx)), Y = Math.max(12, Math.min(MH - 6, ny)); g.strokeText('N', X, Y); g.fillText('N', X, Y); g.textAlign = 'left';
    }
    g.restore();
    // where you are on the profile, and how far round
    const cx = i / N * W;
    for (const o of dots) { g.fillStyle = o.colour; g.globalAlpha = o.fresh ? 1 : 0.5; g.fillRect(o.s / LEN * W - 1.5, MH + 2, 3, PH - 2); } g.globalAlpha = 1;
    g.strokeStyle = '#ffcf8f'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(cx, MH + 2); g.lineTo(cx, MH + PH); g.stroke();
    g.font = '600 11px -apple-system, Helvetica, Arial, sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'right';
    g.fillText(`${(st.s / 1000).toFixed(1)} / ${(LEN / 1000).toFixed(1)} km`, W - 6, MH + 12); g.textAlign = 'left';
    // the gradient here, beside the marker (over about 20 m)
    { const k = Math.max(1, Math.round(10 / (LEN / N))), a = Math.max(0, i - k), b2 = Math.min(N - 1, i + k);
      const gr = (P[b2].y - P[a].y) / Math.max(1, (b2 - a) * LEN / N) * 100 * (st.dir < 0 ? -1 : 1), txt = (gr >= 0 ? '+' : '') + gr.toFixed(1) + ' %';
      g.font = '700 12px -apple-system, Helvetica, Arial, sans-serif'; g.fillStyle = '#ffcf8f'; g.shadowColor = 'rgba(0,0,0,.8)'; g.shadowBlur = 4;
      const right = cx < W - 60; g.textAlign = right ? 'left' : 'right'; g.fillText(txt, cx + (right ? 5 : -5), MH + 28); g.textAlign = 'left'; g.shadowBlur = 0; }
  }
  let t = 0;
  return dt => { t += dt; if (t > 0.1) { t = 0; draw(); } };
}
