// Parked cars: a few along the side streets of the villages and in the car parks the map has, never on the road you
// ride. Invented, so kept sparse: about one car per 40 m of built-up side street, a third of the bays in a car park.
// Built in 600 m squares near the rider and taken down again behind him.
import * as THREE from 'three';
import { STYLES, PAINTS, buildStyle, materials } from './traffic.js';

export function init(ctx) {
  const { scene, real, COURSE_INFO, nearRoad, meshH, st, at, mkPose, rnd } = ctx;
  if (!real || COURSE_INFO.vintage || COURSE_INFO.drive === 'left') return;
  // where the cars stand, from the map; worked out again when a fuller map goes into the ride (ghr-world)
  const plan = () => {
  const osm = real.osm || {};
  const B = osm.buildings || [];
  // where the houses are (50 m cells), so cars stand only in the villages
  const homes = new Set(), hk = (x, z) => Math.floor(x / 50) * 8192 + Math.floor(z / 50);
  for (const b of B) homes.add(hk(b[0], b[1]));
  const village = (x, z) => { let n = 0; for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) if (homes.has(hk(x + a * 50, z + c * 50))) n++; return n >= 3; };
  // houses, so a car never stands in one (3 m cells)
  const occ = new Set(), ok = (x, z) => !occ.has((Math.floor(x / 3) + 8192) * 16384 + Math.floor(z / 3) + 8192);
  for (const [x, z, w, d, a] of B) {
    const c = Math.cos(a), sn = Math.sin(a);
    for (let u = -w / 2 - 1; u <= w / 2 + 1; u += 1.5) for (let v = -d / 2 - 1; v <= d / 2 + 1; v += 1.5) occ.add((Math.floor((x + u * c - v * sn) / 3) + 8192) * 16384 + Math.floor((z + u * sn + v * c) / 3) + 8192);
  }
  const cars = [];                                       // [x, y, z, heading, style, paint]
  const clearOfRoute = (x, z) => { const r = nearRoad(x, z); return !r || r.d > 9; };
  // side streets: at the kerb, now one side, now the other, never within 18 m of the junction
  for (const [w, gravel, f] of osm.side || []) {
    if (gravel || w < 4.5) continue;
    const n = f.length / 3;
    for (let k = 6; k < n - 3; k += 2) {
      if (rnd() > 0.09) continue;
      const x = f[k * 3], y = f[k * 3 + 1], z = f[k * 3 + 2];
      let tx = f[k * 3 + 3] - f[k * 3 - 3], tz = f[k * 3 + 5] - f[k * 3 - 1]; const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const sd = rnd() < 0.5 ? 1 : -1, off = w / 2 - 0.75, cx = x + tz * sd * off, cz = z - tx * sd * off;
      if (!village(cx, cz) || !clearOfRoute(cx, cz) || !ok(cx + tx * 2, cz + tz * 2) || !ok(cx - tx * 2, cz - tz * 2)) continue;
      cars.push([cx, y + 0.02, cz, sd > 0 ? Math.atan2(-tx, -tz) : Math.atan2(tx, tz), Math.floor(rnd() * 3), Math.floor(rnd() * PAINTS.length)]);     // the kerb on its right
      k += 3;                                            // room for the car
    }
  }
  // car parks: bays 2.5 by 5 m along the car park's longest side, about a third taken
  for (const [loose, ...c] of osm.parking || []) {
    if (loose) continue;
    const n = c.length / 2; if (n < 3) continue;
    let bx = 1, bz = 0, best = 0;
    for (let a = 0; a < n; a++) { const b = (a + 1) % n, dx = c[b * 2] - c[a * 2], dz = c[b * 2 + 1] - c[a * 2 + 1], l = Math.hypot(dx, dz); if (l > best) { best = l; bx = dx / l; bz = dz / l; } }
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (let a = 0; a < n; a++) { const u = c[a * 2] * bx + c[a * 2 + 1] * bz, v = -c[a * 2] * bz + c[a * 2 + 1] * bx; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
    if ((u1 - u0) * (v1 - v0) > 40000) continue;
    const inside = (x, z) => { let r = false; for (let a = 0, b = n - 1; a < n; b = a++) { const xa = c[a * 2], za = c[a * 2 + 1], xb = c[b * 2], zb = c[b * 2 + 1]; if ((za > z) !== (zb > z) && x < (xb - xa) * (z - za) / (zb - za) + xa) r = !r; } return r; };
    for (let v = v0 + 3; v < v1 - 2.5; v += 12) for (const row of [0, 5.4]) for (let u = u0 + 1.8; u < u1 - 1.5; u += 2.55) {
      if (rnd() > 0.33) continue;
      const vv = v + row, x = u * bx - vv * bz, z = u * bz + vv * bx;
      if (!inside(x, z) || !inside(x + bz * 2.4, z - bx * 2.4) || !inside(x - bz * 2.4, z + bx * 2.4) || !ok(x, z) || !clearOfRoute(x, z)) continue;
      const nose = Math.atan2(-bz, bx) + (row ? 0 : Math.PI) + (rnd() < 0.2 ? Math.PI : 0);     // across the bay, nose to the lane between the rows mostly
      cars.push([x, meshH(x, z) + 0.02, z, nose, Math.floor(rnd() * 3), Math.floor(rnd() * PAINTS.length)]);
    }
  }
  return cars;
  };
  const cars0 = plan();
  st.parked = cars0.length; st.parkedAt = cars0.map(c => [c[0], c[2]]);

  const styles = Object.values(STYLES).map(buildStyle), mats = materials();
  mats.head = new THREE.MeshStandardMaterial({ color: 0xd8d6d0, roughness: 0.2 });          // parked: lights off
  mats.tail = new THREE.MeshStandardMaterial({ color: 0x6a0e0c, roughness: 0.3 });
  const paint = new THREE.MeshPhysicalMaterial({ color: 0xffffff, metalness: 0.5, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1 });
  const BOX = 600, sort = cars => {
    const cells = new Map();
    for (const car of cars) {
      const k = Math.floor(car[0] / BOX) + ',' + Math.floor(car[2] / BOX);
      (cells.get(k) || cells.set(k, { cx: (Math.floor(car[0] / BOX) + 0.5) * BOX, cz: (Math.floor(car[2] / BOX) + 0.5) * BOX, cars: [], g: null }).get(k)).cars.push(car);
    }
    return cells;
  };
  let cells = sort(cars0);
  const drop = c => { if (c.g) { scene.remove(c.g); c.g.traverse(o => { if (o.isInstancedMesh) o.dispose(); }); c.g = null; } };
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), col = new THREE.Color();
  const build = cell => {
    const g = new THREE.Group();
    styles.forEach((parts, si) => {
      const mine = cell.cars.filter(c => c[4] === si); if (!mine.length) return;
      for (const [name, geo] of Object.entries(parts)) {
        const m = new THREE.InstancedMesh(geo, name === 'body' ? paint : mats[name], mine.length);
        mine.forEach((c, i) => {
          m.setMatrixAt(i, m4.compose(p.set(c[0], c[1], c[2]), q.setFromAxisAngle(up, c[3]), one));
          if (name === 'body') m.setColorAt(i, col.setHex(PAINTS[c[5]]));
        });
        m.castShadow = name === 'body'; m.receiveShadow = true;
        m.computeBoundingSphere(); g.add(m);
      }
    });
    scene.add(g); return g;
  };
  const pose = mkPose(); let t = 0;
  const hook = dt => {
    t -= dt; if (t > 0) return; t = 0.5;
    at(st.s, pose);
    let built = false;
    for (const c of cells.values()) {
      const d = Math.hypot(c.cx - pose.p.x, c.cz - pose.p.z);
      if (d < 900 && !c.g && !built) { c.g = build(c); built = true; }
      else if (d > 1400 && c.g) drop(c);
    }
  };
  // a fuller map in the ride: the squares near the rider keep their cars (nothing changes in view), the rest take the new ones
  addEventListener('ghr-world', () => {
    const next = sort(plan()), cur = cells; at(st.s, pose);
    for (const [k, c] of cur) if (Math.hypot(c.cx - pose.p.x, c.cz - pose.p.z) < 1000) next.set(k, c); else drop(c);
    cells = next;
    let n = 0; const where = []; for (const c of cells.values()) { n += c.cars.length; for (const car of c.cars) where.push([car[0], car[2]]); }
    st.parked = n; st.parkedAt = where;
  });
  return hook;
}
