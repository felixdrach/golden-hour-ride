// Trees with a trunk, limbs and twigs of leaves or needles (index.html plants them).
// Each kind is grown once, from its own fixed random numbers, in two versions: 'close' (every twig a card) and 'mid'
// (fewer, larger cards on the same limbs). Further out index.html draws a picture taken of the close one.
// Sizes in metres for a tree of scale 1; the trunk stands at the origin.
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const rng = s => () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// cy, r, ry: middle, half width and half height of the crown; tips: ends of twigs; fork: how far up the limbs leave
export const KINDS = {
  round: { seed: 11, cy: 7.0, r: 4.3, ry: 4.2, trunk: 0.27, limbs: 9, tips: 62, card: 2.1, lump: 0.3, leaf: 'broad', bark: 'brown' },   // beech, lime, maple
  narrow: { seed: 5, cy: 7.8, r: 2.5, ry: 5.6, trunk: 0.17, limbs: 11, tips: 50, card: 1.6, lump: 0.3, leaf: 'birch', bark: 'birch' },   // birch, poplar, alder
  broad: { seed: 23, cy: 5.3, r: 5.3, ry: 3.3, trunk: 0.36, limbs: 8, tips: 62, card: 2.2, lump: 0.36, leaf: 'broad', bark: 'brown' },    // oak in the open, fruit trees
  bush: { seed: 31, cy: 4.4, r: 4.6, ry: 4.6, trunk: 0.2, limbs: 9, tips: 54, card: 2.6, lump: 0.3, leaf: 'broad', bark: 'brown', stems: true },
  pine: { seed: 47, cy: 9.1, r: 2.9, ry: 2.7, trunk: 0.24, limbs: 8, tips: 48, card: 2.0, lump: 0.4, leaf: 'pine', bark: 'pine' },              // Scots pine: a long bare trunk, tufts at the top
  // the pointed ones, whorl upon whorl: h height, r reach of the lowest boughs, low where they begin
  spruce: { cone: true, seed: 3, h: 11.6, r: 2.7, low: 0.9, trunk: 0.2, whorls: 19, boughs: 6, wide: 0.8, droop: 0.4, leaf: 'spruce', bark: 'spruce' },
  larch: { cone: true, seed: 8, h: 11.8, r: 2.5, low: 1.9, trunk: 0.2, whorls: 17, boughs: 6, wide: 0.78, droop: 0.22, leaf: 'larch', bark: 'pine' }
};

export function growTree(THREE, kind) {
  if (KINDS[kind].cone) return growCone(THREE, KINDS[kind]);
  const K = KINDS[kind], rnd = rng(K.seed), V = (x, y, z) => new THREE.Vector3(x, y, z), C = V(0, K.cy, 0);
  const inCrown = p => Math.hypot(p.x / K.r, (p.y - K.cy) / K.ry, p.z / K.r);
  /* ----- the skeleton: ends of twigs spread evenly over the crown (and some inside it), each hung on the nearest limb ----- */
  const tips = [];
  for (let i = 0; i < K.tips; i++) {
    const inner = i % 5 === 4, t = (i + 0.5) / K.tips, y = 1 - 2 * t, a = i * 2.39996 + rnd() * 0.5, q = Math.sqrt(1 - y * y);
    const f = inner ? 0.35 + rnd() * 0.25 : 1 - K.lump * (0.5 + 0.5 * Math.sin(a * 2.3 + y * 4 + K.seed)) - rnd() * 0.1;
    const p = V(Math.cos(a) * q * K.r * f, K.cy + y * K.ry * f, Math.sin(a) * q * K.r * f);
    if (p.y < 0.35) p.y = 0.35 + rnd() * 0.5;
    tips.push(p);
  }
  const top = K.cy + K.ry * 0.62, lean = V((rnd() - 0.5) * 0.7, 0, (rnd() - 0.5) * 0.7);
  const trunkAt = t => V(lean.x * t * t + Math.sin(t * 5 + K.seed) * 0.09 * t, t * top, lean.z * t * t + Math.cos(t * 4) * 0.09 * t);
  const low = K.stems ? 0.02 : (K.cy - K.ry * 0.8) / top, limbs = [];
  for (let i = 0; i < K.limbs; i++) {
    const t = Math.max(low, 0.05) + (0.86 - low) * Math.pow(i / (K.limbs - 1), 0.9), a = i * 2.39996 + rnd() * 0.6, from = trunkAt(K.stems ? 0.02 + 0.06 * rnd() : t);
    const up = K.stems ? 0.25 + 1.3 * (i / K.limbs) : 0.35 + 0.8 * (i / K.limbs), reach = K.r * 0.58 * (1 - 0.45 * (i / K.limbs));
    limbs.push({ from, to: V(from.x + Math.cos(a) * reach, Math.min(K.cy + K.ry * 0.75, from.y + up * K.r * 0.5 + 0.3), from.z + Math.sin(a) * reach), r: K.trunk * (0.5 - 0.22 * i / K.limbs) });
  }
  limbs.push({ from: trunkAt(0.8), to: V(lean.x, K.cy + K.ry * 0.78, lean.z), r: K.trunk * 0.3 });

  /* ----- the wood: tapered tubes ----- */
  const bark = { close: [], mid: [] };
  const tube = (...a) => tubeOf(THREE, ...a);
  const bow = (a, b, sag) => { const m = a.clone().lerp(b, 0.5); m.y += sag; return [a, m, b]; };
  if (!K.stems) {
    const tp = n => Array.from({ length: n }, (_, k) => trunkAt(k === 0 ? 0 : k === 1 ? 0.06 : 0.06 + 0.9 * (k - 1) / (n - 2)));
    tube(tp(7), K.trunk, K.trunk * 0.22, 8, bark.close, true); tube(tp(4), K.trunk, K.trunk * 0.22, 5, bark.mid, true);
  }
  for (const [i, l] of limbs.entries()) { tube(bow(l.from, l.to, 0.25), l.r, l.r * 0.4, 5, bark.close); if (i % 2 === 0) tube([l.from, l.to], l.r, l.r * 0.4, 3, bark.mid); }

  /* ----- the leaves: cards that each show one leafy twig, growing out from the end of its branch ----- */
  const leaves = { close: null, mid: null };
  const sheet = () => ({ pos: [], uv: [], nrm: [], ao: [], idx: [] });
  const card = (S, base, dir, roll, L, W, id) => {
    const s = new THREE.Vector3(-dir.z, 0.001, dir.x).normalize(), n = dir.clone().cross(s), side = s.multiplyScalar(Math.cos(roll)).addScaledVector(n, Math.sin(roll)), b = S.pos.length / 3;
    const flip = id & 1;
    for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const p = base.clone().addScaledVector(side, (u - 0.5) * W).addScaledVector(dir, v * L); p.y -= v * v * L * 0.12;
      S.pos.push(p.x, p.y, p.z); S.uv.push(flip ? 1 - u : u, v);
      const o = p.clone().sub(C); o.x /= K.r; o.z /= K.r; o.y = o.y / K.ry + 0.25; o.normalize(); S.nrm.push(o.x, o.y, o.z);
      const e = Math.min(1, inCrown(p)), h = (p.y - (K.cy - K.ry)) / (2 * K.ry);        // darker inside the crown and low in it
      S.ao.push((0.3 + 0.7 * e * e) * (0.68 + 0.36 * Math.max(0, Math.min(1, h))), (id * 0.618034) % 1);
    }
    S.idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  const cl = sheet(), mi = sheet(); let id = 0;
  tips.forEach((p, i) => {
    let best = limbs[0], bt = 0.5, bd = 1e9;
    for (const l of limbs) for (const t of [0.45, 0.7, 1]) { const q = l.from.clone().lerp(l.to, t), d = q.distanceTo(p) + (q.y > p.y + 0.6 ? 1.2 : 0); if (d < bd) { bd = d; best = l; bt = t; } }
    const from = best.from.clone().lerp(best.to, bt); from.y += 0.25 * 4 * bt * (1 - bt) * 0.5;
    if (bd > 0.6) tube([from, p], best.r * 0.32, 0.012, 3, bark.close);
    const out = p.clone().sub(from); if (out.length() < 0.3) out.copy(p).sub(C); out.normalize();
    const o2 = p.clone().sub(C).normalize();
    for (let k = 0; k < 4; k++) {
      const d = out.clone().multiplyScalar(0.55).addScaledVector(o2, 0.45).add(V((rnd() - 0.5) * 1.3, (rnd() - 0.42) * 1.0, (rnd() - 0.5) * 1.3)).normalize(), L = K.card * (0.8 + rnd() * 0.45);
      card(cl, p.clone().addScaledVector(d, -L * (0.35 + 0.3 * rnd())), d, rnd() * 3.14, L, L * 0.95, id++);
    }
    if (i % 5 !== 4) { const d = o2.add(V((rnd() - 0.5) * 0.9, 0.15, (rnd() - 0.5) * 0.9)).normalize(), L = K.card * 1.9; card(mi, p.clone().addScaledVector(d, -L * 0.6), d, rnd() * 3.14, L, L, i); }
  });
  for (const [k, S] of [['close', cl], ['mid', mi]]) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(S.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(S.nrm, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(S.uv, 2));
    g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(S.ao, 2)); g.setIndex(S.idx); leaves[k] = g;
  }
  return { leaves, bark: { close: mergeGeometries(bark.close), mid: mergeGeometries(bark.mid) }, spec: K };
}

// a tapered tube through the points, for trunk and limbs
function tubeOf(THREE, pts, r0, r1, seg, out, flare) {
    const V = (x, y, z) => new THREE.Vector3(x, y, z);
    const pos = [], nrm = [], uv = [], idx = [], n = pts.length; let along = 0;
    for (let k = 0; k < n; k++) {
      const d = pts[Math.min(n - 1, k + 1)].clone().sub(pts[Math.max(0, k - 1)]).normalize(), s = Math.abs(d.y) > 0.9 ? V(1, 0, 0) : V(0, 1, 0);
      const e1 = s.cross(d).normalize(), e2 = d.clone().cross(e1), t = k / (n - 1), r = (r0 + (r1 - r0) * t) * (flare && k === 0 ? 1.6 : 1);
      if (k) along += pts[k].distanceTo(pts[k - 1]);
      for (let j = 0; j <= seg; j++) {
        const a = j / seg * 6.28318, m = e1.clone().multiplyScalar(Math.cos(a)).addScaledVector(e2, Math.sin(a));
        pos.push(pts[k].x + m.x * r, pts[k].y + m.y * r, pts[k].z + m.z * r); nrm.push(m.x, m.y, m.z); uv.push(j / seg * Math.max(1, Math.round(r0 * 6)), along * 0.6);
      }
      if (k) for (let j = 0; j < seg; j++) { const b = k * (seg + 1) + j, a = b - seg - 1; idx.push(a, a + 1, b, a + 1, b + 1, b); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    out.push(g);
  }

// Spruce and larch: a straight trunk and whorls of boughs, long and hanging below, short and rising at the top. A bough is a
// strip of needle twigs bent like a roof (its sides hang), drooping outward and lifting at the tip, with twigs hanging under it
function growCone(THREE, K) {
  const rnd = rng(K.seed), V = (x, y, z) => new THREE.Vector3(x, y, z), out = { leaves: {}, bark: {}, spec: K };
  for (const L of ['close', 'mid']) {
    const close = L === 'close', pos = [], uv = [], nrm = [], ao = [], idx = [], wood = []; let id = 0;
    tubeOf(THREE, close ? [V(0, 0, 0), V(0, 0.5, 0), V(0.05, K.h * 0.5, 0.03), V(0, K.h * 0.95, 0)] : [V(0, 0, 0), V(0, K.h * 0.95, 0)], K.trunk, 0.012, close ? 7 : 4, wood, close);
    const n = close ? K.whorls : Math.round(K.whorls * 0.75), nb = close ? K.boughs : K.boughs - 1;
    const bough = (a, y, l, w, t, k) => {
      const ca = Math.cos(a), sa = Math.sin(a), dr = K.droop * (1 - t * 1.7), steps = close ? 2 : 1, b0 = pos.length / 3, flip = id & 1;
      const at = f => [f * l, -dr * l * (f - 0.45 * f * f * f)];                        // out along it, and how far it hangs there
      for (let i = 0; i <= steps; i++) for (const e of [-1, 0, 1]) {
        const f = i / steps, [o, h] = at(f), side = e * w / 2, x = o * ca - side * sa, z = o * sa + side * ca, yy = y + h - Math.abs(e) * w * 0.13;
        pos.push(x, yy, z); uv.push(flip ? 0.5 - e / 2 : 0.5 + e / 2, f * 0.98 + 0.01);
        const q = V(ca * 0.8 - e * sa * 0.35, 0.55, sa * 0.8 + e * ca * 0.35).normalize(); nrm.push(q.x, q.y, q.z);
        ao.push((0.26 + 0.74 * f) * (0.72 + 0.28 * t) * (e ? 0.9 : 1), (id * 0.618034) % 1);
      }
      for (let i = 0; i < steps; i++) for (const c of [0, 1]) { const q = b0 + i * 3 + c; idx.push(q, q + 1, q + 3, q + 1, q + 4, q + 3); }
      if (close || k % 2 === 0) {                                                       // the twigs hanging under it, upright
        const b1 = pos.length / 3, [o, h] = at(0.96), dp = Math.min(0.95, w * 0.62) + 0.12;
        for (const [f, d, u] of [[0, 0.1, 0.45], [1, 0.05, 0.47], [1, -1, 0.97], [0, -1, 0.97]]) {
          pos.push(ca * o * (0.12 + 0.88 * f), y + h * f + d * dp, sa * o * (0.12 + 0.88 * f)); uv.push(u, f * 0.94 + 0.03);
          const q = V(ca * 0.85, 0.25, sa * 0.85).normalize(); nrm.push(q.x, q.y, q.z); ao.push((0.22 + 0.6 * f) * (d < 0 ? 0.8 : 1), (id * 0.618034 + 0.3) % 1);
        }
        idx.push(b1, b1 + 1, b1 + 2, b1, b1 + 2, b1 + 3);
      }
      id++;
    };
    for (let k = 0; k < n; k++) {
      const t = k / (n - 1), y = K.low + (K.h - 0.75 - K.low) * Math.pow(t, 0.94), l0 = K.r * 1.08 * Math.pow(1 - t, 1.02) + 0.4, a0 = k * 0.76 + rnd() * 0.5;
      const m = t > 0.85 ? 4 : nb;
      for (let j = 0; j < m; j++) {
        const l = l0 * (0.78 + rnd() * 0.5), a = a0 + j / m * 6.28318 + (rnd() - 0.5) * 0.4;
        bough(a, y + (rnd() - 0.5) * 0.5, l, l * K.wide * (close ? 1 : 1.15) + 0.25, t, j);
      }
    }
    // dark twigs close around the trunk, so that it doesn't show as a line down the front
    for (let i = 0; i < 6; i++) for (let j = 0; j < 3; j++) {
      const t = (i + 0.3) / 6, y = K.low + 0.3 + (K.h - 1.6 - K.low) * t, w = (K.r * (1 - t) * 0.42 + 0.22), a = j * 1.0472 + i * 0.5, b = pos.length / 3, hh = (K.h - K.low) / 6 * 1.45;
      for (const [e, v] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) { pos.push(Math.cos(a) * e * w, y + v * hh - 0.35, Math.sin(a) * e * w); uv.push(0.5 + e * 0.36, 0.95 - v * 0.8); nrm.push(Math.cos(a) * e * 0.6, 0.8, Math.sin(a) * e * 0.6); ao.push(0.36 + 0.2 * t, (i * 0.37 + j * 0.21) % 1); }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    for (const a of [0, 1.57]) {                                                         // the leader: a last upright twig
      const b = pos.length / 3; for (const [x, v] of [[-0.3, 0.02], [0.3, 0.02], [0.3, 0.98], [-0.3, 0.98]]) { pos.push(Math.cos(a) * x, K.h - 1.15 + v * 1.5, Math.sin(a) * x); uv.push(0.5 + x / 0.6, v); nrm.push(0, 1, 0); ao.push(1, 0.5); }
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(ao, 2)); g.setIndex(idx); out.leaves[L] = g; out.bark[L] = mergeGeometries(wood);
  }
  return out;
}

// One leafy twig, its stem at the middle of the lower edge (left half), and the same twig bare, for winter (right half).
// The leaves carry their own light and dark and a midrib.
export function leafCanvas(kind) {
  if (kind === 'spruce' || kind === 'larch' || kind === 'pine') return needleCanvas(kind);
  const S = 512, c = document.createElement('canvas'); c.width = S * 2; c.height = S; const g = c.getContext('2d'), rnd = rng(kind === 'birch' ? 77 : 41);
  g.lineCap = 'round';
  const small = kind === 'birch', len = small ? 27 : 37, wid = small ? 0.62 : 0.56, twigs = [];
  const twig = (x, y, a, l, w, depth) => {
    const n = 7, pts = [[x, y, a]];
    for (let k = 0; k < n; k++) { a += (rnd() - 0.5) * 0.22; x += Math.cos(a) * l / n; y += Math.sin(a) * l / n; pts.push([x, y, a]); }
    twigs.push([pts, w, depth]);
    if (depth < 2) for (let k = 1; k <= n; k++) for (const s of [-1, 1]) if (rnd() < [0.72, 0.4][depth]) { const q = pts[k]; twig(q[0], q[1], q[2] + s * (0.55 + rnd() * 0.5), l * (0.6 - 0.045 * k) * (0.8 + rnd() * 0.4), w * 0.55, depth + 1); }
  };
  twig(S / 2, S - 2, -Math.PI / 2, S * 0.8, 8, 0);
  g.strokeStyle = small ? '#4a4038' : '#54432f';
  for (const [ox, k] of [[0, 1], [S, 1.5]]) {
    g.save(); g.beginPath(); g.rect(ox + 3, 0, S - 6, S); g.clip();
    for (const [pts, w] of twigs) { g.lineWidth = Math.max(1.6, w * k); g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(p[0] + ox, p[1]) : g.moveTo(p[0] + ox, p[1])); g.stroke(); }
    g.restore();
  }
  const leaf = (x, y, a, l, lum) => {
    g.save(); g.translate(x, y); g.rotate(a); const w = l * wid * (0.7 + rnd() * 0.4);
    const col = k => `rgb(${(lum * 0.74 * k) | 0},${(lum * k) | 0},${(lum * 0.36 * k) | 0})`;
    const gr = g.createLinearGradient(0, -w / 2, 0, w / 2); gr.addColorStop(0, col(1.12)); gr.addColorStop(0.49, col(1)); gr.addColorStop(0.51, col(0.78)); gr.addColorStop(1, col(0.86));
    g.fillStyle = gr; g.beginPath(); g.moveTo(0, 0); g.bezierCurveTo(l * 0.2, -w * 0.72, l * 0.7, -w * 0.55, l, 0); g.bezierCurveTo(l * 0.7, w * 0.55, l * 0.2, w * 0.72, 0, 0); g.fill();
    g.strokeStyle = col(1.35); g.lineWidth = 1.2; g.beginPath(); g.moveTo(0, 0); g.lineTo(l * 0.92, 0); g.stroke(); g.restore();
  };
  const spots = [];
  for (const [pts, , d] of twigs) for (let k = d ? 1 : 3; k < pts.length; k++) for (const s of [-1, 1]) if (rnd() < 0.8) spots.push([pts[k][0], pts[k][1], pts[k][2] + s * (0.5 + rnd() * 0.7)]);
  spots.sort(() => rnd() - 0.5);
  spots.forEach(([x, y, a], i) => {
    const l = len * (0.65 + rnd() * 0.5), ex = x + Math.cos(a) * l, ey = y + Math.sin(a) * l;
    if (ex < 4 || ex > S - 4 || ey < 4 || ey > S - 4 || x < 4 || x > S - 4 || y < 4) return;
    leaf(x, y, a, l, (58 + 52 * i / spots.length) * (0.88 + rnd() * 0.24));             // the ones on top lighter
  });
  return c;
}

// The same for needles. Spruce: a flat bough, side twigs close set with short needles. Larch: thin twigs with little soft
// tufts, bare in winter (right half). Pine: a few twigs that each end in a brush of long needles.
function needleCanvas(kind) {
  const S = 512, c = document.createElement('canvas'); c.width = S * 2; c.height = S; const g = c.getContext('2d'), rnd = rng({ spruce: 19, larch: 63, pine: 88 }[kind]);
  g.lineCap = 'round';
  const [cr, cb, lo, hi] = { spruce: [0.76, 0.5, 50, 118], larch: [0.8, 0.42, 66, 120], pine: [0.76, 0.6, 58, 114] }[kind];
  const needle = (x, y, a, l, w, k) => { const L = (lo + (hi - lo) * k) * (0.85 + rnd() * 0.3); g.strokeStyle = `rgb(${L * cr | 0},${L | 0},${L * cb | 0})`; g.lineWidth = w; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); };
  const twigs = [], line = (x, y, a, l, w, bend) => { const p = [[x, y, a]], n = 12; for (let k = 0; k < n; k++) { a += bend / n + (rnd() - 0.5) * 0.07; x += Math.cos(a) * l / n; y += Math.sin(a) * l / n; p.push([x, y, a]); } twigs.push([p, w]); return p; };
  const main = line(S / 2, S - 2, -Math.PI / 2, S * (kind === 'pine' ? 0.8 : 0.93), 8, 0), up = f => main[Math.min(12, Math.round(f * 12))];
  if (kind === 'pine') for (const f of [0.2, 0.42, 0.62, 0.82]) for (const s of [-1, 1]) line(up(f)[0], up(f)[1], -Math.PI / 2 + s * (0.85 + rnd() * 0.4), S * (0.42 - 0.2 * f), 4, -s * 0.4);
  else for (let i = 0, n = kind === 'spruce' ? 11 : 11; i < n; i++) for (const s of [-1, 1]) {      // side twigs swept forward, longest near the trunk: the bough ends in a point, with gaps along its edge
    const f = 0.05 + 0.86 * (i + (s > 0 ? 0.4 : 0)) / n, e = Math.min(1, 0.55 + f * 2.2) * (1.02 - f), q = up(f), l = S * 0.56 * e * (0.7 + rnd() * 0.42), a = -Math.PI / 2 + s * (0.9 + rnd() * 0.2);
    const p = line(q[0], q[1], a, l, 3.4, -s * 0.35);
    if (kind === 'spruce' && l > 90) for (const k of [5, 8]) for (const s2 of [-1, 1]) if (rnd() < 0.75) line(p[k][0], p[k][1], p[k][2] + s2 * 0.75, l * 0.24, 2.4, 0);
  }
  const wood = kind === 'larch' ? '#75604a' : '#4a3828';
  for (const ox of [0, S]) { g.save(); g.beginPath(); g.rect(ox + 3, 0, S - 6, S); g.clip(); g.strokeStyle = wood; for (const [p, w] of twigs) { g.lineWidth = ox ? w * 1.3 : w; g.beginPath(); p.forEach((q, i) => i ? g.lineTo(q[0] + ox, q[1]) : g.moveTo(q[0] + ox, q[1])); g.stroke(); } g.restore(); }
  g.save(); g.beginPath(); g.rect(3, 3, S - 6, S - 4); g.clip();
  const walk = (p, step, f) => { for (let i = 0; i < p.length - 1; i++) { const [x0, y0, a] = p[i], [x1, y1] = p[i + 1], d = Math.hypot(x1 - x0, y1 - y0); for (let t = 0; t < d; t += step) f(x0 + (x1 - x0) * t / d, y0 + (y1 - y0) * t / d, a, (i + t / d) / (p.length - 1)); } };
  for (const [j, [p]] of twigs.entries()) {
    if (kind === 'spruce') for (const pass of [0, 1]) walk(p, 2.6, (x, y, a, t) => { for (const s of [-1, 1]) needle(x, y, a + s * (0.55 + rnd() * 0.45), (13 + rnd() * 7) * (t > 0.9 ? 0.8 : 1), 2.2, pass * 0.45 + t * 0.35 + rnd() * 0.2); });
    else if (kind === 'larch') { if (j) walk(p, 9, (x, y, a, t) => { for (let k = 0; k < 14; k++) needle(x, y, rnd() * 6.283, 10 + rnd() * 9, 2.2, 0.3 * t + rnd() * 0.7); }); }
    else walk(p.slice(6), 5, (x, y, a, t) => { for (let k = 0; k < 9; k++) needle(x, y, a + (rnd() - 0.5) * 2.5, 34 + rnd() * 30, 2.4, 0.45 * t + rnd() * 0.55); });
  }
  g.restore();
  return c;
}

export function barkCanvas(kind) {
  const W = 128, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), rnd = rng(kind === 'birch' ? 9 : 4);
  if (kind === 'birch') {
    g.fillStyle = '#d3cec3'; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 90; i++) { g.fillStyle = `rgba(${150 + rnd() * 60 | 0},${145 + rnd() * 55 | 0},${135 + rnd() * 50 | 0},0.4)`; g.fillRect(rnd() * W, rnd() * H, 10 + rnd() * 40, 1 + rnd() * 3); }
    for (let i = 0; i < 46; i++) { const w = 6 + rnd() * 34; g.fillStyle = `rgba(38,34,30,${0.5 + rnd() * 0.4})`; g.beginPath(); g.ellipse(rnd() * W, rnd() * H, w / 2, 0.8 + rnd() * 2.4, 0, 0, 6.283); g.fill(); }
  } else {
    const [kr, kg, kb] = { pine: [1.32, 0.88, 0.62], spruce: [0.95, 0.84, 0.76] }[kind] || [1, 0.86, 0.7];       // (pine and larch: reddish)
    g.fillStyle = `rgb(${93 * kr | 0},${90 * kg | 0},${88 * kb | 0})`; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 420; i++) {                    // long furrows and ridges, running on over the edges
      const l = 34 + rnd() * 92, x = rnd() * W, y = rnd() * H, h = 18 + rnd() * 60, dx = (rnd() - 0.5) * 9;
      g.strokeStyle = `rgba(${l * kr | 0},${l * kg | 0},${l * kb | 0},0.55)`; g.lineWidth = 1 + rnd() * 3.5;
      for (const ox of [0, -W, W]) for (const oy of [0, -H]) { g.beginPath(); g.moveTo(x + ox, y + oy); g.quadraticCurveTo(x + ox + dx, y + oy + h / 2, x + ox + dx * 0.4, y + oy + h); g.stroke(); }
    }
    for (let i = 0; i < 50; i++) { g.fillStyle = `rgba(92,104,66,${rnd() * 0.22})`; g.beginPath(); g.ellipse(rnd() * W, rnd() * H, 4 + rnd() * 12, 6 + rnd() * 16, 0, 0, 6.283); g.fill(); }     // a little moss
  }
  return c;
}
