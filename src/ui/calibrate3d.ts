import { damp } from '../core/math';
import type { FrameContext, ModeName, Settings } from '../core/types';
import { button, slider } from './controls';
import { h, setClass, setText, setVar } from './dom';
import { HeadMove, judge, Stillness, TOO_LATE, type HeadSample, type Move, type Way } from './headTrial';
import { icon } from './icons';
import type { Shell } from './shell';

const OFFERED = 'jarvis-reality.3d-offered';
type Step = 'sit' | 'move' | 'window';
/** Seconds without a face after which the reason is spelled out. */
const NO_FACE = 1.5;

/**
 * Fits the head-tracked room to the person in front of it, in under half a minute: where they sit, which way round the camera
 * sees them, and, looking at the real scene, whether it feels like a window.
 */
export function createCalibration3d(sh: Shell, close: () => void) {
  const { deps } = sh, { settings, log, tracker } = deps;
  const title = h('h2'), text = h('p'), live = h('b', { role: 'status' });
  const ring = h('div', { class: 'check-ring', html: `<svg viewBox="-50 -50 100 100"><circle r="45"/><circle class="arc" r="45" pathLength="100"/></svg>${icon('chevron')}` });
  const skip = button({ label: 'Skip this step (Space)', class: 'small', onclick: () => next(true) });
  const ask = h('div', { class: 'calib3-ask' }, title, text, ring, live, h('div', { class: 'row' }, skip, button({ label: 'Cancel (Esc)', class: 'small ghost', onclick: () => cancel() })));

  const question = h('h2'), how = h('p'), notes = h('ul', { class: 'calib3-notes' });
  const strength = slider({ label: 'Strength', min: 0, max: 2, step: 0.05, value: 1, format: v => (v ? `${v.toFixed(2)}x` : 'Off'), onInput: v => sh.live({ parallax: v }) });
  const wrong = button({ label: 'It moves the wrong way (W)', class: 'big', onclick: () => flip() });
  const look = h('div', { class: 'calib3-look panel' }, question, how, notes,
    h('div', { class: 'row' }, strength.el, button({ label: 'Yes (Enter)', class: 'primary big', onclick: () => finish() }), wrong, button({ label: 'Cancel (Esc)', class: 'ghost', onclick: () => cancel() })));
  const el = h('div', { class: 'screen calib3', role: 'dialog', 'aria-label': '3D calibration' }, ask, look);

  let again = 0, step: Step = 'sit', t = 0, noFace = 0, still = new Stillness(), move = new HeadMove('left', 0), moves: Move[] = [], flips = 0;
  let before: { mode: ModeName; s: Pick<Settings, 'arWorkspace' | 'parallax' | 'headFlip' | 'cameraMirrored'> } | null = null;
  const head: HeadSample = { present: false, x: 0, y: 0 };
  let fresh = true, middle = 0;
  /** How late the room follows the head, ms, 0 = not known; and whether that is so late that the effect is not shown. */
  let late = 0, off = false, told = false;

  function go(s: Step) {
    step = s; t = noFace = 0;
    ask.hidden = s === 'window'; look.hidden = s !== 'window';
    setClass(el, 'see', s === 'window');
    setVar(ring, '--p', 0); setText(live, ' ');
    if (s === 'sit') { still = new Stillness(); if (moves.length) say('Back to the middle', 'Sit how you normally sit and look at the middle of the screen.', ''); else say('Sit how you normally sit and look at the middle of the screen', 'Keep still until the ring is full.', ''); }
    if (s === 'window') { ask3(); show(); }
    sh.layoutChanged();
  }
  function say(a: string, b: string, way: Way | '') { setText(title, a); setText(text, b); ring.dataset.way = way; }
  function lean(way: Way, a: string, b: string) { move = new HeadMove(way, middle, moves[moves.length - 1]?.seen ?? ''); go('move'); say(a, b, way); }
  function ask3() {
    setText(question, flips ? 'And now? Does it look like a window you can look through?' : 'Does it look like a window you can look through?');
    setText(how, tracker.status.kind === 'simulated' ? 'Hold Alt and move the mouse: that moves your head. Go left, and what is behind the glass goes left with you.'
      : 'Move your head slowly from side to side. Go left, and what is behind the glass goes left with you.');
  }
  function show() {
    const s = settings.value, list: [string, (() => void)?][] = [], m = judge(moves);
    if (s.cameraMirrored !== before!.s.cameraMirrored) list.push([s.cameraMirrored ? 'Your camera already mirrors its picture. The app now allows for that, for your hands as well.' : 'Your camera does not mirror its picture after all. That setting is now off, for your hands as well.', () => { log.event('calib3d-undo-mirror'); settings.set({ cameraMirrored: before!.s.cameraMirrored }); clearTimeout(again); again = window.setTimeout(() => tracker.recenter(), 700); show(); }]);
    else if (m === 'unclear') list.push(['The camera could not tell which way your head moved, so nothing was changed.']);
    told = off;
    if (off) list.push([`Head tracking is too slow for this effect right now: the room would follow you ${(late / 1000).toFixed(1)} seconds late, so it stands still. Close other programs, or set Quality to Low in the settings.`]);
    notes.replaceChildren(...list.map(([what, undo]) => h('li', {}, h('span', {}, what), undo && button({ label: 'Undo', class: 'small', onclick: undo }))));
    notes.hidden = !list.length; strength.set(s.parallax); sh.layoutChanged();
  }

  /** The step is over: by itself, or because the user skipped it. */
  function next(skipped: boolean) {
    if (step === 'sit') {
      log.event('calib3d-sit', { skipped, seconds: round(t) });
      if (!skipped) tracker.recenter();
      middle = head.x;
      if (moves.length || (skipped && !head.present)) { go('window'); return; }
      lean('left', 'Move your head to the left', 'Lean over by about the width of your hand.');
      return;
    }
    if (step !== 'move') return;
    const m = move.result;
    log.event('calib3d-move', { asked: move.asked, seen: skipped ? 'skipped' : m!.seen || 'nothing', distance: round(m?.distance ?? 0), seconds: round(t), late: Math.round(late) });
    if (skipped) { go('window'); return; }
    moves.push(m!);
    const v = judge(moves);
    if (v === 'more') { lean('right', 'Now to the right', 'All the way over to the other side.'); return; }
    if (v === 'again') { const way = moves[moves.length - 1].asked === 'left' ? 'right' : 'left'; lean(way, `Once more, to the ${way}`, 'Your camera may show you the wrong way round. This makes sure of it.'); return; }
    if (v === 'mirrored') settings.set({ cameraMirrored: !settings.value.cameraMirrored });
    log.event('calib3d-direction', { verdict: v, cameraMirrored: settings.value.cameraMirrored });
    // With the picture turned round, "straight on" is somewhere else as well.
    go(v === 'mirrored' ? 'sit' : 'window');
  }
  function flip() {
    if (step !== 'window') return;
    flips++;
    settings.set({ headFlip: !settings.value.headFlip });
    log.event('calib3d-flip', { headFlip: settings.value.headFlip, late: Math.round(late) });
    ask3(); show();
  }
  function restore(all: boolean) {
    if (!before) return;
    const { mode, s } = before; before = null;
    settings.set(all ? s : { arWorkspace: s.arWorkspace });
    if (deps.getMode() !== mode) sh.setMode(mode);
  }
  function finish() {
    if (step !== 'window') return;
    const { parallax, headFlip, cameraMirrored } = settings.value;
    log.event('calib3d-done', { parallax: strength.value, headFlip, cameraMirrored, flips, late: Math.round(late) });
    if (parallax !== strength.value) settings.set({ parallax: strength.value }); // its last move may still be on its way
    restore(false); close();
    sh.toast('The 3D view is set up. You can repeat it in the settings at any time.', 'success');
  }
  function cancel() { log.event('calib3d-cancel', { step }); restore(true); close(); }

  return {
    el, cancel,
    open() {
      const s = settings.value;
      fresh = true; late = 0; off = false;
      before = { mode: deps.getMode(), s: { arWorkspace: s.arWorkspace, parallax: s.parallax, headFlip: s.headFlip, cameraMirrored: s.cameraMirrored } };
      remember(); moves = []; flips = 0;
      if (before.mode !== 'workspace') sh.setMode('workspace');
      settings.set({ arWorkspace: false, ...(s.parallax < 0.3 ? { parallax: 1 } : {}) }); // switched off there is nothing to look at
      log.event('calib3d-start', { headFlip: s.headFlip, cameraMirrored: s.cameraMirrored, parallax: s.parallax, mouse: tracker.status.kind === 'simulated' });
      go(tracker.status.kind === 'simulated' ? 'window' : 'sit');
    },
    /** True when the key was meant for this. */
    key(e: KeyboardEvent): boolean {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (step === 'window' && d) { const v = Math.min(2, Math.max(0, strength.value + d * 0.05)); strength.set(+v.toFixed(2)); settings.set({ parallax: strength.value }); return true; }
      if (e.repeat) return e.code === 'Space' || e.key === 'Enter';
      if (step === 'window' && e.code === 'KeyW') { flip(); return true; }
      if (e.code !== 'Space' && e.key !== 'Enter') return false;
      if (step === 'window') finish(); else next(true);
      return true;
    },
    update(ctx: FrameContext) {
      t += ctx.dt;
      const sense = deps.head?.(), { eye, present: tracked } = ctx.tracking.head, st = tracker.status, present = sense ? sense.seen : tracked;
      const x = sense ? sense.absolute.x : eye.x * (ctx.settings.headFlip ? -1 : 1), y = sense ? sense.absolute.y : eye.y * (ctx.settings.headFlip ? -1 : 1);
      if (present) { const k = fresh ? 1 : damp(14, ctx.dt); head.x += (x - head.x) * k; head.y += (y - head.y) * k; }
      head.present = present; fresh = !present;
      if (st.kind === 'running') { late = sense?.lagMs ?? st.latencyMs; off = present && (sense ? sense.strength < 0.5 : late > TOO_LATE); }
      if (step === 'window') { if (off !== told) show(); return; }
      noFace = present ? 0 : noFace + ctx.dt;
      const p = step === 'sit' ? (t > 0.8 ? still.update(ctx.dt, head) : 0) : (move.update(ctx.dt, head), move.progress);
      setVar(ring, '--p', p);
      setText(live, noFace > NO_FACE ? 'No face in view. Is there light on your face?' : present ? 'Face seen' : ' ');
      if (step === 'sit' ? p >= 1 : move.result) next(false);
    },
  };
}
const round = (v: number) => Math.round(v * 100) / 100;
function remember() { try { localStorage.setItem(OFFERED, '1'); } catch { /* it is offered again next time */ } }
const offered = () => { try { return localStorage.getItem(OFFERED) !== null; } catch { return true; } };

/** Offers the calibration once, the first time the camera shows the hologram room. */
export function createOffer3d(sh: Shell) {
  const el = h('div', { class: 'panel offer for-workspace', role: 'status' }, h('span', {}, 'Fit the 3D view to you? It takes about 20 seconds.'),
    button({ label: 'Set up', class: 'primary', onclick: () => sh.calibrate3d() }), button({ label: 'Not now', class: 'ghost', onclick: () => { left = 0; } }));
  el.hidden = true;
  let left = -1, ran = 0, done = offered();
  return {
    el,
    /** `room`: the camera runs and nothing covers the hologram room. */
    update(dt: number, room: boolean) {
      if (done) return;
      if (left < 0) { ran = room ? ran + dt : 0; if (ran > 3) { left = 40; remember(); el.hidden = false; sh.layoutChanged(); } return; }
      if (room) left -= dt;
      if (left <= 0) { done = true; el.hidden = true; sh.layoutChanged(); }
    },
    stop() { if (left >= 0) left = 0; else done = true; },
  };
}
