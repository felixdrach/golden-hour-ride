// The rider and the bike as seen from outside: your own (js/riderview.js) and those who ride with you (js/groupride.js).
// The bike, helmet and shoes are built here from tubes and turned shapes; the body is a skinned mesh (assets/rider, made by
// tools/rider_bake.py from CC0 data), its clothes painted by the shader. The pose comes from the bike: hands on the hoods,
// feet on the pedals, elbows and knees worked out from there. Metres, forward +z, the road at y 0.
//   const kit = await loadRider(THREE, light)    shapes and body, made once and shared (light: Low, and riders in a group)
//   const m = makeRider(THREE, kit, { jersey, bike })   -> { group, pedal(angle, wheelAngle), lean(angle), drops(0..1), colours(jersey, bike), mats, dispose() }
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const CR = 0.1725, BBY = 0.267, DARK = 0x14161a, LIGHT = 0xf4f3ee;
const kits = {}; let common = null;

export function loadRider(THREE, light = false) {
  const k = light ? 'light' : 'whole';
  return kits[k] ||= (async () => {
    const url = f => new URL('../assets/rider/' + f, import.meta.url).href, ok = r => { if (!r.ok) throw new Error('rider: ' + r.status); return r; };
    common ||= Promise.all([fetch(url('rider.json')).then(ok).then(r => r.json()), new THREE.TextureLoader().loadAsync(url('skin.jpg'))]);
    const [[h, skin], b] = await Promise.all([common, fetch(url(k + '.bin')).then(ok).then(r => r.arrayBuffer())]);
    skin.colorSpace = THREE.SRGBColorSpace; skin.anisotropy = 4;
    const T = { i2: Int16Array, i1: Int8Array, u2: Uint16Array, u1: Uint8Array }, geo = new THREE.BufferGeometry(); geo.userData.keep = true;
    for (const [n, o, len, size, t, s] of h[k]) {               // (s: what a full number stands for)
      let a = new T[t](b, o, len); if (s > 1) { const f = s / (t === 'i2' ? 32767 : 65535); a = Float32Array.from(a, x => x * f); }
      const at = new THREE.BufferAttribute(a, size, s === 1); if (n === 'index') geo.setIndex(at); else geo.setAttribute(n, at);
    }
    const kit = { ...shapes(THREE, h.joints, light), body: geo, bones: h.bones, skin, J: {} };
    for (const n in h.joints) kit.J[n] = new THREE.Vector3(...h.joints[n]);
    return kit;
  })().catch(err => { delete kits[k]; common = null; throw err; });
}

// every shape, each part merged into one geometry with its colour and surface per point (rm: roughness, metal, glow, and
// 1 the bike's colour, -1 the jersey's): a whole bike is a handful of draws
function shapes(THREE, joints, light) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z), bike = new THREE.Group(), C = c => new THREE.Color(c);
  const std = o => ({ color: 0xffffff, roughness: 0.6, metalness: 0, glow: 0, paint: 0, ...o });
  const mat = {
    carbon: std({ color: DARK, roughness: 0.3, metalness: 0.1 }), paint: std({ roughness: 0.27, metalness: 0.05, paint: 1 }), rim: std({ color: 0x101113, roughness: 0.38, metalness: 0.1 }),
    tyre: std({ color: 0x151515, roughness: 0.92 }), wall: std({ color: 0x8a6a45, roughness: 0.9 }), steel: std({ color: 0xb9bdc2, roughness: 0.28, metalness: 0.95 }), alloy: std({ color: 0x54585e, roughness: 0.38, metalness: 0.9 }),
    rubber: std({ color: 0x17181a, roughness: 0.8 }), tape: std({ color: 0x1b1c1f, roughness: 0.88 }), light: std({ color: LIGHT, roughness: 0.45 }), red: std({ color: 0xff1208, roughness: 0.4, glow: 2.2 }), saddle: std({ color: 0x18191b, roughness: 0.6 }), chain: std({ color: 0x8d9094, roughness: 0.4, metalness: 0.9 }),
    helmet: std({ roughness: 0.34 }), glass: std({ color: 0x35506a, roughness: 0.08, metalness: 0.9 })
  };
  const none = new THREE.MeshBasicMaterial(), add = (geo, m, parent = bike) => { const o = new THREE.Mesh(geo, none); o.userData.m = m; parent.add(o); return o; };
  const few = n => light ? Math.max(5, Math.round(n * 0.42)) : n, LS = light ? 26 : 64;
  // all the meshes of a part in one geometry
  const flat = part => {
    part.updateWorldMatrix(true, true); const inv = part.matrixWorld.clone().invert(), out = [], m4 = new THREE.Matrix4(), q = new THREE.Matrix4(), one = new THREE.Color();
    part.traverse(o => {
      if (!o.isMesh) return; const m = o.userData.m; one.set(m.color);
      for (let i = 0; i < (o.isInstancedMesh ? o.count : 1); i++) {
        const g = o.geometry.clone(), n = g.attributes.position.count; if (!g.index) g.setIndex([...Array(n).keys()]);
        m4.multiplyMatrices(inv, o.matrixWorld); if (o.isInstancedMesh) { o.getMatrixAt(i, q); m4.multiply(q); } g.applyMatrix4(m4);
        if (!g.attributes.color) { const c = new Float32Array(n * 3); for (let k = 0; k < n; k++) one.toArray(c, k * 3); g.setAttribute('color', new THREE.BufferAttribute(c, 3)); }
        if (!g.attributes.rm) { const a = new Float32Array(n * 4); for (let k = 0; k < n; k++) a.set([m.roughness, m.metalness, m.glow, m.paint], k * 4); g.setAttribute('rm', new THREE.BufferAttribute(a, 4)); }
        g.deleteAttribute('uv'); g.clearGroups(); out.push(g);
      }
    });
    const g = mergeGeometries(out); g.userData.keep = true; for (const x of out) x.dispose(); return g;
  };
  /* a tube along points, its section an ellipse (or squarer, k > 2) that changes on the way: sizes [across, deep, k] per point */
  const sweep = (pts, sizes, seg = 16, steps = 6, side = V(1, 0, 0), cap = true) => {
    seg = few(seg); if (light) steps = Math.max(1, Math.round(steps / 2.5));
    const cu = pts.length > 2 ? new THREE.CatmullRomCurve3(pts, false, 'centripetal') : new THREE.LineCurve3(pts[0], pts[1]);
    const n = (pts.length - 1) * steps, pos = [], idx = [], uv = [], t = V(), a = V(), b = V(), p = V();
    for (let i = 0; i <= n; i++) {
      const u = i / n; p.copy(cu.getPoint(u)); t.copy(cu.getTangent(Math.min(0.9999, Math.max(0.0001, u)))); b.crossVectors(t, side).normalize(); a.crossVectors(b, t).normalize();
      const f = u * (sizes.length - 1), k = Math.min(sizes.length - 2, f | 0), q = f - k, s = sizes.length > 1 ? sizes[k].map((x, j) => x + (sizes[k + 1][j] - x) * q) : sizes[0], e = 2 / (s[2] || 2);
      for (let j = 0; j <= seg; j++) {
        const w = j / seg * 6.28318, cw = Math.cos(w), sw = Math.sin(w), x = Math.sign(cw) * Math.pow(Math.abs(cw), e) * s[0], y = Math.sign(sw) * Math.pow(Math.abs(sw), e) * s[1];
        pos.push(p.x + a.x * x + b.x * y, p.y + a.y * x + b.y * y, p.z + a.z * x + b.z * y); uv.push(j / seg, u);
        if (i < n && j < seg) { const o = i * (seg + 1) + j; idx.push(o, o + 1, o + seg + 1, o + 1, o + seg + 2, o + seg + 1); }
      }
    }
    if (cap) for (const i of [0, n]) { const c = pos.length / 3; p.copy(cu.getPoint(i / n)); pos.push(p.x, p.y, p.z); uv.push(0, 0); for (let j = 0; j < seg; j++) { const o = i * (seg + 1) + j; i ? idx.push(c, o, o + 1) : idx.push(c, o + 1, o); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    // (the seam round the tube: one normal for both its sides)
    const N = g.attributes.normal; for (let i = 0; i <= n; i++) { const o = i * (seg + 1), q = o + seg, x = N.getX(o) + N.getX(q), y = N.getY(o) + N.getY(q), z = N.getZ(o) + N.getZ(q), l = Math.hypot(x, y, z) || 1; N.setXYZ(o, x / l, y / l, z / l); N.setXYZ(q, x / l, y / l, z / l); }
    return g;
  };
  const tube = (a, b, r, m, parent) => add(sweep([a, b], [[r, r], [r, r]], 10, 1), m, parent);
  const mirror = f => { f(1); f(-1); };

  /* ---------- the bike ---------- */
  const RW = V(0, 0.337, -0.406), FW = V(0, 0.337, 0.588), BB = V(0, 0.267, 0), HT = V(0, 0.832, 0.395), HB = V(0, 0.684, 0.44);
  const ST = V(0, 0.75, -0.143), SAD = V(0, 0.972, -0.212);
  add(sweep([V(0, 0.705, 0.425), V(0, 0.52, 0.262), V(0, 0.285, 0.018)], [[0.027, 0.031, 2.6], [0.026, 0.034, 2.8], [0.037, 0.034, 2.8]], 20), mat.paint);            // down tube
  add(sweep([V(0, 0.806, 0.4), V(0, 0.785, 0.12), V(0, 0.742, -0.138)], [[0.024, 0.024, 2.5], [0.019, 0.017, 2.5], [0.016, 0.014, 2.4]], 18), mat.carbon);              // top tube
  add(sweep([BB.clone().add(V(0, 0.01, -0.004)), V(0, 0.5, -0.072), ST.clone().add(V(0, 0.022, -0.006))], [[0.03, 0.022, 2.6], [0.0165, 0.025, 2.4], [0.0165, 0.023, 2.4]], 18), mat.carbon);
  add(sweep([HT, V(0, 0.76, 0.418), HB], [[0.024, 0.025], [0.022, 0.029], [0.027, 0.031]], 18), mat.paint);
  add(new THREE.CylinderGeometry(0.023, 0.023, 0.086, 20).rotateZ(Math.PI / 2), mat.carbon).position.copy(BB);
  mirror(s => {
    add(sweep([V(s * 0.028, 0.268, -0.03), V(s * 0.036, 0.285, -0.14), V(s * 0.062, 0.33, -0.36), V(s * 0.066, 0.337, -0.41)], [[0.012, 0.02, 2.6], [0.009, 0.018, 2.6], [0.008, 0.011], [0.006, 0.013]], 12), mat.carbon);     // chain stays
    add(sweep([V(s * 0.012, 0.655, -0.12), V(s * 0.036, 0.59, -0.18), V(s * 0.062, 0.37, -0.375), V(s * 0.066, 0.337, -0.406)], [[0.008, 0.012], [0.0065, 0.0125], [0.006, 0.011], [0.006, 0.012]], 12), mat.carbon);            // seat stays
    add(sweep([V(s * 0.018, 0.69, 0.443), V(s * 0.043, 0.63, 0.462), V(s * 0.052, 0.48, 0.512), V(s * 0.055, 0.337, 0.588)], [[0.014, 0.024], [0.0095, 0.022, 2.4], [0.0075, 0.018, 2.4], [0.006, 0.009]], 14), mat.carbon);    // fork
  });
  add(sweep([V(0, 0.735, -0.139), V(0, 0.945, -0.201)], [[0.0125, 0.019, 2.4], [0.0125, 0.017, 2.4]], 16), mat.carbon);                                      // seat post
  // saddle: short, wide at the back, a channel down the middle
  {
    const pos = [], idx = [], nx = light ? 8 : 18, nz = light ? 9 : 22;
    for (const under of [0, 1]) for (let i = 0; i <= nz; i++) for (let j = 0; j <= nx; j++) {
      const t = i / nz, e = j / nx * 2 - 1, w = 0.018 + 0.054 * Math.pow(Math.max(0, 1 - t / 0.66), 0.75) + 0.004 * (1 - t), round = Math.sqrt(Math.max(0, 1 - Math.pow(Math.max(0, (t - 0.93) / 0.07), 2))) * Math.sqrt(Math.max(0, 1 - Math.pow(Math.max(0, (0.1 - t) / 0.1), 2)) * 0.75 + 0.25);
      const x = e * w * round, z = SAD.z - 0.112 + 0.248 * t, top = SAD.y + 0.007 * Math.pow(1 - t, 2) - 0.004 * t - Math.pow(Math.abs(e), 3.4) * (0.022 + 0.008 * t) - 0.006 * Math.exp(-Math.pow(x / 0.009, 2)) * Math.sin(Math.PI * Math.min(1, t * 1.1));
      pos.push(x, under ? Math.min(top - 0.004, SAD.y - 0.024 - 0.006 * t) : top, z);
      if (i < nz && j < nx) { const o = under * (nz + 1) * (nx + 1) + i * (nx + 1) + j, d = nx + 1; under ? idx.push(o, o + 1, o + d, o + 1, o + d + 1, o + d) : idx.push(o, o + d, o + 1, o + 1, o + d, o + d + 1); }
    }
    const L = (nz + 1) * (nx + 1), wall = (a, b) => idx.push(a, b, a + L, b, b + L, a + L);
    for (let i = 0; i < nz; i++) { wall(i * (nx + 1) + nx, (i + 1) * (nx + 1) + nx); wall((i + 1) * (nx + 1), i * (nx + 1)); } for (let j = 0; j < nx; j++) { wall(j, j + 1); wall(nz * (nx + 1) + j + 1, nz * (nx + 1) + j); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); add(g, mat.saddle);
    mirror(s => add(sweep([V(s * 0.03, SAD.y - 0.026, SAD.z - 0.085), V(s * 0.022, SAD.y - 0.045, SAD.z - 0.03), V(s * 0.02, SAD.y - 0.045, SAD.z + 0.05), V(s * 0.008, SAD.y - 0.024, SAD.z + 0.12)], [[0.0035, 0.0035], [0.0035, 0.0035]], 8), mat.alloy));
    add(new THREE.BoxGeometry(0.05, 0.02, 0.04), mat.alloy).position.set(0, SAD.y - 0.04, SAD.z + 0.008);
    const lamp = add(new THREE.CapsuleGeometry(0.012, 0.026, 4, 12), mat.red); lamp.position.set(0, 0.9, -0.215); add(new THREE.CapsuleGeometry(0.0145, 0.028, 4, 12), mat.rubber).position.set(0, 0.9, -0.209);
    const bag = add(new THREE.CapsuleGeometry(0.028, 0.055, 6, 14).scale(1, 1, 0.9), mat.rubber); bag.rotation.x = 1.45; bag.position.set(0, SAD.y - 0.062, SAD.z - 0.055);
  }
  // stem, bars (one bend from top to drop), tape, hoods and levers
  add(sweep([V(0, 0.845, 0.388), V(0, 0.856, 0.44), V(0, 0.862, 0.5)], [[0.019, 0.02], [0.016, 0.018], [0.019, 0.018]], 16), mat.carbon);
  add(new THREE.CylinderGeometry(0.02, 0.021, 0.036, 18), mat.carbon).position.set(0, 0.842, 0.388);
  mirror(s => {
    const b = [V(0, 0.862, 0.5), V(s * 0.09, 0.862, 0.5), V(s * 0.17, 0.864, 0.505), V(s * 0.204, 0.866, 0.535), V(s * 0.208, 0.862, 0.574), V(s * 0.21, 0.835, 0.6), V(s * 0.213, 0.79, 0.6), V(s * 0.216, 0.752, 0.572), V(s * 0.218, 0.741, 0.525), V(s * 0.219, 0.738, 0.475)];
    add(sweep(b.slice(0, 3), [[0.0145, 0.0145], [0.013, 0.012]], 12, 6, V(0, 0, 1)), mat.carbon); add(sweep(b.slice(2), [[0.0155, 0.0155], [0.0155, 0.0155]], 12, 6, V(0, 0, 1)), mat.tape);
    add(sweep([V(s * 0.207, 0.868, 0.562), V(s * 0.206, 0.884, 0.6), V(s * 0.204, 0.9, 0.636), V(s * 0.202, 0.93, 0.655)], [[0.0155, 0.019, 2.5], [0.0145, 0.02, 2.6], [0.014, 0.019, 2.6], [0.009, 0.011]], 16), mat.rubber);         // hood
    add(sweep([V(s * 0.206, 0.895, 0.652), V(s * 0.21, 0.85, 0.668), V(s * 0.216, 0.79, 0.655), V(s * 0.22, 0.755, 0.665)], [[0.007, 0.006], [0.0085, 0.0045, 3], [0.008, 0.004, 3], [0.007, 0.004]], 10), mat.carbon);                   // brake lever
  });
  const unit = add(new THREE.BoxGeometry(0.052, 0.012, 0.085), mat.rubber); unit.position.set(0, 0.888, 0.565); unit.rotation.x = -0.25;                                   // bike computer
  // bottles in their cages
  for (const [a, b, m] of [[V(0, 0.475, 0.155), V(0, 0.6, 0.265), mat.light], [V(0, 0.44, -0.004), V(0, 0.585, -0.047), mat.light]]) {
    const d = b.clone().sub(a).normalize(), at = (t, o) => a.clone().addScaledVector(d, t).addScaledVector(V(0, d.z, -d.y).multiplyScalar(d.y > 0.85 ? -1 : 1), o), off = 0.014;
    add(sweep([at(0, off), at(0.002, off), at(0.115, off), at(0.125, off), at(0.14, off), at(0.15, off)], [[0.034, 0.034], [0.036, 0.036], [0.036, 0.036], [0.036, 0.036], [0.03, 0.03], [0.026, 0.026]], 20, 3), m);
    add(sweep([at(0.147, off), at(0.166, off), at(0.17, off), at(0.186, off)], [[0.027, 0.027], [0.027, 0.027], [0.012, 0.012], [0.011, 0.011]], 16, 2), mat.rubber); add(sweep([at(0.03, off), at(0.055, off)], [[0.0385, 0.0385], [0.0385, 0.0385]], 18, 1), mat.carbon); add(sweep([at(0.06, off), at(0.095, off)], [[0.0366, 0.0366], [0.0366, 0.0366]], 20, 1), mat.paint);
  }
  // wheels: tyre, deep rim, spokes, hub, disc
  const wheels = [RW, FW].map((w, rear) => {
    rear = !rear; const g = new THREE.Group(); const ring = (prof, m) => { const o = add(new THREE.LatheGeometry(prof.map(([r, x]) => new THREE.Vector2(r, x)), LS).rotateZ(Math.PI / 2), m, g); return o; };
    const arc = (r, x, R, a0, a1, n) => Array.from({ length: n + 1 }, (_, i) => { const a = a0 + (a1 - a0) * i / n; return [R + Math.cos(a) * r, Math.sin(a) * x]; });
    ring(arc(0.0145, 0.014, 0.3215, -1.05, 1.05, 10), mat.tyre); ring(arc(0.0145, 0.014, 0.3215, -2.3, -1.05, 5), mat.wall); ring(arc(0.0145, 0.014, 0.3215, 1.05, 2.3, 5), mat.wall);
    ring([[0.313, -0.011], [0.306, -0.0138], [0.287, -0.0135], [0.268, -0.0085], [0.2605, 0], [0.268, 0.0085], [0.287, 0.0135], [0.306, 0.0138], [0.313, 0.011]], mat.rim);
    const hub = add(new THREE.LatheGeometry([[0.0085, -0.05], [0.011, -0.038], [0.02, -0.036], [0.02, -0.031], [0.0105, -0.025], [0.0105, 0.025], [0.02, 0.031], [0.02, 0.036], [0.011, 0.038], [0.0085, 0.05]].map(([r, x]) => new THREE.Vector2(r, x)), few(20)).rotateZ(Math.PI / 2), mat.alloy, g);
    const sp = new THREE.InstancedMesh(new THREE.CylinderGeometry(light ? 0.0016 : 0.0011, light ? 0.0016 : 0.0011, 1, light ? 3 : 4, 1, true), none, light ? 12 : 24), m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = V(0, 1, 0);
    sp.userData.m = mat.steel;
    for (let i = 0; i < sp.count; i++) { const a = i / sp.count * 6.28318, s = i & 1 ? 1 : -1, a2 = a + (i & 2 ? 1 : -1) * 0.95, A = V(s * 0.0335, Math.cos(a2) * 0.0185, Math.sin(a2) * 0.0185), B = V(0, Math.cos(a) * 0.263, Math.sin(a) * 0.263), d = B.clone().sub(A), l = d.length(); q.setFromUnitVectors(up, d.normalize()); sp.setMatrixAt(i, m4.compose(A.add(B).multiplyScalar(0.5), q, V(1, l, 1))); }
    g.add(sp);
    // the disc (left), with holes
    { const sh = new THREE.Shape(); sh.absarc(0, 0, rear ? 0.07 : 0.08, 0, 6.2832); const h = new THREE.Path(); h.absarc(0, 0, rear ? 0.054 : 0.064, 0, 6.2832, true); sh.holes.push(h); const d = add(new THREE.ExtrudeGeometry(sh, { depth: 0.0018, bevelEnabled: false, curveSegments: light ? 14 : 40 }).rotateY(Math.PI / 2), mat.steel, g); d.position.x = 0.042; for (let i = 0; i < 6; i++) { const a = i * 1.0472; tube(V(0.043, Math.cos(a) * 0.02, Math.sin(a) * 0.02), V(0.043, Math.cos(a + 0.4) * (rear ? 0.056 : 0.066), Math.sin(a + 0.4) * (rear ? 0.056 : 0.066)), 0.0028, mat.alloy, g); } }
    if (rear) for (let i = light ? 2 : 0; i < 11; i += light ? 4 : 1) {           // the cassette
      const r = 0.024 + i * 0.0034 + i * i * 0.00004, n = light ? 9 : 11 + i * 2, sh = new THREE.Shape(); for (let k = 0; k < n * 2; k++) { const a = k / (n * 2) * 6.28318, R = r + (k & 1 ? 0.0024 : -0.0014); k ? sh.lineTo(Math.cos(a) * R, Math.sin(a) * R) : sh.moveTo(Math.cos(a) * R, Math.sin(a) * R); }
      const c = add(new THREE.ExtrudeGeometry(sh, { depth: 0.0016, bevelEnabled: false }).rotateY(Math.PI / 2), i % 2 ? mat.steel : mat.alloy, g); c.position.x = -0.054 + i * 0.0037 - 0.0;
    }
    return g;
  });
  for (const [x, y, z] of [[0.052, 0.375, -0.352], [0.052, 0.385, 0.53]]) add(new THREE.BoxGeometry(0.022, 0.03, 0.05), mat.rubber).position.set(x, y, z);                 // brake calipers
  // cranks, chainrings, pedals (right side is -x: forward is +z)
  const cr = new THREE.Group();
  for (const [r, n, x] of [[0.1025, light ? 14 : 50, -0.047], [0.0745, light ? 10 : 36, -0.0405]]) {
    const sh = new THREE.Shape(); for (let k = 0; k < n * 2; k++) { const a = k / (n * 2) * 6.28318, R = r + (k & 1 ? 0.0022 : -0.0022); k ? sh.lineTo(Math.cos(a) * R, Math.sin(a) * R) : sh.moveTo(Math.cos(a) * R, Math.sin(a) * R); }
    const h = new THREE.Path(); h.absarc(0, 0, r - 0.014, 0, 6.2832, true); sh.holes.push(h); add(new THREE.ExtrudeGeometry(sh, { depth: 0.003, bevelEnabled: false }).rotateY(Math.PI / 2), mat.alloy, cr).position.x = x;
  }
  for (let i = 0; i < 4; i++) { const a = 0.6 + i * 1.5708; add(sweep([V(-0.05, 0, 0), V(-0.05, Math.cos(a) * 0.092, Math.sin(a) * 0.092)], [[0.005, 0.02], [0.004, 0.011]], 10, 2), mat.carbon, cr); }
  const pedals = [1, -1].map(s => {                                                     // s 1: right foot (-x), at the top when the angle is 0
    const x = -s; add(sweep([V(x * 0.05, 0, 0), V(x * 0.064, s * CR * 0.5, 0), V(x * 0.068, s * CR, 0)], [[0.011, 0.018, 2.6], [0.008, 0.0135, 2.6], [0.008, 0.013]], 14, 5), mat.carbon, cr);
    const p = new THREE.Group(); tube(V(0, 0, 0), V(x * 0.055, 0, 0), 0.005, mat.steel, p); add(sweep([V(x * 0.055, 0, -0.045), V(x * 0.055, 0.001, 0), V(x * 0.055, 0, 0.035)], [[0.02, 0.005], [0.032, 0.008], [0.017, 0.006]], 12, 4), mat.carbon, p); return p;
  });
  // chain (upper and lower run), rear derailleur
  { const X = -0.044, up = [V(X, BB.y + 0.1025, 0), V(X + 0.004, RW.y + 0.045, RW.z)], jw = V(X + 0.002, 0.262, -0.392), lo = V(X + 0.002, 0.196, -0.352);
    const ch = mat.chain; add(sweep(up, [[0.0032, 0.0045], [0.0032, 0.0045]], 6, 1), ch); add(sweep([V(X, BB.y - 0.1025, 0), lo.clone().add(V(0, -0.02, 0))], [[0.0032, 0.0045], [0.0032, 0.0045]], 6, 1), ch);
    for (const j of [jw, lo]) add(new THREE.CylinderGeometry(0.02, 0.02, 0.005, 14).rotateZ(Math.PI / 2), mat.alloy).position.copy(j); add(sweep([jw.clone().add(V(-0.007, 0.012, 0)), lo.clone().add(V(-0.007, -0.01, 0))], [[0.003, 0.014], [0.003, 0.012]], 10, 3), mat.carbon); add(sweep([V(-0.066, 0.322, -0.41), V(-0.074, 0.285, -0.418), jw.clone().add(V(-0.018, 0, 0))], [[0.008, 0.013], [0.012, 0.018], [0.01, 0.014]], 12), mat.carbon); }

  const jh = n => V(...joints[n + '____head']);
  // shoes: a sole, a smooth upper, a dial, in the frame of the foot at rest (ball at the origin, forward +z)
  const shoe = ['L', 'R'].map(sd => {
    const g = new THREE.Group(), s = sd === 'L' ? 1 : -1;
    const P = [[-0.205, 0.028, 0.0, 0.017, 0.024], [-0.2, 0.034, 0.0, 0.028, 0.036], [-0.165, 0.046, 0, 0.0335, 0.05], [-0.13, 0.048, 0, 0.033, 0.053], [-0.085, 0.041, 0.002, 0.034, 0.045], [-0.03, 0.03, 0.004, 0.043, 0.034], [0.01, 0.024, 0.003, 0.046, 0.027], [0.045, 0.02, -0.002, 0.041, 0.022], [0.075, 0.017, -0.006, 0.028, 0.017], [0.088, 0.016, -0.008, 0.012, 0.01]];
    add(sweep(P.map(p => V(-s * p[2], p[1], p[0])), P.map(p => [p[3], p[4], 2.3]), 24, 5), mat.light, g);
    add(sweep(P.map(p => V(-s * p[2], 0.001, p[0])), P.map(p => [p[3] * 1.03, 0.0075, 3.5]), 16, 4), mat.rubber, g); add(new THREE.BoxGeometry(0.036, 0.012, 0.06), mat.rubber, g).position.set(0, -0.009, -0.005);
    const dial = add(new THREE.CylinderGeometry(0.011, 0.012, 0.007, 16), mat.rubber, g); dial.position.set(s * 0.02, 0.073, -0.05); dial.rotation.set(0.5, 0, -s * 0.5);
    add(sweep([V(0, 0.092, -0.158), V(0, 0.1, -0.16)], [[0.036, 0.046], [0.0345, 0.0445]], 20, 2), mat.rubber, g); return g;
  });

  const hd = new THREE.Group();
  {   // the helmet: a shell with ribs and dark channels front to back, drawn on an egg a little larger than the head
    const c = jh('head').clone().add(V(0, 0.09, 0.052)), nu = light ? 36 : 120, nv = light ? 20 : 64, pos = [], cl = [], rm = [], idx = [], cm = C(LIGHT), ck = C(0x050506), cc = new THREE.Color(), ss = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * (3 - 2 * x); };
    for (let i = 0; i <= nv; i++) for (let j = 0; j <= nu; j++) {
      const th = i / nv, ph = j / nu * 6.28318, x0 = Math.sin(ph), z0 = Math.cos(ph), front = z0 > 0 ? z0 : 0, rear = z0 < 0 ? -z0 : 0, low = 1.62 - 0.12 * front + 0.12 * rear + 0.13 * x0 * x0, a = th * low;
      const X = Math.sin(a) * x0, Yy = Math.cos(a), Z = Math.sin(a) * z0; let r = 1 + 0.02 * rear * a;
      // channels: five over the top, running front to back, open between ribs; gone near the rim
      const s = X / 0.86, ch = [-0.6, -0.2, 0.2, 0.6].reduce((m, k) => Math.max(m, 1 - ss(0.045, 0.115, Math.abs(s - k * (1 - 0.12 * Math.abs(Z))))), 0), br = 1 - (1 - ss(0.0, 0.06, Math.abs(Z + 0.02))) * 0.9, bw = 1 - (1 - ss(0.0, 0.05, Math.abs(Z + 0.62))) * 0.9;
      const hole = ch * br * bw * (1 - ss(0.72, 0.86, a / low)) * ss(0.1, 0.3, Yy); r -= 0.1 * hole; if (th > 0.985) r -= 0.05;
      pos.push(c.x + X * 0.104 * r, c.y + Yy * 0.122 * r, c.z - 0.012 + Z * (Z < 0 ? 0.148 : 0.136) * r); cc.copy(cm).lerp(ck, ss(0.3, 0.75, hole)); cl.push(cc.r, cc.g, cc.b); rm.push(0.34, 0, 0, Math.abs(a / low - 0.93) < 0.03 ? -1 : 0);
      if (i < nv && j < nu) { const o = i * (nu + 1) + j, d = nu + 1; idx.push(o, o + d, o + 1, o + 1, o + d, o + d + 1); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(cl, 3)); g.setAttribute('rm', new THREE.Float32BufferAttribute(rm, 4)); g.setIndex(idx); g.computeVertexNormals();
    add(g, mat.helmet, hd);
    mirror(s => { const e = V(c.x + s * 0.088, c.y - 0.075, c.z - 0.045), k = V(c.x + s * 0.012, c.y - 0.226, c.z + 0.03); add(sweep([V(c.x + s * 0.094, c.y - 0.005, c.z + 0.03), V(c.x + s * 0.086, c.y - 0.1, c.z + 0.0), k], [[0.0012, 0.007], [0.0012, 0.007]], 6, 5), mat.rubber, hd); add(sweep([V(c.x + s * 0.09, c.y - 0.012, c.z - 0.07), V(c.x + s * 0.086, c.y - 0.1, c.z + 0.0)], [[0.0012, 0.006], [0.0012, 0.006]], 6, 3), mat.rubber, hd); });
    // glasses
    const gl = add(new THREE.SphereGeometry(0.085, few(40), few(10), Math.PI * 0.5 - 0.95, 1.9, 1.38, 0.4), mat.glass, hd); gl.position.set(c.x, c.y - 0.048, c.z + 0.012); gl.scale.set(0.92, 1, 0.98);
    mirror(s => add(sweep([V(c.x + s * 0.074, c.y - 0.03, c.z + 0.045), V(c.x + s * 0.087, c.y - 0.032, c.z - 0.02)], [[0.0018, 0.004], [0.0015, 0.003]], 6, 2), mat.rubber, hd));
  }

  return { frame: flat(bike), crank: flat(cr), wheels: wheels.map(flat), wheelAt: [RW, FW], pedals: pedals.map(flat), shoes: shoe.map(flat), helmet: flat(hd) };
}

export function makeRider(THREE, kit, { jersey = 0xd8261c, bike = 0xd8261c } = {}) {
  const V = (x, y, z) => new THREE.Vector3(x, y, z), C = c => new THREE.Color(c), root = new THREE.Group(), G = new THREE.Group(), J = kit.J, BB = V(0, BBY, 0); root.add(G);
  const cMain = { value: C(jersey) }, cBike = { value: C(bike) };
  // a soft dark patch under the wheels: the sun's shadow is too coarse for thin tyres, and there is none at all under cloud
  const patch = new THREE.Mesh(PATCH.geo(THREE), PATCH.mat(THREE)); patch.position.y = 0.014; patch.renderOrder = 1; root.add(patch);
  const hard = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide });
  hard.onBeforeCompile = s => {
    s.uniforms.cMain = cMain; s.uniforms.cBike = cBike;
    s.vertexShader = 'attribute vec4 rm; varying vec4 vRm;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vRm = rm;');
    s.fragmentShader = 'uniform vec3 cMain, cBike; varying vec4 vRm;\n' + s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n if (vRm.w < -0.5) diffuseColor.rgb = cMain; else if (vRm.w > 0.5) diffuseColor.rgb = cBike;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vRm.x;').replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vRm.y;').replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vColor.rgb * vRm.z;');
  };
  const put3 = (geo, parent = G) => { const o = new THREE.Mesh(geo, hard); o.castShadow = o.receiveShadow = true; parent.add(o); return o; };
  put3(kit.frame); const cr = put3(kit.crank); cr.position.copy(BB);
  const wheels = kit.wheels.map((g, i) => { const w = put3(g); w.position.copy(kit.wheelAt[i]); return w; });
  const pedals = kit.pedals.map((g, i) => { const p = put3(g, cr); p.position.set((i ? 1 : -1) * 0.068, (i ? -1 : 1) * CR, 0); return p; });
  const shoe = kit.shoes.map(g => { const o = put3(g); o.matrixAutoUpdate = false; return o; }), hd = put3(kit.helmet); hd.matrixAutoUpdate = false;
  /* the body: bones in the rider's own space (exact far from the world's origin too), set straight from the pose */
  const jh = n => J[n + '____head'], bones = kit.bones.map(n => { const b = new THREE.Bone(); b.name = n; b.matrixWorld = b.matrix; return b; }), B = {}; kit.bones.forEach((n, i) => { B[n] = bones[i]; });
  const U = { cMain, cDark: { value: C(DARK) }, cLight: { value: C(LIGHT) }, uSkin: { value: kit.skin }, uHip: { value: jh('root').y } };
  const body = new THREE.MeshStandardMaterial({ roughness: 0.7 });
  body.onBeforeCompile = s => {
    Object.assign(s.uniforms, U);
    s.vertexShader = 'attribute vec3 rest; attribute vec4 cloth; varying vec3 vR; varying vec4 vC; varying vec2 vS;\n' + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n vR = rest; vC = cloth; vS = uv;');
    s.fragmentShader = `uniform vec3 cMain, cDark, cLight; uniform sampler2D uSkin; uniform float uHip; varying vec3 vR; varying vec4 vC; varying vec2 vS; float cloR, cloH;
      float h2(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + 1.), f.x), f.y); }
      float band(float x, float a, float w) { float f = fwidth(x) + 1e-5; return smoothstep(w + f, w - f, abs(x - a)); }
      float over(float x, float a) { float f = fwidth(x) + 1e-5; return smoothstep(a - f, a + f, x); }\n` + s.fragmentShader
      .replace('#include <map_fragment>', `
        vec3 skin = texture2D(uSkin, vS).rgb; float y = vR.y - uHip, ax = abs(vR.x), armA = vC.x, legA = vC.y, headA = vC.z, isArm = max(over(ax, 0.172) * over(vR.y, uHip + 0.17), over(ax, 0.3)), back = 1. - step(0., vR.z + 0.02);
        cloR = 0.62; cloH = 0.; vec3 c = skin;
        float jers = (1. - over(armA, 0.72)) * (1. - over(vR.y, uHip + ${(jh('neck01').y + 0.045 - jh('root').y).toFixed(3)})) , bib = 1. - over(legA, 0.8);
        float hem = -0.012 - 0.05 * smoothstep(0.05, -0.1, vR.z), isBib = (1. - over(y, hem)) * (1. - isArm);
        // the jersey: main colour, a light band round the chest with a dark one in it, darker sides and shoulders, zip, three pockets
        vec3 j = cMain; float side = over(ax + 0.02 * sin(y * 9.), 0.142) * (1. - isArm); j = mix(j, cDark, side * (1. - over(y, 0.36)));
        float cy = y + 0.03 - ax * 0.22; j = mix(j, cLight, band(cy, 0.33, 0.034) * (1. - isArm)); j = mix(j, cDark, band(cy, 0.33, 0.007) * (1. - isArm));
        j = mix(j, cDark, max(band(armA, 0.7, 0.022), 0.)); j = mix(j, cLight, band(armA, 0.655, 0.008));
        j = mix(j, cDark, over(vR.y, uHip + 0.572) * 0.9);        // the collar
        float pk = back * (1. - isArm) * (1. - over(ax, 0.128)); float seam = max(band(ax, 0.045, 0.0013) * over(y, 0.045) * (1. - over(y, 0.17)), band(y, 0.17 - 0.012 * step(0.045, ax), 0.0022)) * pk; j *= 1. - 0.5 * seam;
        j = mix(j, cDark, band(y, hem + 0.008, 0.008));
        // the bib shorts: black, a colour band at the hem
        vec3 b = cDark * 0.75; b = mix(b, cMain, band(legA, 0.755, 0.035)); b = mix(b, cLight, band(legA, 0.712, 0.006));
        float cl = mix(jers, bib, isBib); c = mix(c, mix(j, b, isBib), cl); 
        float sock = over(legA, 1.7); c = mix(c, cLight * 0.95, sock); c = mix(c, cMain, band(legA, 1.735, 0.012)); 
        float hair = over(headA, 0.5) * over(vR.y, uHip + 0.655) * smoothstep(0.012, 0.0, vR.z - 0.012 - (vR.y - uHip - 0.72) * 0.25); c = mix(c, vec3(0.035, 0.022, 0.014) * (0.7 + 0.6 * h2(floor(vS * vec2(700., 90.)))), hair * 0.93);
        float glove = over(armA, 2.0) * (1. - over(armA, 2.42)); c = mix(c, cDark, glove);
        float fab = max(max(cl, sock), glove); cloR = mix(0.52, mix(0.72, 0.5, isBib), fab);
        // fine folds: across the lower back and the armpits of the jersey, hardly any in the shorts
        vec2 q = vec2(vR.x * 9. + y * 5., y * 46. + n2(vR.xy * 14.) * 3.); cloH = fab * (1. - isBib * 0.8) * (n2(q) * 0.0026 + n2(q * 2.3) * 0.0011) * mix(0.45, 1., back) * clamp(1.4 - fwidth(q.y) * 1.6, 0., 1.) + seam * -0.001;
        diffuseColor.rgb = c;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = cloR;')
      .replace('#include <normal_fragment_maps>', `{ vec3 dx = dFdx(vViewPosition), dy = dFdy(vViewPosition), r1 = cross(dy, normal), r2 = cross(normal, dx); float det = dot(dx, r1); vec3 gr = sign(det) * (dFdx(cloH) * r1 + dFdy(cloH) * r2); vec3 nn = normalize(abs(det) * normal + gr); if (abs(det) > 1e-12) normal = nn; }`);
  };
  const mesh = new THREE.SkinnedMesh(kit.body, body); mesh.frustumCulled = false; mesh.castShadow = mesh.receiveShadow = true; G.add(mesh);
  mesh.bind(new THREE.Skeleton(bones, bones.map(() => new THREE.Matrix4())), new THREE.Matrix4()); mesh.bindMode = 'detached';

  // a bone's place: turned by q, its rest head put at p
  const Q = () => new THREE.Quaternion(), one = V(1, 1, 1), put = (n, q, p) => { const b = B[n]; b.userData.q = q.clone(); b.userData.p = p.clone(); b.matrix.compose(p.clone().sub(jh(n).clone().applyQuaternion(q)), q, one); return b; };
  const via = (n, x) => x.clone().applyMatrix4(B[n].matrix);             // where a rest point goes with bone n
  const frame = (d, pole) => { const y = d.clone().normalize(), z = pole.clone().addScaledVector(y, -pole.dot(y)).normalize(), x = V().crossVectors(y, z); return Q().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z)); };
  const turn = (d0, p0, d1, p1) => frame(d1, p1).multiply(frame(d0, p0).invert());
  const rx = a => Q().setFromAxisAngle(V(1, 0, 0), a);
  const hipM = jh('upperleg01.L').clone().add(jh('upperleg01.R')).multiplyScalar(0.5);
  const HIP = V(0, 1.062, -0.205);
  const ik = (a, c, l1, l2, pole) => { const d = c.clone().sub(a), L = Math.min(d.length(), (l1 + l2) * 0.9995); d.normalize(); const p = pole.clone().addScaledVector(d, -pole.dot(d)).normalize(), ca = (l1 * l1 + L * L - l2 * l2) / (2 * l1 * L), sa = Math.sqrt(Math.max(0, 1 - ca * ca)); return a.clone().addScaledVector(d, l1 * ca).addScaledVector(p, l1 * sa); };
  const seg = {}; for (const s of ['L', 'R']) { const d = (a, b) => jh(a + '.' + s).distanceTo(jh(b + '.' + s)); seg[s] = { th: d('upperleg01', 'lowerleg01'), sh: d('lowerleg01', 'foot'), ua: d('upperarm01', 'lowerarm01'), fa: d('lowerarm01', 'wrist') }; }
  const restPole = (a, b, c) => { const d = c.clone().sub(a).normalize(), v = b.clone().sub(a); return v.addScaledVector(d, -v.dot(d)).normalize(); };

  // how far each part of the back leans (from upright): on the hoods, and down in the drops
  const LEAN = { root: [0.8, 0.95], spine05: [0.94, 1.15], spine04: [1.07, 1.31], spine03: [1.16, 1.42], spine02: [1.17, 1.44], spine01: [1.08, 1.33], neck01: [0.75, 0.92], neck02: [0.42, 0.52], head: [0.1, 0.13] }, lean = {};
  // where the wrist goes: behind the hood, or behind the hook of the bar; on the way there a little up and out, round the bar
  const mix = (a, b) => a + (b - a) * low, HAND = s => { const o = Math.sin(Math.PI * low); return V(s * (mix(0.226, 0.224) + 0.035 * o), mix(0.925, 0.79) + 0.02 * o, mix(0.507, 0.482) - 0.03 * o); };
  let crank = 0, roll = 0, low = 0;
  function pose() {
    for (const n in LEAN) lean[n] = mix(...LEAN[n]);
    const t = crank, rock = Math.sin(t) * 0.02, sway = Math.sin(t) * 0.006;
    const tilt = Q().setFromAxisAngle(V(0, 0, 1), rock), q0 = tilt.clone().multiply(rx(lean.root)), hip = HIP.clone().add(V(sway, 0, 0)), rootP = hip.clone().add(jh('root').clone().sub(hipM).applyQuaternion(q0));
    put('root', q0, rootP); let pr = 'root';
    for (const n of ['spine05', 'spine04', 'spine03', 'spine02', 'spine01', 'neck01', 'neck02', 'head']) { const f = { spine05: 0.7, spine04: 0.4, spine03: 0.1 }[n] || 0; put(n, Q().setFromAxisAngle(V(0, 0, 1), rock * f).multiply(rx(lean[n])), via(pr, jh(n))); pr = n; }
    hd.matrix.copy(B.head.matrix);
    for (const [k, sd] of ['R', 'L'].entries()) {
      const s = sd === 'L' ? 1 : -1, n = x => x + '.' + sd, L = seg[sd];
      // shoulder girdle, reaching forward a little; upper arm and forearm by two-bone IK, elbow out and down
      const cq = Q().setFromAxisAngle(V(0, 1, 0), -s * 0.2).multiply(B.spine01.userData.q); put(n('clavicle'), cq, via('spine01', jh(n('clavicle')))); put(n('shoulder01'), cq, via(n('clavicle'), jh(n('shoulder01'))));
      const S = via(n('shoulder01'), jh(n('upperarm01'))), Wp = HAND(s), pole = V(s * 0.38, -0.9, -0.2), E = ik(S, Wp, L.ua, L.fa, pole), W2 = E.clone().add(Wp.clone().sub(E).setLength(L.fa));
      const rp = restPole(jh(n('upperarm01')), jh(n('lowerarm01')), jh(n('wrist'))), np = restPole(S, E, W2);
      put(n('upperarm01'), turn(jh(n('lowerarm01')).clone().sub(jh(n('upperarm01'))), rp, E.clone().sub(S), np), S);
      const fr = jh(n('wrist')).clone().sub(jh(n('lowerarm01'))), fq = turn(fr, rp, W2.clone().sub(E), np); put(n('lowerarm01'), fq, E);
      // the hand: pointing along the hood, palm in and down, fingers bent round it
      const f3 = jh(n('finger3-1')), wr = jh(n('wrist')), hf = f3.clone().sub(wr), across = jh(n('finger2-1')).clone().sub(jh(n('finger5-1'))), hq = turn(hf, across, V(-s * 0.05, mix(-0.03, -0.12), 1), V(-s * mix(0.42, 0.12), 1, mix(0.1, 0.25)));      // (index finger's side up)
      const mid = fq.clone().slerp(hq, 0.5), fd = W2.clone().sub(E).normalize(), md = fr.clone().normalize().applyQuaternion(mid), fix = Q().setFromUnitVectors(md, fd); put(n('lowerarm02'), fix.multiply(mid), via(n('lowerarm01'), jh(n('lowerarm02'))));
      put(n('wrist'), hq, W2);
      const ax = across.clone().applyQuaternion(hq).normalize();             // the knuckles' line: fingers bend about it, toward the palm
      for (let f = 2; f <= 5; f++) { let p = n('wrist'), a = 0; for (let i = 1; i <= 3; i++) { a += f === 2 ? [mix(0.35, 0.8), mix(0.45, 0.9), mix(0.3, 0.55)][i - 1] : [0.75, 0.85, 0.5][i - 1]; a -= 0.22 * Math.sin(Math.PI * low); const m = 'finger' + f + '-' + i + '.' + sd; put(m, Q().setFromAxisAngle(ax, -s * a).multiply(hq), via(p, jh(m))); p = m; } }
      { let p = n('wrist'); for (let i = 1; i <= 3; i++) { const m = 'finger1-' + i + '.' + sd; put(m, Q().setFromAxisAngle(V(0, 0, 1), s * 0.25).multiply(Q().setFromAxisAngle(ax, -s * 0.18 * i)).multiply(hq), via(p, jh(m))); p = m; } }
      // the leg: pedal, foot (heel a little up, more behind), knee forward
      const u = t + k * Math.PI, sp = V(s * 0.122, BB.y + CR * Math.cos(u), CR * Math.sin(u)), pitch = 0.2 + 0.16 * Math.sin(u - 2.2), fq2 = Q().setFromAxisAngle(V(0, 1, 0), s * 0.06).multiply(rx(pitch));
      shoe[sd === 'L' ? 0 : 1].matrix.compose(sp.clone().add(V(0, 0.022, 0)), fq2, one); pedals[k].rotation.x = pitch * 0.9 - t;
      const ank = sp.clone().add(V(0, 0.022, 0)).add(V(0, 0.094, -0.142).applyQuaternion(fq2)), H = via('root', jh(n('upperleg01'))), K = ik(H, ank, L.th, L.sh, V(s * 0.03, 0.25, 1));
      const kp = V(0, 0, 1); put(n('upperleg01'), turn(jh(n('lowerleg01')).clone().sub(jh(n('upperleg01'))), kp, K.clone().sub(H), restPole(H, K, ank)), H); put(n('lowerleg01'), turn(jh(n('foot')).clone().sub(jh(n('lowerleg01'))), kp, ank.clone().sub(K), restPole(H, K, ank)), K); put(n('foot'), fq2, ank);
    }
    cr.rotation.x = t; wheels.forEach(w => { w.rotation.x = roll; });
  }
  pose();
  for (const m of [hard, body, patch.material]) m.userData.keep = true;      // (freed by dispose, not by whoever clears the scene)
  return {
    group: root, mats: [hard, body, patch.material],
    pedal(a, w = a * 2.6) { crank = a; roll = w; pose(); },
    drops(k) { low = k; },                                               // 0 on the hoods, 1 down in the drops (shown by the next pedal())
    lean(a) { G.rotation.z = a; },                                       // (about the line where the tyres stand)
    colours(j, b) { cMain.value.set(j); cBike.value.set(b); },
    // (a little later: a change of the detail level may still be waiting for these materials to compile)
    dispose() { setTimeout(() => { mesh.skeleton.dispose(); hard.dispose(); body.dispose(); patch.material.dispose(); }, 20000); }
  };
}
/* When a rider goes down into the drops, by itself: hard effort (from the FTP, held for a few seconds) or a fast descent. Up
   again only once it has clearly eased, and never more often than every 10 s, so the hands do not wander with every watt.
   step(dt, watts, ftp, speed m/s) returns whether the rider is down */
export function dropsRule() {
  let w = 0, down = false, held = 0, since = 1e9;
  return (dt, watts, ftp, v) => {
    dt = Math.min(dt, 1); w += ((watts || 0) - w) * Math.min(1, dt / 3); since += dt;
    const want = down ? w > ftp * 0.88 || v > 10.5 : (w > ftp * 1.0 || v > 12.5) && v > 1.5;
    held = want === down ? 0 : held + dt;
    if (held > (down ? 5 : 2) && since > 10) { down = want; held = since = 0; }
    return down;
  };
}
// the way there and back: a good second, starting and ending softly
export const dropsMove = (k, down, dt) => { k = Math.max(0, Math.min(1, k + (down ? 1 : -1) * dt / 1.3)); return [k, k * k * (3 - 2 * k)]; };
const PATCH = {
  g: null, t: null,
  geo(THREE) { if (!this.g) { this.g = new THREE.PlaneGeometry(0.7, 1.75).rotateX(-Math.PI / 2).translate(0, 0, 0.09); this.g.userData.keep = true; } return this.g; },
  mat(THREE) {
    if (!this.t) { const c = document.createElement('canvas'); c.width = 64; c.height = 128; const g = c.getContext('2d'); g.setTransform(32, 0, 0, 64, 32, 64); const r = g.createRadialGradient(0, 0, 0, 0, 0, 1); for (const [p, a] of [[0, 0.62], [0.3, 0.42], [0.65, 0.12], [1, 0]]) r.addColorStop(p, `rgba(0,0,0,${a})`); g.fillStyle = r; g.fillRect(-1, -1, 2, 2); this.t = new THREE.CanvasTexture(c); }
    return new THREE.MeshBasicMaterial({ map: this.t, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
  }
};
