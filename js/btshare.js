// Bluetooth that outlives the page. The trainer and the heart rate strap are joined through the outer page (shell.html,
// served at /), which stays open while the ride and the start screen inside it come and go. So going to the start
// screen, starting another route, finishing a ride or the reload after lost graphics no longer drop them: the next page
// finds them still joined (kept()) and only listens again. Opened without the shell (index.html on its own, a browser
// without Bluetooth), everything is as before.
const SHELL = (() => { try { return window.parent !== window && window.parent.ghrShell || null; } catch { return null; } })();
const OWN = navigator.bluetooth || null;
export const shared = !!SHELL;

// the shell's Bluetooth (devices joined there stay joined); its list of devices needs the tap made in here, which the
// browser passes up to the outer page. Should a browser not do that, this page's own Bluetooth still picks one.
export const bluetooth = SHELL && SHELL.bluetooth ? {
  getDevices: SHELL.bluetooth.getDevices ? () => SHELL.bluetooth.getDevices() : undefined,
  requestDevice: async o => {
    try { return await SHELL.bluetooth.requestDevice(o); }
    catch (err) { if (err && err.name === 'SecurityError' && OWN) return OWN.requestDevice(o); throw err; }
  },
} : OWN;

// listeners on the shell's devices die with this page: taken off when it goes, so the page can be freed whole
const mine = [];
export function listen(target, type, fn) {
  target.addEventListener(type, fn);
  if (SHELL) mine.push([target, type, fn]);
}
export function unlisten(target, type, fn) {
  try { target.removeEventListener(type, fn); } catch {}
  const i = mine.findIndex(([t, y, f]) => t === target && y === type && f === fn); if (i >= 0) mine.splice(i, 1);
}
const leaving = [];
export const onLeave = fn => { if (SHELL) leaving.push(fn); };
if (SHELL) addEventListener('pagehide', () => {
  for (const fn of leaving) try { fn(); } catch {}
  for (const [t, y, f] of mine) try { t.removeEventListener(y, f); } catch {}
  mine.length = 0;
});

// the device still joined from the page before ('trainer' or 'sensor'), or null
export const kept = which => { const d = SHELL && SHELL.devs && SHELL.devs[which]; try { return d && d.gatt && d.gatt.connected ? d : null; } catch { return null; } };
export const keep = (which, dev) => { if (SHELL && SHELL.devs) SHELL.devs[which] = dev; };
// one last write as the page goes (sent from the shell, so it is not cut off with the page)
export const lastWrite = (ch, bytes) => { if (SHELL && SHELL.write) SHELL.write(ch, Array.from(bytes)); };
