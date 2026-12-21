// A ride video in place of the drawn road: a YouTube video of the same road, kept in step with you. You give the
// link once per course (a "t=" in it says where the ride starts in the video); the video then runs at the speed
// that keeps its place matching yours on the course: faster when you are faster, paused when you stop. The trainer
// still follows the course's own heights. The video is assumed to be filmed at an even pace from start to end of
// the course, which a climb mostly is; a jump of more than 8 s is put right by seeking.
import { choiceMenu } from './hovermenu.js';

const KEY = id => 'golden-hour-ride-video-' + id;
const parse = s => {
  const m = String(s || '').match(/(?:youtu\.be\/|v=|embed\/|shorts\/)([\w-]{11})/) || String(s || '').match(/^([\w-]{11})$/);
  if (!m) return null;
  const t = String(s).match(/[?&#]t=(\d+)(?:s)?/), e = String(s).match(/[?&#]end=(\d+)/);
  return { id: m[1], start: t ? +t[1] : 0, end: e ? +e[1] : 0 };
};

export function init(ctx) {
  const { st, LEN, COURSE_INFO, $ } = ctx;
  if (!COURSE_INFO || COURSE_INFO.vintage) return;
  const btn = document.createElement('button'); btn.id = 'videobtn'; btn.title = 'A ride video of this road (YouTube), kept in step with you';
  $('clean').before(btn);
  let conf = null, on = false;
  try { conf = JSON.parse(localStorage.getItem(KEY(COURSE_INFO.id)) || 'null'); on = !!(conf && conf.on); } catch {}
  const label = () => { btn.textContent = 'Video: ' + (!conf ? 'none' : on ? 'on' : 'off'); btn.classList.toggle('on', on); };
  const save = () => localStorage.setItem(KEY(COURSE_INFO.id), JSON.stringify({ ...conf, on }));

  const css = document.createElement('style');
  css.textContent = `#ridevideo { position: fixed; inset: 0; z-index: 0; pointer-events: none; background: #000; }
    #ridevideo iframe { position: absolute; top: 50%; left: 50%; width: max(100vw, 177.8vh); height: max(56.25vw, 100vh); transform: translate(-50%, -50%); border: 0; }
    #ridevideo[hidden] { display: none; }`;
  document.head.append(css);
  const box = document.createElement('div'); box.id = 'ridevideo'; box.hidden = true;
  const holder = document.createElement('div'); box.append(holder);
  document.body.prepend(box);

  let player = null, ready = false, api = null;
  const loadApi = () => api || (api = new Promise(res => {
    if (window.YT && window.YT.Player) return res(window.YT);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { if (prev) prev(); res(window.YT); };
    const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; document.head.append(s);
  }));
  async function show() {
    if (st.dir < 0 && st.turnAround) st.turnAround();          // the video only plays forwards: the usual way round again
    box.hidden = false; window.__rideVideo = true;
    if (player) { if (player.getVideoData && player.getVideoData().video_id !== conf.id) player.loadVideoById({ videoId: conf.id, startSeconds: conf.start }); return; }
    const YT = await loadApi();
    player = new YT.Player(holder, { videoId: conf.id, playerVars: { autoplay: 1, mute: 1, controls: 0, playsinline: 1, rel: 0, modestbranding: 1, disablekb: 1, iv_load_policy: 3, start: conf.start },
      events: { onReady: () => { ready = true; player.mute(); player.playVideo(); } } });
  }
  function hide() { box.hidden = true; window.__rideVideo = false; if (player && ready) player.pauseVideo(); }

  choiceMenu(btn, () => [
    ...(conf ? [{ id: 'on', label: 'Show the video', on }, { id: 'off', label: 'Drawn road', on: !on }, { sep: true }] : []),
    { id: 'set', label: conf ? 'Another video…' : 'Add a YouTube video…' }],
    k => {
      if (k === 'set') {
        const s = prompt('Link to a YouTube ride video of this road (add &t=… for where the ride starts):', conf ? `https://youtu.be/${conf.id}?t=${conf.start}` : '');
        const c = parse(s); if (!c) { if (s) alert('That is not a YouTube link.'); return; }
        conf = c; on = true;
      } else if (conf) on = k === 'on';
      save(); label(); if (on) show(); else hide();
    });
  btn.addEventListener('click', () => { if (!conf) return; on = !on; save(); label(); if (on) show(); else hide(); });
  label(); if (on && conf) show();

  // keeping step: twice a second
  let t = 0;
  return dt => {
    t += dt; if (t < 0.5 || !on || !player || !ready || box.hidden) return; t = 0;
    const D = player.getDuration ? player.getDuration() : 0; if (!D) return;
    const s0 = conf.start || 0, s1 = conf.end || D, f = Math.max(0, Math.min(1, st.s / LEN)), want = s0 + f * (s1 - s0);
    const cur = player.getCurrentTime(), vVid = LEN / Math.max(1, s1 - s0);
    if (st.v < 0.4) { if (player.getPlayerState() === 1) player.pauseVideo(); return; }
    if (Math.abs(want - cur) > 8) player.seekTo(want, true);
    const rates = player.getAvailablePlaybackRates ? player.getAvailablePlaybackRates() : [1];
    const rate = st.v / vVid + (want - cur) / 6;                  // its pace, and a little more or less to catch up
    const best = rates.reduce((a, r) => Math.abs(r - rate) < Math.abs(a - rate) ? r : a, 1);
    if (player.getPlaybackRate() !== best) player.setPlaybackRate(best);
    if (player.getPlayerState() !== 1) player.playVideo();
  };
}
