// What the loading has been doing, kept in this browser (the last 200 lines): the start screen's preparation, each
// stretch loaded while riding, the houses, the live upgrade. Settings → Loading log shows it, with a button to copy it,
// so a ride where something did not come can be looked into afterwards.
const KEY = 'ghr-loadlog', MAX = 200;
export function note(what, text) {
  try {
    const l = JSON.parse(localStorage.getItem(KEY) || '[]'), d = new Date();
    const t = `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}. ${d.toTimeString().slice(0, 8)}`;
    l.push(`${t} ${what}: ${String(text).slice(0, 300)}`);
    localStorage.setItem(KEY, JSON.stringify(l.slice(-MAX)));
  } catch {}
}
export const lines = () => { try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; } };
