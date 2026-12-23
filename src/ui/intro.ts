import type { FrameContext, ModeName } from '../core/types';
import { bindGesture } from './airdom';
import { button } from './controls';
import { h, setClass } from './dom';
import { hand } from './hands';
import { icon, type IconName } from './icons';
import type { Shell } from './shell';

/** Three short, skippable steps. The first two complete by doing the thing. */
export function createIntro(sh: Shell, onDone: (mode: ModeName) => void) {
  const STEPS = [
    ['Show your hands', 'Sit about an arm\'s length away and hold both hands up, palms toward the camera.'],
    ['Pinch to grab', 'Touch thumb and index finger together on the ball, carry it into the ring, let go.'],
    ['Where to?', 'You can switch at any time. Press H to see every gesture.'],
  ] as const;
  let step = 0, held = 0;

  const handSvg = (side: 'left' | 'right') => h('div', { class: 'show-hand', html: `<svg viewBox="0 0 100 120">${hand('open', { x: 50, y: 62, scale: 0.92, side })}</svg>` });
  const left = handSvg('left'), right = handSvg('right');
  const s1 = h('div', { class: 'stage s1' }, left, right);

  const orb = h('div', { class: 'orb', role: 'button', 'aria-label': 'Ball: pinch and drag it into the ring' }, h('i'));
  const ring = h('div', { class: 'goal' });
  const s2 = h('div', { class: 'stage s2' }, orb, ring);
  let ox = 0, oy = 0, sx = 0, sy = 0;
  const place = () => { orb.style.transform = `translate(${ox}px,${oy}px)`; };
  const inGoal = () => {
    const a = orb.getBoundingClientRect(), b = ring.getBoundingClientRect();
    return Math.hypot(a.x + a.width / 2 - b.x - b.width / 2, a.y + a.height / 2 - b.y - b.height / 2) < b.width * 0.4;
  };
  bindGesture(orb, {
    start(x, y) { sx = x - ox; sy = y - oy; setClass(orb, 'held', true); },
    move(x, y) { ox = x - sx; oy = y - sy; place(); setClass(ring, 'near', inGoal()); },
    end(cancelled) {
      setClass(orb, 'held', false);
      if (!cancelled && inGoal()) {
        setClass(s2, 'won', true);
        clearTimeout(timer); timer = window.setTimeout(() => { if (step === 1) go(2); }, 600);
      } else { setClass(ring, 'near', false); ox = oy = 0; place(); }
    },
  });

  const pick = (m: ModeName, ic: IconName, title: string, text: string) =>
    h('button', { type: 'button', class: 'pick', 'data-air': true, html: icon(ic), onclick: () => finish(m) }, h('b', {}, title), h('span', {}, text));
  const s3 = h('div', { class: 'stage s3' }, pick('music', 'music', 'Music', 'Play and bend sound'), pick('workspace', 'cube', 'Workspace', 'Load and handle 3D models'));

  const stages = [s1, s2, s3];
  const title = h('h2'), text = h('p');
  const next = button({ label: 'Next', class: 'primary', onclick: () => go(step + 1) });
  const skip = button({ label: 'Skip', class: 'ghost', onclick: () => finish(sh.deps.getMode()) });
  const row = h('div', { class: 'row' }, skip, next);
  const el = h('div', { class: 'screen intro' }, title, text, h('div', { class: 'stages' }, ...stages), row);

  let timer = 0;
  function finish(m: ModeName) { clearTimeout(timer); onDone(m); }
  function go(n: number) {
    step = n; held = 0;
    stages.forEach((s, i) => { s.hidden = i !== n; });
    [title.textContent, text.textContent] = STEPS[n];
    row.hidden = n === STEPS.length - 1;
    ox = oy = 0; place(); setClass(s2, 'won', false); setClass(ring, 'near', false);
    sh.layoutChanged();
  }

  return {
    el, start() { go(0); },
    confirm() { if (step < STEPS.length - 1) go(step + 1); else finish(sh.deps.getMode()); },
    skip() { finish(sh.deps.getMode()); },
    update(ctx: FrameContext) {
      if (step !== 0) return;
      const { hands } = ctx.tracking, n = +hands.left.present + +hands.right.present;
      setClass(left, 'on', hands.left.present); setClass(right, 'on', hands.right.present);
      held = n ? held + ctx.dt * (n === 2 ? 1 : 0.35) : 0;
      if (held > 1.1) go(1);
    },
    dispose() { clearTimeout(timer); },
  };
}
