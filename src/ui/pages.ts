import { INSTRUMENTS, type FrameContext, type Side, type TrackerStatus } from '../core/types';
import { INSTRUMENT_LABEL, pickInstrument } from './dock';
import { h, setText } from './dom';
import { arKey, type Shell } from './shell';
import { Swipes, type Swipe } from './swipe';

/** What big swipes do. The pages are Workspace and then the instruments, in the order of the dock. */
export function createPages(sh: Shell, toggleAr: () => void) {
  const { deps } = sh, { music, settings, log } = deps, swipes = new Swipes();
  const name = h('b'), what = h('span'), el = h('div', { class: 'swiped', role: 'status' }, h('i'), name, what);
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let running: Animation | null = null;

  /** The name of the new page flies in the way the hand went. */
  function show(title: string, sub: string, dir: number) {
    setText(name, title); setText(what, sub); el.dataset.dir = dir < 0 ? 'left' : dir > 0 ? 'right' : 'up';
    running?.cancel();
    const from = calm.matches ? 'none' : dir ? `translateX(${-dir * 22}vw)` : 'translateY(16vh)';
    running = el.animate([{ opacity: 0, transform: from }, { opacity: 1, transform: 'none', offset: 0.22, easing: 'linear' }, { opacity: 1, transform: 'none', offset: 0.68 }, { opacity: 0, transform: 'none' }], { duration: 1100, easing: 'cubic-bezier(.1,.8,.2,1)' });
  }
  function act(s: Swipe) {
    const mode = deps.getMode(); let to: string = mode;
    if (s.what === 'up') { toggleAr(); to = settings.value[arKey(mode)] ? 'Camera picture' : 'Hologram room'; show(to, 'Swipe up to go back', 0); }
    else {
      const at = INSTRUMENTS.indexOf(music.instrument) - s.dir; // to the left: the next one comes in from the right
      if (mode === 'workspace') sh.setMode('music'); // with the instrument used last
      else if (s.what === 'both' || at < 0 || at >= INSTRUMENTS.length) sh.setMode('workspace');
      else pickInstrument(music, INSTRUMENTS[at]);
      to = deps.getMode() === 'workspace' ? 'Workspace' : INSTRUMENT_LABEL[music.instrument];
      show(to, deps.getMode() === 'workspace' ? '3D models' : 'Music', s.dir);
    }
    log.event('swipe', { what: s.what, dir: s.dir, hand: s.hand, cm: Math.round(s.travel * 100), seconds: Math.round(s.seconds * 100) / 100, to });
  }
  return {
    el,
    /** `idle`: nothing covers the scene and no panel is open. `over`: hands that point at a control. */
    update(ctx: FrameContext, st: TrackerStatus, idle: boolean, over: Readonly<Record<Side, boolean>>) {
      // A quick mouse is no swipe.
      if (!idle || !settings.value.swipes || st.kind !== 'running') { swipes.reset(); return; }
      const s = swipes.update(ctx.tracking.hands, ctx.dt, deps.getMode() === 'workspace', over); // height is music
      if (s) act(s);
    },
  };
}
