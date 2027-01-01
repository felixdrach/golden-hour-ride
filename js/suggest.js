// A workout for today, from the rides of the last weeks (their summaries, js/cloud.js rideSum) and, where it is set up, today's
// word from brain2. Plain rules, the same a coach would start from: at least a day between hard rides, two or three hard ones
// a week, the kind you have not done for longest next, about as long as you usually ride. Only a suggestion: nothing is
// chosen by itself.
const POOL = {
  easy: ['rec30', 'z2', 'z2-60', 'z2-75spin', 'z2-90', 'z2-120'],
  sweet: ['ss', 'ss2x20', 'ss4x12', 'tempo'],
  thr: ['nor5x6', 'nor4x8', 'nor10x3', 'thr', 'over', 'thr3x12'],
  vo2: ['vo2-4x4', 'vo2', '3030', 'seiler', 'ron3015'],
};
const NAME = { sweet: 'sweet spot', thr: 'threshold', vo2: 'VO2max' }, H = 3600e3, D = 24 * H;

// what kind of ride it was, from the seconds at each power (ph: steps of 5 W)
export function kindOf(x, ftp) {
  const t = (a, b) => (x.ph || []).reduce((s, v, i) => { const f = i * 5 / ftp; return f >= a && f < b ? s + v : s; }, 0);
  const top = t(1.05, 9), thr = t(0.93, 1.05), ss = t(0.84, 0.93);
  const as = Object.keys(POOL).find(k => k !== 'easy' && POOL[k].includes(x.wo)), k = top >= 360 ? 'vo2' : thr + top >= 720 ? 'thr' : ss + thr + top >= 900 ? 'sweet' : 'easy';
  return k !== 'easy' && as ? as : k;                      // (ridden as one of the workouts below: that one's kind)
}

export function suggest(sums, workouts, { ftp, advice = null, now = Date.now(), mins }) {
  const rides = sums.filter(x => x && !x.demo && x.ph && x.secs >= 900 && now - new Date(x.id) < 60 * D && now >= new Date(x.id)).map(x => ({ at: +new Date(x.id), end: +new Date(x.id) + x.secs * 1000, kind: kindOf(x, ftp), secs: x.secs, wo: x.wo, feel: x.feel }))
    .sort((a, b) => b.at - a.at);
  if (!rides.length) return null;
  const same = (a, b) => new Date(a).toDateString() === new Date(b).toDateString(), last = rides[0], hard = rides.filter(r => r.kind !== 'easy'), week = hard.filter(r => now - r.at < 7 * D);
  if (same(last.at, now)) return { id: null, why: 'You have ridden today. Rest is part of it.' };
  const len = rides.slice(0, 8).map(r => r.secs / 60).sort((a, b) => a - b), usual = Math.max(40, Math.min(120, len[len.length >> 1]));
  const near = (ids, want) => { const have = ids.map(id => workouts.find(w => w.id === id)).filter(w => w && w.id !== last.wo); return have.sort((a, b) => Math.abs(mins(a) - want) - Math.abs(mins(b) - want))[0]; };
  const out = (kind, want, why) => { const w = near(POOL[kind], want); return w ? { id: w.id, kind, why } : null; };
  if (advice === 'rest') return { ...out('easy', 30, 'A day off is better today. If you want to move: very easy.'), rest: true };
  if (advice === 'easy') return out('easy', usual, 'Your form says easy today.');
  if (now - last.at > 14 * D) return out('easy', 45, 'More than two weeks since your last ride: an easy one to get going.');
  const ago = hard.length ? Math.floor((new Date(now).setHours(0, 0, 0, 0) - new Date(hard[0].at).setHours(0, 0, 0, 0)) / D + 0.1) : null;
  if (ago != null && ago < 2) return out('easy', usual, `Your last hard ride was ${ago === 1 ? 'yesterday' : 'today'}: easy in between makes it count.`);
  if (week.length >= 3) return out('easy', usual, 'Three hard rides in the last seven days: an easy one now.');
  if (last.feel === 5) return out('easy', usual, 'Your last ride felt all out: an easy one now.');
  // a hard one: the kind longest ago first (never done: first of all, the gentlest kind before the others)
  const when = k => { const r = hard.find(x => x.kind === k); return r ? r.at : 0; }, kind = ['sweet', 'thr', 'vo2'].sort((a, b) => when(a) - when(b))[0], d = when(kind) ? Math.round((now - when(kind)) / D) : 0;
  return out(kind, usual, `${ago == null ? 'Only easy rides lately' : `${ago} days since your last hard ride`}, ${d ? `and ${d} since ${NAME[kind]}` : `and no ${NAME[kind]} in the last two months`}.`);
}
