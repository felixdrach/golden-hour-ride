// Your own workouts: put together on the start screen or read from a .zwo file (Zwift and most training sites write it).
// Kept in this browser and, signed in, on your other devices (js/cloud.js takes the key along; two devices' lists are
// merged workout by workout, the newer one wins, so nothing made on the other device is lost).
// A workout: { id: 'own-…', name, blocks, at } (or { id, gone: true, at } once deleted). Blocks:
//   { k: 'hold', s, p }              s seconds at p (share of FTP)
//   { k: 'ramp', s, p, q }           from p to q
//   { k: 'int', n, s, p, r, q }      n times: s seconds at p, r seconds at q
//   { k: 'free', s, p }              no ERG; p: what it comes to at 90 rpm
// c (optional, hold/int/ramp): the cadence asked for
export const OWN_KEY = 'golden-hour-ride-myworkouts';
const MAX_TEXT = 40000, MAX_S = 6 * 3600, MAX_STEPS = 600;
const clampN = (v, lo, hi, d) => Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d;
export const cleanName = t => String(t ?? '').replace(/[<>&"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

// a block as it may be (from a file, another device, the editor); null when it is none
export function cleanBlock(b) {
  if (!b || !['hold', 'ramp', 'int', 'free'].includes(b.k)) return null;
  const s = Math.round(clampN(b.s, 0, MAX_S, 0)); if (s < 5) return null;
  const P = (v, d) => Math.round(clampN(v, 0.2, 2.5, d) * 1000) / 1000, o = { k: b.k, s, p: P(b.p, b.k === 'free' ? 0.6 : 0.5) };
  if (b.k === 'ramp') o.q = P(b.q, o.p);
  if (b.k === 'int') { o.n = Math.round(clampN(b.n, 1, 60, 1)); o.r = Math.round(clampN(b.r, 0, 3600, 0)); if (o.r < 5) o.r = 0; o.q = P(b.q, 0.5); }
  const c = Math.round(clampN(b.c, 0, 140, 0)); if (c >= 40 && b.k !== 'free') o.c = c;
  return o;
}
export function check(blocks) {                     // what is wrong with it, in words ('' when nothing is)
  if (!blocks.length) return 'Add at least one part.';
  const st = stepsOf(blocks), T = st.reduce((a, s) => a + s[0], 0) * 60;
  return T < 60 ? 'Shorter than a minute.' : T > MAX_S + 1 ? 'Longer than 6 hours.' : st.length > MAX_STEPS ? 'Too many steps.' : '';
}

// the steps js/training.js rides: [minutes, share of FTP, options]. A ramp goes up in small steps (soft: no tones before them)
export function stepsOf(blocks) {
  const out = [];
  for (const b of blocks) {
    const o = b.c ? { cue: b.c + ' rpm' } : undefined;
    if (b.k === 'hold') out.push([b.s / 60, b.p, o]);
    else if (b.k === 'free') out.push([b.s / 60, b.p, { free: true, ...(b.p >= 1 ? { cue: 'All out' } : { easy: true, cue: 'Free: as you like, spinning faster is harder' }) }]);
    else if (b.k === 'int') for (let i = 0; i < b.n; i++) { out.push([b.s / 60, b.p, o]); if (b.r) out.push([b.r / 60, b.q]); }
    else {
      const n = Math.max(1, Math.min(Math.floor(b.s / 15), Math.round(Math.abs(b.q - b.p) / 0.02)));
      for (let i = 0; i < n; i++) out.push([b.s / n / 60, Math.round((b.p + (b.q - b.p) * (i + 0.5) / n) * 1000) / 1000, { ...(o || {}), ...(i ? { soft: true } : {}) }]);
    }
  }
  return out;
}
const pc = p => Math.round(p * 100) + ' %', mm = s => s % 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s / 60}`, mt = s => s < 60 ? s + ' s' : mm(s) + ' min';
export const blockText = b => b.k === 'int' ? `${b.n}× ${mt(b.s)} at ${pc(b.p)}` : b.k === 'free' ? `${mt(b.s)} free` : b.k === 'ramp' ? `${mt(b.s)} from ${pc(b.p)} to ${pc(b.q)}` : `${mt(b.s)} at ${pc(b.p)}`;
const main = bl => [...bl].sort((a, b) => (b.k === 'int') - (a.k === 'int') || Math.max(b.p, b.q || 0) - Math.max(a.p, a.q || 0) || b.s - a.s)[0];

function read(text) {
  let a = []; try { a = JSON.parse(text || '[]'); } catch {}
  return (Array.isArray(a) ? a : []).filter(w => w && /^own-[a-z0-9]{1,24}$/.test(w.id)).map(w => w.gone ? { id: w.id, gone: true, at: +w.at || 0 }
    : { id: w.id, name: cleanName(w.name) || 'My workout', blocks: (Array.isArray(w.blocks) ? w.blocks : []).map(cleanBlock).filter(Boolean), at: +w.at || 0 }).filter(w => w.gone || !check(w.blocks));
}
export function merge(a, b) {
  const m = new Map(); for (const w of [...read(a), ...read(b)]) { const o = m.get(w.id); if (!o || w.at > o.at) m.set(w.id, w); }
  return JSON.stringify([...m.values()].filter(w => !w.gone || Date.now() - w.at < 180 * 864e5).sort((x, y) => x.id < y.id ? -1 : 1));
}
const stored = () => { try { return localStorage.getItem(OWN_KEY); } catch { return null; } };
export const ownList = () => read(stored()).filter(w => !w.gone).sort((a, b) => b.at - a.at);
function put(w) {                                    // false: it does not fit any more, or the browser keeps nothing
  const t = merge(stored(), JSON.stringify([w])); if (t.length > MAX_TEXT && !w.gone) return false;
  try { localStorage.setItem(OWN_KEY, t); return true; } catch { return false; }
}
export const newId = () => 'own-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const saveOwn = w => put({ id: w.id, name: cleanName(w.name) || 'My workout', blocks: w.blocks.map(cleanBlock).filter(Boolean), at: Date.now() });
export const dropOwn = id => put({ id, gone: true, at: Date.now() });

// your workouts into the list everything reads from (in place: the array is shared)
export function fill(WORKOUTS) {
  const mine = ownList().map(w => ({ id: w.id, own: true, group: 'My workouts', name: w.name, blocks: w.blocks, about: blockText(main(w.blocks)), steps: stepsOf(w.blocks) }));
  for (let i = WORKOUTS.length - 1; i >= 0; i--) if (WORKOUTS[i].own) WORKOUTS.splice(i, 1);
  WORKOUTS.push(...mine);
}

// a .zwo file: { name, blocks, left } (left: parts it has that this app does not know). Throws with a sentence for the rider
export function parseZwo(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml'), W = doc.querySelector('workout');
  if (doc.querySelector('parsererror') || !W) throw new Error('This is not a .zwo workout file.');
  const sport = (doc.querySelector('sportType') || {}).textContent || 'bike'; if (/run/i.test(sport)) throw new Error('This is a running workout.');
  const dt = (doc.querySelector('durationType') || {}).textContent || 'time'; if (/dist/i.test(dt)) throw new Error('This workout goes by distance, only workouts by time can be read.');
  const blocks = []; let left = 0;
  for (const e of W.children) {
    const n = (...ks) => { for (const k of ks) { const a = [...e.attributes].find(x => x.name.toLowerCase() === k.toLowerCase()); if (a && Number.isFinite(parseFloat(a.value))) return parseFloat(a.value); } return undefined; };
    const s = n('Duration'), lo = n('PowerLow'), hi = n('PowerHigh'), both = lo != null && hi != null ? (lo + hi) / 2 : undefined, tag = e.tagName.toLowerCase(), c = n('Cadence'); let b = null;
    if (tag === 'steadystate') b = { k: 'hold', s, p: n('Power') ?? both ?? lo ?? hi, c };
    else if (tag === 'warmup' || tag === 'cooldown' || tag === 'ramp') {
      const a = lo ?? n('Power'), z = hi ?? n('Power');     // (a cool-down goes down, whichever way round the file has it)
      const d = a != null && z != null && (tag === 'cooldown' ? [Math.max(a, z), Math.min(a, z)] : [a, z]); b = d && { k: 'ramp', s, p: d[0], q: d[1], c };
    }
    else if (tag === 'intervalst') b = { k: 'int', n: n('Repeat') ?? 1, s: n('OnDuration'), r: n('OffDuration') ?? 0, p: n('OnPower', 'PowerOnHigh', 'PowerOnLow'), q: n('OffPower', 'PowerOffHigh', 'PowerOffLow') ?? 0.5, c };
    else if (tag === 'freeride') b = { k: 'free', s, p: 0.6 };
    else if (tag === 'maxeffort') b = { k: 'free', s, p: s >= 60 ? 1.05 : 1.3 };
    else if (tag === 'textevent') continue;
    b = b && b.p != null ? cleanBlock(b) : null;
    if (b) blocks.push(b); else left++;
  }
  const bad = check(blocks); if (bad) throw new Error(blocks.length ? bad : 'No parts with a power were found in this file.');
  return { name: cleanName((doc.querySelector('workout_file > name') || doc.querySelector('name') || {}).textContent) || 'Imported workout', blocks, left };
}

/* ---------- the editor on the start screen ---------- */
export const CSS = `
  #home .wed { display: flex; flex-direction: column; gap: 8px; } #home .wed .r { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 12px; background: rgba(255,255,255,.05); font-size: 14px; }
  #home .wed input, #home .wed select, #home .wname { font: inherit; color: #fff; background: #2a221b; border: 1px solid rgba(255,255,255,.25); border-radius: 8px; padding: 8px; min-height: 40px; box-sizing: border-box; } #home .wed input { width: 68px; text-align: right; }
  #home .wname { width: min(420px, 100%); font-size: 16px; } #home .wed .sp { flex: 1; } #home .wed .w { opacity: .65; font-size: 12px; min-width: 42px; } #home .wed input.bad { border-color: #ff7b54; }
  #home .wed .m { all: unset; cursor: pointer; min-width: 36px; height: 40px; text-align: center; border-radius: 8px; opacity: .8; } #home .wed .m:hover { background: rgba(255,255,255,.1); } #home .wed .m:focus-visible { outline: 2px solid #fff; } #home .wed .m[disabled] { opacity: .25; cursor: default; }
  #home .wadd { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }`;
const KINDS = { hold: 'Steady', int: 'Intervals', ramp: 'Ramp', free: 'Free (no ERG)' };
const START = { hold: { k: 'hold', s: 600, p: 0.65 }, int: { k: 'int', n: 4, s: 240, p: 1, r: 180, q: 0.5 }, ramp: { k: 'ramp', s: 600, p: 0.5, q: 0.75 }, free: { k: 'free', s: 300, p: 0.6 } };
export const FRESH = [{ k: 'ramp', s: 600, p: 0.45, q: 0.75 }, { k: 'int', n: 4, s: 480, p: 0.95, r: 180, q: 0.55 }, { k: 'hold', s: 480, p: 0.5 }];
const secs = t => { const m = String(t).trim().replace(',', '.').match(/^(\d+(?:\.\d+)?)(?::(\d{1,2}))?$/); return m ? Math.round(m[2] != null ? +m[1] * 60 + +m[2] : +m[1] * 60) : NaN; };
// the rows into el; changed() after every change (the picture and the numbers beside it)
export function editor(el, blocks, ftp, changed) {
  const inp = (i, f, v, label) => `<input data-i="${i}" data-f="${f}" value="${v}" inputmode="${f === 's' || f === 'r' ? 'text' : 'numeric'}" aria-label="${label}">`;
  const pw = (i, f, v, label) => `${inp(i, f, Math.round(v * 100), label + ', % of FTP')} % <span class="w" data-w="${i}${f}">${Math.round(v * ftp)} W</span>`;
  const draw = () => {
    el.className = 'wed';
    el.innerHTML = blocks.map((b, i) => `<div class="r"><select data-i="${i}" data-f="k" aria-label="Kind of part ${i + 1}">${Object.entries(KINDS).map(([k, t]) => `<option value="${k}"${k === b.k ? ' selected' : ''}>${t}</option>`).join('')}</select>
      ${b.k === 'int' ? inp(i, 'n', b.n, 'Times') + ' × ' : ''}${inp(i, 's', mm(b.s), 'Minutes')} min ${b.k === 'ramp' ? 'from' : b.k === 'free' ? 'around' : 'at'} ${pw(i, 'p', b.p, 'Power')}
      ${b.k === 'ramp' ? 'to ' + pw(i, 'q', b.q, 'Power at the end') : ''}${b.k === 'int' ? `then ${inp(i, 'r', mm(b.r), 'Minutes between')} min at ${pw(i, 'q', b.q, 'Power between')}` : ''}${b.c ? `<span class="w">${b.c} rpm</span>` : ''}
      <span class="sp"></span><button class="m" data-i="${i}" data-m="-1" aria-label="Move up"${i ? '' : ' disabled'}>↑</button><button class="m" data-i="${i}" data-m="1" aria-label="Move down"${i < blocks.length - 1 ? '' : ' disabled'}>↓</button><button class="m" data-i="${i}" data-m="0" aria-label="Remove this part">✕</button></div>`).join('')
      + `<div class="wadd" style="margin:4px 0 0">${Object.entries(KINDS).map(([k, t]) => `<button class="b" data-add="${k}">+ ${t}</button>`).join('')}</div>`;
  };
  el.onchange = e => {
    const t = e.target, b = blocks[+t.dataset.i], f = t.dataset.f; if (!b) return;
    if (f === 'k') { blocks[+t.dataset.i] = { ...START[t.value], s: t.value === 'int' || b.k === 'int' ? START[t.value].s : b.s }; draw(); return changed(); }
    const v = f === 's' || f === 'r' ? secs(t.value) : parseFloat(String(t.value).replace(',', '.')) / (f === 'n' ? 1 : 100), n = Number.isFinite(v) ? cleanBlock({ ...b, [f]: v }) : null;
    if (n) blocks[+t.dataset.i] = n;                 // (something that is no number, or under 5 s: the value before stays)
    const now = blocks[+t.dataset.i]; t.value = f === 's' || f === 'r' ? mm(now[f]) : f === 'n' ? now.n : Math.round(now[f] * 100);
    const w = el.querySelector(`[data-w="${t.dataset.i}${f}"]`); if (w) w.textContent = Math.round(now[f] * ftp) + ' W';
    changed();
  };
  el.onclick = e => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.add) blocks.push({ ...START[t.dataset.add] });
    else { const i = +t.dataset.i, m = +t.dataset.m, [b] = blocks.splice(i, 1); if (m) blocks.splice(i + m, 0, b); }
    draw(); changed();
  };
  draw();
}
