// own workouts, the suggestion for today, best power. Run: node --test tests/
import test from 'node:test'; import assert from 'node:assert/strict'; import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
// (the modules are .js without a package.json, so node is given copies as .mjs)
const dir = mkdtempSync(join(tmpdir(), 'ghr-')), js = new URL('../js/', import.meta.url).pathname;
for (const f of ['mywo.js', 'suggest.js', 'analysis.js', 'feel.js', 'climb.js', 'climbs.js']) writeFileSync(join(dir, f.replace('.js', '.mjs')), readFileSync(js + f, 'utf8').replace(/from '\.\/(\w+)\.js'/g, "from './$1.mjs'"));
const O = await import(join(dir, 'mywo.mjs')), { suggest, kindOf } = await import(join(dir, 'suggest.mjs')), A = await import(join(dir, 'analysis.mjs'));
const C = await import(join(dir, 'climbs.mjs'));
const sum = (a, k = 0) => a.reduce((s, x) => s + x[k], 0);

test('blocks become steps of the right length', () => {
  const st = O.stepsOf(O.FRESH); assert.ok(Math.abs(sum(st) - (10 + 44 + 8)) < 1e-9);
  const r = O.stepsOf([{ k: 'ramp', s: 600, p: 0.75, q: 0.45 }]); assert.ok(r[0][1] > r[r.length - 1][1]); assert.ok(!r[0][2].soft && r[1][2].soft);
  assert.deepEqual(O.stepsOf([{ k: 'int', n: 2, s: 30, p: 1.2, r: 0, q: 0.5 }]).length, 2);
});
test('rubbish is turned down', () => {
  for (const b of [null, {}, { k: 'x', s: 60 }, { k: 'hold', s: 'NaN', p: 1 }, { k: 'hold', s: 2, p: 1 }]) assert.equal(O.cleanBlock(b), null);
  assert.equal(O.cleanBlock({ k: 'hold', s: 60, p: 99 }).p, 2.5); assert.equal(O.cleanName('<b>"A" & B</b>').includes('<'), false);
  assert.ok(O.check([])); assert.ok(O.check([{ k: 'hold', s: 30, p: 0.5 }])); assert.ok(O.check(Array(4).fill({ k: 'hold', s: 7200, p: 0.5 })));
});
test('two devices: the newer version of each workout, deletions too', () => {
  const b = [{ k: 'hold', s: 600, p: 0.6 }], now = Date.now(), L = JSON.stringify;
  const a1 = L([{ id: 'own-a', name: 'old', blocks: b, at: now - 9 }, { id: 'own-b', name: 'only here', blocks: b, at: now }]), a2 = L([{ id: 'own-a', name: 'new', blocks: b, at: now }, { id: 'own-c', gone: true, at: now }]);
  const m = JSON.parse(O.merge(a1, a2)); assert.deepEqual(m.map(w => w.name || w.gone), ['new', 'only here', true]); assert.equal(O.merge(a1, a2), O.merge(a2, a1)); assert.equal(O.merge('{broken', null), '[]');
});

const W = [['rec30', 30], ['z2', 45], ['z2-60', 60], ['ss', 58], ['ss2x20', 63], ['nor5x6', 56], ['vo2-4x4', 50], ['3030', 47]].map(([id, m]) => ({ id, m })), now = new Date(2027, 0, 20, 17).getTime();
const ride = (days, pct, mins = 20, wo, x = {}) => { const ph = []; ph[Math.round(200 * pct / 5)] = mins * 60; ph[20] = 1800; return { id: new Date(now - days * 864e5).toISOString(), secs: 3500, ph: Array.from(ph, v => v || 0), wo, ...x }; };
const S = (l, o = {}) => suggest(l, W, { ftp: 200, now, mins: w => w.m, ...o });
test('kinds of rides', () => { assert.equal(kindOf(ride(1, 0.6), 200), 'easy'); assert.equal(kindOf(ride(1, 0.9), 200), 'sweet'); assert.equal(kindOf(ride(1, 1), 200), 'thr'); assert.equal(kindOf(ride(1, 1.15), 200), 'vo2'); assert.equal(kindOf(ride(1, 0.9, 30, 'nor5x6'), 200), 'thr'); });
test('suggestion', () => {
  assert.equal(S([]), null); assert.equal(S([ride(3, 1, 20, null, { demo: true })]), null);
  assert.equal(S([ride(0.2, 0.6)]).id, null);                                  // ridden today
  assert.equal(S([ride(1, 1)]).kind, 'easy'); assert.match(S([ride(1, 1)]).why, /yesterday/);
  assert.equal(S([ride(2, 1), ride(4, 1), ride(6, 0.9)]).kind, 'easy');       // three hard ones this week
  assert.equal(S([ride(3, 0.9), ride(8, 1)]).kind, 'vo2');                     // longest ago (never) first
  assert.equal(S([ride(3, 1.15), ride(8, 1), ride(12, 0.9)]).kind, 'sweet');
  assert.equal(S([ride(20, 1)]).kind, 'easy'); assert.equal(S([ride(2, 0.6, 20, null, { feel: 5 })]).kind, 'easy');
  assert.equal(S([ride(3, 0.6)], { advice: 'easy' }).kind, 'easy'); assert.ok(S([ride(3, 0.6)], { advice: 'rest' }).rest);
  assert.notEqual(S([ride(3, 0.6, 20, 'ss')]).id, 'ss');
});
test('best power', () => {
  const p = [...Array(100).fill(100), ...Array(60).fill(300), ...Array(100).fill(100)], b = A.powerBest({ samples: { p } });
  assert.equal(b[A.SPANS.indexOf(60)], 300); assert.equal(b[A.SPANS.indexOf(120)], 200); assert.equal(b[A.SPANS.indexOf(300)], null);
  assert.equal(A.bestOf([{ pc: b, demo: true }])[3], null);
  assert.notEqual(A.woKey({ id: 'own-a', steps: [[1, 1]] }), A.woKey({ id: 'own-a', steps: [[2, 1]] })); assert.equal(A.woKey({ id: 'ss' }), 'ss');
});

// a road: 1 km flat, 2 km at 5 % with a 4 m dip, 500 m flat, down again
const H = x => x < 1000 ? 100 : x < 3000 ? 100 + (x - 1000) * 0.05 - (x > 2000 && x < 2080 ? 4 * Math.sin((x - 2000) / 80 * Math.PI) : 0) : x < 3500 ? 200 : Math.max(100, 200 - (x - 3500) * 0.06);
const go = (v, o = {}) => { const S = { t: [], d: [], s: [], alt: [], p: [], hr: [] }; for (let i = 0, x = 0; x < 5000; i++, x += v) { S.t.push(i * 1000); S.d.push(x); S.s.push(x); S.alt.push(H(x)); S.p.push(200); S.hr.push(140); } return { id: o.id || '2027-01-02', course: 'c', samples: S }; };
test('climbs', () => {
  const a = C.rideClimbs(go(4)); assert.equal(a.length, 1); assert.ok(Math.abs(a[0].s0 - 1000) < 60 && Math.abs(a[0].s1 - 3000) < 60, JSON.stringify(a)); assert.ok(Math.abs(a[0].secs - 500) < 25);
  const b = C.rideClimbs(go(9)); assert.ok(Math.abs(a[0].s0 - b[0].s0) < 30);
  const old = { id: '2027-01-01', course: 'c', cl: C.climbSums(go(5)) }, best = C.bestOn(a[0], 'c', [old], 'x'); assert.ok(Math.abs(best.secs - 400) < 20); assert.equal(C.bestOn(a[0], 'other', [old]), null); assert.equal(C.bestOn({ s0: 3000, s1: 1000 }, 'c', [old]), null);
  assert.equal(C.rideClimbs({ samples: { ...go(4).samples, alt: go(4).samples.alt.map(() => 300) } }).length, 0);
  const j = go(4); for (let i = 500; i < j.samples.s.length; i++) j.samples.s[i] += 800; assert.ok(C.rideClimbs(j)[0].s1 <= 2100);       // skipped in the middle
  // the same climb while riding, both ways along the road
  const r = C.roadClimbs(H, 6000, false, false), bk = C.roadClimbs(H, 6000, false, true); assert.equal(r.length, 1); assert.ok(Math.abs(r[0].s0 - a[0].s0) < 60 && Math.abs(r[0].s1 - a[0].s1) < 60);
  const q = C.onClimb(r, 2000, 6000, false, false); assert.ok(Math.abs(q.up - 50) < 2 && Math.abs(q.len - 1000) < 40); assert.ok(bk[0].s0 > bk[0].s1 && C.onClimb(bk, 4000, 6000, false, true).up > 20); assert.equal(C.onClimb(r, 500, 6000, false, false), null);
  const v = q.len / C.timeUp(q, 250, 85); assert.ok(v > 4.5 && v < 5.3);            // (250 W, 85 kg, 5 %: about 18 km/h)
  assert.equal(C.timeUp(q, 0, 85), null);
  const l = C.roadClimbs(x => H((x + 2000) % 6000), 6000, true, false); assert.equal(l.length, 1); assert.ok(C.onClimb(l, 500, 6000, true, false) && C.onClimb(l, 5500, 6000, true, false));      // (over a loop's start: no time there)
  const S = go(4).samples; for (const k of Object.keys(S)) S[k] = S[k].slice(0, 500); assert.ok(Math.abs(C.sinceFoot(S, r[0]) - 250) < 12); assert.equal(C.sinceFoot(S, l[0]), null);
  S.s = S.s.map((x, i) => i < 400 ? x : x + 300); assert.equal(C.sinceFoot(S, r[0]), null);          // (skipped)
  assert.match(C.climbsRow(go(5), [{ id: '2027-01-01', course: 'c', cl: C.climbSums(go(4)) }]), /new best/);
});
