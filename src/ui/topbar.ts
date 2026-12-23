import type { FrameContext, ModeName, TrackerStatus } from '../core/types';
import { button, segmented } from './controls';
import { h, setAttr, setClass, setText } from './dom';
import { icon } from './icons';
import { arKey, type Shell } from './shell';

/** Below this the hands visibly lag: worth telling. */
const LOW_FPS = 18;

/** `stopRecording` saves the take that is running. */
export function createTopbar(sh: Shell, openSettings: () => void, stopRecording: () => void) {
  const { deps } = sh, { settings, audio } = deps, { drums, looper, transport } = audio;
  const modes = segmented<ModeName>('Mode', [{ value: 'workspace', label: 'Workspace' }, { value: 'music', label: 'Music' }], m => sh.setMode(m));
  const fps = h('span'), status = h('div', { class: 'status', role: 'img' }, h('i'), fps);
  const toggleAr = () => { const k = arKey(deps.getMode()); settings.set({ [k]: !settings.value[k] }); };
  const ar = button({ icon: 'camera', title: 'Camera picture on or off (V)', onclick: toggleAr });
  const centre = button({ icon: 'recenter', title: 'Recenter the view on where you sit now (R)', onclick: () => sh.recenter() });
  const depth = button({ icon: 'depth', title: '3D calibration: fit the view to you (C)', class: 'for-workspace', onclick: () => sh.calibrate3d() });
  const gear = button({ icon: 'settings', title: 'Settings', onclick: openSettings });
  const quit = deps.quit ? button({ icon: 'close', title: 'Quit', onclick: () => deps.quit!() }) : null;
  // Beat, loops and recording go on in the workspace, where their controls are not: this is the way to see and stop them.
  const sound = button({ icon: 'stop', label: 'Sound on', title: 'Stop the beat and the loops (Space)', class: 'for-workspace', onclick: () => toggleSound() });
  const rec = button({ icon: 'rec', label: '0:00', title: 'Recording. Stop and save it', class: 'for-workspace rec live', onclick: stopRecording });
  sound.hidden = rec.hidden = true;
  const sounding = () => transport.running && (drums.playing || looper.tracks.some(t => t.state === 'playing' || t.state === 'overdub' || t.state === 'recording'));
  /** Silenced from the workspace; loops keep their contents and come back with the clock. */
  let halted: { drums: boolean } | null = null, recStart = 0;
  function toggleSound() {
    if (sounding()) { halted = { drums: drums.playing }; drums.playing = false; transport.stop(); }
    else if (halted) { transport.start(); drums.playing = halted.drums; halted = null; }
    showSound();
  }
  function showSound() {
    const on = sounding();
    if (on) halted = null;
    const show = on || !!halted;
    if (sound.hidden === show) sound.hidden = !show;
    if (show && sound.dataset.on !== String(on)) { sound.dataset.on = String(on); sound.innerHTML = icon(on ? 'stop' : 'play'); sound.append(h('span', {}, on ? 'Sound on' : 'Sound off')); }
    if (audio.capturing && rec.hidden) recStart = performance.now();
    if (rec.hidden === audio.capturing) rec.hidden = !audio.capturing;
    const s = Math.floor((performance.now() - recStart) / 1000);
    if (audio.capturing) setText(rec.lastElementChild!, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`);
  }
  const el = h('header', { class: 'topbar', 'data-edge': 'top' }, h('div', { class: 'tools' }, modes.el, sound, rec), h('div', { class: 'tools' }, status, ar, centre, depth,
    button({ icon: 'help', title: 'Gestures and shortcuts (H)', onclick: () => sh.toggleHelp(true) }), gear,
    button({ icon: 'fullscreen', title: 'Full screen (F11)', onclick: () => deps.toggleFullscreen() }), quit));
  let clock = 0;
  return {
    el, gear, toggleAr, toggleSound,
    sync(mode: ModeName, inAr: boolean) {
      if (mode === 'music' && halted) toggleSound();
      modes.set(mode); setClass(ar, 'on', inAr); setAttr(ar, 'aria-pressed', String(inAr));
      centre.hidden = depth.hidden = inAr; // neither does anything without the head effect
      if (quit) quit.hidden = !document.fullscreenElement;
    },
    update(ctx: FrameContext, st: TrackerStatus) {
      if ((clock -= ctx.dt) > 0) return;
      clock = 0.25;
      showSound();
      const { hands } = ctx.tracking, seen = +hands.left.present + +hands.right.present;
      const slow = st.kind === 'running' && st.fps > 0 && st.fps < LOW_FPS;
      setClass(status, 'seen', seen > 0); setClass(status, 'slow', slow);
      setText(fps, slow ? `${Math.round(st.fps)} fps` : '');
      const text = st.kind === 'simulated' ? 'Mouse mode' : st.kind !== 'running' ? 'Camera not running'
        : `${seen === 2 ? 'Both hands' : seen ? 'One hand' : 'No hands'} in view, ${Math.round(st.fps)} frames per second`;
      setAttr(status, 'title', text); setAttr(status, 'aria-label', text);
    },
  };
}
