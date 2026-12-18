// The live upgrade's merge (js/livemerge.js) off the main thread, so the ride does not stall while a newer build is
// laid over the course being ridden. Keeps the course as it stands in the ride (cur) and the newer build (next) between
// asks, so each is sent over only once; after a merge with changes cur is the merged course (the ride takes it in).
import { mergeCourse, weightField, sameLine } from './livemerge.js';
let cur = null, next = null;
onmessage = e => {
  const d = e.data;
  try {
    if (d.cur) cur = d.cur;
    if (d.next) next = d.next;
    if (!cur || !next) throw new Error('nothing to merge');
    if (!sameLine(cur.course, next.course)) return postMessage({ id: d.id, other: true });
    const m = mergeCourse(cur, next, weightField(d.pts, d.keep, d.blend), d.rider || null);
    if (m.changed.any) cur = { course: m.course, osm: m.osm };
    postMessage({ id: d.id, m });
  } catch (err) { postMessage({ id: d.id, error: String(err && err.message || err) }); }
};
