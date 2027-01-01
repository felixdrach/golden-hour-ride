// What the rides say over time, and within one ride. From the recorded seconds each ride's summary (js/cloud.js, rideSum) gets
//   ph: seconds at each power, in steps of 5 W (index 25 = 125 W), so the zones follow your FTP when it changes
//   hp: [[W, bpm], …] steady stretches while still fresh (mostly the warm-up): what your heart does at that power
// The History page draws from the summaries, so rides from your other devices count too; the ride view uses the seconds.
import { feelTxt, feelCol } from './feel.js';

const roll = (a, w) => { const out = new Array(a.length); let s = 0, k = 0; for (let i = 0; i < a.length; i++) { s += a[i] || 0; k++; if (i >= w) { s -= a[i - w] || 0; k--; } out[i] = s / k; } return out; };
const mean = a => a.reduce((x, v) => x + v, 0) / a.length;
const median = a => { const b = [...a].sort((x, y) => x - y), m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };

// the best average power over 5 s … 60 min of a ride, [W, …] in the order of SPANS (null: the ride was shorter)
export const SPANS = [5, 15, 30, 60, 120, 300, 600, 1200, 1800, 3600];
export const spanTxt = s => s < 60 ? s + ' s' : s / 60 + ' min';
export function powerBest(r) {
  const k = r.step || 1, sum = [0]; for (const p of r.samples.p) sum.push(sum[sum.length - 1] + (p > 0 && p < 2500 ? p : 0));
  return SPANS.map(s => { const w = Math.round(s / k); if (w < 1 || w >= sum.length || (k > 1 && s < 10)) return null; let b = 0; for (let i = w; i < sum.length; i++) b = Math.max(b, sum[i] - sum[i - w]); return Math.round(b / w); });
}
// over several rides: { w, x } for each span (x: the ride it was)
export const bestOf = list => SPANS.map((_, i) => list.reduce((b, x) => !x.demo && x.pc && x.pc[i] && (!b || x.pc[i] > b.w) ? { w: x.pc[i], x } : b, null));
// one workout and the same again: your own ones can be changed, so their steps are part of it
export const woKey = w => w.steps ? w.id + '~' + JSON.stringify(w.steps).split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36) : w.id;

const STEP = 5, TOP = 120;
export function powerSeconds(r) {
  const S = r.samples, k = r.step || 1, h = [];
  for (const p of S.p) { const i = Math.min(TOP, Math.max(0, Math.round((p || 0) / STEP))); while (h.length <= i) h.push(0); h[i] += k; }
  return h;
}

/* Steady stretches in the first 20 minutes: at least 90 s within 8 % of their own mean, the heart rate from their last 45 s (it
   needs a minute to settle), at most 4 minutes of each, only while the power goes up or stays: after the first hard effort the
   heart rate stays raised and would not compare. A strap that hangs on one number does not count. */
export function freshPulse(r) {
  const S = r.samples, k = r.step || 1, n = Math.min(S.t.length, Math.round(1200 / k)); if (!S.hr) return [];
  const p10 = roll(S.p, Math.max(1, Math.round(10 / k))), p30 = roll(S.p, Math.max(1, Math.round(30 / k))), out = [], len = Math.round(90 / k), cap = Math.round(240 / k);
  let i = Math.round(60 / k);
  while (i < n - len) {
    let j = i, sum = 0; while (j < n) { const m = j > i ? sum / (j - i) : p10[i]; if (Math.abs(p10[j] - m) > Math.max(8, m * 0.08)) break; sum += p10[j]; j++; }
    const last = out[out.length - 1];
    if (last && p30.slice(i, j + 1).some(v => v > last[0] * 1.4 + 20)) break;       // (an effort: no longer fresh)
    if (j - i < len) { i = Math.max(i + 1, Math.min(j, i + Math.round(5 / k))); continue; }
    const e = Math.min(j, i + cap), P = mean(S.p.slice(i, e).map(v => v || 0)), hr = S.hr.slice(i, e).filter(v => v), tail = S.hr.slice(e - Math.round(45 / k), e).filter(v => v);
    if (last && P < last[0] - 5) break;
    if (P >= 60 && tail.length >= 40 / k && hr.length > (e - i) * 0.9 && new Set(hr).size >= 3) out.push([Math.round(P), Math.round(mean(tail) * 10) / 10]);
    i = j;
  }
  return out;
}

/* The heart rate at one and the same power, ride by ride. The power: the middle of all your steady stretches. How much the
   heart rate rises per watt is worked out from all rides together (each against its own mean), so a ride whose stretches
   were a bit easier or harder still compares. null with fewer than 4 rides. */
export function pulseTrend(list, now = Date.now(), days = 84) {
  const rs = list.filter(x => !x.demo && x.hp && x.hp.length && now - new Date(x.id) < days * 864e5).sort((a, b) => a.id < b.id ? -1 : 1);
  if (rs.length < 4) return { n: rs.length, pts: null };
  const ref = Math.round(median(rs.flatMap(x => x.hp.map(q => q[0]))) / 5) * 5; let sxy = 0, sxx = 0;
  for (const { hp } of rs) { const mp = mean(hp.map(q => q[0])), mh = mean(hp.map(q => q[1])); for (const [p, h] of hp) { sxy += (p - mp) * (h - mh); sxx += (p - mp) ** 2; } }
  const b = sxx > 1500 ? Math.max(0.15, Math.min(0.7, sxy / sxx)) : 0.35;
  const pts = rs.map(x => { const q = x.hp.filter(v => Math.abs(v[0] - ref) <= 40); return q.length ? { x, at: +new Date(x.id), v: mean(q.map(([p, h]) => h - b * (p - ref))) } : null; }).filter(Boolean);
  if (pts.length < 4) return { n: pts.length, pts: null };
  const part = (a, z) => pts.filter(q => now - q.at >= a * 864e5 && now - q.at < z * 864e5).map(q => q.v), late = part(0, 28), early = part(28, 56);
  return { n: pts.length, pts, ref, diff: late.length >= 3 && early.length >= 3 ? median(late) - median(early) : null };
}

// time by intensity: shares of FTP, the same borders as the ride bar's zones
export const LEVELS = [['Easy & endurance', 'under 75 % of FTP', '#4a90e2'], ['Tempo & threshold', '75 to 105 %', '#cb8a24'], ['Above FTP', 'over 105 %', '#d6456b']];
export const levels = (ph, ftp) => { const o = [0, 0, 0]; (ph || []).forEach((s, i) => { const f = i * STEP / ftp; o[f < 0.75 ? 0 : f < 1.05 ? 1 : 2] += s; }); return o; };
const monday = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (d.getDay() + 6) % 7); return d; };
export function weeks(list, ftp, n = 8, now = Date.now()) {
  const out = []; for (let i = n - 1; i >= 0; i--) { const d = monday(now); d.setDate(d.getDate() - 7 * i); out.push({ from: +d, z: [0, 0, 0], rides: 0 }); }
  for (const x of list) { if (x.demo || !x.ph) continue; const w = out.find(o => o.from === +monday(new Date(x.id))); if (!w) continue; w.rides++; levels(x.ph, ftp).forEach((s, i) => { w.z[i] += s; }); }
  return out;
}

/* The blocks of the workout, as ridden: runs of work steps (from 75 % of FTP or all out, two minutes or more; the short rests
   inside a 30/15 set belong to it) after the warm-up. Without at least two of them: the ride in even parts of about 10 minutes. */
export function pieces(r, steps, warm = 0) {
  const S = r.samples, k = r.step || 1, n = S.t.length;
  if (!S.hr || S.hr.filter(v => v).length < n * 0.5) return null;
  const cut = (i0, i1) => { const p = S.p.slice(i0, i1), h = S.hr.slice(i0, i1).filter(v => v), e = S.hr.slice(Math.max(i0, i1 - Math.round(30 / k)), i1).filter(v => v);
    return { from: i0 * k, secs: (i1 - i0) * k, w: mean(p.map(v => v || 0)), hr: h.length > (i1 - i0) * 0.8 ? mean(h) : null, end: e.length >= 15 / k ? mean(e) : null }; };
  if (steps && S.wt) {
    let i0 = 0; for (let i = 1; i < n; i++) if (S.wt[i] != null && S.wt[i - 1] != null && S.wt[i] < S.wt[i - 1] - 5) i0 = i;     // (started again: the last go)
    const runs = []; let acc = 0, cur = null;
    steps.forEach(([sec, f, o], i) => {
      const work = i >= warm && (f >= 0.75 || (o && o.free));
      if (work) { if (!cur) runs.push(cur = { a: acc, b: 0 }); cur.b = acc + sec; } else if (sec > 30) cur = null;
      acc += sec;
    });
    const bl = runs.filter(q => q.b - q.a >= 120).map(q => {
      let a = -1, z = -1; for (let i = i0; i < n; i++) if (S.wt[i] != null && S.wt[i] >= q.a && S.wt[i] < q.b) { if (a < 0) a = i; z = i + 1; }
      return a >= 0 && (z - a) * k >= Math.max(90, (q.b - q.a) * 0.6) ? cut(a, z) : null;            // (skipped or broken off: left out)
    }).filter(Boolean);
    if (bl.length >= 2) return { kind: 'block', list: bl };
  }
  if (n * k < 1800) return null;
  const m = Math.max(3, Math.min(8, Math.round(n * k / 600)));
  return { kind: 'part', list: Array.from({ length: m }, (_, i) => cut(Math.round(n * i / m), Math.round(n * (i + 1) / m))) };
}

const fmt = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const hm = s => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h` : `${m} min`; };
const dm = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// the ride view's two rows: heart rate block by block, and the same workout before
export function piecesRow(q) {
  if (!q) return '';
  const block = q.kind === 'block', a = q.list[0], z = q.list[q.list.length - 1];
  let say = '';
  if (block && a.end && z.end) {
    const d = Math.round(z.end) - Math.round(a.end), same = Math.abs(z.w / Math.max(1, a.w) - 1) <= 0.05;
    say = !same ? 'First and last block were not at the same power, so their heart rates do not compare directly.'
      : d >= 3 ? `At the same power your heart rate ended ${d} bpm higher in the last block than in the first. The smaller that rise gets over the weeks, the better you hold the effort.`
      : d <= -3 ? `At the same power your heart rate ended ${-d} bpm lower in the last block than in the first.` : 'Your heart rate ended about the same in the first and the last block: evenly held.';
  }
  return `<div class="glass sec an-p"><h3>HEART RATE ${block ? 'BLOCK BY BLOCK' : 'THROUGH THE RIDE'}</h3><div class="facts rv-facts">${q.list.map((x, i) => `<div class="fact"><span>${block ? 'Block ' + (i + 1) : 'from ' + fmt(x.from)} · ${fmt(x.secs)}</span>
      <b style="color:#ff8a80">${x.hr ? '♥︎ ' + Math.round(x.hr) : '♥︎ –'}</b><span>${Math.round(x.w)} W${block && x.end ? ` · end ♥︎ ${Math.round(x.end)}` : ''}</span></div>`).join('')}</div>${say ? `<p class="note" style="margin:10px 0 0">${say}</p>` : ''}</div>`;
}
export function sameRow(r, list, now) {
  const id = r.workout && woKey(r.workout); if (!id || !now) return '';
  const all = [...list.filter(x => x.wo === id && !x.demo && x.id < r.id && x.secs >= 300).sort((a, b) => a.id < b.id ? -1 : 1).slice(-5), { ...now, me: true }]; if (all.length < 2) return '';
  return `<div class="glass sec an-s"><h3>THE SAME WORKOUT BEFORE</h3><div class="facts rv-facts">${all.map(x => `<div class="fact"><span>${dm(x.id)}${x.me ? ' · this ride' : ''} · ${hm(x.secs)}</span><b>${Math.round(x.pw)} W${x.hr ? ` <small style="color:#ff8a80">♥︎ ${Math.round(x.hr)}</small>` : ''}</b><span${x.feel ? ` style="opacity:1;color:${feelCol(x.feel)}"` : ''}>${feelTxt(x.feel) || 'not rated'}</span></div>`).join('')}</div>
    <p class="note" style="margin:10px 0 0">Average power, average heart rate and how it felt. The same power at a lower heart rate, or feeling easier: you got fitter.</p></div>`;
}

// best power over each length of time: the last six weeks against everything before
function curve(list, opt, now = Date.now()) {
  const cut = now - 42 * 864e5, late = bestOf(list.filter(x => +new Date(x.id) >= cut)), old = bestOf(list.filter(x => +new Date(x.id) < cut));
  const n = SPANS.filter((_, i) => late[i] || old[i]).length; if (n < 3) return null;
  const top = Math.ceil(Math.max(...[...late, ...old].map(q => q ? q.w : 0)) * 1.06 / 100) * 100, lx = s => Math.log(s), X = i => 2 + (lx(SPANS[i]) - lx(5)) / (lx(3600) - lx(5)) * 96, Y = w => (1 - w / top) * 100;
  const line = (a, c, w) => { const p = a.map((q, i) => q ? `${X(i).toFixed(2)},${Y(q.w).toFixed(2)}` : null).filter(Boolean); return p.length > 1 ? `<polyline points="${p.join(' ')}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` : ''; };
  const has = old.some(Boolean), hit = SPANS.map((_, i) => late[i] && old[i] && late[i].w > old[i].w), g = hit.map((v, i) => v ? spanTxt(SPANS[i]) : null).filter(Boolean);
  const say = !late.some(Boolean) ? 'No rides in the last six weeks.' : !has ? 'From your rides of the last six weeks. Older ones would show as a second line.' : g.length ? `Better than ever before over ${g.length > 2 ? g.slice(0, -1).join(', ') + ' and ' + g[g.length - 1] : g.join(' and ')}.` : 'No new best in the last six weeks.';
  const tx = (i, a) => a[i] ? a[i].w + ' W' : '–';
  const html = `<div class="glass sec an-pc"><h3><span>BEST POWER ${opt.tip('The highest average you held for each length of time. Workouts hold you at a set power, so your real best shows after tests, sprints and free rides.')}</span></h3>
    <div class="an-leg"><span><i style="background:#ffcf8f"></i>Last six weeks</span>${has ? '<span><i style="background:#8f8880"></i>Before that</span>' : ''}</div>
    <div class="an-plot"><div class="an-y"><span>${top}</span><span>0</span></div><div class="an-in"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><line x1="0" x2="100" y1="50" y2="50" stroke="rgba(255,255,255,.1)" vector-effect="non-scaling-stroke"/>${line(old, '#8f8880', 2)}${line(late, '#ffcf8f', 2)}</svg>
      ${late.map((q, i) => q ? `<i class="an-pt" style="left:${X(i).toFixed(2)}%;top:${Y(q.w).toFixed(2)}%"></i>` : '').join('')}</div></div>
    <div class="an-tw"><table><tr><th></th>${SPANS.map(s => `<th>${spanTxt(s)}</th>`).join('')}</tr><tr><th>Last six weeks</th>${SPANS.map((_, i) => `<td>${late[i] ? `<button data-pr="${opt.esc(late[i].x.id)}" title="${dm(late[i].x.id)}: see the ride"${hit[i] ? ' class="up"' : ''}>${late[i].w}</button>` : '–'}</td>`).join('')}</tr>
      ${has ? `<tr><th>Before that</th>${SPANS.map((_, i) => `<td>${old[i] ? `<button data-pr="${opt.esc(old[i].x.id)}" title="${dm(old[i].x.id)}: see the ride">${old[i].w}</button>` : '–'}</td>`).join('')}</tr>` : ''}</table></div><p class="note" id="an-c">${say}</p></div>`;
  return { html, wire(el, opt) {
    for (const b of el.querySelectorAll('[data-pr]')) b.onclick = () => opt.open(b.dataset.pr);
    const box = el.querySelector('.an-pc .an-in'), N = el.querySelector('#an-c');
    box.onpointermove = e => { const q = box.getBoundingClientRect(), u = (e.clientX - q.left) / q.width * 100; let i = 0; SPANS.forEach((_, j) => { if (Math.abs(X(j) - u) < Math.abs(X(i) - u)) i = j; });
      N.textContent = `${spanTxt(SPANS[i])}: ${tx(i, late)}${late[i] ? ' on ' + dm(late[i].x.id) : ''}${has ? ` · before ${tx(i, old)}${old[i] ? ' on ' + dm(old[i].x.id) : ''}` : ''}`; };
    box.onpointerleave = () => { N.textContent = say; };
  } };
}

// the History page's panels. opt: { ftp, tip(text), open(id) }
export function drawTrends(el, list, opt) {
  const T = pulseTrend(list), wk = weeks(list, opt.ftp), any = wk.some(w => w.rides);
  if (!any && !T.n && !bestOf(list).some(Boolean)) { el.innerHTML = ''; return; }
  // heart rate at the same power
  let left;
  if (!T.pts) left = `<p class="note">Shows once 4 rides have a heart rate and a steady warm-up (${T.n} so far).</p>`;
  else {
    const vs = T.pts.map(q => q.v), lo = Math.floor((Math.min(...vs) - 3) / 5) * 5, hi = Math.ceil((Math.max(...vs) + 3) / 5) * 5, t0 = T.pts[0].at, t1 = Math.max(t0 + 864e5, T.pts[T.pts.length - 1].at);
    const X = t => 2 + (t - t0) / (t1 - t0) * 96, Y = v => (hi - v) / (hi - lo) * 100, ma = T.pts.map((q, i) => [q.at, mean(vs.slice(Math.max(0, i - 2), i + 1))]), d = T.diff == null ? null : Math.round(T.diff);
    const say = d == null ? 'Whether it goes down shows after about two months of rides.' : Math.abs(d) < 3 ? 'About the same as in the four weeks before.' : d < 0 ? `${-d} bpm lower than in the four weeks before: your base is getting better.` : `${d} bpm higher than in the four weeks before. Tiredness, heat or a cold do that too.`;
    left = `<div class="an-big"><b>♥︎ ${Math.round(ma[ma.length - 1][1])}</b><span>at ${T.ref} W, your last ${Math.min(3, vs.length)} rides</span></div>
      <div class="an-plot"><div class="an-y"><span>${hi}</span><span>${lo}</span></div><div class="an-in"><svg viewBox="0 0 100 100" preserveAspectRatio="none"><polyline points="${ma.map(([t, v]) => X(t).toFixed(2) + ',' + Y(v).toFixed(2)).join(' ')}" fill="none" stroke="#ff8a80" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
        ${T.pts.map((q, i) => `<button class="an-dot" data-i="${i}" style="left:${X(q.at).toFixed(2)}%;top:${Y(q.v).toFixed(2)}%" aria-label="${dm(q.at)}: ${Math.round(q.v)} bpm"></button>`).join('')}</div></div>
      <div class="an-x"><span>${dm(t0)}</span><span>${dm(t1)}</span></div><p class="note" id="an-l">${say}</p>`;
  }
  // time by intensity
  const max = Math.max(3600, ...wk.map(w => w.z.reduce((a, v) => a + v, 0))), four = wk.slice(-4).reduce((a, w) => a.map((v, i) => v + w.z[i]), [0, 0, 0]), ft = four.reduce((a, v) => a + v, 0);
  const wTxt = w => `Week of ${dm(w.from)}: ` + (w.rides ? LEVELS.map(([n], i) => w.z[i] >= 30 ? `${n} ${hm(w.z[i])}` : null).filter(Boolean).join(' · ') : 'no rides');
  const sum = ft ? `Last four weeks: ${Math.round(four[0] / ft * 100)} % easy & endurance. For a good base about 80 % is usual.` : 'No rides in the last four weeks.';
  el.innerHTML = `<div class="an-two"><div class="glass sec"><h3><span>HEART RATE AT THE SAME POWER ${opt.tip('From the steady minutes at the start of each ride, mostly your warm-up. Each dot is a ride, the line the mean of three. Going down over weeks: your heart needs fewer beats for the same work. A few beats up and down from day to day are normal.')}</span></h3>${left}</div>
    <div class="glass sec"><h3><span>TIME BY INTENSITY ${opt.tip(`Per week, by your FTP of today (${opt.ftp} W). Only rides in this app; demo rides don't count.`)}</span></h3>
      <div class="an-leg">${LEVELS.map(([n, s, c]) => `<span title="${s}"><i style="background:${c}"></i>${n}</span>`).join('')}</div>
      <div class="an-wk">${wk.map((w, i) => { const t = w.z.reduce((a, v) => a + v, 0); return `<button data-w="${i}" aria-label="${wTxt(w)}"><em>${t >= 30 ? (t / 3600).toFixed(1) + ' h' : ''}</em><span class="st" style="height:${(t / max * 100).toFixed(1)}px">${[2, 1, 0].filter(j => w.z[j] >= 30).map(j => `<i style="flex:${w.z[j]} 1 0;background:${LEVELS[j][2]}"></i>`).join('')}</span><small>${dm(w.from)}</small></button>`; }).join('')}</div>
      <p class="note" id="an-w">${sum}</p></div></div>`;
  const P = curve(list, opt); if (P) el.insertAdjacentHTML('beforeend', P.html), P.wire(el, opt);
  const L = el.querySelector('#an-l'), R = el.querySelector('#an-w'), l0 = L && L.textContent, r0 = R.textContent;
  for (const b of el.querySelectorAll('.an-dot')) { const q = T.pts[+b.dataset.i], on = () => { L.textContent = `${dm(q.at)}: ♥︎ ${Math.round(q.v)} at ${T.ref} W${q.x.feel ? ' · felt ' + feelTxt(q.x.feel).toLowerCase() : ''}`; };
    b.onpointerenter = b.onfocus = on; b.onpointerleave = b.onblur = () => { L.textContent = l0; }; b.onclick = () => opt.open(q.x.id); }
  for (const b of el.querySelectorAll('[data-w]')) { const on = () => { R.textContent = wTxt(wk[+b.dataset.w]); }; b.onpointerenter = b.onfocus = b.onclick = on; b.onpointerleave = b.onblur = () => { R.textContent = r0; }; }
}

export const CSS = `
  #home .an-two { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; } #home .an-two .sec { min-width: 0; } #home .an-two .note { min-height: 2.6em; margin: 10px 0 0; line-height: 1.3; }
  #home .an-big { display: flex; align-items: baseline; gap: 10px; margin-bottom: 10px; } #home .an-big b { font-size: 26px; font-weight: 500; } #home .an-big span { font-size: 13px; opacity: .7; }
  #home .an-plot { display: flex; gap: 8px; height: 96px; } #home .an-y { display: flex; flex-direction: column; justify-content: space-between; font-size: 11px; opacity: .6; width: 24px; text-align: right; }
  #home .an-in { position: relative; flex: 1; border-top: 1px solid rgba(255,255,255,.1); border-bottom: 1px solid rgba(255,255,255,.1); } #home .an-in svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  #home .an-dot { all: unset; cursor: pointer; position: absolute; width: 24px; height: 24px; margin: -12px 0 0 -12px; } #home .an-dot::after { content: ''; position: absolute; left: 7px; top: 7px; width: 8px; height: 8px; border-radius: 50%; background: #ff8a80; border: 1px solid #1b140c; } #home .an-dot:hover::after, #home .an-dot:focus-visible::after { background: #fff; }
  #home .an-x { display: flex; justify-content: space-between; margin: 4px 0 0 32px; font-size: 11px; opacity: .6; }
  #home .an-leg { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12px; margin-bottom: 8px; } #home .an-leg i { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin-right: 6px; }
  #home .an-wk { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 6px; align-items: end; height: 136px; } #home .an-wk button { all: unset; cursor: pointer; height: 100%; display: flex; flex-direction: column; justify-content: flex-end; align-items: center; gap: 4px; }
  #home .an-wk em { font-style: normal; font-size: 11px; white-space: nowrap; } #home .an-wk small { font-size: 10px; opacity: .6; } #home .an-wk .st { width: 100%; max-width: 24px; display: flex; flex-direction: column; gap: 2px; border-radius: 4px 4px 0 0; overflow: hidden; } #home .an-wk .st i { display: block; min-height: 1px; } #home .an-wk button:hover .st, #home .an-wk button:focus-visible .st { filter: brightness(1.2); }
  #home .an-pt { position: absolute; width: 8px; height: 8px; margin: -4px 0 0 -4px; border-radius: 50%; background: #ffcf8f; pointer-events: none; } #home .an-pc { margin-top: 16px; } #home .an-pc .an-plot { height: 150px; }
  #home .an-tw { overflow-x: auto; margin: 10px 0 0; } #home .an-tw table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; } #home .an-tw th { font-weight: 400; opacity: .65; text-align: right; white-space: nowrap; padding: 4px 6px; } #home .an-tw th:first-child { text-align: left; }
  #home .an-tw td { text-align: right; padding: 2px 0; } #home .an-tw td button { all: unset; cursor: pointer; padding: 6px; } #home .an-tw td button:hover { text-decoration: underline; } #home .an-tw td button:focus-visible { outline: 2px solid #fff; } #home .an-tw .up { color: #53d17a; font-weight: 600; }
  #home .an-p .fact b, #home .an-s .fact b { margin: 2px 0; } #home .an-s .fact b small { font-size: 14px; margin-left: 6px; }
  @media (max-width: 760px) { #home .an-two { grid-template-columns: minmax(0, 1fr); } }
`;
