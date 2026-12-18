// Riding together: the few things the start screen (the lobby) and the ride (js/groupride.js) share. A group lives on the
// server (serve.py, group_beat) as a five-letter code; each browser "beats" about once a second with where it is and
// gets everyone else back. The network is never in the way of the ride: a beat that fails is only tried again.

const SKEY = 'ghr-group', IDKEY = 'ghr-rider-id', NAMEKEY = 'golden-hour-ride-name';

// who this browser tab is in a group: one id per tab (two windows are two riders), kept across a reload of the tab
export function riderId() {
  let id = null; try { id = sessionStorage.getItem(IDKEY); } catch {}
  if (!id) { id = Array.from(crypto.getRandomValues(new Uint8Array(9)), b => b.toString(36).padStart(2, '0')).join('').slice(0, 16); try { sessionStorage.setItem(IDKEY, id); } catch {} }
  return id;
}

// the name the others see: as set here, else the Strava name, else nothing yet (the lobby asks)
export function riderName() {
  try { const n = localStorage.getItem(NAMEKEY); if (n) return n; } catch {}
  try { const s = JSON.parse(localStorage.getItem('golden-hour-ride-strava') || 'null'); if (s && s.name) return s.name.split(' ')[0]; } catch {}
  return '';
}
export function setRiderName(n) { try { localStorage.setItem(NAMEKEY, String(n).trim().slice(0, 24)); } catch {} }

// the group this tab is in (the lobby writes it, a reload in the middle of the ride reads it back)
export function current() { try { return JSON.parse(sessionStorage.getItem(SKEY) || 'null'); } catch { return null; } }
export function remember(g) { try { if (g) sessionStorage.setItem(SKEY, JSON.stringify(g)); else sessionStorage.removeItem(SKEY); } catch {} }

export const codeOk = c => /^[A-HJ-NP-Z]{5}$/.test(c || '');
export const linkOf = code => location.origin + location.pathname.replace(/index\.html$/, '') + '?group=' + code;   // (the outer page's address, not the ride's inside it)
export const friendLinkOf = token => location.origin + location.pathname.replace(/index\.html$/, '') + '?friend=' + encodeURIComponent(token);

// one request with a time limit; never throws: { ok, status, j, sent, got } (sent/got: for the clock offset)
export async function call(path, body, ms = 5000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms), sent = Date.now();
  try {
    const r = await fetch('/api/group/' + path, body === undefined ? { signal: c.signal } :
      { method: 'POST', signal: c.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, j, sent, got: Date.now() };
  } catch { return { ok: false, status: 0, j: null, sent, got: Date.now() }; }
  finally { clearTimeout(t); }
}

// the route of a group for the server: a built-in one by its id; one of your own with its track, so the others can build it
export async function routeFor(id, info, builtin) {
  const base = { id, name: info.name || id, km: info.km || null, climb: info.climb || null, builtin: !!builtin };
  if (builtin) return base;
  const store = await import('./store.js');
  const r = await store.getCourse(id).catch(() => null);
  if (!r || !r.track || !r.track.length) return null;
  const k = Math.max(1, Math.ceil(r.track.length / 4000));
  return { ...base, name: r.info.name || base.name, km: r.info.km || base.km, climb: r.info.climb || base.climb,
    meta: { name: r.info.name, short: r.info.short, km: r.info.km, climb: r.info.climb, places: r.places, resolved: r.resolved, loop: r.loop !== false },
    track: r.track.filter((p, i) => i % k === 0 || i === r.track.length - 1) };
}

// a colour for each rider, the same on every screen (from the rider's id)
export function colourOf(id) {
  let h = 0; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${h % 360}, 75%, 58%)`;
}

/* ----- friends (signed in with Strava): who they are, their groups, invitations. The app asks every 15 s while open. ----- */
export async function api(path, body, ms = 6000) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms);
  try {
    const r = await fetch(path, body === undefined ? { signal: c.signal, credentials: 'same-origin' } :
      { method: 'POST', signal: c.signal, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { ok: r.ok, status: r.status, j: await r.json().catch(() => null) };
  } catch { return { ok: false, status: 0, j: null }; }
  finally { clearTimeout(t); }
}
export const friends = () => api('/api/friends');
export const friendOp = body => api('/api/friends', body);
// a friend link opened before signing in: kept, and used once signed in
const FKEY = 'ghr-friend-token';
export function pendingFriend(t) { try { if (t === undefined) return localStorage.getItem(FKEY); if (t) localStorage.setItem(FKEY, t); else localStorage.removeItem(FKEY); } catch {} return null; }
export const firstName = n => String(n || '').trim().split(/\s+/)[0] || '';
// share a link: the phone's share sheet, or copied (false when neither worked: show the link instead)
export async function share(link, title, text) {
  try {
    if (navigator.share && /iPhone|iPad|Android/.test(navigator.userAgent)) { await navigator.share({ title, text, url: link }); return true; }
    await navigator.clipboard.writeText(link); return true;
  } catch { return false; }
}
