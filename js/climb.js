// Metres climbed in a ride: the rises of the ride's own heights (one per riding second, js/training.js), read on
// 2 m steps so small ups and downs don't add up. A jump along the road (skip 250 m, back to the start, pulled back to
// the group) is no climb: there the counting starts again from the new height. A jump shows in the samples as a
// change of place on the road (s) that the distance ridden (d) doesn't match. k: seconds per sample (2 for a very
// long ride from the cloud). Riding on over a loop's start counts as a jump too, which costs nothing (same height).
export const jumpAt = (S, i, k = 1) => i > 0 && !!S.s && S.s[i] != null && S.s[i - 1] != null && S.d[i] != null && S.d[i - 1] != null &&
  Math.abs(Math.abs(S.s[i] - S.s[i - 1]) - (S.d[i] - S.d[i - 1])) > 25 * k;

// one more sample into a running count c = { up, ref, jump }
export function climbStep(S, i, c, k = 1) {
  if (jumpAt(S, i, k)) c.jump = true;
  const a = S.alt[i]; if (a == null) return c;
  if (c.ref == null || c.jump) { c.ref = a; c.jump = false; }
  else if (a > c.ref + 2) { c.up += a - c.ref; c.ref = a; }
  else if (a < c.ref - 2) c.ref = a;
  return c;
}
export const climbCount = () => ({ up: 0, ref: null, jump: false });
export function climbed(S, k = 1) { const c = climbCount(); for (let i = 0; i < S.alt.length; i++) climbStep(S, i, c, k); return c.up; }

// the heights for a .fit file without the steps at jumps: Strava counts the climbing from the heights themselves, so
// after a jump the heights carry on from where they were (shifted by what the jump skipped)
export function smoothHeights(S, k = 1) {
  let off = 0, last = null, jump = false; const out = new Array(S.alt.length);
  for (let i = 0; i < S.alt.length; i++) {
    if (jumpAt(S, i, k)) jump = true;
    const a = S.alt[i];
    if (a == null) { out[i] = null; continue; }
    if (jump && last != null) off += last - a;              // (the height before the jump goes on)
    jump = false; out[i] = a + off; last = a;
  }
  return out;
}
