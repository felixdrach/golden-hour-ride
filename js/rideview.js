// One ride, looked at again: the numbers, the route on a map, and power (with the workout's targets), heart rate,
// cadence, speed and height over the ride. Moving over a chart shows that moment everywhere, the map included.
// The samples are one per riding second: { t, d, s, v, p, hr, cad, alt, lat, lon, tr, wt, lr } (js/training.js).
// lr (left share of the power in %, 10 s mean) is there only when the trainer sent a pedal power balance.

import { climbed, jumpAt } from './climb.js';
import { pieces, piecesRow, sameRow, SPANS, spanTxt, powerBest, bestOf } from './analysis.js';
import { climbsRow } from './climbs.js';
import { leftShare, isEven, lrTxt } from './evenlegs.js';

const W = 1000;
const fmt = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };

// a line of at most ~1200 points (the mean of each bucket), so a long ride draws quickly
function line(vals, lo, hi, H, n) {
  const B = Math.max(1, Math.ceil(n / 1200)), out = [];
  for (let i = 0; i < n; i += B) {
    let a = 0, k = 0; for (let j = i; j < Math.min(n, i + B); j++) if (vals[j] != null) { a += vals[j]; k++; }
    if (!k) { out.push(null); continue; }
    out.push(`${((i + B / 2) / Math.max(1, n - 1) * W).toFixed(1)},${(H - 2 - (a / k - lo) / Math.max(1e-6, hi - lo) * (H - 6)).toFixed(1)}`);
  }
  let d = '', pen = false;
  for (const p of out) { if (p == null) { pen = false; continue; } d += (pen ? ' L' : ' M') + p; pen = true; }
  return d;
}
const range = (vals, pad = 0.08, floor = null) => {
  let lo = Infinity, hi = -Infinity; for (const v of vals) if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!isFinite(lo)) return null;
  if (floor != null) lo = Math.min(lo, floor);
  const p = (hi - lo || 10) * pad; return [lo - (floor != null ? 0 : p), hi + p];
};
const roll = (a, w) => { const out = new Array(a.length); let s = 0, k = 0; for (let i = 0; i < a.length; i++) { s += a[i] || 0; k++; if (i >= w) { s -= a[i - w] || 0; k--; } out[i] = s / k; } return out; };

export function stats(r) {
  const S = r.samples, n = S.t.length, k = r.step || 1;     // k: seconds per sample (2 for a very long ride from the cloud)
  const up = climbed(S, k);       // (skips are no climb)
  const p30 = roll(S.p, Math.round(30 / k)), np = Math.pow(p30.reduce((a, v) => a + v ** 4, 0) / n, 0.25);
  const hrs = S.hr.filter(v => v != null), cads = (S.cad || []).filter(v => v > 0);
  const km = (S.d[n - 1] - S.d[0]) / 1000;
  return { secs: n * k, km, up, pw: S.p.reduce((a, v) => a + (v || 0), 0) / n, np, max: Math.max(...S.p.map(v => v || 0)), kj: S.p.reduce((a, v) => a + (v || 0), 0) * k / 1000,
    hr: hrs.length ? hrs.reduce((a, v) => a + v, 0) / hrs.length : null, hrMax: hrs.length ? Math.max(...hrs) : null,
    cad: cads.length ? cads.reduce((a, v) => a + v, 0) / cads.length : null, kmh: km / (n * k / 3600) };
}

// Aerobic decoupling (Pa:HR): how much the heart rate drifts at the same power from the first half of a steady ride to the
// second. Under 5 %: a good aerobic base for that length and effort. Only for rides of 40 minutes or more (without the first
// 10 and the last 5), with a heart rate for most of it, ridden steadily (normalised power at most 8 % over the average) and
// easy (under 80 % of FTP); else null, as intervals or a long freewheel would make the number meaningless.
export function decoupling(r, ftp) {
  const S = r.samples, k = r.step || 1, a = Math.round(600 / k), b = S.t.length - Math.round(300 / k);
  if (!S.hr || b - a < 1500 / k) return null;
  const half = (i0, i1) => { let p = 0, h = 0, nh = 0; for (let i = i0; i < i1; i++) { p += S.p[i] || 0; if (S.hr[i] != null) { h += S.hr[i]; nh++; } } return nh > (i1 - i0) * 0.8 ? [p / (i1 - i0), h / nh] : null; };
  const m = (a + b) >> 1, h1 = half(a, m), h2 = half(m, b); if (!h1 || !h2 || h1[0] < 50 || h2[0] < 50) return null;
  const mid = S.p.slice(a, b), avg = mid.reduce((x, v) => x + (v || 0), 0) / mid.length, p30 = roll(mid, Math.round(30 / k));
  const np = Math.pow(p30.reduce((x, v) => x + v ** 4, 0) / p30.length, 0.25);
  if (np > avg * 1.08 || (ftp && avg > ftp * 0.8)) return null;
  return ((h1[0] / h1[1]) / (h2[0] / h2[1]) - 1) * 100;
}

// Left/right balance: the left share over the ride, weighted by power (a hard minute counts more than freewheeling), and
// how it moved between easy and hard riding (from 75 % of FTP) and from the first half to the second, where each part has
// at least 2 minutes. null when the ride has no balance.
export function balance(r, ftp) {
  const S = r.samples, k = r.step || 1; if (!S.lr) return null;
  const mean = (i0, i1, ok) => { let a = 0, w = 0, m = 0; for (let i = i0; i < Math.min(i1, S.lr.length); i++) { const b = S.lr[i], p = S.p[i] || 0; if (b == null || p < 30 || !ok(p)) continue; a += b * p; w += p; m++; } return m * k >= 120 ? a / w : null; };
  const n = S.t.length, all = mean(0, n, () => true); if (all == null) return null;
  const cut = ftp ? ftp * 0.75 : null;
  return { all, easy: cut ? mean(0, n, p => p < cut) : null, hard: cut ? mean(0, n, p => p >= cut) : null, first: mean(0, n >> 1, () => true), second: mean(n >> 1, n, () => true) };
}
// left · right of this ride and the ones before it, side by side (list: [{ id, lr }], any order; needs two)
function lrRow(r, list) {
  const lr = leftShare(r); if (lr == null) return '';
  const all = [...list.filter(x => x.id < r.id), { id: r.id, lr }].sort((a, b) => a.id < b.id ? -1 : 1).slice(-8); if (all.length < 2) return '';
  return `<div class="glass sec rv-lr"><h3>LEFT / RIGHT · YOUR LAST RIDES</h3><div class="facts rv-facts">${all.map(x => `<div class="fact"><b style="color:${isEven(x.lr) ? '#53d17a' : '#ffd166'}">${lrTxt(x.lr)}</b><span>${new Date(x.id).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}${x.id === r.id ? ' · this ride' : ''}</span></div>`).join('')}</div>
    <p class="note" style="margin:10px 0 0">Green: 48 to 52, even enough. The trainer estimates the split, so look at how it moves over the weeks. A hint while riding: Settings › Even legs.</p></div>`;
}

// el: where it goes. r: the ride (with samples). opt: { tileUrl(z, x, y) or null, workout (from WORKOUTS) or null, expand, zoneCol, esc }
export function drawRide(el, r, opt) {
  const S = r.samples, n = S.t.length, st = stats(r), esc = opt.esc, k = r.step || 1;
  const wo = opt.workout, ftp = (r.workout && r.workout.ftp) || opt.ftp;
  // the workout's target at each second (from the seconds into it that were recorded)
  let target = null, free = null;          // free: a step with no set power (sprint, 20-minute test): as hard as you can
  if (wo && S.wt && S.wt.some(v => v != null)) {
    const steps = opt.expand(wo), ends = []; let acc = 0; for (const [sec, f, o] of steps) { acc += sec; ends.push([acc, f, !!(o && o.free)]); }
    const endOf = t => t == null ? null : ends.find(x => t < x[0]);
    free = S.wt.map(t => { const e = endOf(t); return !!(e && e[2]); });
    target = S.wt.map(t => { const e = endOf(t); return e && !e[2] ? e[1] * ftp : null; });
  }
  const has = { hr: S.hr.some(v => v != null), cad: (S.cad || []).some(v => v > 0), geo: S.lat.some(v => v != null), lr: !!S.lr && S.lr.some(v => v != null) };
  const dc = has.hr ? decoupling(r, ftp) : null, bl = has.lr ? balance(r, ftp) : null;
  const LRC = '#d9c2ff', lrNote = 'Left/right balance: each leg\'s share of your power, as the trainer measured it (left first). Within 48–52 is usual; a trainer estimates it from the flywheel, so read the trend more than one number.';
  const lrFacts = !bl ? '' : `<div class="fact" title="${lrNote}"><b style="color:${LRC}">${lrTxt(bl.all)}</b><span>left / right balance %</span></div>`
    + (bl.easy != null && bl.hard != null ? `<div class="fact" title="${lrNote} Easy: under 75 % of FTP; hard: from there up."><b style="color:${LRC}">${Math.round(bl.easy)} → ${Math.round(bl.hard)} %</b><span>left share easy → hard</span></div>` : '')
    + (bl.first != null && bl.second != null ? `<div class="fact" title="${lrNote} A leg that tires shows as its share falling in the second half."><b style="color:${LRC}">${Math.round(bl.first)} → ${Math.round(bl.second)} %</b><span>left share 1st → 2nd half</span></div>` : '');
  const fact = (b, s, col) => `<div class="fact"><b${col ? ` style="color:${col}"` : ''}>${b}</b><span>${s}</span></div>`;
  const bests = () => {                    // (the best of the six weeks before it, where there is something to beat)
    const now = powerBest(r), t = +new Date(r.id), was = bestOf((opt.sums || []).filter(x => +new Date(x.id) < t && t - new Date(x.id) < 42 * 864e5)), real = !(opt.sum && opt.sum.demo);
    return [60, 300, 1200].map(s => { const i = SPANS.indexOf(s), up = real && was[i] && now[i] > was[i].w; return now[i] ? fact(now[i] + ' W', `best ${spanTxt(s)}${up ? ' · best in 6 weeks' : ''}`, up ? '#53d17a' : '') : ''; }).join('');
  };
  const day = new Date(S.t[0]);
  el.innerHTML = `
    <div class="glass sec"><div class="facts rv-facts">
      ${fact(fmt(st.secs), 'riding time')}${fact(st.km.toFixed(1) + ' km', 'distance')}${fact(Math.round(st.up) + ' m', 'climbing')}${fact(st.kmh.toFixed(1) + ' km/h', 'average speed')}
      ${fact(Math.round(st.pw) + ' W', 'average power')}${fact(Math.round(st.np) + ' W', 'normalised power')}${fact(Math.round(st.max) + ' W', 'best second')}${fact(Math.round(st.kj) + ' kJ', 'work')}
      ${has.hr ? fact('♥︎ ' + Math.round(st.hr), 'average heart rate', '#ff8a80') + fact('♥︎ ' + st.hrMax, 'highest heart rate', '#ff8a80') : ''}
      ${has.cad ? fact(Math.round(st.cad) + ' rpm', 'average cadence') : ''}
      ${bests()}
      ${lrFacts}
      ${dc != null ? `<div class="fact" title="Aerobic decoupling (Pa:HR): how much your heart rate drifted at the same power from the first half of this steady ride to the second. Under 5 % shows a good aerobic base for this length and effort."><b style="color:${dc < 5 ? '#53d17a' : dc < 8 ? '#ffd166' : '#ff8a6a'}">${dc.toFixed(1)} %</b><span>heart rate drift (${dc < 5 ? 'good base' : dc < 8 ? 'some drift' : 'base still building'})</span></div>` : ''}
      ${fact(day.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }), day.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' }))}
    </div></div>
    ${piecesRow(pieces(r, wo && opt.expand(wo), opt.warm || 0))}${sameRow(r, opt.sums || [], opt.sum)}
    ${climbsRow(r, opt.sums || [], !!(opt.sum && opt.sum.demo))}
    ${lrRow(r, opt.lrs || [])}
    <div class="rv-top">${has.geo ? '<div class="glass sec rv-map" id="rv-map"></div>' : ''}<div class="glass sec rv-read" id="rv-read"><h3>THIS MOMENT</h3><div id="rv-now" class="note">Move over the charts to see any moment of the ride.</div></div></div>
    <div class="glass sec rv-charts" id="rv-charts"></div>`;

  // the charts, one under the other, all over the same time
  const charts = [];
  const add = (name, col, vals, H, { lo0 = null, unit = '', fill = false, under = '', rg = null } = {}) => {
    rg = rg || range(vals, 0.08, lo0); if (!rg) return;
    if (typeof under === 'function') under = under(rg, H);
    const d = line(vals, rg[0], rg[1], H, n);
    charts.push({ name, col, vals, unit, html: `<div class="rv-c"><div class="rv-l"><b style="color:${col}">${name}</b><span>${Math.round(rg[1])} ${unit}</span><span>${Math.round(rg[0])}</span></div>
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="height:${H}px">${under}${fill ? `<path d="${d} L${W},${H} L0,${H} Z" fill="${col}" fill-opacity=".18" stroke="none"/>` : ''}<path d="${d}" fill="none" stroke="${col}" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg></div>` });
    return rg;
  };
  add('Height', '#ffcf8f', S.alt, 70, { unit: 'm', fill: true });
  // power: 3 s average over the workout's targets (its blocks in their zone colours)
  const p3 = roll(S.p, 3);
  const pr = range([...p3, ...(target || [])], 0.08, 0);
  let under = '';
  if (target && pr) {
    const H = 120; let i = 0;
    while (i < n) {
      if (free[i]) { let j = i; while (j < n && free[j]) j++;      // all out: the whole height, in the hardest zone's colour
        under += `<rect x="${(i / (n - 1) * W).toFixed(1)}" y="0" width="${Math.max(1, (j - i) / (n - 1) * W).toFixed(1)}" height="${H}" fill="${opt.zoneCol(2)}" opacity=".35"/>`; i = j; continue; }
      if (target[i] == null) { i++; continue; }
      let j = i; while (j < n && target[j] === target[i]) j++;
      const y = H - 2 - (target[i] - pr[0]) / (pr[1] - pr[0]) * (H - 6);
      under += `<rect x="${(i / (n - 1) * W).toFixed(1)}" y="${y.toFixed(1)}" width="${((j - i) / (n - 1) * W).toFixed(1)}" height="${(H - y).toFixed(1)}" fill="${opt.zoneCol(target[i] / ftp)}" opacity=".35"/>`;
      i = j;
    }
  }
  if (pr) charts.push({ name: 'Power', col: '#ffffff', vals: S.p, unit: 'W', html: `<div class="rv-c"><div class="rv-l"><b>Power</b><span>${Math.round(pr[1])} W</span><span>0</span>${wo ? `<span class="wo">${esc(wo.name)}</span>` : ''}</div>
    <svg viewBox="0 0 ${W} 120" preserveAspectRatio="none" style="height:120px">${under}<path d="${line(p3, pr[0], pr[1], 120, n)}" fill="none" stroke="#fff" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg></div>` });
  if (has.hr) add('Heart rate', '#ff8a80', S.hr, 80, { unit: 'bpm' });
  if (has.cad) add('Cadence', '#8fd3ff', roll(S.cad.map(v => v || null), 5), 70, { unit: 'rpm' });
  if (bl) {                // the left share, 30 s mean, round a dashed line at 50 % (at least 44–56 high, so a steady 50 looks flat)
    const lr30 = S.lr.map((_, i) => { let a = 0, w = 0; for (let j = Math.max(0, i - Math.round(30 / k)); j <= i; j++) { const b = S.lr[j], p = S.p[j] || 0; if (b != null && p >= 30) { a += b * p; w += p; } } return w ? a / w : null; });
    const rg0 = range(lr30, 0.1), d = Math.max(6, Math.abs(rg0[0] - 50), Math.abs(rg0[1] - 50));
    add('Left share', LRC, lr30, 60, { unit: '%', rg: [50 - d, 50 + d], under: (rg, H) => `<line x1="0" x2="${W}" y1="${(H - 2 - (50 - rg[0]) / (rg[1] - rg[0]) * (H - 6)).toFixed(1)}" y2="${(H - 2 - (50 - rg[0]) / (rg[1] - rg[0]) * (H - 6)).toFixed(1)}" stroke="#fff" stroke-opacity=".35" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>` });
  }
  add('Speed', '#9be39b', S.v.map(v => v * 3.6), 70, { unit: 'km/h', lo0: 0 });
  const box = el.querySelector('#rv-charts');
  box.innerHTML = charts.map(c => c.html).join('') + `<div class="rv-x"><span>0:00</span><span>${fmt(n * k / 2)}</span><span>${fmt(n * k)}</span></div><div class="rv-cur" hidden></div>`;

  // the map, drawn from tiles of the chosen style (plain: on a dark ground)
  let mark = () => {};
  if (has.geo) {
    const mw = 560, mh = 340, ll = []; for (let i = 0; i < n; i++) if (S.lat[i] != null) ll.push([S.lat[i], S.lon[i], i]);
    const M = ([la, lo], z) => { const k = 256 * 2 ** z, s = Math.sin(la * Math.PI / 180); return [(lo + 180) / 360 * k, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * k]; };
    let z = 17, xs, ys;
    for (; z > 3; z--) { const p = ll.map(q => M(q, z)); xs = p.map(q => q[0]); ys = p.map(q => q[1]); if (Math.max(...xs) - Math.min(...xs) < mw - 30 && Math.max(...ys) - Math.min(...ys) < mh - 30) break; }
    const ox = (Math.min(...xs) + Math.max(...xs)) / 2 - mw / 2, oy = (Math.min(...ys) + Math.max(...ys)) / 2 - mh / 2;
    const P = q => { const m = M(q, z); return [m[0] - ox, m[1] - oy]; };
    let tiles = '';
    if (opt.tileUrl) for (let tx = Math.floor(ox / 256); tx <= Math.floor((ox + mw) / 256); tx++) for (let ty = Math.floor(oy / 256); ty <= Math.floor((oy + mh) / 256); ty++)
      tiles += `<image href="${opt.tileUrl(z, tx, ty)}" x="${tx * 256 - ox}" y="${ty * 256 - oy}" width="256" height="256"/>`;
    const step = Math.max(1, Math.floor(ll.length / 1500)), pts = ll.filter((_, k) => k % step === 0).map(q => P(q).map(v => v.toFixed(1)).join(',')).join(' L');
    const s0 = P(ll[0]);
    el.querySelector('#rv-map').innerHTML = `<svg viewBox="0 0 ${mw} ${mh}"><clipPath id="rvclip"><rect width="${mw}" height="${mh}" rx="10"/></clipPath><g clip-path="url(#rvclip)"><rect width="${mw}" height="${mh}" fill="${opt.tileUrl ? '#ddd' : '#26332a'}"/>${tiles}
      <path d="M${pts}" fill="none" stroke="#1b140c" stroke-width="6" stroke-linejoin="round" opacity=".35"/><path d="M${pts}" fill="none" stroke="#ff6a2b" stroke-width="3.5" stroke-linejoin="round"/>
      <circle cx="${s0[0].toFixed(1)}" cy="${s0[1].toFixed(1)}" r="5" fill="#53d17a" stroke="#fff" stroke-width="1.5"/><circle id="rv-dot" r="7" fill="#ffcf8f" stroke="#1b140c" stroke-width="2" visibility="hidden"/>
      ${opt.tileUrl ? `<text x="${mw - 6}" y="${mh - 6}" text-anchor="end" font-size="9" fill="#333">© OpenStreetMap</text>` : ''}</g></svg>`;
    const dot = el.querySelector('#rv-dot');
    mark = i => {
      let k = 0, lo = 0, hi = ll.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (ll[m][2] < i) lo = m + 1; else hi = m; } k = lo;
      const p = P(ll[k]); dot.setAttribute('cx', p[0].toFixed(1)); dot.setAttribute('cy', p[1].toFixed(1)); dot.setAttribute('visibility', 'visible');
    };
  }

  // one moment: a line through every chart, its numbers on the side, the dot on the map
  const cur = box.querySelector('.rv-cur'), now = el.querySelector('#rv-now');
  const show = clientX => {
    const rc = box.querySelector('svg').getBoundingClientRect(), f = Math.max(0, Math.min(1, (clientX - rc.left) / rc.width)), i = Math.round(f * (n - 1));
    cur.hidden = false; cur.style.left = (rc.left - box.getBoundingClientRect().left + f * rc.width) + 'px';
    let j = i; while (j > 0 && i - j < Math.round(10 / k) && !jumpAt(S, j, k)) j--;      // (the gradient not over a skip)
    const grade = S.d[i] - S.d[j] > 5 ? (S.alt[i] - S.alt[j]) / (S.d[i] - S.d[j]) * 100 : 0;
    const row = (k, v, col) => `<div class="row"><span>${k}</span><b${col ? ` style="color:${col}"` : ''}>${v}</b></div>`;
    now.className = 'rv-rows';
    now.innerHTML = row('time', fmt(i * k)) + row('distance', ((S.d[i] - S.d[0]) / 1000).toFixed(2) + ' km') + row('height', Math.round(S.alt[i]) + ' m · ' + grade.toFixed(1) + ' %')
      + row('power', Math.round(p3[i]) + ' W' + (free && free[i] ? ' <small>(all out)</small>' : target && target[i] != null ? ` <small>(target ${Math.round(target[i])})</small>` : ''))
      + (has.hr ? row('heart rate', S.hr[i] != null ? '♥︎ ' + S.hr[i] : '–', '#ff8a80') : '') + (has.cad ? row('cadence', (S.cad[i] || 0) + ' rpm', '#8fd3ff') : '')
      + (has.lr ? row('left / right', S.lr[i] != null ? lrTxt(S.lr[i]) + ' %' : '–', LRC) : '')
      + row('speed', (S.v[i] * 3.6).toFixed(1) + ' km/h', '#9be39b');
    mark(i);
  };
  box.addEventListener('pointermove', e => show(e.clientX));
  box.addEventListener('pointerdown', e => show(e.clientX));
}

export const CSS = `
  #home .rv-facts { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)) !important; }
  #home .rv-top { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 16px; }
  #home .rv-map svg { display: block; width: 100%; height: auto; }
  #home .rv-rows .row { display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid rgba(255,255,255,.07); font-size: 14px; }
  #home .rv-rows .row span { opacity: .65; } #home .rv-rows small { opacity: .6; font-weight: 400; }
  #home .rv-charts { position: relative; touch-action: pan-y; }
  #home .rv-c { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 10px; align-items: stretch; margin-bottom: 8px; }
  #home .rv-c svg { display: block; width: 100%; background: rgba(255,255,255,.03); border-radius: 6px; }
  #home .rv-l { display: flex; flex-direction: column; justify-content: space-between; font-size: 11px; opacity: .85; } #home .rv-l b { font-size: 13px; font-weight: 600; } #home .rv-l .wo { opacity: .7; }
  #home .rv-x { display: flex; justify-content: space-between; margin-left: 102px; font-size: 11px; opacity: .6; }
  #home .rv-cur { position: absolute; top: 16px; bottom: 30px; width: 1px; background: #fff; opacity: .7; pointer-events: none; }
  @media (max-width: 760px) { #home .rv-top { grid-template-columns: 1fr; } #home .rv-c { grid-template-columns: 64px minmax(0, 1fr); } #home .rv-x { margin-left: 74px; } }
`;
