// "Even legs" (Ride menu and Settings, for every ride and workout; off at first): a short hint in the ride when your power
// has been uneven between left and right for a while. And the left share of a whole ride, for the ride view's
// row of your last rides. The recorded share (samples.lr) is already the mean of the last 10 s; the trainer estimates it.
export const EVEN = [48, 52];                        // even enough: the left share in %
export const EVEN_KEY = 'golden-hour-ride-evenlegs';
export const isEven = v => Math.round(v) >= EVEN[0] && Math.round(v) <= EVEN[1];
export const lrTxt = v => { const l = Math.round(v); return l + ' · ' + (100 - l); };

// the left share over a whole ride, weighted by power; null with less than 5 minutes of readings
export function leftShare(r) {
  const S = r && r.samples; if (!S || !S.lr) return null;
  let a = 0, w = 0, n = 0; for (let i = 0; i < S.lr.length; i++) { const p = S.p[i] || 0; if (S.lr[i] == null || p < 30) continue; a += S.lr[i] * p; w += p; n++; }
  return n * (r.step || 1) >= 300 ? Math.round(a / w * 10) / 10 : null;
}

/* When the hint shows: uneven for 20 s, then for 25 s at most (the value itself is a 10 s mean), or until you are even (said for 4 s). After that it keeps quiet
   for 3 minutes, so it reminds and does not nag. step(dt, left share or null, quiet) returns null, 'off' or 'even'. quiet:
   an all-out effort, nobody needs a hint there */
export function hintRule() {
  let uneven = 0, state = null, t = 0, rest = 0;
  return (dt, v, quiet) => {
    dt = Math.min(dt, 2); rest = Math.max(0, rest - dt); t += dt;
    if (v == null || quiet) { if (state) rest = 60; uneven = 0; return state = null; }
    const ok = isEven(v); uneven = ok ? 0 : uneven + dt;
    if (state === 'off') { if (ok) { state = 'even'; t = 0; } else if (t >= 25) { state = null; rest = 180; } }
    else if (state === 'even') { if (t >= 4) { state = null; rest = 180; } }
    else if (uneven >= 20 && rest <= 0) { state = 'off'; t = 0; }
    return state;
  };
}

// the hint itself, over the road: numbers, a scale from 40 to 60 with the even band, a few words. show(left share, state) / show(null)
export function evenHint() {
  const css = document.createElement('style');
  css.textContent = `#evenbox { position: fixed; left: 50%; top: 78px; transform: translateX(-50%); z-index: 3; width: min(340px, calc(100vw - 32px)); box-sizing: border-box; padding: 10px 18px 12px; border-radius: 16px; background: rgba(18,15,12,.62); backdrop-filter: blur(6px); color: #fff; text-align: center; pointer-events: none; }
    #evenbox[hidden], body.clean #evenbox { display: none; }
    #evenbox .n { display: flex; justify-content: center; align-items: baseline; gap: 14px; } #evenbox .n b { font-size: 34px; font-weight: 300; line-height: 1; font-variant-numeric: tabular-nums; } #evenbox .n small { font-size: 11px; letter-spacing: .12em; opacity: .75; }
    #evenbox .b { position: relative; height: 8px; margin: 11px 0 9px; border-radius: 4px; background: rgba(255,255,255,.16); } #evenbox .b i { position: absolute; top: 0; bottom: 0; left: 40%; width: 20%; border-radius: 4px; background: #53d17a; opacity: .55; }
    #evenbox .b u { position: absolute; top: -5px; width: 6px; height: 18px; margin-left: -3px; border-radius: 3px; background: #fff; transition: left .5s; } #evenbox .h { font-size: 15px; }
    @media (max-width: 640px) { #evenbox { top: auto; bottom: 256px; } }`;
  document.head.append(css);
  const el = document.createElement('div'); el.id = 'evenbox'; el.hidden = true;
  el.innerHTML = '<div class="n"><small>LEFT</small><b></b><small>RIGHT</small></div><div class="b"><i></i><u></u></div><div class="h"></div>';
  document.body.append(el);
  const num = el.querySelector('b'), mark = el.querySelector('u'), hint = el.querySelector('.h');
  return (v, state) => {
    el.hidden = v == null || !state; if (el.hidden) return;
    num.textContent = lrTxt(v); num.style.color = isEven(v) ? '#8be8a6' : '#ffd166';
    mark.style.left = Math.max(0, Math.min(100, (60 - v) / 20 * 100)) + '%';        // (toward the leg that does more)
    hint.textContent = isEven(v) ? 'Even: well done' : v < 50 ? 'A little more with the left leg' : 'A little more with the right leg';
  };
}
