import type { FrameContext, ModeName, TrackerStatus } from '../core/types';
import { button, segmented } from './controls';
import { h, setAttr, setClass, setText } from './dom';
import { arKey, type Shell } from './shell';

/** Below this the hands visibly lag: worth telling. */
const LOW_FPS = 18;

export function createTopbar(sh: Shell, openSettings: () => void) {
  const { deps } = sh, { settings } = deps;
  const modes = segmented<ModeName>('Mode', [{ value: 'workspace', label: 'Workspace' }, { value: 'music', label: 'Music' }], m => sh.setMode(m));
  const fps = h('span'), status = h('div', { class: 'status', role: 'img' }, h('i'), fps);
  const toggleAr = () => { const k = arKey(deps.getMode()); settings.set({ [k]: !settings.value[k] }); };
  const ar = button({ icon: 'camera', title: 'Camera picture on or off (V)', onclick: toggleAr });
  const centre = button({ icon: 'recenter', title: 'Recenter the view on where you sit now (R)', onclick: () => sh.recenter() });
  const gear = button({ icon: 'settings', title: 'Settings', onclick: openSettings });
  const quit = deps.quit ? button({ icon: 'close', title: 'Quit', onclick: () => deps.quit!() }) : null;
  const el = h('header', { class: 'topbar' }, modes.el, h('div', { class: 'tools' }, status, ar, centre,
    button({ icon: 'help', title: 'Gestures and shortcuts (H)', onclick: () => sh.toggleHelp(true) }), gear,
    button({ icon: 'fullscreen', title: 'Full screen (F11)', onclick: () => deps.toggleFullscreen() }), quit));
  let clock = 0;
  return {
    el, gear, toggleAr,
    sync(mode: ModeName, inAr: boolean) {
      modes.set(mode); setClass(ar, 'on', inAr); setAttr(ar, 'aria-pressed', String(inAr));
      centre.hidden = inAr;
      if (quit) quit.hidden = !document.fullscreenElement;
    },
    update(ctx: FrameContext, st: TrackerStatus) {
      if ((clock -= ctx.dt) > 0) return;
      clock = 0.25;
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
