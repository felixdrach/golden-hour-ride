// Gets the chosen route ready while you are still on the start screen: the houses round the start (js/livehouses.js)
// and the survey heights and map near it (js/refine-worker.js). Start is offered once what you see there is in.
// One preparation at a time: choosing another route, planning a new one or pressing Start calls the old one off.
import * as store from './store.js';
import { loadSquares, squaresRound } from './livehouses.js';

const RADIUS = 1200;          // the houses round the start: about what one sees from there
const SLOW = 60e3;            // after that "Start anyway" is offered (a bad night on the map servers must not keep you off the bike)
const GOOD = ['part', 'survey'];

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
      const failed = await loadSquares(rec.course.zone, sqs, () => { got++; part.houses = Math.max(part.houses, got / want); sum(); say(); }, hstop.signal);
      if (!failed) { part.houses = 1; return true; }
    }
    return false;
  };

  // the refine worker, job after job, until the heights and map near the start are in (or it cannot get further)
  const runJob = focus => new Promise(ok => {
    worker = new Worker(new URL('./refine-worker.js', import.meta.url), { type: 'module' });
    const mapDone = [0, 0];
    worker.onmessage = e => {
      const m = e.data;
      if (m.log) { state.step = String(m.log).replace(/…$/, ''); say(); }        // what it is on now, under the bar
      if (m.total) { part.map = Math.max(part.map, m.tile / m.total * 0.7); state.step = `Survey heights: square ${m.tile} of ${m.total}`; sum(); say(); }
      else if (m.log && /area (\d+) of (\d+)/.test(m.log)) { const [, a, t] = m.log.match(/area (\d+) of (\d+)/); mapDone[/roads/.test(m.log) ? 0 : 1] = a / t; part.map = Math.max(part.map, (mapDone[0] + mapDone[1]) * 0.35); sum(); say(); }
      else if (m.error || m.done) { worker.terminate(); worker = null; ok(m); }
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
      if (h && m) { state.ready = true; state.pct = 100; state.line = 'Ready'; }
      else { state.failed = true; state.slow = true; state.line = !h && !m ? 'The map servers did not answer' : !h ? 'The houses round the start did not load' : 'The heights and map did not load'; }
      say();
    } catch (err) { console.warn('prepare:', err); state.failed = state.slow = true; state.line = 'Could not get the start ready (' + err.message + ')'; say(); }
    finally { clearTimeout(slowTimer); freeLock(); }
  })();

  return {
    state,
    cancel() { stop.abort(); clearTimeout(slowTimer); if (worker) { worker.terminate(); worker = null; } freeLock(); },
  };
}
