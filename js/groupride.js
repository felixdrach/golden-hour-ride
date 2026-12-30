// Riding together, in the ride: the others on the road as riders with their names, a small list (gap, watts, heart
// rate), everyone setting off at once, and (in "Stay together") the group kept together. Each rider has the draft on
// or off for themselves (Ride menu → Draft): on, close behind another rider there is less air to push (draftOf below). A group can also be opened or
// joined in the middle of a ride (Ride → Ride together…), without leaving it: trainer and heart rate strap stay on.
// Physics, trainer and heart rate strap stay in this browser; the network only brings the others' positions. When it
// fails the ride goes on as it is: the others stand still and turn grey, the list says "reconnecting", nothing waits
// for it and nothing is reloaded.
import * as THREE from 'three';
import * as G from './group.js';

const BAND = 12;          // m from the middle of the group that are free (about 25 m between two riders)
const SNAP = 150;         // m: further from the group than this for 3 s (a jump, a late start) and you are put back in it
const SEEN = 400;         // m: the others are drawn this far ahead and behind

/* Drafting (Ride menu → Draft, each rider for themselves): how much of the air's drag is left for you (k, 1 = all of it), from where the others are. gaps: the
   others' distances along the road, centre to centre, in m (+ ahead). Measured in wind tunnels and worked out in CFD
   (Kyle 1979; Olds 1998; Blocken et al. 2013, 2018; Barry et al. 2015): right on the wheel about 38 % less drag, 25 % at
   3 m, under 5 % at 10 m, none from 12 m. A line of riders ahead shelters more (third in line about +18 %, fourth on
   about +30 %, never over 50 %). The one in front gains too, about 3 %, with a wheel close behind. Alongside (within 1 m)
   nobody shelters anybody. wheel: the gap from your front wheel to the back wheel ahead, in m (null: nobody ahead). */
const BIKE = 1.75;        // m, a bike's length: centre to centre of two riders wheel to wheel
export function draftOf(gaps) {
  const ahead = gaps.filter(g => g >= 1).sort((a, b) => a - b), behind = gaps.filter(g => g <= -1).sort((a, b) => b - a);
  let saved = 0, wheel = null;
  if (ahead.length) {
    wheel = Math.max(0, ahead[0] - BIKE);
    let r = wheel < 12 ? 0.38 * Math.exp(-wheel / 7.2) * Math.min(1, (12 - wheel) / 4) : 0;
    let n = 1; while (n < ahead.length && ahead[n] - ahead[n - 1] - BIKE < 4) n++;       // riders in a line ahead, wheel to wheel within 4 m
    saved = Math.min(0.5, r * (n >= 3 ? 1.3 : n === 2 ? 1.18 : 1));
  }
  if (behind.length) { const w = Math.max(0, -behind[0] - BIKE); if (w < 3) saved = 1 - (1 - saved) * (1 - 0.03 * (1 - w / 3)); }
  return { k: 1 - saved, wheel };
}

export async function init(ctx) {
  const { st, at, mkPose, scene, camera, LANE, LEN, COURSE_INFO, $ } = ctx;
  if (new URLSearchParams(location.search).has('scenery')) return;
  const me = G.riderId();
  const esc = t => String(t ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ----- what is on screen: the list (in a group), the countdown, the Ride together panel ----- */
  const css = document.createElement('style');
  css.textContent = `#grp { position: fixed; right: 18px; top: 120px; z-index: 3; color: #fff; font: 12px/1.35 system-ui, -apple-system, 'Segoe UI', sans-serif; min-width: 190px;
      padding: 8px 10px; border-radius: 12px; background: rgba(20,16,12,.55); backdrop-filter: blur(8px); font-variant-numeric: tabular-nums; cursor: pointer; }
    #grp .h { font-size: 10px; letter-spacing: .14em; opacity: .8; margin-bottom: 4px; display: flex; justify-content: space-between; gap: 8px; }
    #grp .h i { font-style: normal; color: #ffb08a; letter-spacing: 0; } #grp .r { display: flex; gap: 7px; align-items: center; padding: 2px 0; }
    #grp .r b { font-weight: 500; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 110px; } #grp .r.me b { color: #ffcf8f; }
    #grp .dr { font-size: 11px; letter-spacing: .06em; padding: 3px 0 5px; opacity: .75; } #grp .dr.on { opacity: 1; color: #9fe3b0; } #grp .dr b { font-weight: 600; }
    #grp .r.q { opacity: .45; } #grp .d, #grppanel .d { width: 8px; height: 8px; border-radius: 50%; flex: none; display: inline-block; } #grp .r span { min-width: 38px; text-align: right; opacity: .9; }
    #grpgo { position: fixed; left: 50%; top: 30%; transform: translate(-50%, -50%); z-index: 16; color: #fff; text-align: center; pointer-events: none;
      font: 600 15px/1.3 system-ui, -apple-system, 'Segoe UI', sans-serif; padding: 14px 22px; border-radius: 16px; background: rgba(20,16,12,.6); backdrop-filter: blur(8px); }
    #grpgo b { display: block; font-size: 54px; font-weight: 300; color: #ffcf8f; } #grpgo[hidden], #grp[hidden], #grppanel[hidden] { display: none; }
    #grppanel { position: fixed; top: 64px; right: 18px; width: 310px; max-height: calc(100dvh - 80px); overflow: auto; z-index: 20; box-sizing: border-box; padding: 16px; border-radius: 14px;
      background: rgba(20,16,12,.86); border: 1px solid rgba(255,255,255,.3); backdrop-filter: blur(8px); color: #fff; font: 14px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif; }
    #grppanel h3 { margin: 0 0 12px; font-size: 11px; font-weight: 600; letter-spacing: .12em; text-transform: uppercase; opacity: .75; }
    #grppanel .x { all: unset; position: absolute; z-index: 1; top: 10px; right: 12px; cursor: pointer; font-size: 18px; opacity: .8; padding: 4px 8px; }
    #grppanel button.b { all: unset; box-sizing: border-box; cursor: pointer; display: block; width: 100%; text-align: center; padding: 12px 14px; border-radius: 11px; font-size: 15px;
      background: rgba(255,255,255,.1); border: 1px solid rgba(255,255,255,.25); } #grppanel button.b.pri { background: #ffcf8f; color: #1b140c; border-color: #ffcf8f; font-weight: 600; }
    #grppanel button.b.red { border-color: rgba(255,120,100,.5); color: #ffb0a0; } #grppanel button.b:disabled { opacity: .5; cursor: default; }
    #grppanel input { all: unset; box-sizing: border-box; background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.25); border-radius: 10px; padding: 11px 12px; font-size: 16px; }
    #grppanel label { display: flex; flex-direction: column; gap: 6px; font-size: 12px; opacity: .9; margin-bottom: 12px; } #grppanel label input { width: 100%; }
    #grppanel .join { display: flex; gap: 8px; } #grppanel .join input { flex: 1; min-width: 0; text-transform: uppercase; letter-spacing: .2em; text-align: center; } #grppanel .join button.b { width: auto; }
    #grppanel .or { text-align: center; font-size: 12px; opacity: .6; margin: 14px 0 10px; } #grppanel small, #grppanel .msg { display: block; font-size: 12px; opacity: .75; margin-top: 8px; }
    #grppanel .msg { color: #ffcf8f; opacity: 1; } #grppanel .msg:empty { display: none; }
    #grppanel .code { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
    #grppanel .code b { font-size: 30px; font-weight: 400; letter-spacing: .18em; } #grppanel .code button.b { width: auto; padding: 9px 12px; font-size: 13px; }
    #grppanel .seg { display: flex; gap: 4px; background: rgba(255,255,255,.06); padding: 3px; border-radius: 10px; margin-bottom: 6px; }
    #grppanel .seg button { all: unset; flex: 1; text-align: center; cursor: pointer; font-size: 13px; padding: 9px 6px; border-radius: 8px; }
    #grppanel .seg button.on { background: #ffcf8f; color: #1b140c; font-weight: 600; } #grppanel .seg button:disabled { cursor: default; }
    #grppanel .m { display: flex; align-items: center; gap: 8px; padding: 7px 0; border-top: 1px solid rgba(255,255,255,.08); font-size: 13px; }
    #grppanel .m b { flex: 1; font-weight: 500; } #grppanel .m span { opacity: .75; font-size: 12px; } #grppanel .ms { margin: 12px 0 14px; }
    #grppanel .fh { font-size: 11px; letter-spacing: .12em; opacity: .7; margin: 16px 0 4px; } #grppanel .m button.s { all: unset; cursor: pointer; font-size: 13px; padding: 6px 11px; border-radius: 9px;
      background: rgba(255,255,255,.1); border: 1px solid rgba(255,255,255,.25); } #grppanel .m button.s.pri { background: #ffcf8f; color: #1b140c; border-color: #ffcf8f; font-weight: 600; }
    #grpinv { position: fixed; right: 18px; top: 64px; z-index: 19; cursor: pointer; color: #1b140c; background: #ffcf8f; font: 600 14px/1.3 system-ui, -apple-system, 'Segoe UI', sans-serif;
      padding: 10px 14px; border-radius: 12px; box-shadow: 0 6px 20px rgba(0,0,0,.4); max-width: 300px; } #grpinv[hidden] { display: none; } #grpinv small { display: block; font-weight: 400; }
    body.clean #grp, body.clean #grppanel, body.clean #grpinv { display: none; }
    @media (max-width: 640px) { #grp { top: auto; bottom: 120px; right: 10px; min-width: 0; } #grppanel { left: 10px; right: 10px; width: auto; top: 62px; } }`;
  document.head.append(css);
  const box = document.createElement('div'); box.id = 'grp'; box.hidden = true; document.body.append(box);
  const goBox = document.createElement('div'); goBox.id = 'grpgo'; goBox.hidden = true; document.body.append(goBox);
  const panel = document.createElement('div'); panel.id = 'grppanel'; panel.hidden = true; document.body.append(panel);
  const chip = document.createElement('div'); chip.id = 'grpinv'; chip.hidden = true; document.body.append(chip);
  chip.addEventListener('click', () => { chip.hidden = true; openPanel(); });
  for (const ev of ['keydown', 'keyup', 'keypress']) panel.addEventListener(ev, e => e.stopPropagation());   // (typing a name is not steering)
  const say = (big, small) => { goBox.innerHTML = (big ? `<b>${esc(big)}</b>` : '') + esc(small || ''); goBox.hidden = false; };
  let sayTimer = 0;
  const flash = (small, ms = 2500) => { say('', small); clearTimeout(sayTimer); sayTimer = setTimeout(() => { if (!st.groupHold) goBox.hidden = true; }, ms); };
  // the draft, each rider for themselves: on unless switched off (kept for this tab, so also after a reload of the picture)
  let draftOn = sessionStorage.getItem('ghr-draft') !== '0';
  const dbtn = document.createElement('button'); dbtn.id = 'draftbtn'; $('ctl').append(dbtn);
  const dLabel = () => { dbtn.textContent = `Draft: ${draftOn ? 'on' : 'off'}`; dbtn.classList.toggle('on', draftOn); };
  dLabel();
  dbtn.addEventListener('click', () => { draftOn = !draftOn; try { sessionStorage.setItem('ghr-draft', draftOn ? '1' : '0'); } catch {} dLabel(); });
  const btn = document.createElement('button'); btn.id = 'grpbtn'; btn.textContent = 'Ride together…'; $('ctl').append(btn);
  btn.addEventListener('click', () => openPanel());
  box.addEventListener('click', () => openPanel());

  /* ----- the others: a rider on a bike, in each one's colour, pedalling at their cadence, the name above. Built from a few
     shapes shared by all (shadows on every level; rounder and with rims on medium and high) ----- */
  const gp = mkPose(), gq = mkPose();
  const RS = ctx.QL && ctx.QL.ao ? 10 : 6;                           // (round segments: fewer on low)
  const UP = new THREE.Vector3(0, 1, 0), tmpV = new THREE.Vector3();
  const SH = {                                                       // shared by all riders (not freed with one)
    tube: new THREE.CylinderGeometry(1, 1, 1, RS), tyre: new THREE.TorusGeometry(0.335, 0.019, 6, 28), rim: new THREE.TorusGeometry(0.305, 0.011, 4, 28),
    hub: new THREE.SphereGeometry(0.03, 6, 4), head: new THREE.SphereGeometry(0.1, RS + 2, RS), helmet: new THREE.SphereGeometry(0.128, RS + 2, RS, 0, Math.PI * 2, 0, Math.PI * 0.55),
    torso: new THREE.CapsuleGeometry(0.15, 0.36, 3, RS), thigh: new THREE.CapsuleGeometry(0.068, 0.32, 2, RS), shin: new THREE.CapsuleGeometry(0.05, 0.34, 2, RS),
    upper: new THREE.CapsuleGeometry(0.045, 0.22, 2, RS), fore: new THREE.CapsuleGeometry(0.038, 0.22, 2, RS), shoe: new THREE.BoxGeometry(0.08, 0.06, 0.22),
    saddle: new THREE.BoxGeometry(0.1, 0.04, 0.26),
    tyreM: new THREE.MeshStandardMaterial({ color: 0x141414, roughness: 0.9 }), rimM: new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.8, roughness: 0.35 }),
    blackM: new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.7 }), skinM: new THREE.MeshStandardMaterial({ color: 0xc98e6c, roughness: 0.75 }),
    whiteM: new THREE.MeshStandardMaterial({ color: 0xf1f1ee, roughness: 0.4 })
  };
  for (const k in SH) SH[k].userData.keep = true;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  const between = (m, a, b, r) => {                                  // a tube from a to b
    tmpV.subVectors(b, a); const len = tmpV.length();
    m.position.addVectors(a, b).multiplyScalar(0.5); m.quaternion.setFromUnitVectors(UP, tmpV.multiplyScalar(1 / len));
    if (r) m.scale.set(r, len, r);
  };
  // the bike (metres; forward is +z): wheels 1 m apart, bottom bracket, saddle, bars
  const RW = V(0, 0.34, -0.5), FW = V(0, 0.34, 0.5), BB = V(0, 0.29, -0.06), ST = V(0, 0.86, -0.22), HT = V(0, 0.86, 0.36), HB = V(0, 0.7, 0.41);
  const HIP = 0.99, HIPZ = -0.23, CRANK = 0.17, THIGH = 0.46, SHIN = 0.47;
  // the rider of js/rider.js in their colour, once its shapes are here; until then (or without them) the simple one below
  let kit = null, kitT = 0;
  const wantKit = () => { if (kit || performance.now() < kitT) return; kitT = performance.now() + 30000; import('./rider.js').then(async R => { const k = await R.loadRider(THREE, true); kit = { k, make: R.makeRider, move: R.dropsMove }; }).catch(err => console.warn('riders:', err)); };
  const makeMesh = (col, label) => {
    const c = new THREE.Color(col);
    if (kit) {
      const r = kit.make(THREE, kit.k, { jersey: c, bike: c }), g = r.group, sp = nameSign(col, label); g.add(sp);
      g.userData = { sp, r, mats: r.mats, crank: Math.random() * 6.283, roll: 0, fresh: true, real: true };
      r.pedal(g.userData.crank, 0); g.visible = false; scene.add(g); return g;
    }
    const jersey = new THREE.MeshStandardMaterial({ color: c, roughness: 0.55, emissive: c, emissiveIntensity: 0.12 });
    const frame = new THREE.MeshStandardMaterial({ color: c.clone().multiplyScalar(0.8), metalness: 0.4, roughness: 0.35 });
    const g = new THREE.Group(), mats = [jersey, frame], add = (geo, m, keepMat) => { const o = new THREE.Mesh(geo, m); o.castShadow = true; g.add(o); return o; };
    for (const w of [RW, FW]) {
      for (const [geo, m] of [[SH.tyre, SH.tyreM], ...(RS > 6 ? [[SH.rim, SH.rimM]] : [])]) { const o = add(geo, m); o.rotation.y = Math.PI / 2; o.position.copy(w); }
      add(SH.hub, SH.rimM).position.copy(w);
    }
    const tube = (a, b, r, m = frame) => between(add(SH.tube, m), a, b, r);
    tube(BB, ST, 0.017); tube(ST, HT, 0.016); tube(BB, HB, 0.021); tube(HB, HT, 0.02);                       // seat, top, down, head tube
    for (const x of [-0.05, 0.05]) { tube(V(x, BB.y, BB.z), V(x, RW.y, RW.z), 0.011); tube(V(x * 0.4, ST.y - 0.02, ST.z), V(x, RW.y, RW.z), 0.01); tube(V(x * 0.6, HB.y, HB.z), V(x, FW.y, FW.z), 0.012); }
    tube(V(0, 0.86, -0.25), V(0, 0.95, -0.25), 0.012, SH.blackM);                                                   // seat post
    const sd = add(SH.saddle, SH.blackM); sd.position.set(0, 0.965, -0.24); sd.rotation.x = 0.04;
    tube(HT, V(0, 0.9, 0.47), 0.014, SH.blackM);                                                                    // stem
    tube(V(-0.21, 0.9, 0.47), V(0.21, 0.9, 0.47), 0.013, SH.blackM);                                               // bars
    for (const x of [-0.2, 0.2]) { tube(V(x, 0.9, 0.47), V(x, 0.92, 0.55), 0.013, SH.blackM); tube(V(x, 0.92, 0.55), V(x, 0.8, 0.56), 0.013, SH.blackM); }
    // the rider: leaning over the bars, hands on the hoods
    const hip = V(0, HIP, HIPZ), sh = V(0, 1.36, 0.22);
    between(add(SH.torso, jersey), V(0, HIP + 0.02, HIPZ + 0.02), sh);
    for (const x of [-0.17, 0.17]) {
      const s = V(x, 1.34, 0.2), e = V(x * 1.15, 1.13, 0.33), h = V(x * 1.15, 0.94, 0.53);
      between(add(SH.upper, jersey), s, e); between(add(SH.fore, SH.skinM), e, h);
    }
    const head = add(SH.head, SH.skinM); head.position.set(0, 1.5, 0.37);
    const hel = add(SH.helmet, SH.whiteM); hel.position.set(0, 1.51, 0.35); hel.rotation.x = 0.55; hel.scale.set(1, 1, 1.18);
    const legs = [-0.1, 0.1].map(x => ({ x, thigh: add(SH.thigh, SH.blackM), shin: add(SH.shin, SH.skinM), shoe: add(SH.shoe, SH.blackM), arm: add(SH.tube, SH.rimM) }));
    for (const l of legs) l.arm.scale.set(0.012, CRANK, 0.012);
    const sp = nameSign(col, label); g.add(sp);
    g.userData = { sp, legs, mats: [...mats], crank: Math.random() * 6.283, fresh: true };
    pedal(g, 0);
    g.visible = false; scene.add(g); return g;
  };
  function nameSign(col, label) {
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
    const c2 = cv.getContext('2d'); c2.fillStyle = 'rgba(20,16,12,.85)'; c2.beginPath(); c2.roundRect(4, 8, 248, 48, 20); c2.fill();
    c2.fillStyle = col; c2.beginPath(); c2.arc(30, 32, 9, 0, 6.283); c2.fill();
    c2.fillStyle = '#fff'; c2.font = '600 30px system-ui, sans-serif'; c2.textAlign = 'center'; c2.textBaseline = 'middle'; c2.fillText(label.slice(0, 13), 136, 33);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, fog: false, toneMapped: false }));
    sp.scale.set(1.6, 0.4, 1); sp.position.set(0, 2.15, 0); sp.renderOrder = 10; return sp;             // (the name: always readable, over walls and haze)
  }
  const hipV = new THREE.Vector3(), footV = new THREE.Vector3(), kneeV = new THREE.Vector3(), crankV = new THREE.Vector3();
  function pedal(g, a) {                                             // the cranks at angle a (0 = right foot at the top), the legs after them
    const u = g.userData; u.crank = a; if (u.r) { u.r.pedal(a, u.roll); return; }
    for (const [k, l] of u.legs.entries()) {
      const t = a + k * Math.PI, fy = BB.y + CRANK * Math.cos(t), fz = BB.z + CRANK * Math.sin(t);
      crankV.set(l.x * 0.9, fy, fz); between(l.arm, footV.set(l.x * 0.9, BB.y, BB.z), crankV);
      hipV.set(l.x, HIP, HIPZ); footV.set(l.x * 1.1, fy + 0.03, fz);
      let dz = footV.z - hipV.z, dy = footV.y - hipV.y, d = Math.hypot(dz, dy);
      const dd = Math.min(THIGH + SHIN - 0.002, Math.max(0.2, d)); dz /= d; dy /= d;
      const ca = Math.max(-1, Math.min(1, (THIGH * THIGH + dd * dd - SHIN * SHIN) / (2 * THIGH * dd))), sa = Math.sqrt(1 - ca * ca);
      kneeV.set(l.x * 1.05, hipV.y + THIGH * (ca * dy + sa * dz), hipV.z + THIGH * (ca * dz - sa * dy));        // (the knee forward)
      footV.set(l.x * 1.1, hipV.y + dy * dd, hipV.z + dz * dd);
      between(l.thigh, hipV, kneeV); between(l.shin, kneeV, footV);
      l.shoe.position.set(l.x * 1.1, footV.y - 0.02, footV.z + 0.03);
    }
  }
  const dropMesh = r => {
    if (!r.mesh) return; scene.remove(r.mesh); if (r.mesh.userData.r) r.mesh.userData.r.dispose();
    r.mesh.traverse(o => { if (o.geometry && !o.geometry.userData.keep) o.geometry.dispose(); if (o.material && !o.material.userData.keep) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } });
    r.mesh = null;
  };
  const SLOTS = [-0.9, -1.7, 0.55, -2.5, -1.3, -0.4, -2.1];      // side by side across the lane, so nobody rides through anybody
  const hrNow = () => { const s = st.sens; return s && s.hr && performance.now() - s.hrAt < 5000 ? s.hr : null; };
  const cadNow = () => { const s = st.sens; return s && s.cad != null && performance.now() - s.cadAt < 5000 ? s.cad : null; };

  /* ----- one group ride: how = 'fresh' (set off from the start screen), 'resume' (back after a reload), 'open' (opened
     here, in the ride), 'join' (joined here, in the ride: put in with the others) ----- */
  let cur = null;
  function start(grp, how) {
    wantKit();
    const fresh = how === 'fresh', name = G.riderName() || 'Rider';
    if (st.dir < 0 && st.turnAround) st.turnAround();             // turned round alone: a group rides the route the usual way round
    const room = { mode: grp.mode || 'together', route: grp.route || null, startU: grp.startU || 0, started: grp.started || null, go: grp.go || null, host: grp.host || null, members: grp.members || [] };
    let off = grp.off || 0, offRtt = 1e9, synced = grp.off != null, fails = 0, lap = 0, lastS = st.s, okAt = Date.now(), busy = false, stopped = false, needRestore = false, track = null, newMode = null, took = false;
    let t0 = 0;                                                 // (the first frame: the wait at the start counts from there)
    // where you are in the group's count: laps of the route plus the part of this lap (the same on every screen, even
    // where the route came out a few metres longer or shorter in another browser)
    if (fresh) { const u = grp.joinU != null ? grp.joinU : room.startU; lap = Math.floor(u); st.s = ((u - lap) % 1) * LEN; lastS = st.s; }
    else if (how === 'resume') lap = grp.lap || 0;
    const pos = () => lap + st.s / LEN;
    const serverNow = () => Date.now() + off;
    // held at the start until everyone is there and the countdown has run (never longer than 90 s, nor when the server can't be reached)
    st.groupHold = fresh && grp.joinU == null;
    goBox.hidden = !st.groupHold;
    let placed = !((fresh && grp.joinU != null) || how === 'join'), placeBy = Date.now() + 25000;   // one who comes later: put with the group once its positions are in
    const riders = new Map();             // id -> { name, p, v, w, hr, at, disp, mesh, slot }

    async function restoreData() {        // the server forgot the group (a restart): what it needs to know again, the track if we have it
      if (!room.route) return null;
      if (!room.route.builtin && !track) track = (await G.routeFor(room.route.id, COURSE_INFO, false).catch(() => null)) || 'none';
      return { host: room.host, route: { ...room.route, ...(track && track !== 'none' ? { track: track.track, meta: track.meta } : {}) }, startU: room.startU, mode: room.mode, started: room.started, go: room.go };
    }
    async function beat() {
      if (busy || stopped) return;
      busy = true;
      try {
        const body = { id: me, name: G.riderName() || name, phase: 'ride', ready: true, pct: 100, st: { p: pos(), v: st.v, w: st.power, hr: hrNow(), cad: cadNow(), lo: st.inDrops ? 1 : 0, ...(synced ? { t: Math.round(serverNow()) } : {}) } };
        if (newMode && room.host === me) body.mode = newMode;
        if (needRestore) body.restore = await restoreData();
        const r = await G.call(grp.code, body, 4000);
        if (stopped) return;
        if (r.ok && r.j && r.j.members) { okAt = Date.now(); fails = 0; needRestore = false; if (newMode === r.j.mode) newMode = null; take(r.j, r); }
        else if (r.status === 404 && r.j && r.j.gone) { needRestore = true; fails++; }
        else if (r.status === 409) { stop(); flash('This group is full: riding on alone', 5000); }
        else fails++;
      } finally { busy = false; }
    }
    function take(j, r) {
      const rtt = r.got - r.sent;
      if (rtt <= offRtt * 1.3 + 30) { off = j.now - (r.sent + r.got) / 2; offRtt = Math.min(offRtt, rtt); synced = true; }
      offRtt *= 1.02;
      Object.assign(room, { mode: newMode || j.mode, route: j.route, startU: j.startU, started: j.started, go: j.go, host: j.host, members: j.members });
      G.remember({ ...grp, ...room, members: undefined, lap, off, course: COURSE_INFO.id });
      const seen = new Set();
      for (const m of j.members) {
        if (m.id === me) continue;
        seen.add(m.id);
        let x = riders.get(m.id);
        if (!x) { x = { id: m.id, slot: riders.size, disp: null, mesh: null }; riders.set(m.id, x); }
        // when their position was so: the time they sent with it (the group's clock: so neither their way to the server
        // nor ours back counts as standing still, a metre or two at speed, which matters behind a wheel), else the server's age
        x.name = m.name; x.phase = m.phase; x.age = m.age; x.at = (r.sent + r.got) / 2 - m.age * 1000;
        if (m.st && m.st.t && Math.abs(m.st.t - off - x.at) < 5000) x.at = m.st.t - off;
        if (m.phase === 'ride') x.rideSince ||= took ? Date.now() : 1; else x.rideSince = 0;     // (riding when we came: long since)
        if (m.st && m.st.p != null) Object.assign(x, { p: m.st.p, v: m.st.v || 0, w: m.st.w, hr: m.st.hr, cad: m.st.cad, lo: m.st.lo });
        if (x.name !== x.meshName) { dropMesh(x); x.meshName = x.name; }
      }
      for (const [id, x] of riders) if (!seen.has(id)) { dropMesh(x); riders.delete(id); }
      took = true;
    }
    const beatTimer = setInterval(beat, 1000); beat();
    function stop() {
      stopped = true; clearInterval(beatTimer);
      for (const x of riders.values()) dropMesh(x);
      riders.clear(); st.groupHold = false; goBox.hidden = true; box.hidden = true;
      if (cur === run) cur = null;
      window.__ghrGroup = null;
    }

    /* staying together: a pull to the middle of the group (a headwind ahead of it, a tow behind it). It grows while
       you stay off the middle (a strong rider needs a lasting headwind, not just a nudge), and fades once you are back in */
    let mid = null, vmid = 0, farT = 0, hold = 0;
    const exOf = () => { if (mid == null) return 0; const gap = (mid - pos()) * LEN; return gap > BAND ? gap - BAND : gap < -BAND ? gap + BAND : 0; };
    const pull = v => {
      if (mid == null || room.mode !== 'together' || st.groupHold) return 0;
      const ex = exOf();
      let a = hold + (ex ? 0.03 * ex + 0.5 * (vmid - v) : 0);
      if (ex > 0) a = Math.max(0, a); else if (ex < 0) a = Math.min(0, a);      // outside the middle: only ever toward the group
      if (a > 0 && st.power < 30) a = 0;                                         // no tow for someone who has stopped pedalling
      return Math.max(-2, Math.min(2, a));
    };

    // drafting: worked out each frame from where the others are now, eased over about a second (their positions come once
    // a second and are a metre or two off; the drag should not flicker with that). Only riders whose news is fresh count.
    let dragK = 1, wheel = null;
    const drag = () => draftOn && !st.groupHold ? dragK : 1;

    let listT = 0, panelT = 0, lastF = performance.now(), quiet = false;
    const gapOf = x => x.disp != null ? (x.disp - pos()) * LEN : null;
    function frame() {
      const tf = performance.now(), dt = Math.min(3, (tf - lastF) / 1000); lastF = tf;     // (real time: frames can be slow)
      if (st.s < lastS - LEN / 2) lap++; else if (st.s > lastS + LEN / 2) lap--;
      lastS = st.s;
      const now = Date.now(); quiet = fails >= 2 && now - okAt > 4000;
      if (!t0) t0 = now;
      // the others now: where they were at their last beat, carried on at their speed, eased in on screen
      const live = [];
      for (const [, x] of riders) {
        if (x.p == null) continue;
        const age = (now - x.at) / 1000, f = age < 8 && !quiet && x.phase === 'ride';      // (how old the news really is: a beat of ours may have failed)
        const target = x.p + x.v * Math.min(age, f ? 8 : 15) / LEN;      // (one gone quiet rides on a little, then stands)
        if (x.disp == null || Math.abs(target - x.disp) * LEN > 60) x.disp = target; else x.disp += (target - x.disp) * Math.min(1, dt * 2);
        x.fresh = f;
        if (f && now - x.rideSince > 10000) live.push(x);          // (one who has only just come is put in with us first: not pulled toward)
      }
      // the middle of the group, and who (if anyone) is far off it: the rider furthest from the rest is put back with them
      mid = null;
      if (live.length && room.go && !st.groupHold) {
        const all = [{ id: me, p: pos(), v: st.v }, ...live.map(x => ({ id: x.id, p: x.disp, v: x.v }))];
        mid = all.reduce((a, r) => a + r.p, 0) / all.length; vmid = all.reduce((a, r) => a + r.v, 0) / all.length;
        const sum = all.reduce((a, r) => a + r.p, 0), awayOf = r => Math.abs((sum - r.p) / (all.length - 1) - r.p) * LEN;
        const out = all.reduce((o, r) => (awayOf(r) > awayOf(o) + 1 || (Math.abs(awayOf(r) - awayOf(o)) <= 1 && r.id > o.id)) ? r : o, all[0]);
        const rest = (sum - pos()) / (all.length - 1);
        if (!placed) {                                            // one who comes later: straight in among the others
          placed = true; lap = Math.floor(rest); st.s = (rest - lap) * LEN; lastS = st.s; farT = 0; mid = null;
          flash('With the group now');
        } else if (room.mode === 'together' && out.id === me && awayOf(out) > SNAP) {
          farT += dt;
          if (farT > 3) { farT = 0; lap = Math.floor(rest); st.s = (rest - lap) * LEN; lastS = st.s; flash('Back with the group'); }
        } else farT = 0;
      } else if (!placed && now > placeBy) placed = true;      // nobody else riding just now: ride on from where you are
      if (mid != null && room.mode === 'together' && !st.groupHold) { const ex = exOf(); hold = Math.max(-1.6, Math.min(1.6, ex ? hold + 0.004 * ex * dt : hold * (1 - 0.1 * dt))); }
      else hold = 0;
      if (draftOn && !st.groupHold) {
        const d = draftOf([...riders.values()].filter(x => x.fresh && x.disp != null && now - x.rideSince > 1000).map(gapOf));
        dragK += (d.k - dragK) * Math.min(1, dt); wheel = d.wheel;
      } else { dragK = 1; wheel = null; }
      // the start: wait for everyone, count down together, go
      if (st.groupHold) {
        st.v = 0;
        const n = riders.size + 1, inRide = 1 + [...riders.values()].filter(x => x.phase === 'ride' && x.age < 6).length;
        if (room.go && serverNow() >= room.go) { st.groupHold = false; say('GO', ''); setTimeout(() => { if (!st.groupHold) goBox.hidden = true; }, 1500); }
        else if (room.go) say(String(Math.ceil((room.go - serverNow()) / 1000)), 'Setting off together');
        else if ((fails >= 4 && now - okAt > 20000) || now - t0 > 90000) { st.groupHold = false; flash(fails >= 4 && now - okAt > 20000 ? 'The group server is not answering: off you go, the others come in when it is back' : 'Off you go: the others join when they are ready', 6000); }
        else say('', `Waiting for the group: ${inRide} of ${n} ready`);
      }
      // the riders on the road
      for (const [id, x] of riders) {
        const gap = gapOf(x);
        const show = gap != null && Math.abs(gap) < SEEN && x.phase === 'ride' && x.age < 60;
        if (!show) { if (x.mesh) x.mesh.visible = false; continue; }
        wantKit(); if (kit && x.mesh && !x.mesh.userData.real) dropMesh(x);
        if (!x.mesh) x.mesh = makeMesh(G.colourOf(id), x.name || 'Rider');
        const s = (((x.disp % 1) + 1) % 1) * LEN;
        at(s, gp); at(s + 1, gq);
        // across the lane: side by side, or in Draft one behind the other (a little to one side, so the road ahead stays
        // in sight), and beside you when level with you
        const side = !draftOn ? SLOTS[x.slot % SLOTS.length] : (x.slot % 2 ? 1 : -1) * (Math.abs(gap) < 2.2 ? 0.85 : 0.4);
        x.lat = x.lat == null ? side : x.lat + (side - x.lat) * Math.min(1, dt * 1.5);
        x.mesh.position.copy(gp.p).addScaledVector(gp.r, LANE + x.lat); x.mesh.position.y = gp.p.y;
        x.mesh.rotation.order = 'YXZ'; x.mesh.rotation.y = Math.atan2(gq.p.x - gp.p.x, gq.p.z - gp.p.z); x.mesh.rotation.x = -Math.atan2(gq.p.y - gp.p.y, Math.hypot(gq.p.x - gp.p.x, gq.p.z - gp.p.z));     // (along the slope)
        x.mesh.visible = camera.position.distanceTo(tmpV.copy(x.mesh.position).setY(x.mesh.position.y + 1)) > 1.3;      // (not with the camera inside them, seen from behind)
        const u = x.mesh.userData, sp = u.sp, d = camera.position.distanceTo(x.mesh.position), k = Math.max(1, d / 30);
        sp.scale.set(1.6 * k, 0.4 * k, 1); sp.position.y = 2.15 + 0.2 * (k - 1);            // the name stays readable further off
        if (u.fresh !== x.fresh) { u.fresh = x.fresh; for (const m of u.mats) { m.transparent = !x.fresh; m.opacity = x.fresh ? 1 : 0.45; } }
        // pedalling: at their cadence, or (no sensor) about 85 when pushing, still when rolling
        const cad = x.cad != null && x.cad > 0 ? x.cad : (x.w > 25 && x.v > 1 ? 85 : 0);
        if (u.r) {                                            // into the bends like you
          at(s + 5, gq); const k = -(gp.t.z * gq.t.x - gp.t.x * gq.t.z) / 5; u.lean = (u.lean || 0) + (Math.max(-0.6, Math.min(0.6, Math.atan(x.v * x.v * k / 9.81))) - (u.lean || 0)) * Math.min(1, dt * 3); u.r.lean(u.lean);
          let bend; const was = u.low || 0; [u.low, bend] = kit.move(was, !!x.lo, dt); u.r.drops(bend); if (d < 120 && x.fresh && u.low !== was && !cad && !(x.v > 0.3)) pedal(x.mesh, u.crank);
          u.roll = (u.roll + (x.fresh ? x.v : 0) / 0.337 * dt) % 6.283;
        }
        if (d < 120 && x.fresh && (cad || (u.r && x.v > 0.3))) pedal(x.mesh, (u.crank + cad / 60 * 6.283 * dt) % 6.283);
      }
      // the list, four times a second (not while the panel is open: it shows the same and more)
      listT -= dt; if (listT > 0) return; listT = 0.25;
      box.hidden = !panel.hidden;
      if (box.hidden && (panelT = (panelT + 1) % 4) === 0) refreshPanel();
      if (!box.hidden) box.innerHTML = `<div class="h"><span>GROUP ${esc(grp.code)} · ${room.mode === 'together' ? 'TOGETHER' : 'FREE'}</span>${quiet ? '<i>reconnecting…</i>' : ''}</div>` +
        (draftOn ? `<div class="dr${dragK < 0.97 ? ' on' : ''}">${dragK < 0.97 ? `IN THE DRAFT <b>−${Math.round((1 - dragK) * 100)} %</b> air` : 'NO DRAFT'}${wheel != null && wheel < 30 ? ` · ${wheel < 10 ? wheel.toFixed(1) : Math.round(wheel)} m to the wheel` : ''}</div>` : '') +
        rows().map(r => `<div class="r${r.mine ? ' me' : ''}${r.fresh && !quiet ? '' : r.mine ? '' : ' q'}"><i class="d" style="background:${G.colourOf(r.id)}"></i><b>${esc(r.name)}</b><span>${gapTxt(r)}</span><span>${r.w != null ? Math.round(r.w) + ' W' : ''}</span><span>${r.hr ? '♥ ' + Math.round(r.hr) : ''}</span></div>`).join('');
    }
    const rows = () => [{ id: me, name: 'You', gap: 0, w: st.power, hr: hrNow(), fresh: true, mine: true },
      ...[...riders].map(([id, x]) => ({ id, name: x.name, gap: gapOf(x), w: x.w, hr: x.hr, fresh: x.fresh, lobby: x.phase !== 'ride', host: id === room.host }))]
      .sort((a, b) => (b.gap ?? -1e9) - (a.gap ?? -1e9));
    const run = { code: grp.code, room, riders, stop, frame, pull, drag, rows, pos, isQuiet: () => quiet,
      setMode: m => { if (room.host !== me) return; newMode = m; room.mode = m; beat(); },
      leave: () => { G.call(grp.code, { id: me, leave: true }); G.remember(null); stop(); } };
    window.__ghrGroup = { room, riders, pos, st, drag, now: serverNow, wheel: () => wheel, code: grp.code, len: LEN, okAt: () => okAt, cam: camera, pose: s => { const q = mkPose(); at(s, q); return q.p.toArray().map(Math.round); } };          // (for looking into it, and for the tests)
    box.hidden = false;
    return run;
  }
  const gapTxt = r => r.mine ? '' : r.lobby ? 'starting' : r.gap == null ? '–' : Math.abs(r.gap) < 5 ? 'here' : (r.gap > 0 ? '+' : '−') + (Math.abs(r.gap) >= 1000 ? (Math.abs(r.gap) / 1000).toFixed(1) + ' km' : Math.round(Math.abs(r.gap)) + ' m');
  st.groupPull = v => cur ? cur.pull(v) : 0;
  st.groupDrag = () => cur ? cur.drag() : 1;
  // for the map: where the others are (s on this lap's road, their colour, and whether the news is fresh)
  st.groupDots = () => cur ? [...cur.riders].filter(([, x]) => x.disp != null && x.phase === 'ride' && x.age < 60)
    .map(([id, x]) => ({ s: (((x.disp % 1) + 1) % 1) * LEN, colour: G.colourOf(id), name: x.name, fresh: x.fresh })) : [];

  /* ----- friends (signed in with Strava): their groups, invitations; every 15 s ----- */
  let FR = null, frSig = '', frTimer = 0, chipTimer = 0;
  const invited = new Set(), seenInv = new Set();
  async function frPoll() {
    const r = await G.friends();
    if (r.status === 401 || r.status === 503) { FR = null; clearInterval(frTimer); frTimer = setTimeout(frStartLater, 300000); return; }
    if (!r.ok || !r.j || !r.j.me) return;
    FR = r.j;
    const fresh = FR.invites.filter(i => !seenInv.has(i.code) && !(cur && cur.code === i.code));
    for (const i of FR.invites) seenInv.add(i.code);
    if (fresh.length && panel.hidden) {
      const i = fresh[fresh.length - 1];
      chip.innerHTML = `✉ ${esc(G.firstName(i.name))} invites you to ride<small>${esc(i.route || '')} · tap to see</small>`; chip.hidden = false;
      clearTimeout(chipTimer); chipTimer = setTimeout(() => { chip.hidden = true; }, 30000);
    }
    const sig = JSON.stringify([FR.invites, FR.groups, FR.friends]);
    if (sig !== frSig) { frSig = sig; drawPanel(); }
  }
  function frStartLater() { frPoll(); frTimer = setInterval(frPoll, 15000); }
  frStartLater();
  const friendsHtml = () => {
    if (!FR) return '';
    let h = '';
    if (!cur) {
      const groups = FR.groups.filter(g => !g.mine && !FR.invites.some(i => i.code === g.code));
      const rows = [...FR.invites.map(i => `<div class="m"><b>✉ ${esc(G.firstName(i.name))}: ${esc(i.route || '')}</b><button class="s pri" data-join="${esc(i.code)}">Join</button></div>`),
        ...groups.map(g => `<div class="m"><b>${esc(g.friends.map(G.firstName).join(', '))}: ${esc(g.route || '')}</b><button class="s" data-join="${esc(g.code)}">Join</button></div>`)];
      if (rows.length) h += `<div class="fh">FRIENDS RIDING</div>${rows.join('')}`;
    } else if (FR.friends.length) {
      h += `<div class="fh">INVITE FRIENDS</div>` + FR.friends.map(f => `<div class="m"><i class="d" style="background:${f.online ? '#53d17a' : '#666'}"></i><b>${esc(f.name)}</b>${f.group === cur.code ? '<span>in the group</span>'
        : invited.has(f.id + cur.code) ? '<span>invited ✓</span>' : `<button class="s" data-inv="${f.id}">Invite</button>`}</div>`).join('');
    }
    return h;
  };
  panel.addEventListener('click', async e => {
    const t = e.target.closest('button[data-join], button[data-inv]'); if (!t) return;
    if (t.dataset.join) { G.friendOp({ op: 'dismiss', code: t.dataset.join }); if (!G.riderName() && FR) G.setRiderName(G.firstName(FR.me.name)); return joinGroup(t.dataset.join); }
    t.disabled = true;
    const r = await G.friendOp({ op: 'invite', id: +t.dataset.inv, code: cur && cur.code });
    if (r.ok) invited.add(t.dataset.inv + (cur && cur.code)); else msg = (r.j && r.j.error) || 'That did not work just now.';
    drawPanel(true);
  });

  /* ----- Ride together…: open a group on this road, or join one, here in the ride ----- */
  let msg = '', busyP = false;
  function openPanel() { panel.hidden = false; box.hidden = true; chip.hidden = true; drawPanel(true); }
  function closePanel() { panel.hidden = true; if (cur) box.hidden = false; }
  const memberRows = () => { const host = cur.room.host === me; return cur.rows().map(x => `<div class="m"><i class="d" style="background:${G.colourOf(x.id)}"></i><b>${esc(x.name)}${x.host || (x.mine && host) ? ' · host' : ''}</b><span>${x.mine ? (x.w != null ? Math.round(x.w) + ' W' : '') : gapTxt(x)}</span></div>`).join(''); };
  let panelMode = null, panelHost = null;
  function refreshPanel() {             // once a second while open: the riders, and the rest only when it changed
    if (panel.hidden || !cur) return;
    if (panelMode !== cur.room.mode || panelHost !== cur.room.host) return drawPanel(true);
    const ms = $('gp-ms'); if (ms) ms.innerHTML = memberRows();
  }
  function drawPanel(force) {
    if (panel.hidden) return;
    if (!force && panel.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;    // (not while typing)
    if (!cur) {
      panel.innerHTML = `<button class="x" id="gp-x" aria-label="Close">✕</button><h3>Ride together</h3>
        <label>Your name<input id="gp-name" maxlength="24" autocomplete="off" value="${esc(G.riderName() || (FR ? G.firstName(FR.me.name) : ''))}"></label>
        <button class="b pri" id="gp-new"${busyP ? ' disabled' : ''}>Open a group on this road</button>
        <small>Your friends join with its code (start screen → Together) or with the link, and start right next to you.</small>
        <div class="or">or join a group that is riding this road</div>
        <div class="join"><input id="gp-code" maxlength="5" placeholder="CODE" autocomplete="off" autocapitalize="characters"><button class="b" id="gp-join"${busyP ? ' disabled' : ''}>Join</button></div>
        <div class="msg" id="gp-msg">${esc(msg)}</div>${friendsHtml()}`;
      $('gp-x').onclick = closePanel;
      $('gp-new').onclick = openGroup;
      $('gp-join').onclick = () => joinGroup($('gp-code').value.trim().toUpperCase());
      $('gp-code').onkeydown = e => { if (e.key === 'Enter') joinGroup($('gp-code').value.trim().toUpperCase()); };
      $('gp-name').onchange = () => { if ($('gp-name').value.trim()) G.setRiderName($('gp-name').value); };
      return;
    }
    panelMode = cur.room.mode; panelHost = cur.room.host;
    const r = cur.room, host = r.host === me, hostName = ((r.members.find(m => m.id === r.host) || {}).name) || 'the host';
    panel.innerHTML = `<button class="x" id="gp-x" aria-label="Close">✕</button><h3>Ride together${cur.isQuiet() ? ' · <span style="color:#ffb08a;letter-spacing:0;text-transform:none">reconnecting…</span>' : ''}</h3>
      <div class="code"><b>${esc(cur.code)}</b><button class="b" id="gp-share">Copy the link</button></div>
      <div class="seg" id="gp-mode">${[['together', 'Stay together'], ['free', 'Own pace']].map(([k, l]) => `<button data-m="${k}" class="${r.mode === k ? 'on' : ''}"${host ? '' : ' disabled'}>${l}</button>`).join('')}</div>
      <small>${host ? (r.mode === 'together' ? 'The group is kept together: a gentle pull toward the middle.' : 'Everyone rides at their own pace.') : `${esc(hostName)} sets this.`}</small>
      <div class="ms" id="gp-ms">${memberRows()}</div>
      <button class="b red" id="gp-leave">Leave the group</button><div class="msg" id="gp-msg">${esc(msg)}</div>${friendsHtml()}`;
    $('gp-x').onclick = closePanel;
    $('gp-leave').onclick = () => { cur.leave(); msg = 'You ride on alone.'; drawPanel(true); };
    $('gp-share').onclick = async () => {
      const link = G.linkOf(cur.code);
      try { if (navigator.share && /iPhone|iPad|Android/.test(navigator.userAgent)) await navigator.share({ title: 'Ride with me', text: 'Golden Hour Ride, group ' + cur.code, url: link }); else { await navigator.clipboard.writeText(link); msg = 'Link copied: ' + link; } }
      catch { msg = link; }
      drawPanel(true);
    };
    if (host) for (const b of $('gp-mode').querySelectorAll('button')) b.onclick = () => { cur.setMode(b.dataset.m); drawPanel(true); };
  }
  const nameNow = () => { const el = $('gp-name'), n = (el ? el.value : G.riderName()).trim(); if (n) G.setRiderName(n); return n; };
  async function openGroup() {
    if (busyP || cur) return;
    if (!nameNow()) { msg = 'Your name first: the others see it next to you.'; return drawPanel(true); }
    busyP = true; msg = 'Opening a group…'; drawPanel(true);
    try {
      const route = await G.routeFor(COURSE_INFO.id, COURSE_INFO, !COURSE_INFO.mine);
      if (!route) { msg = 'This road cannot be shared (it has no track). Plan it again, or choose another one.'; return; }
      const startU = st.s / LEN, r = await G.call('new', { id: me, name: G.riderName(), route, startU, mode: 'together', live: true });
      if (!r.ok || !r.j || !r.j.code) { msg = r.status ? 'The server said no: ' + ((r.j && r.j.error) || r.status) : 'The server cannot be reached just now (it may be waking up: try again in a minute).'; return; }
      cur = start({ ...r.j, off: r.j.now - (r.sent + r.got) / 2 }, 'open'); msg = '';
    } finally { busyP = false; drawPanel(true); }
  }
  async function joinGroup(code) {
    if (busyP || cur) return;
    if (!nameNow()) { msg = 'Your name first: the others see it next to you.'; return drawPanel(true); }
    if (!G.codeOk(code)) { msg = 'A code is five letters, like KTRWZ.'; return drawPanel(true); }
    busyP = true; msg = 'Looking for the group…'; drawPanel(true);
    try {
      const r = await G.call(code, { id: me, name: G.riderName(), phase: 'ride', ready: true, pct: 100 });
      if (!r.ok || !r.j || !r.j.members) { msg = r.status === 404 ? `There is no group ${code}. Check the code.` : r.status === 409 ? 'This group is full (8 riders).' : 'The server cannot be reached just now (it may be waking up: try again in a minute).'; return; }
      const j = r.j, host = ((j.members.find(m => m.id === j.host) || {}).name) || 'the host';
      if (!j.route || j.route.id !== COURSE_INFO.id) {
        G.call(code, { id: me, leave: true });
        msg = `This group rides “${(j.route && j.route.name) || 'another road'}”. Join it on the start screen (Ride → Start screen, then the code): your trainer and heart rate strap join again by themselves there.`; return;
      }
      if (!j.started) {
        G.call(code, { id: me, leave: true });
        msg = `This group has not set off yet: join it on the start screen, or ask ${host} to start.`; return;
      }
      cur = start({ ...j, off: j.now - (r.sent + r.got) / 2 }, 'join'); msg = '';
    } finally { busyP = false; drawPanel(true); }
  }

  /* ----- a group already: set off from the start screen with one, or back in it after a reload ----- */
  const choice = window.__ghrChoice;
  if (choice && choice.group && G.codeOk(choice.group.code)) cur = start(choice.group, 'fresh');
  else if (!choice && ctx.resumed) { const g = G.current(); if (g && g.course === COURSE_INFO.id && G.codeOk(g.code)) cur = start(g, 'resume'); }
  else if (choice) G.remember(null);
  addEventListener('pagehide', () => { if (cur) cur.stop(); });

  return () => { if (cur) cur.frame(); };
}
