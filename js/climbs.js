// The climbs of a ride or a road: where they start and end, how long you took, and the best time on the same climb before.
// A climb: 30 m up or more at 3 % or steeper on average, over at least 400 m; small dips belong to it. Found on the heights
// read every 20 m, so that it comes out the same however fast you rode.
import { jumpAt } from './climb.js';
const GRID = 20, MIN_UP = 30, MIN_LEN = 400, MIN_GRADE = 0.03;

// h: heights every `step` metres. Gives [[i0, i1], …] (indexes into h). Looked for on the heights less a 2 % slope: there a
// climb is what goes up, and flat run-ins, flat tops and long gentle valleys go down, so its ends come out by themselves
export function findClimbs(h, step = GRID) {
  const out = [], f = h.map((v, i) => v - i * step * 0.02); let lo = 0, hi = 0;
  const close = () => { const up = h[hi] - h[lo], len = (hi - lo) * step; if (up >= MIN_UP && len >= MIN_LEN && up / len >= MIN_GRADE) out.push([lo, hi]); };
  for (let i = 1; i < h.length; i++) {
    if (f[i] > f[hi]) hi = i;
    if (f[hi] - f[i] > Math.max(10, (f[hi] - f[lo]) * 0.15)) { close(); lo = hi = i; }
    else if (f[i] <= f[lo]) lo = hi = i;
  }
  close(); return out;
}

/* The climbs ridden: [{ s0, s1, up, len, secs, w, hr, at }] (s0, s1: where on the road; s1 < s0 on the way back; at: seconds
   into the ride). A skip along the road ends a climb: what was not ridden does not count. */
export function rideClimbs(r) {
  const S = r.samples, k = r.step || 1, n = S.t.length, out = []; if (!S.s || !S.alt) return out;
  for (let i0 = 0; i0 < n - 1;) {
    let i1 = i0 + 1; while (i1 < n && !jumpAt(S, i1, k) && S.alt[i1] != null) i1++;
    const h = [], at = []; let j = i0; const D = S.d[i0], T = S.d[i1 - 1] - D;
    if (S.alt[i0] != null && T >= MIN_LEN) {
      for (let x = 0; x <= T; x += GRID) {
        while (j < i1 - 2 && S.d[j + 1] - D < x) j++;
        const q = S.d[j + 1] - S.d[j], u = q > 0 ? Math.min(1, Math.max(0, (x - (S.d[j] - D)) / q)) : 0; h.push(S.alt[j] + (S.alt[j + 1] - S.alt[j]) * u); at.push(j + u);
      }
      for (const [a, b] of findClimbs(h)) {
        const p = Math.round(at[a]), q = Math.round(at[b]), hr = (S.hr || []).slice(p, q).filter(v => v); if (q - p < 10) continue;
        out.push({ s0: Math.round(S.s[p]), s1: Math.round(S.s[q]), up: Math.round(h[b] - h[a]), len: (b - a) * GRID, secs: Math.round((at[b] - at[a]) * k), w: Math.round(S.p.slice(p, q).reduce((m, v) => m + (v || 0), 0) / (q - p)), hr: hr.length > (q - p) * 0.8 ? Math.round(hr.reduce((m, v) => m + v, 0) / hr.length) : null, at: Math.round(at[a] * k) });
      }
    }
    i0 = i1;
  }
  return out;
}

// short, for a ride's summary (rideSum `cl`): [s0, s1, secs, W, up]
export const climbSums = r => rideClimbs(r).slice(0, 30).map(c => [c.s0, c.s1, c.secs, c.w, c.up]);
// the same climb: both ends within 150 m and about as long (the heights get better while a route is built, so the ends move a little)
const sameClimb = (a0, a1, b0, b1) => Math.abs(a0 - b0) <= 150 && Math.abs(a1 - b1) <= 150 && Math.abs(Math.abs(a1 - a0) / Math.abs(b1 - b0) - 1) <= 0.15;
/* The best time on a climb in other rides of the same route: { secs, w, id, n } or null. A climb that came out a little longer
   or shorter then is counted at the same speed over today's length. skip: ids left out (this ride) */
export function bestOn(c, course, sums, skip) {
  let b = null, n = 0;
  for (const x of sums) {
    if (x.demo || x.course !== course || !x.cl || x.id === skip) continue;
    for (const [s0, s1, secs, w] of x.cl) { if (!(secs > 0) || !sameClimb(c.s0, c.s1, s0, s1)) continue; n++; const t = Math.round(secs * Math.abs(c.s1 - c.s0) / Math.abs(s1 - s0)); if (!b || t < b.secs) b = { secs: t, w, id: x.id }; }
  }
  return b && { ...b, n };
}

/* While riding: the climbs of the road one way, [{ s0, s1, a, b, h }]: from a to b metres along the way you ride (s0, s1: the same
   as places on the road, as in a ride's samples), h the heights every 20 m from a. height(s): of the road; back: the other way */
export function roadClimbs(height, L, loop, back) {
  const n = Math.floor(L / GRID), at = x => { const m = loop ? x % L : Math.min(L, x); return back ? L - m : m; }, h = [];
  for (let i = 0; i <= (loop ? 2 * n : n); i++) h.push(height(at(i * GRID)));          // (a loop twice: a climb can go over its start)
  const out = findClimbs(h).filter(([a]) => a < n).map(([a, b]) => ({ a: a * GRID, b: b * GRID, s0: at(a * GRID), s1: at(b * GRID), h: h.slice(a, b + 1) }));
  return out.filter(c => !out.some(d => d !== c && ((d.a <= c.a && d.b >= c.b) || (d.a <= c.a + L && d.b >= c.b + L))));
}
// where you are on one of them: { c, done, up, len } (metres ridden since its foot; still to climb and to ride), or null. s: on the road
export function onClimb(climbs, s, L, loop, back) {
  const x0 = back ? L - s : s;
  for (const c of climbs) for (const x of loop ? [x0, x0 + L] : [x0]) if (x >= c.a && x < c.b) {
    const k = (x - c.a) / GRID, i = Math.min(c.h.length - 2, Math.floor(k)), now = c.h[i] + (c.h[i + 1] - c.h[i]) * (k - i);
    return { c, done: x - c.a, up: Math.max(0, c.h[c.h.length - 1] - now), len: c.b - x, k: i };
  }
  return null;
}
// seconds to its top at this power, by the same sums as the ride itself (index.html); null when you hardly pedal
export function timeUp(q, power, mass) {
  if (!(power >= 40)) return null;
  let t = 0; const h = q.c.h, W = power * 0.975, step = 5;
  for (let i = q.k; i < h.length - 1; i += step) {
    const j = Math.min(h.length - 1, i + step), d = (j - i) * GRID, F = mass * 9.81 * ((h[j] - h[i]) / d + 0.004); let lo = 0.5, hi = 25;
    for (let n = 0; n < 20; n++) { const v = (lo + hi) / 2; if (F * v + 0.192 * v ** 3 > W) hi = v; else lo = v; }
    t += (i === q.k ? Math.max(0, d - q.done % GRID) : d) / lo;
  }
  return Math.round(t);
}
// seconds ridden since its foot, if you came past the foot without a skip; else null (then no time is taken; nor on a climb over a loop's start)
export function sinceFoot(S, c) {
  if (Math.abs(Math.abs(c.s1 - c.s0) - (c.b - c.a)) > 1) return null;
  const way = c.s1 >= c.s0 ? 1 : -1, n = S.t.length; let i = n - 1;
  for (; i > 0; i--) { if (jumpAt(S, i) || S.s[i] == null) return null; if ((S.s[i] - c.s0) * way < 0) break; }
  return i > 0 || Math.abs(S.s[0] - c.s0) < 5 ? n - 1 - i : null;
}

const fmt = s => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${x}` : `${m}:${x}`; };
const dm = t => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
// the ride view's row: each climb with your time against the best one before this ride
export function climbsRow(r, sums, demo) {
  const cs = rideClimbs(r); if (!cs.length) return '';
  const was = sums.filter(x => x.id < r.id), list = cs.length > 12 ? [...cs].sort((a, b) => b.up - a.up).slice(0, 12).sort((a, b) => a.at - b.at) : cs;
  return `<div class="glass sec an-p"><h3>CLIMBS</h3><div class="facts rv-facts">${list.map(c => {
    const b = demo ? null : bestOn(c, r.course, was, r.id), d = b ? c.secs - b.secs : 0;
    return `<div class="fact" title="${c.w} W${c.hr ? `, average heart rate ${c.hr}` : ''}, ${Math.round(c.up / c.secs * 3600)} m climbed per hour"><span>${c.up} m up · ${(c.len / 1000).toFixed(1)} km · ${(c.up / c.len * 100).toFixed(1)} %</span>
      <b>${fmt(c.secs)}</b><span>${c.w} W${!b ? '' : d < 0 ? ` · <i style="font-style:normal;color:#53d17a">new best, by ${fmt(-d)}</i>` : d === 0 ? ' · as fast as your best' : ` · best ${fmt(b.secs)} (${dm(b.id)})`}</span></div>`; }).join('')}</div>${cs.length > 12 ? '<p class="note" style="margin:10px 0 0">The twelve with the most climbing.</p>' : ''}</div>`;
}
