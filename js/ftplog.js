// Your FTP over time: each value with the day it holds from, so an old ride can be judged by the FTP of its day (brain2 will
// get the list too). 'golden-hour-ride-ftp' stays the value of today, which everything in the app reads; it is always the last of
// the list. from: 'YYYY-MM-DD' (your local day), '' = from the start (the value that was there before the list).
const FTP_KEY = 'golden-hour-ride-ftp', LOG_KEY = 'golden-hour-ride-ftplog', MAX = 60;
export const FTP_LO = 80, FTP_HI = 500;
export const day = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const okDay = s => s === '' || (/^\d{4}-\d\d-\d\d$/.test(s) && s >= '2000-01-01' && !isNaN(new Date(s + 'T12:00')) && day(+new Date(s + 'T12:00')) === s);
const okFtp = v => Number.isFinite(v) && v >= FTP_LO && v <= FTP_HI;
const get = k => { try { return localStorage.getItem(k); } catch { return null; } };

// put in order, one value a day
const tidy = l => { const m = new Map(); for (const e of l) if (e && okFtp(+e.ftp) && typeof e.from === 'string' && okDay(e.from)) m.set(e.from, { ftp: Math.round(+e.ftp), from: e.from });
  return [...m.values()].sort((a, b) => a.from < b.from ? -1 : 1).slice(-MAX); };
function save(l) { l = tidy(l); try { localStorage.setItem(LOG_KEY, JSON.stringify(l)); if (l.length) localStorage.setItem(FTP_KEY, String(l[l.length - 1].ftp)); } catch {} return l; }

// the list, oldest first; empty as long as no FTP was ever set. A value the list does not know (set before there was one) goes in
export function ftpLog() {
  let l = []; try { const j = JSON.parse(get(LOG_KEY) || '[]'); if (Array.isArray(j)) l = tidy(j); } catch {}
  const now = +get(FTP_KEY); if (!okFtp(now)) return l;
  if (!l.length) return save([{ ftp: now, from: '' }]);
  return l[l.length - 1].ftp === Math.round(now) ? l : save([...l, { ftp: now, from: day() }]);
}
// a new FTP, from today on. Tapping through values on one day leaves one entry, and none when it ends where it began
export function setFtp(v) {
  v = Math.round(+v); if (!okFtp(v)) return ftpLog();
  const t = day(), l = ftpLog().filter(e => e.from < t);
  return save(l.length && l[l.length - 1].ftp === v ? l : [...l, { ftp: v, from: t }]);
}
// one value more, or another day for one (was: its day until now). false: no such day, a day to come, or one that has a value
export function putFtp(ftp, from, was) {
  const l = ftpLog(); ftp = Math.round(+ftp);
  if (!okFtp(ftp) || !from || !okDay(from) || from > day() || (from !== was && l.some(e => e.from === from))) return false;
  save([...l.filter(e => e.from !== was), { ftp, from }]); return true;
}
// taken out; the last one left stays
export function dropFtp(from) { const l = ftpLog(); if (l.length < 2) return false; save(l.filter(e => e.from !== from)); return true; }
