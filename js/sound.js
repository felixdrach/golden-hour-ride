// The sound mixer: one level for each kind of sound, kept in this browser. While the radio plays, the ride's
// own noise (wind and tyres) drops back, or goes quiet altogether if you turn it right down.
const KEY = 'golden-hour-ride-sound';
const DEFAULTS = { master: 0.9, ride: 0.8, weather: 0.8, traffic: 0.7, radio: 0.7, signal: 0.8, duck: true };
let saved = {};
try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch {}
export const sound = { ...DEFAULTS, ...saved, radioOn: false };
const listeners = new Set();
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export function set(k, v) {
  sound[k] = v;
  if (k in DEFAULTS) try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.keys(DEFAULTS).map(n => [n, sound[n]])))); } catch {}
  listeners.forEach(fn => fn(sound));
}
// what each part of the ride plays at, 0..1
export const level = kind => sound.master * sound[kind] * (kind === 'ride' && sound.radioOn && sound.duck ? 0.2 : 1);

// Before a workout's next step: three short tones on the last three seconds, then a long one on the change (higher: it gets
// harder, lower: easier). Timed by the sound card, not by the picture. Gives back a function that takes them back.
let sac = null;
export function countIn(left, next) {
  const vol = level('signal'); if (!(vol > 0)) return () => {};
  try {
    sac ||= new (window.AudioContext || window.webkitAudioContext)(); if (sac.state === 'suspended') sac.resume().catch(() => {});
    const t0 = sac.currentTime + left, all = [];
    const tone = (at, hz, len, v) => {
      if (at < sac.currentTime) return;
      const o = sac.createOscillator(), g = sac.createGain(); o.type = 'sine'; o.frequency.value = hz;
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(v * vol * 0.35, at + 0.012); g.gain.setValueAtTime(v * vol * 0.35, at + len - 0.05); g.gain.linearRampToValueAtTime(0, at + len);
      o.connect(g).connect(sac.destination); o.start(at); o.stop(at + len + 0.02); all.push(o);
    };
    for (const k of [3, 2, 1]) tone(t0 - k, 660, 0.12, 0.7);
    tone(t0, next === 'harder' ? 990 : 440, 0.45, 1); if (next === 'end') tone(t0 + 0.5, 330, 0.6, 1);
    return () => { for (const o of all) try { o.stop(); } catch {} };
  } catch { return () => {}; }
}

const CSS = `
  #mixer { position: fixed; top: 64px; right: 18px; width: 300px; padding: 14px 16px 12px; border-radius: 14px; z-index: 5;
    background: rgba(20,16,12,.82); border: 1px solid rgba(255,255,255,.3); backdrop-filter: blur(10px); font-size: 12px; color: #fff; letter-spacing: .03em; }
  #mixer h3 { margin: 2px 0 10px; font-size: 11px; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; opacity: .75; display: flex; justify-content: space-between; }
  #mixer h3 button { font: inherit; color: #fff; background: none; border: none; cursor: pointer; opacity: .8; }
  #mixer label { display: grid; grid-template-columns: 92px 1fr 38px; align-items: center; gap: 8px; margin: 7px 0; }
  #mixer input[type=range] { width: 100%; accent-color: #ffcf8f; }
  #mixer .v { text-align: right; opacity: .75; font-variant-numeric: tabular-nums; }
  #mixer .duck { display: flex; gap: 8px; margin-top: 10px; opacity: .9; }
  .hpop #mixer { position: static; width: 280px; padding: 4px 8px 6px; background: none; border: 0; backdrop-filter: none; }
`;
const ROWS = [['master', 'All'], ['ride', 'Wind & tyres'], ['weather', 'Rain'], ['traffic', 'Traffic'], ['radio', 'Radio'], ['signal', 'Interval tones']];

// The Sound button: the mixer opens while the pointer is over it; a click turns all sound off, and on again.
export async function attachMixer(btn) {
  const { hoverMenu } = await import('./hovermenu.js');
  if (!document.getElementById('mixer-css')) { const st = document.createElement('style'); st.id = 'mixer-css'; st.textContent = CSS; document.head.append(st); }
  let before = sound.master > 0 ? sound.master : DEFAULTS.master;
  const label = () => { btn.textContent = sound.master > 0 ? 'Sound' : 'Sound: off'; btn.classList.toggle('on', sound.master > 0); };
  const m = hoverMenu(btn, pop => {
    const box = document.createElement('div'); box.id = 'mixer';
    box.innerHTML = ROWS.map(([k, name]) => `<label>${name}<input type="range" min="0" max="100" step="1" data-k="${k}"><span class="v"></span></label>`).join('') +
      `<label class="duck"><input type="checkbox" id="mx-duck"> wind and tyres quieter while the radio plays</label>`;
    for (const inp of box.querySelectorAll('input[type=range]')) {
      const k = inp.dataset.k, out = inp.nextElementSibling;
      inp.value = Math.round(sound[k] * 100); out.textContent = inp.value + ' %';
      inp.oninput = () => { set(k, inp.value / 100); out.textContent = inp.value + ' %'; };
    }
    const d = box.querySelector('#mx-duck'); d.checked = sound.duck; d.onchange = () => set('duck', d.checked);
    pop.append(box);
  });
  btn.onclick = () => {
    if (sound.master > 0) { before = sound.master; set('master', 0); } else set('master', before);
    m.refresh();
  };
  onChange(label); label();
}
