// Courses you plan in the browser, and the terrain tiles they were built from, kept in this browser (IndexedDB).
const DB = 'golden-hour-ride', VERSION = 1;
let dbp = null;

function db() {
  if (!dbp) dbp = new Promise((ok, no) => {
    const r = indexedDB.open(DB, VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('courses')) d.createObjectStore('courses', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('tiles')) d.createObjectStore('tiles', { keyPath: 'key' });
    };
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  return dbp;
}
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function tx(store, mode, fn) { const d = await db(); return req(fn(d.transaction(store, mode).objectStore(store))); }

// courses: { id, info: {id, name, short, km, climb, start, drive}, places, fav, created, course, osm }
export const getCourse = id => tx('courses', 'readonly', s => s.get(id));
export const putCourse = rec => tx('courses', 'readwrite', s => s.put(rec));
export const deleteCourse = id => tx('courses', 'readwrite', s => s.delete(id)).then(r => { dispatchEvent(new CustomEvent('ghr-route', { detail: { id, gone: true } })); return r; });   // (js/cloud.js passes it on)
const LAST = 'golden-hour-ride-lastride';
const lastRides = () => { try { return JSON.parse(localStorage.getItem(LAST) || '{}'); } catch { return {}; } };
export const touchCourse = id => { try { const m = lastRides(); m[id] = Date.now(); localStorage.setItem(LAST, JSON.stringify(m)); } catch {} };
export const keepStorage = () => { try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {} };   // asks the browser not to clear routes when space runs short
export async function listCourses() {        // the menu entries only, favourites first, then the one ridden last
  const all = await tx('courses', 'readonly', s => s.getAll()), lr = lastRides();
  return all.map(r => ({ ...r.info, fav: !!r.fav, places: r.places, created: r.created, last: lr[r.id] || 0 }))
    .sort((a, b) => (b.fav - a.fav) || (Math.max(b.last, b.created) - Math.max(a.last, a.created)));
}
// a route as a file, and back: for another browser or device
export async function exportCourse(id) { const r = await getCourse(id); return r ? JSON.stringify({ goldenHourRide: 1, record: r }) : null; }
export async function importCourse(text) {
  const o = JSON.parse(text), r = o && o.record;
  if (!o || o.goldenHourRide !== 1 || !r || !r.id || !r.info || !r.course) throw new Error('that is not a saved route');
  await putCourse(r); return r;
}
export async function setFavourite(id, fav) { const r = await getCourse(id); if (r) { r.fav = fav; await putCourse(r); } }
export async function rename(id, name) { const r = await getCourse(id); if (r) { r.info.name = r.info.short = name; r.course.name = name; await putCourse(r); dispatchEvent(new CustomEvent('ghr-route', { detail: { id } })); } }

// terrain tiles at 2 m: { key: '32_446_5562', w, h, west, north, res, data: Float32Array, credit, empty }
export const getTile = key => tx('tiles', 'readonly', s => s.get(key));
export const putTile = t => tx('tiles', 'readwrite', s => s.put(t));
export async function tileCount() { return tx('tiles', 'readonly', s => s.count()); }
export async function clearTiles() { return tx('tiles', 'readwrite', s => s.clear()); }

// house squares of the map grid (js/livehouses.js), kept beside the terrain tiles under 'h_…': the oldest go when there
// are more than `keep`, so the browser's store stays a few hundred MB at most
export const pruneSquares = (keep = 30000) => pruneKind('h_', keep);
// the oldest of one kind of saved square ('h_' houses, 'ov_' map areas) beyond the newest `keep`
export async function pruneKind(prefix, keep) {
  // counted first, and then walked one square at a time: reading them all at once would hold hundreds of MB in memory
  const d = await db(), range = IDBKeyRange.bound(prefix, prefix + '\uffff');
  if (await req(d.transaction('tiles').objectStore('tiles').count(range)) <= keep) return 0;
  const ages = await new Promise((ok, no) => {
    const out = [], c = d.transaction('tiles').objectStore('tiles').openCursor(range);
    c.onsuccess = () => { const cur = c.result; if (!cur) return ok(out); out.push([cur.key, cur.value.at || 0]); cur.continue(); };
    c.onerror = () => no(c.error);
  });
  const old = ages.sort((a, b) => a[1] - b[1]).slice(0, ages.length - keep), s = d.transaction('tiles', 'readwrite').objectStore('tiles');
  for (const [k] of old) s.delete(k);
  return old.length;
}
