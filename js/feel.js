// "How did it feel?" after a ride: one tap on five steps, kept with the ride (feel 1–5, feelAt: when it was said, so that the
// newer answer wins between devices). Asked once a ride is over: on the "Ride finished" card and on the start screen, never
// while riding; the ride view shows it and lets you change it. The ride's power and heart rate say what you did, this says
// what it cost you.
export const FEEL = ['Very easy', 'Easy', 'Moderate', 'Hard', 'All out'];
const COL = ['#5aa9ff', '#53d17a', '#ffd166', '#ffa24a', '#ff6b4a'];
export const feelTxt = v => FEEL[v - 1] || '';
export const feelCol = v => COL[v - 1] || '';
export const FEEL_MIN = 300;                        // seconds ridden before it is worth asking

let styled = false;
function css() {
  if (styled) return; styled = true;
  const c = document.createElement('style');
  c.textContent = `.feel { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
    .feel button.fl { all: unset; box-sizing: border-box; cursor: pointer; text-align: center; font-size: 13px; line-height: 1.2; padding: 10px 4px 9px; min-height: 44px; border-radius: 10px; color: #fff; background: rgba(255,255,255,.07); border: 1px solid rgba(255,255,255,.16); border-top: 3px solid var(--c); display: flex; align-items: center; justify-content: center; touch-action: manipulation; }
    .feel button.fl:hover { background: rgba(255,255,255,.14); } .feel button.fl:focus-visible { outline: 2px solid #fff; }
    .feel button.fl.on { background: var(--c); border-color: var(--c); color: #1b140c; font-weight: 600; }`;
  document.head.append(c);
}
// the five buttons into el. save(v) stores the answer (null: taken back by tapping it again) and says whether it worked
export function feelRow(el, now, save) {
  css(); let cur = now || null, busy = false;
  el.classList.add('feel');
  el.innerHTML = FEEL.map((t, i) => `<button class="fl" data-v="${i + 1}" style="--c:${COL[i]}">${t}</button>`).join('');
  const mark = () => { for (const b of el.children) { b.classList.toggle('on', +b.dataset.v === cur); b.setAttribute('aria-pressed', +b.dataset.v === cur); } };
  mark();
  for (const b of el.children) b.onclick = async e => {
    e.stopPropagation(); if (busy) return; busy = true;
    const before = cur; cur = +b.dataset.v === cur ? null : +b.dataset.v; mark();
    if (!(await Promise.resolve(save(cur)).catch(() => false))) { cur = before; mark(); }
    busy = false;
  };
}
