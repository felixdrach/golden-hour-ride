// Training add-on: each ride is recorded once a second (power, speed, heart rate, cadence, position on the real
// map) and kept in this browser, ready to download as a .fit file for Strava or Garmin Connect. Also: a heart rate
// or cadence sensor over Bluetooth, structured workouts (the trainer holds the target power in ERG mode), and a
// ghost of your best earlier ride on the same course.
import { setFtp } from './ftplog.js';
import { feelRow, FEEL_MIN } from './feel.js';
import * as THREE from 'three';
import { EVEN_KEY, hintRule, evenHint } from './evenlegs.js';
import { utmToLl } from './geo.js';
import { choiceMenu } from './hovermenu.js';
import * as BTS from './btshare.js';
import { countIn } from './sound.js';
import { fill } from './mywo.js';
import { roadClimbs, onClimb, timeUp, sinceFoot, climbSums, bestOn } from './climbs.js';
import { climbed, climbStep, climbCount, smoothHeights, jumpAt } from './climb.js';
const BLE = BTS.bluetooth;

/* ---------- storage: one record per ride, in its own IndexedDB ---------- */
const DB = 'golden-hour-ride-tracks', KEEP = 40;
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('rides', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
let dbp = null;
const tx = (mode, fn) => (dbp ||= open()).then(db => new Promise((ok, no) => {
  const t = db.transaction('rides', mode), q = fn(t.objectStore('rides'));
  t.oncomplete = () => ok(q && q.result); t.onerror = () => no(t.error);
}));
const getRide = id => tx('readonly', s => s.get(id));
const putRide = r => tx('readwrite', s => s.put(r));
// some fields of a saved ride, in one go: an upload that ends and an answer to "How did it feel?" must not undo each other
// (false: no such ride here, say deleted meanwhile)
export const patchRide = async (id, f) => {
  const db = await (dbp ||= open());
  return new Promise((ok, no) => {
    const t = db.transaction('rides', 'readwrite'), s = t.objectStore('rides'), q = s.get(id); let had = false;
    q.onsuccess = () => { if (q.result) { had = true; s.put({ ...q.result, ...f }); } };
    t.oncomplete = () => ok(had); t.onerror = t.onabort = () => no(t.error);
  });
};
const allRides = () => tx('readonly', s => s.getAll());
const delRide = id => tx('readwrite', s => s.delete(id));

/* ---------- FIT file (Garmin's Flexible and Interoperable Data Transfer format) ---------- */
const CRC = [0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401, 0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400];
function crc16(bytes, from = 0, to = bytes.length) {
  let c = 0;
  for (let i = from; i < to; i++) {
    const b = bytes[i];
    let t = CRC[c & 0xF]; c = (c >> 4) & 0x0FFF; c = c ^ t ^ CRC[b & 0xF];
    t = CRC[c & 0xF]; c = (c >> 4) & 0x0FFF; c = c ^ t ^ CRC[(b >> 4) & 0xF];
  }
  return c;
}
// base types: [id, size, invalid]
const T = { enum: [0x00, 1, 0xFF], u8: [0x02, 1, 0xFF], u16: [0x84, 2, 0xFFFF], s32: [0x85, 4, 0x7FFFFFFF], u32: [0x86, 4, 0xFFFFFFFF], u32z: [0x8C, 4, 0] };
const FIT_EPOCH = 631065600;            // 1989-12-31 00:00 UTC, in Unix seconds
export function buildFit(r) {
  const out = []; let local = 0; const defs = new Map();
  const put = (n, size) => { for (let i = 0; i < size; i++) out.push((n >>> (8 * i)) & 0xFF); };
  // msg(global, [[field, type, value], …]): writes a definition when this field layout is new, then the values
  const msg = (global, fields) => {
    const key = global + ':' + fields.map(f => f[0]).join(',');
    let lt = defs.get(key);
    if (lt === undefined) {
      lt = local++ % 16; defs.set(key, lt);
      for (const [k, v] of defs) if (v === lt && k !== key) defs.delete(k);
      out.push(0x40 | lt, 0, 0); put(global, 2); out.push(fields.length);
      for (const [num, t] of fields) out.push(num, T[t][1], T[t][0]);
    }
    out.push(lt);
    for (const [, t, v] of fields) put(v == null || !isFinite(v) ? T[t][2] : Math.round(v), T[t][1]);
  };
  const ts = ms => Math.round(ms / 1000) - FIT_EPOCH;
  const s = r.samples, n = s.t.length, t0 = s.t[0], t1 = s.t[n - 1];
  const has = a => a && a.some(v => v != null && v > 0);
  const avg = a => { let k = 0, m = 0; for (const v of a) if (v != null) { k += v; m++; } return m ? k / m : null; };
  const max = a => a.reduce((m, v) => v != null && v > m ? v : m, 0);
  const hr = has(s.hr) ? s.hr : null, cad = has(s.cad) ? s.cad : null, geo = s.lat && s.lat.some(v => v != null);
  const asc = climbed(s), alt = smoothHeights(s);       // (skips are no climb: js/climb.js)
  const dist = s.d[n - 1] - s.d[0], secs = n;            // one sample per riding second: the timer time

  msg(0, [[0, 'enum', 4], [1, 'u16', 255], [2, 'u16', 0], [3, 'u32z', (t0 / 1000) >>> 0], [4, 'u32', ts(t0)]]);     // file id: an activity
  msg(21, [[253, 'u32', ts(t0)], [0, 'enum', 0], [1, 'enum', 0]]);                                                // timer start
  const semi = deg => deg * 2147483648 / 180;
  for (let i = 0; i < n; i++) {
    const f = [[253, 'u32', ts(s.t[i])]];
    if (geo) f.push([0, 's32', s.lat[i] == null ? null : semi(s.lat[i])], [1, 's32', s.lon[i] == null ? null : semi(s.lon[i])]);
    f.push([2, 'u16', alt[i] == null ? null : (alt[i] + 500) * 5], [5, 'u32', (s.d[i] - s.d[0]) * 100], [6, 'u16', s.v[i] * 1000], [7, 'u16', s.p[i]]);
    if (hr) f.push([3, 'u8', hr[i]]);
    if (cad) f.push([4, 'u8', cad[i]]);
    msg(20, f);
  }
  msg(21, [[253, 'u32', ts(t1)], [0, 'enum', 0], [1, 'enum', 4]]);                                                // timer stop
  const common = [[253, 'u32', ts(t1)], [2, 'u32', ts(t0)], [7, 'u32', (t1 - t0 + 1000)], [8, 'u32', secs * 1000], [9, 'u32', dist * 100]];
  msg(19, [...common, [0, 'enum', 9], [1, 'enum', 1], [19, 'u16', avg(s.p)], [20, 'u16', max(s.p)], [25, 'enum', 2], [39, 'enum', 58],
    [15, 'u8', hr ? avg(hr) : null], [16, 'u8', hr ? max(hr) : null], [17, 'u8', cad ? avg(cad) : null], [21, 'u16', asc]]);         // lap
  msg(18, [...common, [0, 'enum', 8], [1, 'enum', 1], [5, 'enum', 2], [6, 'enum', 58], [20, 'u16', avg(s.p)], [21, 'u16', max(s.p)],
    [16, 'u8', hr ? avg(hr) : null], [17, 'u8', hr ? max(hr) : null], [18, 'u8', cad ? avg(cad) : null], [22, 'u16', asc],
    [25, 'u16', 0], [26, 'u16', 1]]);                                                                                // session: virtual ride
  const tz = -new Date(t0).getTimezoneOffset() * 60;
  msg(34, [[253, 'u32', ts(t1)], [0, 'u32', secs * 1000], [1, 'u16', 1], [2, 'enum', 0], [3, 'enum', 26], [4, 'enum', 1], [5, 'u32', ts(t1) + tz]]);

  const body = Uint8Array.from(out), file = new Uint8Array(14 + body.length + 2), dv = new DataView(file.buffer);
  file[0] = 14; file[1] = 0x20; dv.setUint16(2, 2132, true); dv.setUint32(4, body.length, true); file.set([46, 70, 73, 84], 8);   // ".FIT"
  dv.setUint16(12, crc16(file, 0, 12), true);
  file.set(body, 14);
  dv.setUint16(14 + body.length, crc16(file, 0, 14 + body.length), true);
  return file;
}

/* ---------- workouts: steps of [minutes, share of FTP] ---------- */
const rep = (k, on, off) => Array.from({ length: k }, () => [on, off]).flat();
// steps: [minutes, share of FTP, options]; grouped for the start screen. options: { free: true } (no ERG: the trainer lets go,
// the road sets the resistance, as hard as you can; for sprints and the 20-minute test), { cue: 'text' } (shown during the step). test: 'ramp' ends when you can no longer hold the step
// and works out your FTP from your best minute (the usual ramp test: 75 % of it).
const ramp = Array.from({ length: 26 }, (_, i) => [1, +(0.5 + i * 0.06).toFixed(2)]);
// Warming up as the session needs it: an easy ride starts easy and needs little; the harder the work, the longer the warm-up
// and the closer it climbs to the work. Before VO2max and sprint work a few short hard "openers" (priming: some heavy work
// beforehand speeds up the body's oxygen uptake at the start of the hard efforts).
const WU = {
  easy: [[2, 0.45], [3, 0.55]],
  short: [[2, 0.5], [2, 0.65]],
  tempo: [[3, 0.5], [3, 0.6], [2, 0.7], [2, 0.8]],
  thr: [[3, 0.5], [3, 0.6], [3, 0.7], [2, 0.85], [2, 0.55]],
  hard: [[3, 0.5], [3, 0.6], [2, 0.7], [2, 0.8], [0.5, 1.1], [1, 0.5], [0.5, 1.1], [1, 0.5], [0.5, 1.1], [2, 0.5]],
  sprint: [[3, 0.5], [3, 0.6], [2, 0.7], [0.25, 1.3, { free: true, cue: 'Opener: a firm sprint, not all out' }], [1.75, 0.5], [0.25, 1.3, { free: true, cue: 'Opener: a firm sprint, not all out' }], [2.75, 0.5]],
};
export const WARM_TEXT = {
  easy: '5 minutes rolling in: an easy session needs no more.',
  short: '4 minutes rolling in, as there is little time.',
  tempo: '10 minutes, climbing step by step to 80 % of FTP.',
  thr: '13 minutes, up to 85 % of FTP, then 2 easy minutes before the first block.',
  hard: '15 minutes, climbing to 80 %, then three 30-second openers: hard efforts go better after some heavy work beforehand ("priming").',
  sprint: '15 minutes with two short sprints as openers, then rest before the first real one. In the sprints the trainer lets go of the power (no ERG): the road sets the resistance and you sprint as hard as you can.',
};
const WORKOUTS = [
  { id: 'rec30', goal: 'Recovery. Blood flow without strain helps the legs recover after hard days; it adds almost no fatigue.', group: 'Easy & endurance', name: 'Recovery 30 min', about: 'Spin the legs loose, very easy.', steps: [[30, 0.5]] },
  { id: 'z2', warm: 'easy', goal: 'Aerobic base. Trains fat burning, capillaries and mitochondria in the muscles: the foundation every other kind of fitness builds on.', group: 'Easy & endurance', name: 'Endurance 45 min', about: 'Steady zone 2.', steps: [...WU.easy, [35, 0.68], [5, 0.5]] },
  { id: 'z2-60', warm: 'easy', goal: 'Aerobic base, a bit longer. Improves endurance and economy, so the same pace costs less effort over time.', group: 'Easy & endurance', name: 'Endurance 60 min', about: 'Steady zone 2, a little higher in the middle.', steps: [...WU.easy, [20, 0.66], [23, 0.7], [12, 0.6]] },
  { id: 'z2-90', warm: 'easy', goal: 'Long endurance. Teaches the body to ride long and use fat as fuel, and builds the stamina for big days out.', group: 'Easy & endurance', name: 'Endurance 90 min', about: 'The long base ride.', steps: [...WU.easy, [75, 0.67], [10, 0.55]] },
  { id: 'z2-75spin', warm: 'easy', goal: 'Aerobic base with pedalling skill. Every ten minutes one minute at a high cadence at the same easy power: a smoother, rounder pedal stroke without adding fatigue.', group: 'Easy & endurance', name: 'Spin-ups 75 min', about: 'Zone 2; every 10 minutes one minute at 100–110 rpm.', steps: [...WU.easy, ...rep(6, [9, 0.68], [1, 0.68, { cue: 'Spin-up: 100–110 rpm, same power, hips quiet' }]), [10, 0.58]] },
  { id: 'z2-120', warm: 'easy', goal: 'The long base ride. Most of the gain in endurance comes from many hours like this: easy enough to talk, long enough to matter. Keep it steady; heart rate should drift little over the ride (the ride view shows the drift).', group: 'Easy & endurance', name: 'Endurance 2 h', about: 'Two hours of steady zone 2.', steps: [...WU.easy, [105, 0.67], [10, 0.55]] },
  { id: 'long2h', warm: 'easy', goal: 'Endurance with some pressure. The long zone 2 builds the base; the tempo blocks teach you to push on when already tired, like on a long climb late in a ride.', group: 'Easy & endurance', name: 'Long ride 2 h with tempo', about: 'Zone 2 with three 10-minute tempo blocks.', steps: [...WU.easy, ...rep(3, [25, 0.67], [10, 0.8]), [5, 0.6], [10, 0.5]] },
  { id: 'tempo', warm: 'tempo', goal: 'Muscular endurance. Holding a steady, firm pace for a long time: good preparation for long climbs and group rides.', group: 'Tempo & sweet spot', name: 'Tempo 3×12', about: 'Comfortably hard, zone 3.', steps: [...WU.tempo, ...rep(3, [12, 0.8], [4, 0.55]), [6, 0.5]] },
  { id: 'ss', warm: 'tempo', goal: 'FTP on a budget. Sweet spot raises your threshold with less fatigue than riding at FTP; a good first sweet-spot session.', group: 'Tempo & sweet spot', name: 'Sweet spot 3×10', about: 'Just under threshold.', steps: [...WU.tempo, ...rep(3, [10, 0.9], [4, 0.55]), [6, 0.5]] },
  { id: 'ss2x20', warm: 'tempo', goal: 'FTP. Long blocks just under threshold are the most time-efficient way to raise it; also trains steady pacing.', group: 'Tempo & sweet spot', name: 'Sweet spot 2×20', about: 'The classic for building FTP.', steps: [...WU.tempo, [20, 0.9], [6, 0.55], [20, 0.9], [7, 0.5]] },
  { id: 'ss4x12', warm: 'tempo', goal: 'FTP and pacing under rising load: each block ends harder than it starts, like a climb getting steeper.', group: 'Tempo & sweet spot', name: 'Sweet spot 4×12 climbing', about: 'Each block rises from 88 to 94 %.', steps: [...WU.tempo, ...rep(4, [6, 0.88], [6, 0.94]).reduce((a, x, i) => (a.push(x), i % 2 ? a.push([4, 0.55]) : 0, a), []), [5, 0.5]] },
  { id: 'thr', warm: 'thr', goal: 'Threshold. Short blocks right at FTP to get used to that effort and raise it.', group: 'Threshold', name: 'Threshold 4×8', about: 'At FTP, short blocks.', steps: [...WU.thr, ...rep(4, [8, 1.0], [4, 0.55]), [6, 0.5]] },
  { id: 'thr3x12', warm: 'thr', goal: 'Threshold. Longer at FTP: raises the power you can hold for an hour and the ability to suffer steadily.', group: 'Threshold', name: 'Threshold 3×12', about: 'Longer at FTP.', steps: [...WU.thr, ...rep(3, [12, 0.98], [5, 0.55]), [6, 0.5]] },
  { id: 'thr2x20', warm: 'thr', goal: 'Threshold endurance. Two long blocks near FTP: the classic test of time trial and long climb form.', group: 'Threshold', name: 'Threshold 2×20', about: 'Two long blocks just under FTP.', steps: [...WU.thr, [20, 0.95], [8, 0.55], [20, 0.95], [7, 0.5]] },
  { id: 'over', warm: 'thr', goal: 'Lactate clearance. The minutes above FTP build up lactate, the minutes just below teach the body to clear it while still working hard: useful for surges on climbs.', group: 'Threshold', name: 'Over-unders 3×9', about: 'A minute over, two under: clearing lactate.', steps: [...WU.thr, ...rep(3, [9, 'ou'], [5, 0.55]), [6, 0.5]] },
  { id: 'nor4x8', warm: 'thr', hrCap: 0.88, group: 'Controlled threshold (Norwegian)', name: 'Norwegian 4×8', about: 'Four 8-minute blocks just under threshold, short rests.',
    goal: 'Threshold, kept under control. The Norwegian way: many minutes just below the threshold (about 90 % of FTP) instead of a few at it or above. It raises the threshold with little fatigue, so you can repeat it two or three times a week. Should feel hard but held, never all-out. With a heart rate strap the workout keeps you under control: if your heart rate stays above the ceiling, the blocks go a little easier.',
    steps: [...WU.thr, ...rep(4, [8, 0.91], [2, 0.55]), [8, 0.5]] },
  { id: 'nor5x6', warm: 'thr', hrCap: 0.88, group: 'Controlled threshold (Norwegian)', name: 'Norwegian 5×6', about: 'Five 6-minute blocks at 92 %, one-minute rests.',
    goal: 'Threshold, in shorter pieces. The short rests keep the effort steady and the total time near threshold high, with less strain than long blocks.',
    steps: [...WU.thr, ...rep(5, [6, 0.92], [1, 0.55]), [8, 0.5]] },
  { id: 'nor10x3', warm: 'thr', hrCap: 0.9, group: 'Controlled threshold (Norwegian)', name: 'Norwegian 10×3', about: 'Ten 3-minute blocks at 95 %, one-minute rests.',
    goal: 'Threshold with a touch more pace. Short blocks just under FTP add up to 30 minutes of quality work; a good second session on a "double threshold" day.',
    steps: [...WU.thr, ...rep(10, [3, 0.95], [1, 0.55]), [7, 0.5]] },
  { id: 'nor3x15', warm: 'thr', hrCap: 0.87, group: 'Controlled threshold (Norwegian)', name: 'Long threshold 3×15', about: 'Three 15-minute blocks at 88–90 %.',
    goal: 'Long, controlled threshold work for steady climbs and time trials: holding a strong pace for a long time without going over.',
    steps: [...WU.thr, ...rep(3, [15, 0.89], [4, 0.55]), [7, 0.5]] },
  { id: 'thrprog', warm: 'thr', group: 'Threshold', name: 'Threshold progression 2×20', about: 'Each block climbs from 88 to 97 %.',
    goal: 'FTP and pacing. Each block starts comfortable and ends at threshold, teaching you to keep going as an effort gets harder, like a climb that steepens.',
    steps: [...WU.thr, [5, 0.88], [5, 0.91], [5, 0.94], [5, 0.97], [8, 0.55], [5, 0.88], [5, 0.91], [5, 0.94], [5, 0.97], [7, 0.5]] },
  { id: 'seiler', warm: 'hard', group: 'VO2max & short', name: 'Seiler 4×8', about: 'Four 8-minute blocks a little above FTP, 2-minute rests.',
    goal: 'The top of the threshold and VO2max together. In Seiler’s studies, 4×8 minutes at the hardest pace you can hold for all four gave trained riders more gain than shorter or longer intervals.',
    steps: [...WU.hard, ...rep(4, [8, 1.04], [2, 0.55]), [7, 0.5]] },
  { id: 'ron3015', warm: 'hard', group: 'VO2max & short', name: 'Rønnestad 30/15 3×13', about: '30 seconds hard, 15 easy, three sets of 13.',
    goal: 'VO2max. In Rønnestad’s studies with trained cyclists these short intervals kept the body near its maximum oxygen uptake longer than 5-minute intervals and improved power more. Hard, but each 30 seconds is short.',
    steps: [...WU.hard, ...[0, 1, 2].flatMap(() => [...rep(13, [0.5, 1.25], [0.25, 0.55]), [3, 0.5]]), [5, 0.5]] },
  { id: 'durab', warm: 'easy', group: 'Durability', name: 'Durability: 90 min + 3×8', about: 'Long zone 2, then threshold blocks while already tired.',
    goal: 'Durability (fatigue resistance): how much of your power is left after hours on the bike. Current research sees it as a key difference between riders with the same FTP. The threshold blocks come at the end, when you are already tired, as in a long ride or race.',
    steps: [...WU.easy, [80, 0.68], ...rep(3, [8, 0.93], [3, 0.55]), [7, 0.5]] },
  { id: 'torque', warm: 'tempo', group: 'Strength endurance', name: 'Low cadence 5×6', about: 'Tempo at 55–65 rpm: push big gears slowly.',
    goal: 'Strength endurance (in German training "K3"): tempo power at low cadence, practice for pushing big gears on steep climbs. Honestly: studies find it no better for your power than the same tempo at your normal cadence, so see it as variety and climbing practice, not a must. Ride the blocks at 55–65 rpm, seated, upper body calm; spin easily in the rests. Stop if your knees complain.',
    steps: [...WU.tempo, ...rep(5, [6, 0.82, { cue: '55–65 rpm, seated, upper body calm' }], [3, 0.55]), [8, 0.5]] },
  { id: 'vo2', warm: 'hard', goal: 'VO2max: the top of your aerobic engine. Raises how much oxygen you can use, which lifts the ceiling for FTP as well.', group: 'VO2max & short', name: 'VO2max 5×3', about: 'Hard three-minute efforts, 2½ minutes easy between.', steps: [...WU.hard, ...rep(5, [3, 1.18], [2.5, 0.6]), [7, 0.5]] },
  { id: 'vo2-4x4', warm: 'hard', goal: 'VO2max with longer efforts (Helgerud’s 4×4). Four minutes near maximum heart rate push the heart and lungs; the three minutes of easy pedalling between keep the heart rate up, so each block reaches the top sooner. Good for short steep climbs.', group: 'VO2max & short', name: 'VO2max 4×4', about: 'Four minutes at 115 %, three minutes easy.', steps: [...WU.hard, ...rep(4, [4, 1.15], [3, 0.6]), [6, 0.5]] },
  { id: '3030', warm: 'hard', goal: 'VO2max the gentler way. Short on/off efforts keep you near maximum oxygen uptake for a long time with less strain per effort.', group: 'VO2max & short', name: '30/30 2×10', about: 'Thirty seconds hard, thirty easy.', steps: [...WU.hard, ...rep(10, [0.5, 1.3], [0.5, 0.5]), [5, 0.5], ...rep(10, [0.5, 1.3], [0.5, 0.5]), [6, 0.5]] },
  { id: '4020', warm: 'hard', goal: 'Anaerobic capacity and VO2max. Short hard efforts with short rests: for attacks, accelerations and hard repeated efforts.', group: 'VO2max & short', name: '40/20 3×8', about: 'Micro intervals, forty on, twenty off.', steps: [...WU.hard, ...[0, 1, 2].flatMap(() => [...rep(8, [40 / 60, 1.2], [20 / 60, 0.5]), [4, 0.5]]), [5, 0.5]] },
  { id: 'sprint', warm: 'sprint', goal: 'Neuromuscular power. Maximal short sprints train top power and recruitment of all muscle fibres; the long rests keep each one fresh. In the sprints the trainer lets go of the power (no ERG): shift up and go as hard as you can; the peak shows afterwards.', group: 'VO2max & short', name: 'Sprints 8×15 s', about: 'All-out bursts, long rests.', steps: [...WU.sprint, ...rep(8, [0.25, 1.8, { free: true, cue: 'All out!' }], [3.75, 0.5]), [5, 0.5]] },
  { id: 'quick20', warm: 'short', goal: 'A short session when time is short: wakes the legs up with a few hard minutes. Also good the day before a big ride.', group: 'VO2max & short', name: 'Quick 20 min', about: 'When there is little time: a few hard minutes.', steps: [...WU.short, ...rep(4, [1, 1.1], [1, 0.55]), [4, 0.85], [4, 0.5]] },
  { id: 'ramp', goal: 'A test, not a training. Finds your current FTP, so that all workouts and zones are set to the right power. Repeat it every 4 to 6 weeks. The 75 % fits most riders, but it reads high if you have a strong sprint or short punch, and low if you are a steady "diesel". If the workouts then feel too hard or too easy, the 20-minute test is closer.', group: 'Test', name: 'Ramp test (FTP)', about: 'One-minute steps getting harder until you cannot hold them. Your FTP: 75 % of your best minute.', test: 'ramp', steps: [[5, 0.45], ...ramp] },
  { id: 'ftp20', warm: 'hard', goal: 'A test, not a training: 20 minutes as hard as you can hold them evenly. Your FTP is 95 % of the average. Harder to pace than the ramp, but closer for most riders, especially steady ones. No shifting needed: in the test the trainer’s power follows your cadence like a fixed gear (your FTP at 90 rpm, more when you spin faster), so you set the pace with your legs. Start at about your FTP, and only push on in the last five minutes.', group: 'Test', name: '20-minute test (FTP)', about: 'Twenty minutes all you can hold. Your FTP: 95 % of the average.', test: 'ftp20', steps: [...WU.hard, [5, 0.55], [20, 1.0, { free: true, cue: 'Even pace: start near FTP, push on in the last 5 minutes' }], [10, 0.5]] },
  // RPO 1-12 (Gotti, Filipas et al., University of Milan, Int J Sports Med 2026): 1 minute all out, 20 minutes easy (about
  // 100 W), 12 minutes all out; threshold = average of the 12 minutes − 5 % of the average of the 1 minute
  { id: 'rpo112', warm: 'hard', group: 'Test', name: '1-12 test (FTP)', test: 'rpo112',
    about: 'One minute all out, 20 minutes easy, twelve minutes all out. Your FTP: the 12 minutes less 5 % of the minute.',
    goal: 'A test, not a training: the "Record Power Output 1-12" test from the University of Milan (2026). The one minute measures your punch, the twelve minutes your engine; taking 5 % of the minute off the twelve corrects for riders with a strong sprint, which makes a short test read too high. Shorter to suffer than the 20-minute test. Both efforts are all out, and no shifting is needed: the trainer’s power follows your cadence like a fixed gear (spin faster for more), so you set the pace with your legs. Go hard from the start in the minute; pace the twelve minutes evenly, start a little above FTP and push on in the last two. Honestly: the study was small (23 trained cyclists) and fits the group well, the single rider less exactly, so compare it with your other tests.',
    steps: [...WU.hard, [1, 1.5, { free: true, cue: 'One minute all out: go from the start, hang on' }], [20, 0.4, { cue: 'Easy, about 100 W: let the legs come back' }],
      [12, 1.05, { free: true, cue: 'Twelve minutes all out: even pace, push on in the last two' }], [10, 0.5]] },
];
// "ou": a minute just over threshold, two just under, three times over
// a step comes out as [seconds, share of FTP, options or undefined]
const expand = w => w.steps.flatMap(([m, f, o]) => f === 'ou' ? rep(3, [1, 1.05], [2, 0.92]).map(([mm, ff]) => [mm * 60, ff]) : [[m * 60, f, o]]);

fill(WORKOUTS);                                            // your own ones (js/mywo.js)
export { WORKOUTS, expand, allRides };
export const loadOwn = () => fill(WORKOUTS);
export const warmSteps = w => w.warm && WU[w.warm] ? expand({ steps: WU[w.warm] }).length : 0;      // how many steps are the warm-up
export const deleteRide = id => delRide(id);

/* ---------- Strava, without the ride: send one ride, and every finished ride not up yet (the start screen uses this) ---------- */
const STRAVA_KEY = 'golden-hour-ride-strava';
export async function stravaAccess() {                 // a fresh access token from the one kept in this browser, or null
  let tok = null; try { tok = JSON.parse(localStorage.getItem(STRAVA_KEY) || 'null'); } catch {}
  if (!tok || !tok.refresh) return null;
  if (tok.access && tok.expires * 1000 > Date.now() + 120000) return tok.access;
  const r = await fetch('/strava/refresh', { method: 'POST', credentials: 'same-origin', body: JSON.stringify({ refresh: tok.refresh }) }).catch(() => null);
  if (!r || !r.ok) { if (r && r.status === 401) localStorage.removeItem(STRAVA_KEY); return null; }
  const t = await r.json(); tok = { ...t, name: t.name || tok.name }; localStorage.setItem(STRAVA_KEY, JSON.stringify(tok)); return tok.access;
}
// the ride as a .fit file to Strava; its activity id when Strava has it (also when it was there already), else null
export async function sendRide(rec, tk) {
  const day = new Date(rec.samples.t[0]), hour = day.getHours();
  const when = hour < 11 ? 'Morning' : hour < 14 ? 'Lunch' : hour < 18 ? 'Afternoon' : 'Evening';
  const q = new URLSearchParams({ name: `${when} ride: ${rec.name || rec.course} (Golden Hour Ride)`, external_id: 'ghr-' + rec.id.replace(/[^\dT]/g, '') });
  const r = await fetch('/strava/upload?' + q, { method: 'POST', headers: { Authorization: 'Bearer ' + tk, 'Content-Type': 'application/octet-stream' }, body: buildFit(rec) }).catch(() => null);
  if (!r) return null;
  let j = {}; try { j = await r.json(); } catch {}
  const dup = e => e && /duplicate/i.test(e) ? +((e.match(/activity[^\d]*(\d+)/i) || [])[1] || 0) : null;
  if (!r.ok && !j.id) return dup(j.error || JSON.stringify(j.errors || ''));
  for (let k = 0; k < 12; k++) {                         // Strava works on the file for a few seconds
    if (j.activity_id) return j.activity_id;
    const d = dup(j.error); if (d !== null) return d;
    if (j.error) return null;
    await new Promise(ok => setTimeout(ok, 3000));
    const p = await fetch('/strava/upload/' + j.id, { headers: { Authorization: 'Bearer ' + tk } }).catch(() => null);
    if (p && p.ok) j = await p.json();
  }
  return null;
}
// only rides really ridden go up by themselves: at least 80 % of the time with the power from the trainer
export const pedalled = rec => { const tr = rec.samples.tr; return !!tr && tr.length >= rec.samples.t.length * 0.9 && tr.reduce((a, v) => a + v, 0) >= tr.length * 0.8; };
export const rideOver = rec => pedalled(rec) && rec.samples.t.length >= 300 && (rec.finished || Date.now() - rec.samples.t[rec.samples.t.length - 1] > 10 * 60e3) && Date.now() - rec.samples.t[0] < 14 * 864e5;
// one ride by hand (also a demo ride): true when it is on Strava
export async function uploadOne(id) {
  const rec = await getRide(id).catch(() => null); if (!rec || rec.samples.t.length < 2) return false;
  if (rec.strava) return true;
  const tk = await stravaAccess(); if (!tk) return false;
  const act = await sendRide(rec, tk); if (act == null) return false;
  rec.strava = { activity: act, at: Date.now() }; await patchRide(rec.id, { strava: rec.strava }).catch(() => {}); return true;
}
// once more, say after deleting it on Strava to correct it: 'ok', 'still' (Strava still has the old one), 'signin', 'failed'
export async function uploadAgain(id) {
  const rec = await getRide(id).catch(() => null); if (!rec || rec.samples.t.length < 2) return 'failed';
  const tk = await stravaAccess(); if (!tk) return 'signin';
  const act = await sendRide(rec, tk); if (act == null) return 'failed';
  if (rec.strava && rec.strava.activity && act === rec.strava.activity) return 'still';      // (Strava: a duplicate of the one there)
  rec.strava = { activity: act, at: Date.now() }; await patchRide(rec.id, { strava: rec.strava }).catch(() => {}); return 'ok';
}
export async function uploadPending(onEach = () => {}) {
  if (localStorage.getItem('golden-hour-ride-strava-auto') === '0') return 0;
  const tk = await stravaAccess(); if (!tk) return 0;
  let n = 0;
  for (const rec of (await allRides().catch(() => [])).filter(r => !r.strava && rideOver(r))) {
    const act = await sendRide(rec, tk);
    if (act == null) continue;
    rec.strava = { activity: act, at: Date.now() }; await patchRide(rec.id, { strava: rec.strava }).catch(() => {}); n++; onEach(rec);
  }
  return n;
}   // (the start screen shows the workouts and rides before the ride is up)
export async function init(ctx) {
  const { st, at, mkPose, scene, LANE, real, COURSE_INFO, $ } = ctx;
  const hud = $('hud'), ctl = $('ctl'), course = COURSE_INFO.id;
  const css = document.createElement('style');
  css.textContent = `#wo { position: fixed; top: 62px; left: 50%; transform: translateX(-50%); z-index: 3; color: #fff; text-align: center;
      padding: 8px 16px 10px; border-radius: 14px; background: rgba(20,16,12,.55); backdrop-filter: blur(8px); min-width: 300px; font-variant-numeric: tabular-nums; }
    #wo[hidden] { display: none; } #wo .t { font-size: 10px; letter-spacing: .14em; text-transform: uppercase; opacity: .8; }
    #wo .big { font-size: 28px; font-weight: 300; } #wo .big small { font-size: 13px; opacity: .8; margin-left: 6px; }
    #wo svg { display: block; width: 100%; height: 34px; margin-top: 6px; }
    #wo .cue { font-size: 13px; margin-top: 2px; color: #ffe2a8; }
    #wo button { all: unset; cursor: pointer; position: absolute; top: 6px; right: 10px; opacity: .7; }
    #ghostgap.ahead b { color: #9fe39f; } #ghostgap.behind b { color: #ffb08a; }
    #log td button.fit { margin: 0; padding: 1px 7px; font-size: 10px; }
    body.clean #wo { display: none; }`;
  document.head.append(css);
  const stat = (id, label) => { const d = document.createElement('div'); d.id = id; d.hidden = true; d.innerHTML = `<b>–</b><span>${label}</span>`; hud.append(d); return d; };
  const hrBox = stat('h-hr', 'heart rate'), cadBox = stat('h-cd', 'cadence'), gapBox = stat('ghostgap', 'ghost');
  const button = (id, text, title) => { const b = document.createElement('button'); b.id = id; b.textContent = text; b.title = title; ctl.append(b); return b; };

  /* ----- sensors: heart rate strap, or a cadence sensor; cadence also from the trainer's crank data ----- */
  const sens = { hr: null, hrAt: 0, cad: null, cadAt: 0 };
  st.sens = sens;                     // (the group ride shows your heart rate to the others: js/groupride.js)
  // cadence from cumulative crank revolutions and their event time (1/1024 s): over the last few seconds of events, not
  // from one event to the next (some trainers repeat or bunch events, which read as 200 rpm); a new event only when
  // the count moved, and nothing above 180 rpm is believed
  const crank = { ev: [] };
  // left/right balance: each reading kept for 10 s; the shown and recorded value is their power-weighted mean (a trainer
  // reads it from the speed of the flywheel over each half turn, so one reading alone jumps about)
  const bal = [];
  sens.lr = () => {
    const now = performance.now(); while (bal.length && now - bal[0][0] > 10000) bal.shift();
    if (bal.length < 2) return null;
    let a = 0, w = 0; for (const [, b, p] of bal) { a += b * p; w += p; } return Math.round(a / w * 10) / 10;
  };
  const cadFrom = (revs, time) => {
    const ev = crank.ev, last = ev[ev.length - 1];
    if (last && last.revs === revs) { if (performance.now() - sens.cadAt > 2500) sens.cad = 0; return; }
    let t = time;
    if (last) { const dt = ((time - last.time) & 0xFFFF) / 1024; t = last.t + dt; } else t = 0;
    ev.push({ revs, time, t, at: performance.now() });
    while (ev.length > 2 && t - ev[0].t > 4) ev.shift();
    if (ev.length >= 2) {
      const a = ev[0], b = ev[ev.length - 1], dr = (b.revs - a.revs) & 0xFFFF, dt = b.t - a.t;
      if (dt >= 0.8) { const c = Math.round(dr / dt * 60); if (c <= 180) { sens.cad = c; sens.cadAt = performance.now(); } }
    }
  };
  st.powerData = dv => {                      // the trainer's Cycling Power Measurement: crank revolutions if it sends them
    try {
      const fl = dv.getUint16(0, true); let o = 4;
      // pedal power balance (flag bit 0): the share of one pedal in 1/2 %; flag bit 1 says it is the left one. Trainers
      // that don't say which (bit 1 clear) are read as left as well. Kept only while pedalling (from 30 W)
      if (fl & 1) { const b = dv.getUint8(4) / 2, w = dv.getInt16(2, true); if (b <= 100 && w >= 30) { bal.push([performance.now(), b, w]); sens.balAt = performance.now(); } }
      if (fl & 1) o += 1; if (fl & 4) o += 2; if (fl & 16) o += 6;
      if (fl & 32) cadFrom(dv.getUint16(o, true), dv.getUint16(o + 2, true));
    } catch {}
  };
  const SENSOR_KEY = 'golden-hour-ride-sensor';
  const hrBtn = button('hrbtn', 'Heart rate / cadence', 'Connect a heart rate strap or a cadence sensor over Bluetooth');
  const limit = (p, ms) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error('timed out')), ms); p.then(v => { clearTimeout(t); ok(v); }, e => { clearTimeout(t); no(e); }); });
  const seen = new WeakSet(); let strap = null, looking = false;       // strap: the sensor in use, looked for again when it drops out
  async function lookAgain(dev) {
    if (looking) return; looking = true;
    try {
      for (let n = 0; !sens.on && strap === dev; n++) {
        hrBtn.textContent = 'Looking for the sensor…'; sens.seek = true;
        await new Promise(r => setTimeout(r, n < 1 ? 1000 : n < 10 ? 3000 : 8000));
        if (sens.on || strap !== dev) break;
        try { await useSensor(dev); } catch { if (!sens.on) try { dev.gatt.disconnect(); } catch {} }
      }
    } finally { looking = sens.seek = false; }
  }
  async function useSensor(dev) {
    const server = await limit(dev.gatt.connect(), 10000);
    let any = false;
    await limit((async () => {
    try {
      const ch = await (await server.getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement');
      await ch.startNotifications(); any = true;
      BTS.listen(ch, 'characteristicvaluechanged', e => { const d = e.target.value, v = d.getUint8(0) & 1 ? d.getUint16(1, true) : d.getUint8(1); if (v > 0) { sens.hr = v; sens.hrAt = performance.now(); } });      // (0: no contact with the skin)
    } catch {}
    try {
      const ch = await (await server.getPrimaryService('cycling_speed_and_cadence')).getCharacteristic('csc_measurement');
      await ch.startNotifications(); any = true;
      BTS.listen(ch, 'characteristicvaluechanged', e => { const d = e.target.value, f = d.getUint8(0), o = f & 1 ? 7 : 1; if (f & 2) cadFrom(d.getUint16(o, true), d.getUint16(o + 2, true)); });
    } catch {}
    })(), 12000);
    if (!any) throw new Error('no heart rate or cadence');
    try { localStorage.setItem(SENSOR_KEY, dev.id); } catch {}
    hrBtn.textContent = 'Sensor: ' + (dev.name || 'connected'); sens.on = true; try { sessionStorage.removeItem('golden-hour-ride-sensor-was'); } catch {}
    BTS.keep('sensor', dev); strap = dev;
    if (!seen.has(dev)) { seen.add(dev); BTS.listen(dev, 'gattserverdisconnected', () => { if (strap !== dev) return; hrBtn.textContent = 'Reconnect sensor'; sens.hr = null; sens.on = false; lookAgain(dev); }); }
  }
  hrBtn.addEventListener('click', async () => {
    if (!BLE) { hrBtn.textContent = 'Needs Chrome or Edge'; return; }
    try {
      if (BLE.getDevices) {
        const id = localStorage.getItem(SENSOR_KEY);
        for (const d of await BLE.getDevices()) if (d.id === id) { hrBtn.textContent = 'Connecting…'; try { await useSensor(d); return; } catch {} }
      }
      const dev = await BLE.requestDevice({ filters: [{ services: ['heart_rate'] }, { services: ['cycling_speed_and_cadence'] }], optionalServices: ['heart_rate', 'cycling_speed_and_cadence'] });
      hrBtn.textContent = 'Connecting…'; await useSensor(dev);
    } catch { hrBtn.textContent = 'Heart rate / cadence'; }
  });
  // still joined from the page before (start screen, another route): listened to again straight away, unless another
  // strap was picked on the start screen
  const keptHr = BTS.kept('sensor'), pickedHr = window.__ghrChoice && window.__ghrChoice.hr;
  if (keptHr && pickedHr && pickedHr !== keptHr) { BTS.keep('sensor', null); try { keptHr.gatt.disconnect(); } catch {} }
  const usingKept = !!(keptHr && BTS.kept('sensor'));
  if (usingKept) { hrBtn.textContent = 'Connecting…'; useSensor(keptHr).catch(() => { hrBtn.textContent = 'Heart rate / cadence'; }); }
  else if (window.__ghrChoice && window.__ghrChoice.hr) { hrBtn.textContent = 'Connecting…'; useSensor(window.__ghrChoice.hr).catch(() => { hrBtn.textContent = 'Heart rate / cadence'; }); }   // picked on the start screen

  /* ----- recording: one sample per riding second ----- */
  const id = st.logRide ? st.logRide.t : new Date().toISOString();
  const blank = () => ({ t: [], d: [], s: [], v: [], p: [], hr: [], cad: [], alt: [], lat: [], lon: [], tr: [], wt: [] });   // wt: seconds into the workout (none: null); lr (left share in %) only comes when the trainer sends a balance   // tr: 1 where the power came from the trainer
  let ride = { id, course, name: COURSE_INFO.name, s0: st.s, skipped: false, samples: blank() };
  const old = await getRide(id).catch(() => null);
  if (old && old.course === course) ride = old;
  const pose = mkPose();
  let lastS = st.s, lastDist = st.dist, dirty = false, lastTurns = st.turns || 0;
  const known = new Set((await allRides().catch(() => [])).map(r => r.id));
  const tick = () => {
    // a jump (skip, restart, a click on the profile) makes this ride no use as a ghost
    let ds = Math.abs(st.s - lastS); if (ds > ctx.LEN / 2) ds = ctx.LEN - ds;       // (either way along the road: turned round)
    if (Math.abs(ds - (st.dist - lastDist)) > 25 || (st.turns || 0) !== lastTurns) ride.skipped = true;      // (turned round by hand: no use as a ghost either; the turn at a one-way route's end is fine)
    lastTurns = st.turns || 0;
    lastS = st.s; lastDist = st.dist;
    const now = performance.now();
    if (now - sens.cadAt > 3000 && sens.cad) sens.cad = 0;
    if (st.v < 0.3 && st.power < 5) return;                 // standing still: the timer pauses
    at(st.s, pose);
    const S = ride.samples;
    let lat = null, lon = null;
    if (real && real.origin) [lat, lon] = utmToLl(pose.p.x + real.origin[0], real.origin[1] - pose.p.z, real.zone);
    S.t.push(Date.now()); S.d.push(+st.dist.toFixed(1)); S.s.push(+st.s.toFixed(1)); S.v.push(+st.v.toFixed(2)); S.p.push(Math.round(st.power));
    S.hr.push(now - sens.hrAt < 5000 ? sens.hr : null); S.cad.push(sens.cad); S.alt.push(+pose.p.y.toFixed(1));
    S.lat.push(lat == null ? null : +lat.toFixed(6)); S.lon.push(lon == null ? null : +lon.toFixed(6));
    (S.tr || (S.tr = [])).push(st.trainer || st.trainerLost ? 1 : 0);      // (rolling out while the trainer is lost: 0 W, nothing made up)
    (S.wt || (S.wt = [])).length = S.t.length - 1; S.wt.push(wo.plan ? Math.round(wo.t) : null);
    const lr = sens.lr(); if (lr != null || S.lr) { if (!S.lr) S.lr = new Array(S.t.length - 1).fill(null); S.lr.push(lr); }   // (no holes: the cloud's thinning skips them)   // left share in %, only for a trainer that sends it
    dirty = true;
  };
  let nextAt = performance.now() + 1000;                 // driven by the frames: a sample for every second ridden, even when frames are slow
  const save = async () => {
    if (!dirty || ride.samples.t.length < 30) return; dirty = false;
    try {
      await putRide(ride); known.add(ride.id);
      if (known.size > KEEP) {                              // keep the newest
        const ids = [...known].sort(); for (const k of ids.slice(0, ids.length - KEEP)) { await delRide(k); known.delete(k); }
      }
    } catch {}
  };
  setInterval(save, 10000);
  addEventListener('pagehide', save);
  // before the page reloads itself (detail, sun, map or survey switched in): the ride saved for sure, and the strap
  // remembered, to come back by itself after the reload (the browser knows it: no picker)
  st.flush = async () => { dirty = true; await save(); try { sessionStorage.setItem('golden-hour-ride-sensor-on', sens.on ? '1' : ''); } catch {} };
  if (usingKept) sessionStorage.removeItem('golden-hour-ride-sensor-on');      // still joined: nothing to look for
  else if (sessionStorage.getItem('golden-hour-ride-sensor-on') === '1') { sessionStorage.removeItem('golden-hour-ride-sensor-on'); sessionStorage.setItem('golden-hour-ride-sensor-was', '1'); setTimeout(() => hrBtn.click(), 700); }
  else {
    sessionStorage.removeItem('golden-hour-ride-sensor-was');
    // the strap from last time: looked for by itself at the start too, as long as the browser lets a page list it
    if (!usingKept && localStorage.getItem(SENSOR_KEY) && BLE && BLE.getDevices) (async () => {
    const until = performance.now() + 180000, id = localStorage.getItem(SENSOR_KEY);
    while (!sens.on && performance.now() < until) {
      try { for (const d of await BLE.getDevices()) if (d.id === id) { try { await useSensor(d); } catch { try { d.gatt.disconnect(); } catch {} } } } catch {}
      if (!sens.on) await new Promise(r => setTimeout(r, 6000));
    }
  })();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });

  st.hasTrack = t => known.has(t) || (t === ride.id && ride.samples.t.length >= 30);
  st.exportFit = async t => {
    const r = t === ride.id ? ride : await getRide(t);
    if (!r || r.samples.t.length < 2) return;
    const blob = new Blob([buildFit(r)], { type: 'application/vnd.ant.fit' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `ride-${r.id.slice(0, 16).replace(/[:T]/g, '-')}-${(r.name || r.course).replace(/[^\w\-äöüÄÖÜß]+/g, '_').slice(0, 30)}.fit`;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };

  /* ----- Strava: connect once, then each ride goes up by itself when it is over (10 minutes without riding, or the
     next time the page is opened). The tokens stay in this browser; the page's own server swaps them with Strava. ----- */
  const SK = 'golden-hour-ride-strava', AUTO_KEY = 'golden-hour-ride-strava-auto';
  const sv = { on: false, tok: null, busy: false, done: new Map(), fails: new Map() };          // done: ride id -> activity id (or 0 while it goes up)
  try { sv.tok = JSON.parse(localStorage.getItem(SK) || 'null'); } catch {}
  for (const r of await allRides().catch(() => [])) if (r.strava) sv.done.set(r.id, r.strava.activity || 0);
  if (ride.strava) sv.done.set(ride.id, ride.strava.activity || 0);
  const svBtn = button('stravabtn', 'Connect Strava', 'Connect your Strava account: each ride is uploaded there when it is over');
  svBtn.hidden = true;
  let auto = localStorage.getItem(AUTO_KEY) !== '0';
  const svLabel = (msg) => { svBtn.textContent = msg || (sv.tok ? `Strava: ${sv.tok.name || 'connected'}${auto ? '' : ' (manual)'}` : 'Connect Strava'); };
  const token = async () => {
    if (!sv.tok) return null;
    if (sv.tok.expires * 1000 > Date.now() + 120000) return sv.tok.access;
    const r = await fetch('/strava/refresh', { method: 'POST', body: JSON.stringify({ refresh: sv.tok.refresh }) }).catch(() => null);
    if (!r || !r.ok) { if (r && r.status === 401) { sv.tok = null; localStorage.removeItem(SK); svLabel(); } return null; }
    const t = await r.json(); sv.tok = { ...t, name: t.name || sv.tok.name }; localStorage.setItem(SK, JSON.stringify(sv.tok)); return sv.tok.access;
  };
  const upload = async rec => {
    const tk = await token(); if (!tk) return false;
    const act = await sendRide(rec, tk); if (act == null) return false;
    rec.strava = { activity: act, at: Date.now() }; sv.done.set(rec.id, act); if (rec !== ride) await patchRide(rec.id, { strava: rec.strava }).catch(() => {}); else dirty = true; return true;
  };
  const over = rideOver;
  const sweep = async () => {                              // any finished ride not up yet goes up
    if (!sv.tok || !auto || sv.busy) return;
    sv.busy = true;
    try {
      const list = (await allRides().catch(() => [])).filter(r => r.id !== ride.id && !sv.done.has(r.id) && (sv.fails.get(r.id) || 0) < 3 && over(r));
      if (!sv.done.has(ride.id) && (sv.fails.get(ride.id) || 0) < 3 && over(ride)) list.push(ride);
      for (const rec of list) {
        svLabel('Strava: uploading…');
        const okk = await upload(rec);
        if (!okk) sv.fails.set(rec.id, (sv.fails.get(rec.id) || 0) + 1);      // tried again next minute, three times at most
        svLabel(okk ? 'Strava: ride uploaded ✓' : 'Strava: upload failed');
        setTimeout(() => svLabel(), 6000);
      }
    } finally { sv.busy = false; }
  };
  st.stravaState = t => !sv.tok ? null : sv.done.has(t) ? 'done' : 'ready';
  st.stravaUpload = async t => {
    const rec = t === ride.id ? ride : await getRide(t); if (!rec) return false;
    svLabel('Strava: uploading…'); const okk = await upload(rec); svLabel(okk ? 'Strava: ride uploaded ✓' : 'Strava: upload failed'); setTimeout(() => svLabel(), 6000);
    return okk;
  };
  fetch('/strava/status').then(r => r.ok ? r.json() : {}).then(j => {
    sv.on = !!j.configured; svBtn.hidden = !sv.on;
    if (!sv.on) return;
    if (sessionStorage.getItem('golden-hour-ride-strava-failed')) { sessionStorage.removeItem('golden-hour-ride-strava-failed'); svLabel('Strava: not connected (allow uploads)'); setTimeout(() => svLabel(), 8000); }
    else svLabel();
    setTimeout(sweep, 5000); setInterval(sweep, 60000);
  }).catch(() => {});
  // the sign-in leaves the page: the ride is saved first and carries on when you come back
  const connect = async () => { try { if (st.flush) await st.flush(); if (st.keepResume) st.keepResume(); } catch {} top.location.href = '/strava/login?back=' + encodeURIComponent(top.location.pathname + top.location.search); };   // (the whole window: Strava will not open inside the outer page)
  st.stravaConnect = () => connect(); st.stravaSignedIn = () => !!sv.tok;
  choiceMenu(svBtn, () => sv.tok ? [{ id: 'auto', label: 'Upload each ride by itself', on: auto }, { id: 'now', label: 'Upload this ride now' }, { sep: true }, { id: 'off', label: 'Disconnect Strava' }]
    : [{ id: 'connect', label: 'Connect with Strava' }], k => {
    if (k === 'connect') connect();
    if (k === 'auto') { auto = !auto; localStorage.setItem(AUTO_KEY, auto ? '1' : '0'); svLabel(); }
    if (k === 'now') {
      if (ride.samples.t.length >= 30) st.stravaUpload(ride.id);
      else (async () => {                                 // just started again (a new ride, a reload): the last ride before it
        const prev = (await allRides().catch(() => [])).filter(r => r.id !== ride.id && r.samples.t.length >= 30 && !sv.done.has(r.id)).sort((a, b) => a.id < b.id ? 1 : -1)[0];
        if (prev) st.stravaUpload(prev.id); else { svLabel('Strava: no ride to send yet'); setTimeout(() => svLabel(), 5000); }
      })();
    }
    if (k === 'off') { sv.tok = null; localStorage.removeItem(SK); svLabel(); }
  });
  svBtn.addEventListener('click', () => { if (!sv.tok) connect(); });

  /* ----- finishing a ride: saved, sent to Strava, and a new ride starts where you are (ride on, or stop) ----- */
  const finBtn = button('finbtn', 'Finish ride', 'End this ride here: it is saved and goes to Strava; riding on starts a new one');
  const finCard = document.createElement('div'); finCard.id = 'fincard'; finCard.hidden = true; document.body.append(finCard);
  // Finishing a ride: it is saved and marked finished, goes to Strava (a trainer ride), and a new recording starts here.
  // From the pause card it then goes back to the start screen, which shows the ride just finished.
  const LASTRIDE_KEY = 'golden-hour-ride-lastride';
  const finishRide = async toHome => {
    const S = ride.samples, n = S.t.length;
    if (n < 30) { finBtn.textContent = 'Nothing to finish yet'; setTimeout(() => finBtn.textContent = 'Finish ride', 3000); return; }
    if (wo.plan) stop();
    pauseCard.hidden = true;
    const done = ride, km = Math.max(0, ((S.d[n - 1] || 0) - (S.d.find(v => v != null) || 0)) / 1000) || 0, mins = Math.round(n / 60);
    const hrs = S.hr.filter(v => v != null), sum = { id: done.id, course, name: COURSE_INFO.name, secs: n, km, up: upSum, pw: S.p.reduce((a, v) => a + (v || 0), 0) / n,
      hr: hrs.length ? hrs.reduce((a, v) => a + v, 0) / hrs.length : null, demo: !pedalled(done), at: Date.now() };
    done.finished = true; dirty = true; await save();
    ride = { id: new Date().toISOString(), course, name: COURSE_INFO.name, s0: st.s, skipped: false, samples: blank() };
    if (st.logRide) { st.logRide.t = ride.id; st.logRide.s = 0; }
    upI = 0; upC = climbCount(); upSum = 0; st.dist = 0; lastDist = 0;
    const toStrava = sv.tok && pedalled(done);
    finCard.innerHTML = `<h3>Ride finished</h3><p>${km.toFixed(1)} km · ${mins} min${toStrava ? ' · going to Strava…' : !sv.tok ? ' · not signed in to Strava' : ' · a demo ride: not sent to Strava'}</p>
      ${toHome || !pedalled(done) || n < FEEL_MIN ? '' : '<p class="fq">How did it feel?</p><div id="fin-feel"></div>'}
      ${toHome ? '' : '<button class="go" id="fin-on">Ride on</button><button id="fin-home">Start screen</button>'}`;
    finCard.hidden = false;      // (going to the start screen: it asks there)
    if ($('fin-feel')) feelRow($('fin-feel'), null, v => patchRide(done.id, { feel: v, feelAt: Date.now() }));
    let sent = null;                                       // the upload under way: the start screen waits for it
    if (!toHome) {
      $('fin-on').onclick = () => { finCard.hidden = true; };
      const hideLater = setTimeout(() => { finCard.hidden = true; }, 15000);
      $('fin-home').onclick = async () => {
        clearTimeout(hideLater); const b = $('fin-home'); if (b.disabled) return; b.disabled = true;
        if (sent) { b.textContent = 'Sending to Strava…'; await sent.catch(() => {}); }
        if ($('homebtn')) $('homebtn').click(); else location.href = '?home';
      };
    }
    let ok = false;
    if (toStrava) { sv.busy = false; await (sent = sweep()); ok = sv.done.has(done.id); const p = finCard.querySelector('p'); if (p) p.textContent = `${km.toFixed(1)} km · ${mins} min · ${ok ? 'on Strava ✓' : 'Strava did not take it yet: tried again later'}`; }
    sum.strava = ok;
    try { localStorage.setItem(LASTRIDE_KEY, JSON.stringify(sum)); } catch {}
    if (toHome) { if (st.flush) await st.flush().catch(() => {}); setTimeout(() => { location.href = '?home'; }, ok || !toStrava ? 1200 : 2500); }
  };
  finBtn.addEventListener('click', () => finishRide(false));
  // standing still for a while: offer to finish (the start screen then shows the ride); riding on simply hides it again
  const pauseCard = document.createElement('div'); pauseCard.id = 'pausecard'; pauseCard.hidden = true;
  pauseCard.innerHTML = '<h3>Paused</h3><p id="pc-sum"></p><button class="go" id="pc-fin">Finish ride</button><button id="pc-on">Ride on</button>';
  document.body.append(pauseCard);
  let still = 0, pauseOff = false;
  $('pc-fin').onclick = () => finishRide(true);
  $('pc-on').onclick = () => { pauseCard.hidden = true; pauseOff = true; };
  setInterval(() => {
    const n = ride.samples.t.length;
    if (st.v > 0.5 || st.power > 10) { still = 0; pauseOff = false; pauseCard.hidden = true; return; }
    if (st.hold || n < 60 || !finCard.hidden || pauseOff || document.body.classList.contains('home')) return;
    if (++still >= 6 && pauseCard.hidden) {
      const S = ride.samples, km = (S.d[n - 1] - S.d[0]) / 1000;
      $('pc-sum').textContent = `${km.toFixed(1)} km · ${Math.round(n / 60)} min · ${Math.round(upSum)} m up${wo.plan ? ' · ' + wo.name : ''}${sv.tok ? '' : ' · not signed in to Strava'}`;
      pauseCard.hidden = false;
    }
  }, 1000);
  { const c = document.createElement('style'); c.textContent = `#pausecard { position: fixed; left: 50%; top: 40%; transform: translate(-50%, -50%); z-index: 15; width: min(300px, calc(100vw - 32px)); box-sizing: border-box; padding: 16px; border-radius: 16px; background: rgba(18,15,12,.9); border: 1px solid rgba(255,255,255,.2); color: #fff; text-align: center; backdrop-filter: blur(8px); }
    #pausecard[hidden] { display: none; } #pausecard h3 { margin: 0 0 4px; font-weight: 500; } #pausecard p { margin: 0 0 12px; font-size: 13px; opacity: .8; }
    #pausecard button { width: 100%; font: inherit; font-size: 15px; padding: 11px; border-radius: 12px; border: 1px solid rgba(255,255,255,.25); background: none; color: #fff; cursor: pointer; margin-top: 6px; } #pausecard button.go { background: #ffcf8f; color: #1b140c; border-color: #ffcf8f; font-weight: 600; }
    #fincard { position: fixed; left: 50%; top: 40%; transform: translate(-50%, -50%); z-index: 15; width: min(320px, calc(100vw - 32px)); padding: 16px 18px; border-radius: 16px;
      background: rgba(18,15,12,.9); border: 1px solid rgba(255,255,255,.18); backdrop-filter: blur(12px); color: #fff; text-align: center; }
    #fincard h3 { margin: 0 0 4px; font-weight: 500; } #fincard p { margin: 0 0 12px; font-size: 13px; opacity: .8; }
    #fincard button:not(.fl) { width: 100%; font: inherit; font-size: 15px; padding: 12px; border-radius: 12px; border: 0; background: #ffcf8f; color: #1b140c; font-weight: 600; cursor: pointer; } #fincard[hidden] { display: none; }
    #fincard .fq { margin: 0 0 8px; font-size: 14px; opacity: 1; } #fincard .feel { margin-bottom: 14px; gap: 4px; } #fincard .feel button.fl { font-size: 12px; padding: 8px 2px; }
    #fincard #fin-home { margin-top: 8px; background: rgba(255,255,255,.08); color: #fff; border: 1px solid rgba(255,255,255,.28); font-weight: 500; }`; document.head.append(c); }

  /* ----- workouts ----- */
  const FTP_KEY = 'golden-hour-ride-ftp';
  let FTP = +localStorage.getItem(FTP_KEY) || 250;
  const box = document.createElement('div'); box.id = 'wo'; box.hidden = true; document.body.append(box);
  const wo = { plan: null, steps: null, t: 0, name: '', cues: [] };
  const woBtn = button('wobtn', 'Workout: off', 'Structured workouts. A smart trainer with control holds the target power (ERG mode); on the slider the target is set for you');
  const ftpLabel = document.createElement('label'); ftpLabel.id = 'ftp'; ftpLabel.title = 'Your FTP: the workouts are set as shares of it';
  ftpLabel.innerHTML = `FTP <input type="number" min="80" max="500" step="5" inputmode="numeric" style="width:58px"> W`;
  ctl.append(ftpLabel);
  const ftpIn = ftpLabel.querySelector('input'); ftpIn.value = FTP;
  ftpIn.addEventListener('keydown', e => e.stopPropagation());
  ftpIn.addEventListener('change', () => { const v = Math.round(+ftpIn.value); if (v >= 80 && v <= 500) { FTP = v; setFtp(v); } ftpIn.value = FTP; draw(); });
  // in a workout the power slider gives way to − and + : the whole workout harder or easier, 2 % a tap, from now on
  const bias = document.createElement('div'); bias.id = 'wobias';
  bias.innerHTML = '<button aria-label="Easier">−</button><span><b>100 %</b><small>WORKOUT</small></span><button aria-label="Harder">+</button><button class="skip" title="Skip to the next step (the warm-up to the first block)">⏭︎</button>';
  $('pwr').after(bias);
  const biasLabel = () => { const v = Math.round((wo.bias || 1) * 100); bias.querySelector('b').textContent = v + ' %'; bias.querySelector('small').textContent = v === 100 ? 'WORKOUT' : `FTP ${Math.round(FTP * (wo.bias || 1))} W`; };
  const nudge = d => { wo.bias = Math.max(0.5, Math.min(1.5, Math.round(((wo.bias || 1) + d) * 100) / 100)); biasLabel(); draw(); };
  const [bMinus, bPlus] = bias.querySelectorAll('button');
  bMinus.onclick = e => { e.stopPropagation(); nudge(-0.02); }; bPlus.onclick = e => { e.stopPropagation(); nudge(0.02); };
  // skip: in the warm-up straight to the first real block, otherwise to the start of the next step
  bias.querySelector('.skip').onclick = e => {
    e.stopPropagation(); if (!wo.plan || !wo.steps) return;
    const warmN = wo.plan.warm && WU[wo.plan.warm] ? expand({ steps: WU[wo.plan.warm] }).length : 0;
    let acc = 0, k = 0; while (k < wo.steps.length - 1 && acc + wo.steps[k][0] <= wo.t) acc += wo.steps[k++][0];
    let to = k + 1; if (k < warmN) to = warmN;
    while (to < wo.steps.length - 1 && wo.steps[to][2] && wo.steps[to][2].soft) to++;      // (a ramp is one step to you)
    let t = 0; for (let i = 0; i < Math.min(to, wo.steps.length - 1); i++) t += wo.steps[i][0];
    wo.t = t + 0.01; draw();
  };
  { const c = document.createElement('style'); c.textContent = `#wobias { display: none; align-items: center; gap: 8px; } body.in-workout #ctl > #wobias { display: flex; }
      #wobias button { width: 42px; height: 40px; border-radius: 20px; font: inherit; font-size: 20px; line-height: 1; color: #fff; background: rgba(20,16,12,.6); border: 1px solid rgba(255,255,255,.45); cursor: pointer; touch-action: manipulation; }
      #wobias span { min-width: 64px; text-align: center; } #wobias b { display: block; font-size: 17px; font-weight: 500; } #wobias small { display: block; font-size: 9px; letter-spacing: .12em; opacity: .8; }
      @media (max-width: 640px) { body.in-workout #ctl > #wobias { flex: 1; justify-content: space-between; } }`; document.head.append(c); }
  const stop = () => { wo.plan = null; st.erg = null; st.ergFree = st.lowCadence = false; st.fixGrade = null; st.inWorkout = false; box.hidden = true; woBtn.textContent = 'Workout: off'; };
  const start = w => { st.inWorkout = true; wo.bias = 1; wo.low = 0; wo.cut = 1; wo.over = 0; wo.cutAt = 0; wo.fk = -1; wo.marks = {}; wo.lastFree = null; biasLabel(); wo.plan = w; wo.steps = expand(w); wo.t = 0; wo.at0 = Date.now(); wo.name = w.name; wo.i0 = ride.samples.t.length; ride.workout = { id: w.id, ftp: FTP, ...(w.own ? { name: w.name, steps: w.steps } : {}) }; box.hidden = false; woBtn.textContent = 'Workout: ' + w.name; draw(); };
  choiceMenu(woBtn, () => [{ id: 'off', label: 'No workout', on: !wo.plan }, { sep: true }, ...WORKOUTS.map(w => ({ id: w.id, label: `${w.name} (${Math.round(expand(w).reduce((a, s) => a + s[0], 0) / 60)} min)`, on: wo.plan && wo.plan.id === w.id }))],
    k => k === 'off' ? stop() : start(WORKOUTS.find(w => w.id === k)));
  woBtn.addEventListener('click', () => wo.plan ? stop() : start(WORKOUTS[2]));
  // for the start screen
  st.workouts = WORKOUTS.map(w => ({ id: w.id, name: w.name, mins: w.steps.reduce((a, s) => a + s[0], 0), steps: expand(w) }));
  st.startWorkout = id => { const w = WORKOUTS.find(x => x.id === id); if (w) start(w); };
  st.workoutNow = () => wo.plan ? wo.plan.id : null;
  st.allRides = () => allRides();
  st.ftpNow = () => FTP;
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  st.cadNow = () => sens.cadAt > 0 && performance.now() - sens.cadAt < 10000 ? sens.cad : null;       // (for the trainer's ERG: index.html, ergSoft)
  const ERG_LEAD = 2;                                        // seconds
  // a step's target in watts: FTP, the − / + share and, in a workout with a heart rate ceiling, how much it held the blocks back
  const targetOf = ([, f]) => Math.round(FTP * f * (wo.bias || 1) * (wo.plan && wo.plan.hrCap && f >= 0.85 ? wo.cut || 1 : 1) / 5) * 5;
  const hrMax = () => +localStorage.getItem('golden-hour-ride-hrmax') || 185;
  // An all-out step of a minute or more (the tests) without gears: the trainer stays in ERG, and its target follows your
  // cadence like a fixed gear on a road: the step's aim at 90 rpm, rising with the square of the cadence (105 rpm: +36 %,
  // 75 rpm: −31 %), so spinning faster is going harder, and you need no shifting. − / + in the ride bar act as a lighter or
  // heavier gear. Without a cadence from the trainer or a sensor: the trainer gets a steady 2 % instead of the road's
  // gradient, so that the course's hills don't set the pace. Short sprints stay on the road's gradient.
  const CAD_REF = 90;
  const longFree = s => !!(s && s[2] && s[2].free && s[0] >= 60);
  // (a cadence counts for 10 s: one late reading must not flip the trainer between ERG and gradient)
  const cadFresh = () => sens.cadAt > 0 && performance.now() - sens.cadAt < 10000;
  // (the recorder sets the cadence to 0 after 3 s without a reading: then the last real one holds until the 10 s are up)
  const freeW = s => {
    if (!cadFresh()) return null;
    if (sens.cad > 0) wo.cadLast = sens.cad;
    const c = Math.max(50, Math.min(130, wo.cadLast || CAD_REF));
    return Math.round(targetOf(s) * (c / CAD_REF) ** 2 / 5) * 5;
  };
  function draw() {
    if (!wo.plan) return;
    const total = wo.steps.reduce((a, s) => a + s[0], 0);
    let acc = 0, k = 0; while (k < wo.steps.length - 1 && acc + wo.steps[k][0] <= wo.t) acc += wo.steps[k++][0];
    const [dur, f, opt] = wo.steps[k], left = acc + dur - wo.t, target = targetOf(wo.steps[k]);
    const next = wo.steps[k + 1], free = !!(opt && opt.free);
    // a free step (sprint, 20-minute test): what you rode in it so far, from the recorded seconds
    if (free && wo.fk !== k) { wo.fk = k; wo.fi0 = ride.samples.p.length; (wo.marks = wo.marks || {})[k] = wo.fi0; }
    let fAvg = 0, fPeak = 0;
    if (free) { const p = ride.samples.p.slice(wo.fi0); for (const v of p) { fAvg += v || 0; fPeak = Math.max(fPeak, v || 0); } fAvg = p.length ? fAvg / p.length : 0; }
    else if (wo.fk >= 0 && wo.fk === k - 1) { wo.lastFree = { k: wo.fk, avg: wo.fAvg, peak: wo.fPeak }; wo.fk = -1; }
    if (free) { wo.fAvg = fAvg; wo.fPeak = fPeak; }
    const after = !free && wo.lastFree && wo.lastFree.k === k - 1 ? wo.lastFree : null;
    const cap = wo.plan.hrCap && f >= 0.85 ? Math.round(hrMax() * wo.plan.hrCap) : 0;
    // what the ride bar shows: this step's target (or how hard you go in a free step) and a few words for the step
    wo.free = free; wo.shown = target;
    wo.fNow = free ? (dur >= 60 ? `AVG ${Math.round(fAvg)} W` : `PEAK ${Math.round(fPeak)} W`) : '';
    wo.cues = [st.ergEased && !free && st.ergOn && st.ergOn() && !st.noPower && !st.hold && 'The trainer eases off: spin up, the watts come back gently', opt && opt.cue,
      after && (wo.steps[after.k][0] < 60 ? `That one: peak ${Math.round(after.peak)} W` : `That one: average ${Math.round(after.avg)} W`),
      free && dur >= 60 && (cadFresh() ? `No shifting: spin faster for more power · at ${CAD_REF} rpm ${target} W` : 'No cadence from the trainer: a steady 2 % instead of the road'),
      cap && `Heart rate ceiling ${cap} bpm${wo.cut < 1 ? ` · blocks ${Math.round((1 - wo.cut) * 100)} % easier` : ''}`].filter(Boolean);
    let x = 0; const bars = wo.steps.map(([d, ff], i) => {
      const w = d / total * 300, h = Math.min(1.3, ff) / 1.3 * 32, c = ff >= 1.05 ? '#ff8a6a' : ff >= 0.88 ? '#ffc46a' : ff >= 0.7 ? '#9fd88a' : '#8ab8e8';
      const r = `<rect x="${x.toFixed(1)}" y="${(34 - h).toFixed(1)}" width="${Math.max(0.5, w - 0.4).toFixed(1)}" height="${h.toFixed(1)}" fill="${c}" opacity="${i === k ? 1 : 0.55}"/>`;
      x += w; return r;
    }).join('');
    box.innerHTML = `<button title="End the workout">✕</button><div class="t">${wo.name} · step ${k + 1} of ${wo.steps.length}${st.ergOn && st.ergOn() ? ' · ERG' : ''}</div>` +
      (free ? `<div class="big">${Math.round(st.power || 0)} W<small>${mmss(left)} left · ${dur >= 120 ? `average ${Math.round(fAvg)} W · aim ~${target} W` : dur >= 60 ? `average ${Math.round(fAvg)} W` : `peak ${Math.round(fPeak)} W`}</small></div>`
        : `<div class="big">${target} W<small>${mmss(left)} left${next ? ` · then ${next[2] && next[2].free ? 'all out' : targetOf(next) + ' W'}` : ''}</small></div>`) +
      wo.cues.map(c => `<div class="cue">${c}</div>`).join('') +
      `<svg viewBox="0 0 300 34" preserveAspectRatio="none">${bars}<rect x="${(wo.t / total * 300).toFixed(1)}" y="0" width="1.2" height="34" fill="#fff"/></svg>`;
    box.querySelector('button').onclick = stop;
    // the trainer takes a second or two to change its resistance: around short steps the next target goes out a little early,
    // so a 15-second rest is a rest (and the trainer lets go before a sprint, never brakes into one)
    const lead = next && !free && (dur <= 60 || next[0] <= 60) && left <= ERG_LEAD;
    const ergNow = lead ? (next[2] && next[2].free ? (longFree(next) ? freeW(next) : null) : targetOf(next)) : free ? (longFree(wo.steps[k]) ? freeW(wo.steps[k]) : null) : target;
    st.erg = ergNow; st.ergFree = ergNow != null && (lead ? longFree(next) : longFree(wo.steps[k]));
    st.fixGrade = ergNow == null && (lead ? longFree(next) : longFree(wo.steps[k])) ? 2 : null;
    st.lowCadence = wo.plan.id === 'torque';
    if (!st.trainer && !st.trainerLost) st.target = target;                     // on the slider: ride the plan without touching it
    if (wo.t >= total) { if (wo.plan.test) testDone(); else stop(); return; }
    // the ramp test ends when the step can no longer be held for eight seconds
    if (wo.plan && wo.plan.test === 'ramp' && k > 0) { wo.low = st.power < target * 0.6 ? (wo.low || 0) + 0.5 : 0; if (wo.low >= 8) testDone(); }
  }
  // a test's result: the ramp 75 % of the best minute, the 20-minute test 95 % of the best 20 minutes, the 1-12 test the 12 minutes
  // less 5 % of the minute; you decide whether it
  // becomes your FTP
  function testDone() {
    const kind = wo.plan.test, twenty = kind === 'ftp20', rpo = kind === 'rpo112';
    const p = ride.samples.p.slice(wo.i0 || 0);
    // best average over win seconds in samples [a, b) of the test
    const bestOf = (win, a = 0, b = p.length) => { let best = 0, sum = 0; for (let i = a; i < b; i++) { sum += p[i] || 0; if (i - a >= win) sum -= p[i - win] || 0; if (i - a >= win - 1) best = Math.max(best, sum / win); } return best; };
    let best, ftp, what, name, extra = '';
    if (rpo) {
      // the two all-out steps, by where their recorded seconds start (a reload in the middle loses those marks: then the best
      // minute before the last 23 minutes, and the best 12 minutes in them)
      const steps = wo.steps, fk = steps.map((s, i) => s[2] && s[2].free ? i : -1).filter(i => i >= 0), m = wo.marks || {}, i0 = wo.i0 || 0;
      const at1 = m[fk[0]] != null ? m[fk[0]] - i0 : 0, at12 = m[fk[1]] != null ? m[fk[1]] - i0 : Math.max(0, p.length - 23 * 60);
      const one = bestOf(60, at1, Math.max(at1, at12)), twelve = bestOf(720, at12);
      best = twelve; ftp = Math.round(twelve - 0.05 * one); what = '12 minutes'; name = '1-12 test';
      extra = `<p style="margin:0 0 4px;opacity:.8">Best minute ${Math.round(one)} W · 12 minutes ${Math.round(twelve)} W</p><p style="margin:0 0 6px;opacity:.6;font-size:12px;max-width:300px">${one < twelve * 1.1 ? 'The minute was hardly above the 12 minutes: was it really all out? Then the result reads high.' : 'FTP = 12 minutes − 5 % of the minute (Milan 2026). Close for most riders, not exact for each; compare with your other tests.'}</p>`;
    } else {
      const win = twenty ? 1200 : 60, share = twenty ? 0.95 : 0.75; what = twenty ? '20 minutes' : 'minute';
      best = bestOf(win); ftp = Math.round(best * share); name = twenty ? '20-minute test' : 'Ramp test';
      if (!twenty) extra = '<p style="margin:0 0 6px;opacity:.6;font-size:12px;max-width:300px">Reads high for riders with a strong sprint, low for steady ones. If workouts feel off, try the 20-minute test.</p>';
    }
    stop();
    const card = document.createElement('div'); card.id = 'ftpres';
    card.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:30;background:rgba(20,16,12,.94);border:1px solid rgba(255,255,255,.25);border-radius:16px;padding:20px 24px;color:#fff;text-align:center;font-size:14px;min-width:280px';
    card.innerHTML = best < 100 ? `<h3 style="margin:0 0 8px">${name}</h3><p>Not enough to go on (best ${what} ${Math.round(best)} W).</p><button id="fr-no">OK</button>`
      : `<h3 style="margin:0 0 6px">${name} done</h3>${rpo ? '' : `<p style="margin:0 0 4px;opacity:.8">Best ${what} ${Math.round(best)} W</p>`}<div style="font-size:34px;font-weight:600;color:#ffcf8f;margin:6px 0">${ftp} W</div>
         <p style="margin:0 0 ${extra ? 6 : 14}px;opacity:.8">your FTP (until now ${FTP} W)</p>${extra}${extra ? '<div style="height:8px"></div>' : ''}<button id="fr-yes" style="background:#ffcf8f;color:#1b140c;border:0;border-radius:10px;padding:10px 16px;font-weight:600;cursor:pointer">Use ${ftp} W</button>
         <button id="fr-no" style="background:none;color:#fff;border:1px solid rgba(255,255,255,.3);border-radius:10px;padding:10px 16px;margin-left:6px;cursor:pointer">Keep ${FTP} W</button>`;
    document.body.append(card);
    card.querySelector('#fr-no').onclick = () => card.remove();
    if (card.querySelector('#fr-yes')) card.querySelector('#fr-yes').onclick = () => { ftpIn.value = ftp; ftpIn.dispatchEvent(new Event('change')); card.remove(); };
  }
  // controlled threshold (Norwegian): with a heart rate strap the workout keeps you under the ceiling. Heart rate above it
  // for 20 seconds in a block: the blocks go 2 % easier (at most once a minute, down to 10 %), and stay so for the rest of
  // the workout, as the day's form. Heart rate lags, so a block's first minute is left alone.
  function hrCeiling(dt) {
    if (!wo.plan || !wo.plan.hrCap || !wo.steps) return;
    let acc = 0, k = 0; while (k < wo.steps.length - 1 && acc + wo.steps[k][0] <= wo.t) acc += wo.steps[k++][0];
    const hr = performance.now() - sens.hrAt < 5000 ? sens.hr : null;
    if (wo.steps[k][1] < 0.85 || wo.t - acc < 60 || !hr) { wo.over = 0; return; }
    wo.over = hr > hrMax() * wo.plan.hrCap ? (wo.over || 0) + dt : Math.max(0, (wo.over || 0) - dt);
    if (wo.over >= 20 && Date.now() - (wo.cutAt || 0) > 60e3 && (wo.cut || 1) > 0.905) { wo.cut = Math.round(((wo.cut || 1) - 0.02) * 100) / 100; wo.cutAt = Date.now(); wo.over = 0; }
  }
  // the tones before the next step (js/sound.js), taken back if the workout stops, waits or skips meanwhile
  let cd = null;
  function countDown(runs) {
    const off = () => { if (cd) { cd.stop(); cd = null; } };
    if (!wo.plan) { if (cd && cd.at - performance.now() > 700) off(); cd = null; return; }      // (at its end the last tones ring out)
    let acc = 0, k = 0; while (k < wo.steps.length - 1 && acc + wo.steps[k][0] <= wo.t) acc += wo.steps[k++][0];
    const left = acc + wo.steps[k][0] - wo.t, now = performance.now(), nx = wo.steps[k + 1];
    if (cd && Math.abs((cd.k === k ? left : 0) - Math.max(0, (cd.at - now) / 1000)) > 0.8) off();
    if (cd && cd.k !== k) { cd = null; return; }           // (the change has come: the last tone rings out)
    if (!cd && left <= 3.6 && left > 0.2 && runs && !(nx && nx[2] && nx[2].soft)) {
      const f = s => s[2] && s[2].free && !s[2].easy ? 9 : s[1];
      cd = { k, at: now + left * 1000, stop: countIn(left, !nx ? 'end' : f(nx) > f(wo.steps[k]) ? 'harder' : 'easier') };
    }
  }
  let woLast = performance.now();
  setInterval(() => {
    const now = performance.now(), dt = (now - woLast) / 1000; woLast = now;
    if (!wo.plan || document.hidden) { if (cd) countDown(); return; }
    const runs = !st.hold && !st.trainerLost && !st.noPower && (st.v > 0.3 || st.power > 5);
    if (runs) wo.t += Math.min(dt, 2);   // (not while waiting at the start, nor while the trainer is gone)
    hrCeiling(Math.min(dt, 2));
    draw(); countDown(runs);
  }, 500);
  ctx.addVoice(/\b(workout stop|training stop|training beenden|workout beenden)\b/, 'Workout off', stop);
  // a page reload in the middle (the map or the survey heights switched in) carries on with the same workout, same step
  const WO_KEY = 'golden-hour-ride-workout-now';
  // the workout under way is kept (every few seconds, in this browser), so a reload, a new version or a closed tab does not
  // lose it: carrying on with the ride carries on with the workout at the same minute
  const keepWo = () => { try { localStorage.setItem(WO_KEY, JSON.stringify(wo.plan ? { id: wo.plan.id, t: wo.t, bias: wo.bias || 1, cut: wo.cut || 1, at: Date.now() } : null)); } catch {} };
  addEventListener('pagehide', keepWo); setInterval(keepWo, 5000);
  try { const w0 = JSON.parse(localStorage.getItem(WO_KEY) || sessionStorage.getItem(WO_KEY) || 'null'); sessionStorage.removeItem(WO_KEY); if (w0 && st.carryOn && Date.now() - w0.at < 45 * 60e3) { const w = WORKOUTS.find(x => x.id === w0.id); if (w) { start(w); wo.t = w0.t; wo.bias = w0.bias || 1; wo.cut = w0.cut || 1; biasLabel(); draw(); } } } catch {}

  /* ----- the ride bar: everything in one strip at the bottom, round a line for "now" ----- */
  // Riding a course: the last 3 km and the next 2 km. The ground ridden is coloured by the power zone you rode it in,
  // the ground ahead by its gradient; your power (gold) and heart rate (in its zone colours) run up to "now", where their
  // values stand, each with a thin bar of its zones and a mark for where in the zone you are. In a workout: the whole
  // workout in time, the target as blocks, your power and heart rate over them. A tap folds it to the values alone.
  const HRMAX_KEY = 'golden-hour-ride-hrmax';
  let HRMAX = +localStorage.getItem(HRMAX_KEY) || 185;
  const hrLabel = document.createElement('label'); hrLabel.id = 'maxhr'; hrLabel.title = 'Your highest heart rate: the heart rate zones are shares of it';
  hrLabel.innerHTML = `Max HR <input type="number" min="120" max="230" step="1" inputmode="numeric" style="width:58px"> bpm`;
  ctl.append(hrLabel);
  const hrIn = hrLabel.querySelector('input'); hrIn.value = HRMAX;
  hrIn.addEventListener('keydown', e => e.stopPropagation());
  hrIn.addEventListener('change', () => { const v = Math.round(+hrIn.value); if (v >= 120 && v <= 230) { HRMAX = v; localStorage.setItem(HRMAX_KEY, v); } hrIn.value = HRMAX; });
  const PZ = { e: [0, 0.55, 0.75, 0.9, 1.05, 1.2, 1.5, 9], c: ['#9aa3ad', '#5aa9ff', '#53d17a', '#ffd166', '#ffa24a', '#ff6b4a', '#ff3d6e'] };     // of FTP
  const HZ = { e: [0, 0.6, 0.7, 0.8, 0.9, 9], c: ['#9aa3ad', '#5aa9ff', '#53d17a', '#ffa24a', '#ff4d5d'] };                                   // of max HR
  const zoneOf = (v, Z) => { let k = 0; while (k < Z.c.length - 1 && v >= Z.e[k + 1]) k++; return k; };
  const css2 = document.createElement('style');
  css2.textContent = `#rbar { position: fixed; left: 18px; right: 18px; bottom: 14px; z-index: 3; display: flex; gap: 14px; color: #fff; text-shadow: 0 1px 6px rgba(0,0,0,.45); cursor: pointer; -webkit-tap-highlight-color: transparent; }
    #rbar .lf { width: 140px; flex: none; padding: 10px 12px; border-radius: 14px; background: rgba(18,15,12,.34); backdrop-filter: blur(4px); display: flex; flex-direction: column; justify-content: center; gap: 7px; }
    #rbar .lf b { font-size: 28px; font-weight: 300; line-height: 1; font-variant-numeric: tabular-nums; } #rbar .lf .sm b { font-size: 17px; }
    #rbar .pl.lr { padding: 3px 8px; align-self: flex-start; } #rbar:not(.fold) .pl.lr { position: absolute; top: 0; left: calc(100% + 6px); } #rbar:not(.fold) .pls.rt .pl.lr { left: auto; right: calc(100% + 6px); } #rbar .pl.lr b { font-size: 15px; color: #d9c2ff; } #rbar .pl.lr small { font-size: 10px; }
    #rbar .lf .top { display: flex; justify-content: space-between; align-items: flex-end; gap: 8px; } #rbar .lf .cd { text-align: right; } #rbar .lf .cd b { font-size: 20px; color: #9fd3ff; } #rbar .lf .cd.up b { font-size: 17px; color: #fff; }
    #rbar .hrc { font: inherit; font-size: 12px; color: #fff; background: rgba(18,15,12,.62); border: 1px dashed rgba(255,120,120,.7); border-radius: 10px; padding: 7px 10px; cursor: pointer; }
    #rbar .lf span { display: block; font-size: 9.5px; letter-spacing: .13em; opacity: .85; margin-top: 3px; } #rbar .lf i { font-style: normal; font-size: 11px; opacity: .7; }
    #rbar .ch { position: relative; flex: 1; min-width: 0; height: 148px; border-radius: 14px; background: rgba(18,15,12,.24); backdrop-filter: blur(3px); overflow: hidden; }
    #rbar canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    #rbar .pls { position: absolute; top: 24px; display: flex; flex-direction: column; gap: 6px; }
    #rbar .pl { background: rgba(18,15,12,.62); border-radius: 10px; padding: 5px 8px 4px; backdrop-filter: blur(6px); white-space: nowrap; }
    #rbar .pv { display: flex; align-items: baseline; gap: 5px; } #rbar .pv b { font-size: 22px; font-weight: 400; line-height: 1; font-variant-numeric: tabular-nums; }
    #rbar .pv small { font-size: 11px; opacity: .8; } #rbar .pv em { font-style: normal; font-size: 10px; font-weight: 700; padding: 1px 5px; border-radius: 5px; margin-left: auto; }
    #rbar .zb { display: flex; gap: 3px; height: 16px; align-items: flex-end; position: relative; margin-top: 2px; min-width: 112px; }
    #rbar .zb s { flex: 1; height: 3px; border-radius: 2px; opacity: .45; text-decoration: none; } #rbar .zb s.on { height: 5px; opacity: 1; margin-bottom: -1px; }
    #rbar .zb u { position: absolute; top: 1px; width: 0; height: 0; border-left: 4px solid transparent; border-right: 4px solid transparent; border-top: 5px solid #fff; transform: translateX(-4px); }
    #rbar .ax { position: absolute; font-size: 9.5px; letter-spacing: .12em; opacity: .8; pointer-events: none; } #rbar #rb-a4 { text-align: right; line-height: 1.5; }
    #rbar.fold .ch { height: auto; background: none; backdrop-filter: none; overflow: visible; } #rbar.fold canvas, #rbar.fold .ax { display: none; }
    #rbar.fold .pls { position: static; flex-direction: row; align-self: flex-end; }
    body.rbar #hud, body.rbar #wo { display: none !important; } body.rbar #refine { bottom: 176px; } #rbar .ch { min-height: 0; } #rbar:not(.fold) .ch { height: 162px; } body.rbar.rbfold #refine { bottom: 100px; }
    body.clean #rbar { display: none; }
    #rbar .cue { position: absolute; left: 50%; top: 24px; transform: translateX(-50%); max-width: 46%; text-align: center; font-size: 13px; line-height: 1.35; color: #ffe2a8;
      background: rgba(18,15,12,.62); border-radius: 10px; padding: 5px 10px; pointer-events: none; } #rbar .cue[hidden] { display: none; }
    #rbar.fold .cue { position: static; transform: none; align-self: flex-end; max-width: none; }
    @media (max-width: 640px) { #rbar { left: 8px; right: 8px; bottom: 22px; flex-direction: column-reverse; gap: 6px; }
      #rbar .lf { width: auto; flex-direction: row; justify-content: space-between; padding: 6px 12px; } #rbar .lf .top { display: contents; } #rbar .lf .cd { order: 2; text-align: left; } #rbar .lf b { font-size: 20px; } #rbar .lf .sm b { font-size: 15px; } #rbar .lf span { font-size: 8px; }
      #rbar .ch { flex: none; height: 150px; } #rbar.fold .ch { height: auto; } #rbar .pv b { font-size: 19px; } body.rbar #refine { bottom: 248px; } body.rbar.rbfold #refine { bottom: 150px; } }`;
  document.head.append(css2);
  const rb = document.createElement('div'); rb.id = 'rbar';
  rb.innerHTML = `<div class="lf"><div class="top"><div><b id="rb-v">0.0</b><span>KM/H</span></div><div class="cd" id="rb-cd" hidden><b id="rb-c">0</b><span>RPM</span></div></div><div class="top sm"><div><b id="rb-d">0.0</b><span id="rb-dl">KM</span></div><div class="cd up"><b id="rb-up">0</b><span>M UP</span></div></div><div class="top sm"><div><b id="rb-avg">0.0</b><span>Ø KM/H</span></div><div class="cd up"><b id="rb-vam">0</b><span>VAM M/H</span></div></div></div>
    <div class="ch"><canvas></canvas><div class="pls"></div><div class="ax" id="rb-a1" style="left:10px;top:7px"></div><div class="ax" id="rb-a2" style="right:10px;top:7px"></div>
    <div class="ax" id="rb-a3" style="left:10px;bottom:5px"></div><div class="ax" id="rb-a4" style="right:10px;bottom:5px"></div><div class="cue" id="rb-cue" hidden></div></div>`;
  document.body.append(rb); document.body.classList.add('rbar');
  const rbCue = rb.querySelector('#rb-cue');
  const cv = rb.querySelector('canvas'), cx2 = cv.getContext('2d'), pls = rb.querySelector('.pls'), chEl = rb.querySelector('.ch');
  const FOLD_KEY = 'golden-hour-ride-bar-fold';
  let fold = localStorage.getItem(FOLD_KEY) === '1';
  const setFold = f => { fold = f; rb.classList.toggle('fold', f); document.body.classList.toggle('rbfold', f); localStorage.setItem(FOLD_KEY, f ? '1' : '0'); drawBar(); };
  rb.addEventListener('click', e => { e.stopPropagation(); setFold(!fold); });
  addEventListener('keydown', e => { if ((e.key === 'g' || e.key === 'G') && !/input|select|textarea/i.test(e.target.tagName)) setFold(!fold); });
  const zoneBar = (v, Z) => { const k = zoneOf(v, Z), n = Z.c.length, f = Math.max(0, Math.min(1, (v - Z.e[k]) / ((k < n - 1 ? Z.e[k + 1] : Z.e[k] * 1.25) - Z.e[k])));
    return `<div class="zb">${Z.c.map((c, i) => `<s class="${i === k ? 'on' : ''}" style="background:${c}"></s>`).join('')}<u style="left:calc(${(k + f) / n * 100}% - ${(k + f) / n * 3}px + ${k * 3}px)"></u></div>`; };
  const pill = (col, val, unit, z, zb, extra = '', top = '') => `<div class="pl">${top}<div class="pv"><b style="color:${col}">${val}</b><small>${unit}</small>${extra}<em style="background:${z.c}22;color:${z.c}">Z${z.k + 1}</em></div>${zb}</div>`;
  const pose2 = mkPose(), clock = s => { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
  const smoothArr = (a, r) => a.map((_, i) => { let t = 0, n = 0; for (let j = Math.max(0, i - r); j <= Math.min(a.length - 1, i + r); j++) if (a[j] != null) { t += a[j]; n++; } return n ? t / n : null; });
  // the hint for an even pedal stroke (js/evenlegs.js), in every ride and workout once it is switched on
  const evBtn = button('evenbtn', 'Even legs: off', 'A short hint when your power is uneven between left and right for a while (the trainer must send left/right values)');
  const evRule = hintRule(), evShow = evenHint(); let evOn = localStorage.getItem(EVEN_KEY) === '1', evAt = performance.now();
  const evLabel = () => { const t = 'Even legs: ' + (!evOn ? 'off' : st.trainer && !sens.balAt ? 'on (no left/right values yet)' : 'on'); if (evBtn.textContent !== t) evBtn.textContent = t; };
  evBtn.addEventListener('click', () => { evOn = !evOn; localStorage.setItem(EVEN_KEY, evOn ? '1' : '0'); evLabel(); });
  const evenTick = lr => { const now = performance.now(), dt = (now - evAt) / 1000; evAt = now; evLabel(); evShow(lr, evRule(dt, evOn ? lr : null, !!(wo.plan && wo.free))); };
  let upI = 0, upC = climbCount(), upSum = 0;
  // the climb you are on (js/climbs.js): what is left of it, at the top right of the chart, and at its top your time, against the
  // best one on this road before (this browser's rides and, signed in, those of your other devices). Nothing of it in a workout
  let clRoad = null, clOld = [], clNow = null, clSay = '', clSayAt = 0;
  const clMake = () => { const y = s => { at(Math.min(ctx.LEN, Math.max(0, s)), pose2); return pose2.p.y; }; clRoad = [false, true].map(b => roadClimbs(y, ctx.LEN, ctx.LOOP, b)); };
  addEventListener('ghr-world', () => { clRoad = null; });           // (better heights came in)
  setTimeout(async () => {
    const own = (await allRides().catch(() => [])).filter(r => r.course === course && r.samples && r.samples.t.length > 60 && r.samples.tr && r.samples.tr.reduce((a, v) => a + v, 0) > r.samples.tr.length * 0.8);
    for (const r of own) { clOld.push({ id: r.id, course, cl: climbSums(r) }); await new Promise(ok => setTimeout(ok, 30)); }        // (one at a time: no jerk in the picture)
  }, 15000);
  const clBest = c => bestOn(c, course, [...clOld, ...((st.cloud && st.cloud.rides) || []).filter(x => x && !clOld.some(o => o.id === x.id))], ride.id);
  const dur = s => { s = Math.round(s); return s >= 3600 ? clock(s) : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  function climbTick(S) {
    if (!clRoad) clMake();
    const q = onClimb(clRoad[st.dir < 0 ? 1 : 0], st.s, ctx.LEN, ctx.LOOP, st.dir < 0), now = performance.now();
    if (clSay && now - clSayAt > 15000) clSay = '';
    if (clNow && (!q || q.c !== clNow.c)) {
      // over the top (not turned round, skipped or the road redrawn): your time
      const c = clNow.c, way = c.s1 >= c.s0 ? 1 : -1, t = clNow.secs != null && Math.abs(st.s - c.s1) < 60 && (st.s - c.s1) * way >= -1 && S.t.length && !jumpAt(S, S.t.length - 1) ? sinceFoot(S, c) : null;
      if (t) {
        const real = S.tr && S.tr.slice(-t).every(v => v), b = real ? clBest(c) : null, d = b ? t - b.secs : 0, w = Math.round(S.p.slice(-t).reduce((a, v) => a + (v || 0), 0) / t);
        clSay = `At the top: ${dur(t)}, ${w} W` + (!b ? '' : d < 0 ? `. Your best here, by ${dur(-d)}` : d === 0 ? '. As fast as your best' : `. Your best: ${dur(b.secs)}`); clSayAt = now;
        if (real) clOld.push({ id: ride.id + '#' + S.t.length, course, cl: [[Math.round(c.s0), Math.round(c.s1), t, w, 0]] });      // (the next lap is measured against it)
      }
      clNow = null;
    }
    if (q) { clNow = clNow && clNow.c === q.c ? clNow : { c: q.c, best: S.tr && S.tr[S.tr.length - 1] ? clBest(q.c) : null }; clNow.q = q; clNow.secs = sinceFoot(S, q.c); }
  }
  function drawBar() {
    const S = ride.samples, n = S.t.length, hrNow = performance.now() - sens.hrAt < 5000 ? sens.hr : null;
    $('rb-v').textContent = (st.v * 3.6).toFixed(1);
    $('rb-d').innerHTML = (st.dist / 1000).toFixed(1) + (ctx.real ? ` <i>/ ${(ctx.LEN / 1000).toFixed(1)}</i>` : '');
    // metres climbed so far (a skip is no climb: js/climb.js)
    for (; upI < n; upI++) climbStep(S, upI, upC); upSum = upC.up;
    $('rb-up').textContent = Math.round(upSum);
    $('rb-avg').textContent = n > 5 ? ((S.d[n - 1] - S.d[0]) / n * 3.6).toFixed(1) : '–';     // average over the time ridden
    // VAM: metres up per hour, over the last 10 seconds (going down counts as 0)
    { let i0 = n - 1; while (i0 > 0 && i0 > n - 11 && !jumpAt(S, i0)) i0--; while (i0 >= 0 && S.alt[i0] == null) i0--;   // (not over a skip)
      const a1 = n ? S.alt[n - 1] : null, a0 = i0 >= 0 ? S.alt[i0] : null;
      $('rb-vam').textContent = a1 != null && a0 != null && n - 1 - i0 >= 3 ? Math.round(Math.max(0, (a1 - a0) * 3600 / (n - 1 - i0)) / 10) * 10 : '–'; }
    try { climbTick(S); } catch (e) { clNow = null; if (!climbTick.said) { climbTick.said = true; console.warn('climb:', e); } }
    const gapTxt = !gapBox.hidden ? gapBox.querySelector('b').textContent : '';
    // the time ridden stands at the white "now" line, at the foot of the chart (with the ghost's gap); the gradient at its top
    const hhmm = ms => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    const sideLabels = (x, left, right) => {           // either side of the white line, at the foot of the chart
      g.font = '600 12px system-ui, sans-serif'; g.fillStyle = '#fff'; g.shadowColor = 'rgba(0,0,0,.7)'; g.shadowBlur = 5;
      const lw = g.measureText(left).width, rw = g.measureText(right).width, lx = Math.max(lw + 6, Math.min(W - rw - 12, x));
      g.textAlign = 'right'; g.fillText(left, lx - 6, H - 6); g.textAlign = 'left'; g.fillText(right, lx + 6, H - 6);
      $('rb-a3').style.visibility = lx - lw - 6 < 70 ? 'hidden' : ''; $('rb-a4').style.visibility = lx + rw + 6 > W - 90 ? 'hidden' : '';
      g.shadowBlur = 0;
    };
    const nowLabels = (x, secs) => {
      g.font = '600 12px system-ui, sans-serif'; g.fillStyle = '#fff'; g.shadowColor = 'rgba(0,0,0,.7)'; g.shadowBlur = 5; g.textAlign = 'center';
      const tt = clock(secs) + (gapTxt ? '  · ghost ' + gapTxt : ''), tw = g.measureText(tt).width;
      const tx = Math.max(tw / 2 + 4, Math.min(W - tw / 2 - 4, x)); g.fillText(tt, tx, H - 6);
      $('rb-a3').style.visibility = tx - tw / 2 < 60 ? 'hidden' : ''; $('rb-a4').style.visibility = tx + tw / 2 > W - 70 ? 'hidden' : '';
      g.shadowBlur = 0; g.textAlign = 'left';
    };
    const gradeNow = () => { at(Math.max(0, st.s - 10), pose2); const a = pose2.p.y; at(Math.min(ctx.LEN, st.s + 10), pose2); return (pose2.p.y - a) / 20 * 100 * (st.dir < 0 ? -1 : 1); };
    const pz = { k: zoneOf(st.power / FTP, PZ) }; pz.c = PZ.c[pz.k];
    const hz = hrNow ? { k: zoneOf(hrNow / HRMAX, HZ) } : null; if (hz) hz.c = HZ.c[hz.k];
    const cad = '';
    $('rb-cd').hidden = sens.cad == null; if (sens.cad != null) $('rb-c').textContent = sens.cad;
    // left/right balance, small beside the power (below the others there is no room in a workout), only while the trainer sends one
    const lr = sens.lr(); evenTick(lr);
    const lrPill = lr == null ? '' : `<div class="pl lr" id="rb-lr" title="Left/right balance: each leg's share of your power over the last 10 seconds, as the trainer measures it"><div class="pv"><small>L</small><b>${Math.round(lr)} · ${100 - Math.round(lr)}</b><small>R %</small></div></div>`;
    const target = !wo.plan || !wo.shown ? '' : wo.free ? `<div class="pv"><b style="color:#ff6b4a;font-size:15px">ALL OUT</b><small>${wo.fNow}</small></div>`
      : `<div class="pv"><small style="opacity:.75">TARGET</small><b style="color:${PZ.c[zoneOf(wo.shown / FTP, PZ)]};font-size:17px">${wo.shown}</b><small>W</small></div>`;
    const cueTxt = wo.plan && wo.cues ? wo.cues.join('<br>') : !wo.plan ? clSay : ''; if (rbCue.innerHTML !== cueTxt) rbCue.innerHTML = cueTxt; rbCue.hidden = !cueTxt;
    pls.innerHTML = pill('#ffcf8f', Math.round(st.power), 'W', pz, zoneBar(st.power / FTP, PZ), cad, target) + (hz ? pill(hz.c, '♥︎ ' + hrNow, 'bpm', hz, zoneBar(hrNow / HRMAX, HZ)) : `<button class="hrc" id="rb-hr">♥︎ ${sens.seek ? 'Looking for the strap…' : sens.on ? 'No pulse from the strap' : 'Connect heart rate'}</button>`) + lrPill;
    const hb = $('rb-hr'); if (hb) hb.onclick = e => { e.stopPropagation(); hrBtn.click(); };
    if (fold) return;
    const plsW = () => { const e = $('rb-lr'); return pls.offsetWidth + (e ? e.offsetWidth + 6 : 0); };
    const W = chEl.clientWidth, H = chEl.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    const g = cx2; g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const narrow = W < 500, mx = Math.round(W * (narrow ? 0.5 : 0.62));
    // one scale for all three lines: 140 W, a pulse of 140 and 140 rpm sit at the same height (watts, beats and turns
    // per minute share the numbers); riding the course from 0 to 400 W (or 1.6 × FTP), in a workout the blocks' scale
    const pTop = 22, pBot = H - 24;
    const pMax = Math.max(400, FTP * 1.6), py = p => pBot - Math.max(0, Math.min(1, p / pMax)) * (pBot - pTop);
    let vy = py;                                // the shared scale (the workout sets its own below)
    // cadence, light blue like its number
    const cyy = c => vy(c);
    const cadLine = (xs, cs) => { if (cs.some(c => c)) { g.globalAlpha = 0.85; line(xs, cs.map(c => c ? cyy(c) : null), '#9fd3ff', 1.3); g.globalAlpha = 1; } };
    const hy = h => vy(h);
    // at the white "now" line: a dot where each line is, and beside it a small tag with its number; tags that would
    // touch slide apart (a thin stroke leads from the dot to its tag), so they never cover each other
    const tags = (x, items) => {
      items = items.filter(t => t.y != null && isFinite(t.y)).sort((a, b) => a.y - b.y);
      if (!items.length) return;
      g.font = '600 11px system-ui, sans-serif';
      const th = 16, gap = 2, top = 2, bot = H - 22;
      for (const t of items) { t.w = g.measureText(t.txt).width + 10; t.ty = Math.max(top + th / 2, Math.min(bot - th / 2, t.y)); }
      for (let k = 0; k < 4; k++) {                      // push down, then back up from the foot, until nothing touches
        for (let i = 1; i < items.length; i++) items[i].ty = Math.max(items[i].ty, items[i - 1].ty + th + gap);
        if (items[items.length - 1].ty > bot - th / 2) items[items.length - 1].ty = bot - th / 2;
        for (let i = items.length - 2; i >= 0; i--) items[i].ty = Math.min(items[i].ty, items[i + 1].ty - th - gap);
        if (items[0].ty < top + th / 2) items[0].ty = top + th / 2;
      }
      const tw = Math.max(...items.map(t => t.w)), pr = pls.style.left === 'auto' ? plsW() + 16 : 0;
      const right = x + 14 + tw < W - pr, tx = right ? x + 12 : x - 12 - tw;
      for (const t of items) {
        const ex = right ? tx : tx + tw;
        { g.strokeStyle = t.col; g.globalAlpha = 0.7; g.lineWidth = 1; g.beginPath(); g.moveTo(x, t.y); g.lineTo(ex, t.ty); g.stroke(); g.globalAlpha = 1; }
        g.fillStyle = t.col; g.beginPath(); g.arc(x, t.y, 3.5, 0, 7); g.fill();
        g.fillStyle = 'rgba(20,16,12,.78)'; g.beginPath(); g.roundRect(right ? tx : tx + tw - t.w, t.ty - th / 2, t.w, th, 5); g.fill();
        g.fillStyle = t.col; g.textAlign = right ? 'left' : 'right'; g.textBaseline = 'middle';
        g.fillText(t.txt, right ? tx + 5 : tx + tw - 5, t.ty + 0.5);
      }
      g.textAlign = 'left'; g.textBaseline = 'alphabetic';
    };
    const nowTags = (x, pY) => tags(x, [
      { y: pY, col: '#ffcf8f', txt: Math.round(st.power) + ' W' },
      hrNow ? { y: hy(hrNow), col: HZ.c[zoneOf(hrNow / HRMAX, HZ)], txt: '♥︎ ' + hrNow } : null,
      sens.cad ? { y: cyy(sens.cad), col: '#9fd3ff', txt: '↻ ' + sens.cad } : null].filter(Boolean));
    const line = (xs, ys, col, w) => { g.lineWidth = w; g.lineJoin = 'round'; g.beginPath(); let on = false;
      for (let i = 0; i < xs.length; i++) { if (ys[i] == null) { on = false; continue; } if (!on) { g.moveTo(xs[i], ys[i]); on = true; } else g.lineTo(xs[i], ys[i]); }
      g.strokeStyle = col; g.stroke(); };
    // the values stand still: at the right edge while "now" is near the start, at the left edge once they fit there
    const place = x => { const fits = x > plsW() + 24; pls.classList.toggle('rt', !fits); pls.style.left = fits ? '8px' : 'auto'; pls.style.right = fits ? 'auto' : '8px'; };
    place(mx);
    if (wo.plan) {
      // the workout in time: target blocks, then your power and heart rate over them
      const total = wo.steps.reduce((a, s) => a + s[0], 0), X = t => t / total * W, now = Math.min(total, wo.t), nx = X(now);
      const by = f => H - 6 - Math.min(1.6, f) / 1.6 * (H - 34);
      vy = v => by(v / FTP);
      let t = 0;
      for (const [d, f] of wo.steps) { g.globalAlpha = t < now ? 0.62 : 0.3; const fb = f * (wo.bias || 1); g.fillStyle = PZ.c[zoneOf(fb, PZ)]; g.beginPath(); g.roundRect(X(t) + 1, by(fb), Math.max(1, X(d) - 2), H - 6 - by(fb), 3); g.fill(); t += d; }
      g.globalAlpha = 1;
      // each second ridden at its own time in the workout (it survives a reload; an earlier workout ends where its time ran back)
      const WT = S.wt || [], xs = [], ps = [], hs = [], cs = [];
      let i1 = n - 1; while (i1 >= 0 && WT[i1] == null) i1--;
      let i0 = i1; while (i0 > 0 && WT[i0 - 1] != null && WT[i0 - 1] <= WT[i0]) i0--;
      for (let i = i0; i >= 0 && i <= i1; i++) { xs.push(X(Math.min(now, WT[i]))); ps.push(S.p[i]); hs.push(S.hr[i]); cs.push(S.cad ? S.cad[i] : null); }
      cadLine(xs, smoothArr(cs, 2));
      const sp = smoothArr(ps, 2), wy = p => by(p / FTP);
      line(xs, sp.map(v => v == null ? null : wy(v)), 'rgba(255,255,255,.95)', 1.8);
      for (let i = 1; i < xs.length; i++) if (hs[i] != null && hs[i - 1] != null) { g.beginPath(); g.moveTo(xs[i - 1], hy(hs[i - 1])); g.lineTo(xs[i], hy(hs[i])); g.strokeStyle = HZ.c[zoneOf(hs[i] / HRMAX, HZ)]; g.lineWidth = 2.4; g.stroke(); }
      g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(nx, 0); g.lineTo(nx, H); g.stroke();
      place(nx);
      nowTags(nx, wy(st.power));
      sideLabels(nx, clock(now) + (gapTxt ? ' · ghost ' + gapTxt : ''), '−' + clock(Math.max(0, total - now)));      // ridden | still to go
      // (the gradient stands at the marker in the minimap's height profile)
      let acc = 0, s2 = 0; while (s2 < wo.steps.length - 1 && acc + wo.steps[s2][0] <= wo.t) acc += wo.steps[s2++][0];
      let s3 = s2, left = acc + wo.steps[s2][0] - wo.t; while (wo.steps[s3 + 1] && wo.steps[s3 + 1][2] && wo.steps[s3 + 1][2].soft) left += wo.steps[++s3][0];      // (a ramp counts as one step)
      const nxt = wo.steps[s3 + 1], soft = k => wo.steps.slice(0, k).filter(s => s[2] && s[2].soft).length;
      $('rb-a1').hidden = false;
      $('rb-a1').innerHTML = `${wo.name.toUpperCase()} · ${s2 + 1 - soft(s2 + 1)} OF ${wo.steps.length - soft(wo.steps.length)} · <b style="font-size:14px;letter-spacing:0">${clock(left)}</b> LEFT`;
      $('rb-a2').textContent = nxt ? `NEXT: ${clock(nxt[0])} ${nxt[2] && nxt[2].free ? nxt[2].easy ? 'FREE' : 'ALL OUT' : `AT ${targetOf(nxt)} W`} ›` : 'LAST STEP';
      const at0 = wo.at0 || Date.now() - wo.t * 1000;
      $('rb-a3').textContent = hhmm(at0); $('rb-a4').innerHTML = `${clock(total)}<br>${hhmm(Date.now() + (total - wo.t) * 1000)}`;
      return;
    }
    // riding the course: 3 km behind, 2 km ahead
    const back = narrow ? 2000 : 3000, ahead = 2000, mpx = Math.max(back / mx, ahead / (W - mx));
    const loop = ctx.LOOP, L = ctx.LEN, cols = Math.ceil(W), el = new Float32Array(cols + 1);
    let lo = 1e9, hi = -1e9;
    for (let c = 0; c <= cols; c += 1) {
      let s = st.s + (st.dir < 0 ? -1 : 1) * (c - mx) * mpx; if (loop) s = ((s % L) + L) % L; else { s = ((s % (2 * L)) + 2 * L) % (2 * L); if (s > L) s = 2 * L - s; }   // (one way: turned round at the ends)
      at(s, pose2); el[c] = pose2.p.y; if (el[c] < lo) lo = el[c]; if (el[c] > hi) hi = el[c];
    }
    hi = Math.max(hi, lo + 30);
    const ey = e => H - 4 - (e - lo) / (hi - lo) * (H * 0.46);
    // power by column, for the colour of the ground ridden
    const pc = new Array(cols + 1).fill(null), hc = new Array(cols + 1).fill(null), pn = new Array(cols + 1).fill(0), hn = new Array(cols + 1).fill(0), cc = new Array(cols + 1).fill(null), cn = new Array(cols + 1).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      const c = Math.round(mx + (S.d[i] - st.dist) / mpx); if (c < 0) break; if (c > cols) continue;
      pc[c] = (pc[c] || 0) + S.p[i]; pn[c]++; if (S.hr[i] != null) { hc[c] = (hc[c] || 0) + S.hr[i]; hn[c]++; } if (S.cad && S.cad[i]) { cc[c] = (cc[c] || 0) + S.cad[i]; cn[c]++; }
    }
    for (let c = 0; c <= cols; c++) { if (pn[c]) pc[c] /= pn[c]; if (hn[c]) hc[c] /= hn[c]; if (cn[c]) cc[c] /= cn[c]; }
    let lastP = null;
    for (let c = 0; c < cols; c++) {
      let col, a;
      if (c < mx) { if (pc[c] != null) lastP = pc[c]; if (lastP == null) { col = '#ffffff'; a = 0.2; } else { col = PZ.c[zoneOf(lastP / FTP, PZ)]; a = 0.55; } }
      else { const gr = (el[Math.min(cols, c + 3)] - el[c]) / (3 * mpx) * 100; col = gr < 3 ? '#53d17a' : gr < 6 ? '#ffd166' : gr < 9 ? '#ff9f43' : '#ff5d5d'; a = 0.32; }
      g.globalAlpha = a; g.fillStyle = col; g.beginPath(); g.moveTo(c, H); g.lineTo(c, ey(el[c])); g.lineTo(c + 1, ey(el[c + 1])); g.lineTo(c + 1, H); g.fill();
    }
    g.globalAlpha = 1;
    g.setLineDash([3, 5]); g.strokeStyle = 'rgba(255,207,143,.4)'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, py(FTP)); g.lineTo(mx, py(FTP)); g.stroke(); g.setLineDash([]);
    const xs = [], ps = [], hs = [], cs = [];
    for (let c = 0; c <= Math.min(cols, mx); c++) if (pc[c] != null) { xs.push(c); ps.push(pc[c]); hs.push(hc[c]); cs.push(cc[c]); }
    cadLine(xs, smoothArr(cs, 2));
    const sp = smoothArr(ps, 2), sh = smoothArr(hs, 2);
    line(xs, sp.map(v => v == null ? null : py(v)), '#ffcf8f', 2);
    for (let i = 1; i < xs.length; i++) if (sh[i] != null && sh[i - 1] != null && xs[i] - xs[i - 1] < 12) { g.beginPath(); g.moveTo(xs[i - 1], hy(sh[i - 1])); g.lineTo(xs[i], hy(sh[i])); g.strokeStyle = HZ.c[zoneOf(sh[i] / HRMAX, HZ)]; g.lineWidth = 2.4; g.stroke(); }
    g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(mx, 0); g.lineTo(mx, H); g.stroke();
    const dot = (y, c, r) => { g.fillStyle = c; g.beginPath(); g.arc(mx, y, r, 0, 7); g.fill(); };
    dot(ey(el[mx]), '#fff', 5);
    const gr = (el[Math.min(cols, mx + 8)] - el[Math.max(0, mx - 8)]) / (16 * mpx) * 100;
    g.font = '500 13px system-ui, sans-serif'; g.fillStyle = '#fff'; g.textAlign = 'right'; g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = 6;
    g.fillText((gr >= 0 ? '+' : '') + gr.toFixed(1) + ' %', mx - 8, ey(el[mx]) - 8); g.shadowBlur = 0; g.textAlign = 'left';
    nowTags(mx, py(st.power));
    nowLabels(mx, n);
    $('rb-a1').textContent = `LAST ${back / 1000} KM`; 
    const q = clNow && clNow.q.len > 30 ? clNow.q : null; $('rb-a1').hidden = !!q && narrow;
    if (!q) $('rb-a2').textContent = `NEXT ${ahead / 1000} KM ›`;
    else {
      const p = S.p.slice(-30), t = timeUp(q, p.reduce((a, v) => a + (v || 0), 0) / Math.max(1, p.length), st.massNow ? st.massNow() : 85), b = x => `<b style="font-size:13px;letter-spacing:0">${x}</b>`;
      $('rb-a2').innerHTML = `TO THE TOP ${b(Math.round(q.up) + ' m')} UP · ${b((q.len / 1000).toFixed(1) + ' km')}${t ? ` · ${b(dur(t))}` : ''}` + (narrow || clNow.secs == null ? '' : ` &nbsp;|&nbsp; SO FAR ${b(dur(clNow.secs))}${clNow.best ? ` · BEST ${b(dur(clNow.best.secs))}` : ''}`);
    }
    $('rb-a3').textContent = ((st.dist - back) / 1000 > 0 ? ((st.dist - back) / 1000).toFixed(1) + ' km' : '');
    $('rb-a4').textContent = ((st.dist + ahead) / 1000).toFixed(1) + ' km';
  }
  st.rideSamples = () => ride.samples;              // (for checking)
  setFold(fold);
  setInterval(() => { if (!document.hidden && !document.body.classList.contains('clean')) drawBar(); }, 500);

  /* ----- ghost: your best earlier ride on this course, from the same start ----- */
  let ghost = null;
  const ghostBtn = button('ghostbtn', 'Ghost: off', 'Ride against your best earlier ride on this course (same start, no skips)');
  const GHOST_KEY = 'golden-hour-ride-ghost';
  let ghostOn = localStorage.getItem(GHOST_KEY) !== '0';
  const pickGhost = async () => {
    const list = (await allRides().catch(() => [])).filter(r => r.course === course && r.id !== ride.id && !r.skipped &&
      Math.abs(r.s0 - ride.s0) < 60 && r.samples.d.length > 120);
    let best = null, bv = 0;
    for (const r of list) { const d = r.samples.d, v = (d[d.length - 1] - d[0]) / d.length; if (d[d.length - 1] - d[0] > 1000 && v > bv) { bv = v; best = r; } }
    ghost = best && { d: best.samples.d.map(x => x - best.samples.d[0]), when: best.id };
    ghostBtn.textContent = ghostOn ? (ghost ? 'Ghost: ' + new Date(ghost.when).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : 'Ghost: no earlier ride') : 'Ghost: off';
  };
  await pickGhost();
  ghostBtn.addEventListener('click', () => { ghostOn = !ghostOn; localStorage.setItem(GHOST_KEY, ghostOn ? '1' : '0'); pickGhost(); });
  // a pale rider on a bike
  const mat = new THREE.MeshBasicMaterial({ color: 0xbfe4ff, transparent: true, opacity: 0.42, depthWrite: false });
  const g = new THREE.Group();
  for (const z of [-0.52, 0.52]) { const w = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.025, 6, 24), mat); w.rotation.y = Math.PI / 2; w.position.set(0, 0.34, z); g.add(w); }
  const bar = (len, r, x, y, z, rx) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 6), mat); m.position.set(x, y, z); m.rotation.x = rx; g.add(m); };
  bar(0.62, 0.03, 0, 0.6, 0, Math.PI / 2 - 0.25);            // top tube
  bar(0.75, 0.16, 0, 1.15, -0.12, 0.75);                    // back, leaning forward
  bar(0.55, 0.06, 0.12, 1.12, 0.22, 1.1); bar(0.55, 0.06, -0.12, 1.12, 0.22, 1.1);   // arms
  bar(0.8, 0.07, 0.11, 0.7, -0.2, 0.25); bar(0.8, 0.07, -0.11, 0.7, -0.2, -0.15);     // legs
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), mat); head.position.set(0, 1.6, 0.25); g.add(head);
  g.visible = false; scene.add(g);
  const gp = mkPose(), gq = mkPose();
  return () => {
    const nowF = performance.now();
    if (nowF - nextAt > 5000) nextAt = nowF;                // back from a hidden tab: the ride was paused
    for (let k = 0; k < 5 && nowF >= nextAt; k++) { tick(); nextAt += 1000; }
    hrBox.hidden = !(performance.now() - sens.hrAt < 5000); if (!hrBox.hidden) hrBox.querySelector('b').textContent = sens.hr;
    cadBox.hidden = sens.cad == null; if (!cadBox.hidden) cadBox.querySelector('b').textContent = sens.cad;
    if (!ghostOn || !ghost || ride.skipped) { g.visible = false; gapBox.hidden = true; return; }
    const S = ride.samples, sec = S.t.length, mine = sec ? st.dist - S.d[0] : 0;
    const gd = ghost.d[Math.min(ghost.d.length - 1, sec)];
    if (sec >= ghost.d.length) { g.visible = false; gapBox.hidden = true; return; }
    // where the ghost is: on a one-way route it turns round at the ends as you do (out and back)
    const L = ctx.LEN, x = ride.s0 + gd, m = ((x % (2 * L)) + 2 * L) % (2 * L), gdir = ctx.LOOP || m <= L ? 1 : -1, s = ctx.LOOP ? x % L : gdir > 0 ? m : 2 * L - m;
    at(s, gp); at(s + gdir, gq);
    g.position.copy(gp.p).addScaledVector(gp.r, gdir * LANE * 0.55); g.position.y = gp.p.y;
    g.rotation.y = Math.atan2(gq.p.x - gp.p.x, gq.p.z - gp.p.z);
    g.visible = Math.abs(gd - mine) < 400;
    // the gap in seconds: when the ghost was where you are now
    let k = ghost.d.findIndex(x => x >= mine); if (k < 0) k = ghost.d.length;
    const gap = sec - k;
    gapBox.hidden = sec < 5; gapBox.className = gap > 0 ? 'behind' : 'ahead';
    gapBox.querySelector('b').textContent = (gap > 0 ? '+' : gap < 0 ? '−' : '±') + Math.abs(gap) + ' s';
  };
}
