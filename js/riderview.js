// The view from behind: you see yourself riding. View > "View: …" or the V key switches between the handlebar (the usual
// one) and behind, at once, in the running ride. The camera runs along the road itself a few metres behind you, so
// it is never inside a house or a tree, and comes closer in tight bends. Rider and bike: js/rider.js, loaded on first use.
import { choiceMenu } from './hovermenu.js';
import { loadRider, makeRider, dropsRule, dropsMove } from './rider.js';

const K = k => 'golden-hour-ride-' + k;
export const JERSEYS = [['red', 'Red', 0xd8261c], ['blue', 'Blue', 0x1f6fd0], ['green', 'Green', 0x1f9150], ['yellow', 'Yellow', 0xf0b616], ['orange', 'Orange', 0xe8641b], ['pink', 'Pink', 0xd8397c], ['black', 'Black', 0x24262b], ['white', 'White', 0xe9e8e2]];
const colour = (id, def) => (JERSEYS.find(j => j[0] === id) || JERSEYS.find(j => j[0] === def))[2], label = (id, def) => (JERSEYS.find(j => j[0] === id) || JERSEYS.find(j => j[0] === def))[1];

export async function init(ctx) {
  const { scene, camera, st, $, QL } = ctx, THREE = await import('three');
  const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(K(k)); localStorage.setItem(K(k), v); } catch {} return null; };
  let want = new URLSearchParams(location.search).get('view') || ls('view') || 'bars', rider = null, light = null, busy = false, failed = 0;
  if (want !== 'behind') want = 'bars';
  const mk = (id, title) => { const b = document.createElement('button'); b.id = id; b.title = title; $('ctl').append(b); return b; };
  const vb = mk('viewbtn', 'Through the rider\'s eyes, or from behind with you in the picture (V key)'), jb = mk('jerseybtn', 'The colour of your jersey, seen from behind'), bb = mk('bikebtn', 'The colour of your bike, seen from behind');
  const text = () => { vb.textContent = 'View: ' + (want === 'behind' ? 'from behind' : 'handlebar'); jb.textContent = 'Jersey: ' + label(ls('jersey'), 'red'); bb.textContent = 'Bike: ' + label(ls('bike'), 'red'); };
  const paint = () => { if (rider) rider.colours(colour(ls('jersey'), 'red'), colour(ls('bike'), 'red')); };
  const pick = v => { want = v; ls('view', v); failed = 0; text(); };
  const toggle = () => pick(want === 'behind' ? 'bars' : 'behind');
  text();
  choiceMenu(vb, () => [{ id: 'bars', label: 'Handlebar', on: want !== 'behind' }, { id: 'behind', label: 'From behind', on: want === 'behind' }], pick);
  vb.addEventListener('click', toggle);
  for (const [b, k] of [[jb, 'jersey'], [bb, 'bike']]) {
    const set = id => { ls(k, id); text(); paint(); };
    choiceMenu(b, () => JERSEYS.map(([id, l]) => ({ id, label: l, on: id === (ls(k) || 'red') })), set);
    b.addEventListener('click', () => { const i = JERSEYS.findIndex(j => j[0] === (ls(k) || 'red')); set(JERSEYS[(i + 1) % JERSEYS.length][0]); });
  }
  addEventListener('keydown', e => { if ((e.key === 'v' || e.key === 'V') && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test((e.target && e.target.tagName) || '')) toggle(); });
  if (ctx.addVoice) { ctx.addVoice(/\b(from behind|third person|von hinten)\b/, 'From behind', () => pick('behind')); ctx.addVoice(/\b(handlebar|first person|lenker)\b/, 'Handlebar', () => pick('bars')); }

  // the rider for this detail level; while it loads (or if it cannot be had) you go on seeing the road from the handlebar
  async function build() {
    const l = !QL.ao;
    if (busy || (rider && light === l) || performance.now() < failed) return;
    busy = true;
    try {
      const kit = await loadRider(THREE, l), m = makeRider(THREE, kit); m.pedal(crank, wheel); m.group.visible = false;
      if (rider) { scene.remove(rider.group); rider.dispose(); }
      rider = m; light = l; scene.add(m.group); paint();
    } catch (err) { console.warn('view from behind:', err); failed = performance.now() + 20000; }
    finally { busy = false; }
  }

  const rule = dropsRule();
  let low = 0, ftp = 250, ftpAt = -1e9, crank = 1.2, wheel = 0, cad = 0, tilt = 0, dist = 3.6, first = true;
  const V = () => new THREE.Vector3(), UP = V().set(0, 1, 0), here = V(), fwd = V(), look = V(), off = V(), at = V(), m4 = new THREE.Matrix4(), x = V(), y = V();
  const back = { p: V(), t: V(), r: V() };
  /* after the ride has placed the camera at your eyes: move it behind you. v: where you are (pose), across (lane), the bend
     (kappa), the U-turn's swing (turn, radians), atRide and surfaceH. Returns true when the picture is the one from behind */
  st.riderCam = (dt, v) => {
    // (also in the handlebar view: the group sees you go down into the drops)
    if (performance.now() - ftpAt > 2000) { ftpAt = performance.now(); ftp = +ls('ftp') || 250; }
    st.inDrops = rule(dt, st.groupHold ? 0 : st.power, ftp, st.v); let bend; [low, bend] = dropsMove(low, st.inDrops, dt);
    if (want !== 'behind') { if (rider) rider.group.visible = false; first = true; return false; }
    if (!rider || light !== !QL.ao) build();
    if (!rider) return false;
    const { pose, lane, kappa, turn } = v;
    // the legs: at your cadence (sensor or trainer), else a likely one for the power; feet still when you roll
    const s = st.sens, now = performance.now(), sensed = s && s.cad != null && now - s.cadAt < 5000 ? s.cad : null;
    const aim = sensed != null ? sensed : st.power > 5 && !st.groupHold && st.v > 0.3 ? 60 + Math.min(40, st.power / 8) : 0;
    cad += (aim - cad) * Math.min(1, dt * 4); if (aim === 0 && cad < 4) cad = 0;
    crank = (crank + cad / 60 * 6.28318 * dt) % 6.28318; wheel = (wheel + st.v / 0.337 * dt) % 6.28318;
    const g = rider.group; g.visible = true;
    here.copy(pose.p).addScaledVector(pose.r, lane); fwd.copy(pose.t);
    if (turn) fwd.applyAxisAngle(UP, turn);
    x.crossVectors(UP, fwd).normalize(); y.crossVectors(fwd, x); g.quaternion.setFromRotationMatrix(m4.makeBasis(x, y, fwd)); g.position.copy(here);
    tilt += (Math.max(-0.6, Math.min(0.6, Math.atan(st.v * st.v * kappa / 9.81))) - tilt) * Math.min(1, dt * 3);
    rider.lean(tilt); rider.drops(bend); rider.pedal(crank, wheel);
    // the camera: on the road behind (nearer in a hairpin); at the very start of a one-way road there is none, so straight back
    dist += (3.7 - Math.min(1.1, Math.abs(kappa) * 14) - dist) * Math.min(1, dt * 1.5);
    const sb = st.s - st.dir * dist;
    if (!ctx.LOOP && (sb < 0 || sb > ctx.LEN)) { back.p.copy(pose.p).addScaledVector(pose.t, -dist); back.r.copy(pose.r); } else v.atRide((sb % ctx.LEN + ctx.LEN) % ctx.LEN, back);
    off.copy(back.p).addScaledVector(back.r, lane * 0.8).sub(here); off.y += 1.95;
    // kept behind you also where the line has a corner (the ends of a round, the far point of an out-and-back), and eased
    const lon = Math.max(0.72 * dist, -off.dot(pose.t)), lat = Math.max(-1.15, Math.min(1.15, off.dot(pose.r))), e = first ? 1 : Math.min(1, dt * 5); first = false;
    at.x += (lat - at.x) * e; at.y += (off.y - at.y) * e; at.z += (lon - at.z) * e;
    off.copy(pose.r).multiplyScalar(at.x); off.x -= pose.t.x * at.z; off.z -= pose.t.z * at.z; off.y = at.y;
    if (turn) off.applyAxisAngle(UP, turn);
    camera.position.copy(here).add(off);
    const ground = v.surfaceH(camera.position.x, camera.position.z); if (ground != null && camera.position.y < ground + 0.9) camera.position.y = ground + 0.9;
    look.copy(here).addScaledVector(fwd, 2.4); look.y += 0.42;                    // (you a little above the middle: the ride bar lies along the lower edge)
    camera.lookAt(look); camera.rotateZ(-tilt * 0.12);
    return true;
  };
  st.riderView = () => ({ want, shown: !!(rider && rider.group.visible), light, cad, crank, tilt, dist, low, inDrops: !!st.inDrops });       // (for tests)
}
