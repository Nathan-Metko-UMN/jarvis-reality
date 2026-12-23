import type { FrameContext, ModeName } from '../core/types';
import { clamp } from '../core/math';
import { bindGesture } from './airdom';
import { button } from './controls';
import { h, setClass, setText, setVar } from './dom';
import { hand } from './hands';
import { icon, type IconName } from './icons';
import type { Shell } from './shell';

/** Four short, skippable steps. Each one completes by doing the thing. */
export function createIntro(sh: Shell, onDone: (mode: ModeName) => void) {
  const STEPS = [
    ['Show your hands', 'Sit about an arm\'s length from the screen and hold both hands up, palms toward the camera.'],
    ['Pinch to grab', 'Touch your thumb and index finger together on the orb, carry it into the ring, then let go.'],
    ['Move your head', 'Lean left and right. The room behind the glass shifts with you, like looking through a window.'],
    ['You are ready', 'Pick where to begin. Press H at any time to see every gesture.'],
  ] as const;
  let step = 0, held = 0, lo = Infinity, hi = -Infinity, simulated = false;

  const handSvg = (side: 'left' | 'right') => `<svg viewBox="0 0 100 120">${hand('open', { x: 50, y: 62, scale: 0.92, side })}</svg>`;
  const left = h('div', { class: 'show-hand', html: handSvg('left') }, h('em', {}, 'Left'));
  const right = h('div', { class: 'show-hand', html: handSvg('right') }, h('em', {}, 'Right'));
  const s1 = h('div', { class: 'stage s1' }, left, right);

  const orb = h('div', { class: 'orb', role: 'button', 'aria-label': 'Orb: pinch and drag it into the ring' }, h('i'));
  const ring = h('div', { class: 'goal' });
  const s2 = h('div', { class: 'stage s2' }, ring, orb);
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
      if (!cancelled && inGoal()) { setClass(s2, 'won', true); later(800); } else { setClass(ring, 'near', false); ox = oy = 0; place(); }
    },
  });

  const headDot = h('b'), gauge = h('div', { class: 'gauge' }, h('i'), headDot, h('i'));
  const centre = button({ icon: 'recenter', label: 'This is my centre', onclick: () => sh.recenter() });
  const s3 = h('div', { class: 'stage s3' }, h('div', { class: 'gauge-box' }, h('div', { class: 'gauge-ic', html: icon('face') }), gauge), centre);

  const pick = (m: ModeName, ic: IconName, title: string, text: string) =>
    h('button', { type: 'button', class: 'pick', 'data-air': true, html: icon(ic), onclick: () => finish(m) }, h('b', {}, title), h('span', {}, text));
  const s4 = h('div', { class: 'stage s4' }, pick('workspace', 'cube', 'Workspace', 'Load and handle 3D models'), pick('music', 'music', 'Music', 'Play and bend sound'));

  const stages = [s1, s2, s3, s4];
  const title = h('h2'), text = h('p'), dots = h('div', { class: 'dots' }, ...STEPS.map(() => h('i')));
  const next = button({ label: 'Next', class: 'primary', onclick: () => go(step + 1) });
  const skip = button({ label: 'Skip intro', class: 'ghost', onclick: () => finish(sh.deps.getMode()) });
  const card = h('div', { class: 'intro-card panel-look' }, dots, title, text, h('div', { class: 'row' }, skip, next));
  const el = h('div', { class: 'screen intro' }, h('div', { class: 'stages' }, ...stages), card);

  let timer = 0;
  const later = (ms: number) => { const at = step; clearTimeout(timer); timer = window.setTimeout(() => { if (step === at) go(at + 1); }, ms); };
  function finish(m: ModeName) { clearTimeout(timer); onDone(m); }
  function go(n: number) {
    if (n >= STEPS.length) { finish(sh.deps.getMode()); return; }
    step = n; held = 0; lo = Infinity; hi = -Infinity;
    stages.forEach((s, i) => { s.hidden = i !== n; });
    [...dots.children].forEach((d, i) => { setClass(d, 'on', i === n); setClass(d, 'done', i < n); });
    title.textContent = STEPS[n][0]; text.textContent = STEPS[n][1];
    next.hidden = skip.hidden = n === STEPS.length - 1;
    ox = oy = 0; place(); setClass(s2, 'won', false); setClass(ring, 'near', false); setClass(s3, 'won', false);
    card.animate([{ opacity: 0.2, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' });
    sh.layoutChanged();
  }

  return {
    el, start() { go(0); },
    confirm() { if (step < STEPS.length - 1) go(step + 1); else finish(sh.deps.getMode()); },
    skip() { finish(sh.deps.getMode()); },
    update(ctx: FrameContext) {
      const { hands, head } = ctx.tracking;
      simulated = sh.deps.tracker.status.kind === 'simulated';
      if (step === 0) {
        setClass(left, 'on', hands.left.present); setClass(right, 'on', hands.right.present);
        const n = +hands.left.present + +hands.right.present;
        held = n ? held + ctx.dt * (n === 2 ? 1 : 0.35) : 0;
        if (held > 1.1) go(1);
      } else if (step === 2) {
        const x = head.present || simulated ? head.eye.x : 0;
        setVar(headDot, '--x', clamp(x / 3, -1, 1));
        setClass(gauge, 'off', !head.present && !simulated);
        if (head.present) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
        if (hi - lo > 1.3 && !s3.classList.contains('won')) { setClass(s3, 'won', true); setText(text, 'That is it. Sit comfortably, press "This is my centre", then Next.'); }
      }
    },
    dispose() { clearTimeout(timer); },
  };
}
