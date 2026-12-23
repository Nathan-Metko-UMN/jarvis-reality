import type { FrameContext, ModeName, TrackerStatus } from '../core/types';
import { button, segmented } from './controls';
import { h, setAttr, setClass, setText } from './dom';
import { icon } from './icons';
import type { Shell } from './shell';

export function createTopbar(sh: Shell) {
  const { deps } = sh;
  const modes = segmented<ModeName>('Mode', [{ value: 'workspace', label: 'Workspace' }, { value: 'music', label: 'Music' }], m => sh.setMode(m));
  modes.el.classList.add('modes');
  const chip = (label: string, mark: string, ic: 'hand' | 'face') => h('span', { class: `chip ${mark}`, role: 'img', 'aria-label': label, title: label, html: icon(ic) });
  const left = chip('Left hand', 'l', 'hand'), right = chip('Right hand', 'r', 'hand'), face = chip('Face', 'f', 'face');
  const fps = h('span', { class: 'fps' });
  const status = h('div', { class: 'status' }, fps, left, right, face);
  const cam = button({ icon: 'camera', title: 'Show or hide the camera preview', onclick: () => deps.settings.set({ showCamera: !deps.settings.value.showCamera }) });
  const full = button({ icon: 'fullscreen', title: 'Full screen (F11)', onclick: () => deps.toggleFullscreen() });
  const quit = deps.quit ? button({ icon: 'close', title: 'Quit', class: 'quit', onclick: () => deps.quit!() }) : null;
  const gear = button({ icon: 'settings', title: 'Settings', onclick: () => sh.toggleSettings() });
  const el = h('header', { class: 'topbar', 'data-air': 'surface' },
    h('div', { class: 'brand' }, 'JARVIS', h('em', {}, 'REALITY')), modes.el,
    h('div', { class: 'tools' }, status,
      button({ icon: 'recenter', title: 'Recenter the view on where you sit now (R)', onclick: () => sh.recenter() }),
      cam, button({ icon: 'help', title: 'Gestures and shortcuts (H)', onclick: () => sh.toggleHelp(true) }), gear, full, quit));
  let clock = 0;
  return {
    el,
    sync(s: { mode: ModeName; showCamera: boolean; settingsOpen: boolean }) {
      modes.set(s.mode); setClass(cam, 'on', s.showCamera); setClass(gear, 'on', s.settingsOpen);
      if (quit) quit.hidden = !document.fullscreenElement;
    },
    update(ctx: FrameContext, st: TrackerStatus) {
      const { hands, head } = ctx.tracking;
      setClass(left, 'on', hands.left.present); setClass(right, 'on', hands.right.present); setClass(face, 'on', head.present);
      if ((clock -= ctx.dt) > 0) return;
      clock = 0.4;
      setText(fps, st.kind === 'running' ? `${Math.round(st.fps)} fps` : st.kind === 'simulated' ? 'Mouse mode' : st.kind === 'loading' ? 'Starting' : 'No camera');
      setClass(status, 'slow', st.kind === 'running' && st.fps > 0 && st.fps < 18);
      setAttr(fps, 'title', st.kind === 'running' ? `Tracking at ${Math.round(st.fps)} frames per second, ${Math.round(st.latencyMs)} ms delay` : 'Tracking status');
    },
  };
}
