// Gets the chosen route ready while you are still on the start screen: the houses round the start (js/livehouses.js)
// and the survey heights and map near it (js/refine-worker.js). Start is offered once what you see there is in.
// One preparation at a time: choosing another route, planning a new one or pressing Start calls the old one off.
import * as store from './store.js';
import { loadSquares, squaresRound } from './livehouses.js';
import { note } from './loadlog.js';

const RADIUS = 700;           // the houses round the start: what one sees close by (the ride fetches those ahead as it goes)
const SLOW = 60e3;            // after that "Start anyway" is offered (a bad night on the map servers must not keep you off the bike)
const GOOD = ['part', 'survey'];
const MAPCAP = 25;            // the start build waits for the map at most so long (js/refine-worker.js: mapWait), in s
// how long the map and the last steps took here last time (s), so the time left is told from this browser's own
// experience with the map servers, not from a guess
const KEEP = 'ghr-prep-times';
const past = () => { try { return { map: 15, finish: 6, ...JSON.parse(localStorage.getItem(KEEP) || '{}') }; } catch { return { map: 15, finish: 6 }; } };
const learn = (k, v) => { try { const t = past(); t[k] = Math.round((t[k] * 0.5 + v * 0.5) * 10) / 10; localStorage.setItem(KEEP, JSON.stringify(t)); } catch {} };
// "about 40 s left": rounded so it does not flicker, never a number it has already run past
export function timeLeft(sec) {
  if (sec == null) return '';
  if (sec <= 3) return 'almost there';
  if (sec < 60) return `about ${Math.max(5, Math.round(sec / 5) * 5)} s left`;
  return `about ${Math.round(sec / 30) / 2} min left`.replace('.5 min', '½ min');
}

// the point s metres along the stored road, in UTM
function pointAt(c, s) {
  const r = c.road; let acc = 0;
  for (let k = 1; k < r.length && s > 0; k++) {
    const d = Math.hypot(r[k][0] - r[k - 1][0], r[k][2] - r[k - 1][2]);
    if (acc + d >= s) { const f = (s - acc) / d; return [r[k - 1][0] + f * (r[k][0] - r[k - 1][0]) + c.origin[0], c.origin[1] - (r[k - 1][2] + f * (r[k][2] - r[k - 1][2]))]; }
    acc += d;
  }
  const p = s > 0 ? r[r.length - 1] : r[0];
  return [p[0] + c.origin[0], c.origin[1] - p[2]];
}

// the work in the background on a route: { state, cancel() }. state: { pct, line, ready, slow, failed }
export function prepare(id, s = 0, onState = () => {}) {
  const state = { id, pct: 0, line: 'Getting the start ready…', ready: false, slow: false };
  const stop = new AbortController(), hstop = new AbortController();     // hstop: the houses alone (the full map may bring them)
  stop.signal.addEventListener('abort', () => hstop.abort());
  let worker = null, freeLock = () => {};
  const say = () => { if (!stop.signal.aborted) onState(state); };
  const part = { houses: 0, map: 0 };
  state.part = part;
  const sum = () => { state.pct = Math.min(99, Math.round(part.houses * 40 + part.map * 60)); };
  const slowTimer = setTimeout(() => { state.slow = true; say(); }, SLOW);
  // the time left, worked out afresh every second from how fast things have gone so far (so it counts down while a server
  // keeps us waiting, and is put right when it was too hopeful). The heights and map run one after the other, the houses
  // beside them: the longer of the two is what is left
  const T = past(), t0 = Date.now();
  const clock = { tiles: 0, total: 0, tileAt: 0, tileStart: 0, mapAt: 0, mapEnd: 0, sq: 0, sqTotal: 0, sqStart: 0, sqAt: 0, mapDone: false };
  const eta = () => {
    const now = Date.now(), c = clock;
    let map;
    if (c.mapDone || part.map >= 1) map = 0;
    else if (c.mapEnd) map = Math.max(1, T.finish - (now - c.mapEnd) / 1000);
    else if (c.mapAt) {
      const inMap = (now - c.mapAt) / 1000;
      // the map servers are slower than last time: then what is left is the most the build waits for them
      map = (inMap < T.map ? T.map - inMap : Math.max(2, (MAPCAP - inMap) / 2)) + T.finish;
    } else {
      const pace = c.tiles > 0 ? Math.max(3.1, (c.tileAt - c.tileStart) / 1000 / c.tiles) : 3.5;
      const tilesLeft = c.total ? (c.total - c.tiles) * pace - (c.tileAt ? Math.min(pace, (now - c.tileAt) / 1000) : 0) : 6 * pace;
      map = Math.max(0, tilesLeft) + T.map + T.finish;
    }
    let houses = 0;
    if (part.houses < 1 && c.sqTotal) {
      const pace = c.sq ? (c.sqAt - c.sqStart) / 1000 / c.sq : 0;
      houses = c.sq ? (c.sqTotal - c.sq) * pace - (now - c.sqAt) / 1000 : 15 - (now - c.sqStart) / 1000;
      houses = Math.max(houses, 2);
    }
    return Math.max(map, houses);
  };
  const tick = setInterval(() => {
    if (stop.signal.aborted || state.ready || state.failed) return clearInterval(tick);
    state.left = timeLeft(eta()); say();
  }, 1000);

  const houses = async (rec, centre) => {
    if (!rec.course.origin || !rec.course.zone) { part.houses = 1; return true; }
    // a route with its full map has its houses already (index.html rides it without fetching squares)
    if (rec.info.quality === 'survey' && rec.osm?.buildings?.length) { part.houses = 1; return true; }
    const sqs = squaresRound(centre[0], centre[1], RADIUS);
    for (let round = 0; round < 4 && !hstop.signal.aborted; round++) {
      if (round) {
        await new Promise(ok => setTimeout(ok, 8000 * round));
        // the full map came in meanwhile (the other half of the work): it has the houses, no need to ask again
        const now = await store.getCourse(id).catch(() => null);
        if (now && now.info.quality === 'survey' && now.osm?.buildings?.length) { part.houses = 1; sum(); return true; }
      }
      let got = 0; const want = sqs.length;
      clock.sqTotal = want; clock.sq = 0; clock.sqStart = clock.sqAt = Date.now();
      const failed = await loadSquares(rec.course.zone, sqs, () => { got++; clock.sq = got; clock.sqAt = Date.now(); part.houses = Math.max(part.houses, got / want); sum(); say(); }, hstop.signal, 2);
      if (!failed) { part.houses = 1; return true; }
      note('start', `houses: ${failed} of ${want} squares did not come (map servers), round ${round + 1}`);
    }
    return false;
  };

  // the refine worker, job after job, until the heights and map near the start are in (or it cannot get further)
  const runJob = focus => new Promise(ok => {
    Object.assign(clock, { tiles: 0, total: 0, tileAt: 0, tileStart: 0, mapAt: 0, mapEnd: 0, mapDone: false });     // (a job again after a failed one: its own clock)
    worker = new Worker(new URL('./refine-worker.js', import.meta.url), { type: 'module' });
    const mapDone = [0, 0];
    worker.onmessage = e => {
      const m = e.data;
      // what it is on now, under the bar (the builder's own "about … left" is left out: the line has one, for all of it)
      if (m.log && !/^\s*tile \d/.test(m.log) && !/area \d+ of/.test(m.log)) note('start', m.log.trim());
      if (m.error) note('start', 'error: ' + m.error);
      if (m.log && !/^\s*tile \d/.test(m.log)) {
        state.step = String(m.log).replace(/…$/, '').replace(/\s*\(about [^)]* left\)/, '').trim();
        if (/^Terrain: \d+ tiles/.test(m.log)) clock.tileStart = Date.now();      // the survey squares start: their pace counts from here
        else if (/^Map: roads/.test(m.log) && !clock.mapAt) clock.mapAt = Date.now();
        else if (clock.mapAt && !clock.mapEnd && !/^Map|map server/.test(m.log)) { clock.mapEnd = Date.now(); learn('map', (clock.mapEnd - clock.mapAt) / 1000); }
        say();
      }
      if (m.total) {
        if (!clock.tileStart) clock.tileStart = Date.now() - 3100;      // (no line before the squares: count the first as 3.1 s)
        clock.tiles = m.tile; clock.total = m.total; clock.tileAt = Date.now();
        part.map = Math.max(part.map, m.tile / m.total * 0.7); state.step = `Survey heights: square ${m.tile} of ${m.total}`; sum(); say();
      }
      else if (m.log && /area (\d+) of (\d+)/.test(m.log)) { const [, a, t] = m.log.match(/area (\d+) of (\d+)/); mapDone[/roads/.test(m.log) ? 0 : 1] = a / t; part.map = Math.max(part.map, (clock.total ? 0.7 : 0) + (mapDone[0] + mapDone[1]) * (clock.total ? 0.13 : 0.35)); sum(); say(); }
      else if (m.error || m.done) {
        if (m.done && clock.mapEnd) learn('finish', (Date.now() - clock.mapEnd) / 1000);
        if (m.done && clock.mapAt && !clock.mapEnd) learn('map', (Date.now() - clock.mapAt) / 1000);
        clock.mapDone = !!m.done; worker.terminate(); worker = null; ok(m);
      }
    };
    worker.onerror = e => { worker.terminate(); worker = null; ok({ error: e.message || 'worker error' }); };
    worker.postMessage({ id, focus, start: true });
  });
  const map = async focus => {
    for (let n = 0; n < 4 && !stop.signal.aborted; n++) {
      const rec = await store.getCourse(id);
      if (!rec) return false;
      const q = rec.info.quality || 'survey';
      if (GOOD.includes(q) || q === 'nomap') { part.map = 1; return true; }        // survey heights round the start (the houses come in squares, the map while riding)
      const m = await runJob(focus);
      if (stop.signal.aborted) return false;
      if (m.done && m.already) { part.map = 1; return true; }
      if (m.error) { console.warn('prepare:', m.error); await new Promise(ok => setTimeout(ok, 15000)); }
    }
    const rec = await store.getCourse(id);       // survey heights in, only the map details missing: rideable
    if (rec && (GOOD.includes(rec.info.quality) || rec.info.quality === 'nomap')) { part.map = 1; return true; }
    return false;
  };

  (async () => {
    try {
      const rec = await store.getCourse(id);
      if (!rec || rec.bundled || !rec.course?.road?.length) { state.ready = true; state.pct = 100; state.line = 'Ready'; return say(); }    // a shipped course: comes with the app (its upgrade runs while riding)
      // two windows must not build the same route at once: the second one waits for the first
      if (navigator.locks) await new Promise((got, no) => navigator.locks.request('ghr-refine-' + id, { signal: stop.signal }, () => { got(); return new Promise(free => { freeLock = free; }); }).catch(no));
      if (stop.signal.aborted) return;
      const centre = pointAt(rec.course, s || 0);
      state.line = 'Getting the start ready: houses, heights and map round it'; say();
      const hp = houses(rec, centre), m = await map(s || 0);
      // the full map is in: it has the houses round the start too, so the squares need not be waited for
      const full = m && await store.getCourse(id).then(r => r && r.info.quality === 'survey' && r.osm?.buildings?.length, () => false);
      if (full) { hstop.abort(); part.houses = 1; sum(); }
      const h = full ? true : await hp;
      if (stop.signal.aborted) return;
      state.left = '';
      if (h && m) { state.ready = true; state.pct = 100; state.line = 'Ready'; }
      else { state.failed = true; state.slow = true; state.line = !h && !m ? 'The map servers did not answer' : !h ? 'The houses round the start did not load' : 'The heights and map did not load'; }
      note('start', state.line); say();
    } catch (err) { console.warn('prepare:', err); note('start', 'failed: ' + err.message); state.failed = state.slow = true; state.line = 'Could not get the start ready (' + err.message + ')'; say(); }
    finally { clearTimeout(slowTimer); clearInterval(tick); freeLock(); }
  })();

  return {
    state,
    cancel() { stop.abort(); clearTimeout(slowTimer); clearInterval(tick); if (worker) { worker.terminate(); worker = null; } freeLock(); },
  };
}
