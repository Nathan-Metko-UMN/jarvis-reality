import { damp } from '../core/math';
import type { FrameContext, ModeName, Settings } from '../core/types';
import { button, slider } from './controls';
import { h, setClass, setText, setVar } from './dom';
import { DepthMove, fovFor, HeadMove, judge, Stillness, TOO_LATE, type Depth, type HeadSample, type Move, type Way } from './headTrial';
import { icon } from './icons';
import { CARD_HOW, createCard } from './settingsPanel';
import type { Shell } from './shell';

const OFFERED = 'jarvis-reality.3d-offered';
type Step = 'card' | 'sit' | 'move' | 'depth' | 'distance' | 'window';
type Kept = 'arWorkspace' | 'parallax' | 'headFlip' | 'cameraMirrored' | 'screenInches' | 'cameraFov' | 'scaleLocked' | 'centred';
/** Seconds without a face after which the reason is spelled out. */
const NO_FACE = 1.5;

/**
 * Fits the head-tracked room to the person in front of it, in about a minute: how big the screen is, where they sit, which way
 * round the camera sees them, whether it sees them come closer, how far away they really are and, looking at the real scene,
 * whether it feels like a window. With all of that known, the scene can be locked to its real size.
 */
export function createCalibration3d(sh: Shell, close: () => void) {
  const { deps } = sh, { settings, log, tracker } = deps;
  const title = h('h2'), text = h('p'), live = h('b', { role: 'status' });
  const ring = h('div', { class: 'check-ring', html: `<svg viewBox="-50 -50 100 100"><circle r="45"/><circle class="arc" r="45" pathLength="100"/></svg>${icon('chevron')}` });
  const skip = button({ label: 'Skip this step (Space)', class: 'small', onclick: () => next(true) }), ok = button({ label: 'That is right (Enter)', class: 'primary', onclick: () => next(false) });
  const card = createCard(sh), number = h('output'), cm = h('small');
  number.append(document.createTextNode(' '), cm);
  const far = h('div', { class: 'calib3-far' }, h('div', {}, button({ label: '\u2212', class: 'step', title: 'Less (left arrow)', onclick: () => nudge(-1) }), number, button({ label: '+', class: 'step', title: 'More (right arrow)', onclick: () => nudge(1) })),
    h('p', {}, 'No ruler? A sheet of letter paper is 11 inches long, two of them end to end are 22.'));
  const ask = h('div', { class: 'calib3-ask' }, title, text, card.el, far, ring, live, h('div', { class: 'row' }, ok, skip, button({ label: 'Cancel (Esc)', class: 'small ghost', onclick: () => cancel() })));

  const question = h('h2'), how = h('p'), notes = h('ul', { class: 'calib3-notes' });
  const strength = slider({ label: 'Strength', min: 0, max: 2, step: 0.05, value: 1, format: v => (v ? `${v.toFixed(2)}x` : 'Off'), onInput: v => { if (!before) return; sh.live({ parallax: v }); offerLock(); } });
  const done = button({ label: 'Save (Enter)', class: 'primary big', onclick: () => finish() });
  const wrong = button({ label: 'It moves the wrong way (W)', class: 'big', onclick: () => flip() });
  const look = h('div', { class: 'calib3-look panel' }, question, how, notes,
    h('div', { class: 'row' }, strength.el, done, wrong, button({ label: 'Cancel (Esc)', class: 'ghost', onclick: () => cancel() })));
  const el = h('div', { class: 'screen calib3', role: 'dialog', 'aria-label': '3D calibration' }, ask, look);

  let again = 0, step: Step = 'sit', t = 0, noFace = 0, still = new Stillness(), move = new HeadMove('left', 0), moves: Move[] = [], flips = 0;
  let depth = new DepthMove('near', 6), leans: boolean[] = [];
  /** The real distance as a multiple of the measured one; and whether the user has said that it is right. */
  let ratio = 1, measured = false;
  let before: { mode: ModeName; s: Pick<Settings, Kept> } | null = null;
  const head: HeadSample = { present: false, x: 0, y: 0, z: 6 };
  /** `home`: how far beside the camera they sit; `camera`: how far that is beside the middle of the window. */
  let fresh = true, middle = 0, home = 0, camera = 0;
  /** How late the room follows the head, ms, 0 = not known; and whether that is so late that the effect is not shown. */
  let late = 0, off = false, told = false;

  function go(s: Step) {
    step = s; t = noFace = 0;
    setText(ok.firstElementChild!, s === 'distance' ? 'I measured this (Enter)' : 'That is right (Enter)');
    ask.hidden = s === 'window'; look.hidden = s !== 'window';
    setClass(el, 'see', s === 'window');
    setVar(ring, '--p', 0); setText(live, ' ');
    card.el.hidden = s !== 'card'; far.hidden = s !== 'distance'; ring.hidden = s === 'card' || s === 'distance'; ok.hidden = !ring.hidden;
    if (s === 'card') { card.open(); say('First, the size of your screen', CARD_HOW, ''); }
    if (s === 'distance') { ratio = 1; say('Sit normally again. How far are your eyes from the camera?', 'The number below is only a guess, and the camera should be on this screen. Measure straight from your eyes to the camera, then set what you measured with the left and right arrow keys. It follows your head, so you can move while you do it.', ''); }
    if (s === 'sit') { still = new Stillness(); if (moves.length) say('Back to the middle', 'Sit how you normally sit and look at the middle of the screen.', ''); else say('Sit how you normally sit and look at the middle of the screen', 'Keep still until the ring is full.', ''); }
    if (s === 'window') { ask3(); show(); }
    sh.layoutChanged();
  }
  function say(a: string, b: string, way: Way | Depth | '') { setText(title, a); setText(text, b); ring.dataset.way = way; }
  function lean(way: Way, a: string, b: string) { move = new HeadMove(way, middle, moves[moves.length - 1]?.seen ?? ''); go('move'); say(a, b, way); }
  function deeper(asked: Depth) {
    depth = new DepthMove(asked, head.z); go('depth');
    if (asked === 'near') say('Now lean toward the screen', 'Slowly, by about the width of your hand, until the circle fills the dashed one.', asked);
    else say('And lean back again', 'Slowly, away from the screen.', asked);
  }
  /** Inches, because the user reads them off a ruler; half an inch is as good as anybody measures this. */
  const inches = () => head.z * ratio * 10 / 2.54;
  function nudge(d: number) {
    if (!head.present) return;
    const want = (Math.round(inches() * 2) + d) / 2, { cameraFov } = settings.value, fov = fovFor(cameraFov, head.z, want * 0.254);
    // No camera sees wider or narrower than that.
    ratio = Math.tan(cameraFov * Math.PI / 360) / Math.tan(fov * Math.PI / 360);
    showDistance();
  }
  function showDistance() {
    const i = inches();
    setText(number.firstChild as Text, head.present ? `${(Math.round(i * 2) / 2).toFixed(1)} in` : 'No face'); setText(cm, head.present ? `${Math.round(i * 2.54)} cm` : 'in view');
  }
  /** Real size needs the true distance and an effect of exactly 1. */
  function offerLock() {
    const lock = measured && Math.abs(strength.value - 1) < 0.001;
    setText(done.firstElementChild!, lock ? 'Lock real scale (Enter)' : 'Save (Enter)');
    return lock;
  }
  function ask3() {
    setText(question, flips ? 'And now? Does it look like a window you can look through?' : 'Does it look like a window you can look through?');
    setText(how, tracker.status.kind === 'simulated' ? 'Hold Alt and move the mouse: that moves your head. Go left, and what is behind the glass goes left with you.'
      : 'Close one eye: two eyes can tell that the screen is flat, and one cannot. Then move your head from side to side. The front edge of the room stays on the screen, and what is behind it goes along with you. Lean in and you see more of the room.');
  }
  function show() {
    const s = settings.value, list: [string, (() => void)?, string?][] = [], m = judge(moves);
    if (s.cameraMirrored !== before!.s.cameraMirrored) list.push([s.cameraMirrored ? 'Your camera already mirrors its picture. The app now allows for that, for your hands as well.' : 'Your camera does not mirror its picture after all. That setting is now off, for your hands as well.', () => { log.event('calib3d-undo-mirror'); settings.set({ cameraMirrored: before!.s.cameraMirrored }); clearTimeout(again); again = window.setTimeout(() => tracker.recenter(), 700); show(); }]);
    else if (m === 'unclear') list.push(['The camera could not tell which way your head moved, so nothing was changed.']);
    else if (leans.includes(false)) list.push(['The camera hardly saw you come closer or go back. More light on your face helps; you can repeat this at any time.']);
    // Hardly anybody sits so far to the side: rather the camera does, on a laptop beside the monitor for example.
    if (tracker.status.kind !== 'simulated' && head.present && !s.centred && Math.abs(home) > 1.5) list.push([`You sit ${Math.round(Math.abs(home) * 10 / 2.54)} inches beside the camera. Is the camera on another screen?`, () => { log.event('calib3d-centred'); settings.set({ centred: true }); tracker.recenter(); show(); }, 'Yes, another screen']);
    if (measured && s.parallax !== 1) list.push(['At a strength of 1.00x everything has its real size, and you can lock it.']);
    told = off;
    if (off) list.push([`Head tracking is too slow for this effect right now: the room would follow you ${(late / 1000).toFixed(1)} seconds late, so it stands still. Close other programs, or set Quality to Low in the settings.`]);
    notes.replaceChildren(...list.map(([what, undo, name]) => h('li', {}, h('span', {}, what), undo && button({ label: name ?? 'Undo', class: 'small', onclick: undo }))));
    notes.hidden = !list.length; strength.set(s.parallax); offerLock(); sh.layoutChanged();
  }

  /** The step is over: by itself, or because the user skipped it. */
  function next(skipped: boolean) {
    if (step === 'card') {
      if (!skipped) card.save();
      log.event('calib3d-screen', { skipped, inches: settings.value.screenInches });
      go(tracker.status.kind === 'simulated' ? 'window' : 'sit'); return;
    }
    if (step === 'depth') {
      const r = depth.result;
      log.event('calib3d-lean', { asked: depth.asked, seen: skipped ? 'skipped' : r!.seen, distance: round(r?.distance ?? 0), seconds: round(t) });
      if (!skipped) leans.push(r!.seen);
      if (!skipped && depth.asked === 'near' && r!.seen) deeper('far'); else go('distance');
      return;
    }
    if (step === 'distance') {
      const s = settings.value, sure = !skipped && head.present, fov = sure && ratio !== 1 ? fovFor(s.cameraFov, head.z, head.z * ratio) : s.cameraFov;
      if (!skipped && !sure) return; // nobody there to be measured
      log.event('calib3d-distance', { skipped, seenCm: Math.round(head.z * 10), realCm: Math.round(head.z * ratio * 10), viewAngle: round(fov) });
      measured = sure;
      if (sure) { settings.set({ cameraFov: round(fov), scaleLocked: true, parallax: 1 }); head.z *= ratio; }
      go('window'); return;
    }
    if (step === 'sit') {
      log.event('calib3d-sit', { skipped, seconds: round(t) });
      if (!skipped) tracker.recenter();
      middle = head.x; home = head.x - camera;
      if (skipped && !head.present) { go('window'); return; }
      if (moves.length) { deeper('near'); return; }
      lean('left', 'Move your head to the left', 'Lean over by about the width of your hand.');
      return;
    }
    if (step !== 'move') return;
    const m = move.result;
    log.event('calib3d-move', { asked: move.asked, seen: skipped ? 'skipped' : m!.seen || 'nothing', distance: round(m?.distance ?? 0), seconds: round(t), late: Math.round(late) });
    if (skipped) { deeper('near'); return; }
    moves.push(m!);
    const v = judge(moves);
    if (v === 'more') { lean('right', 'Now to the right', 'All the way over to the other side.'); return; }
    if (v === 'again') { const way = moves[moves.length - 1].asked === 'left' ? 'right' : 'left'; lean(way, `Once more, to the ${way}`, 'Your camera may show you the wrong way round. This makes sure of it.'); return; }
    if (v === 'mirrored') settings.set({ cameraMirrored: !settings.value.cameraMirrored });
    log.event('calib3d-direction', { verdict: v, cameraMirrored: settings.value.cameraMirrored });
    // With the picture turned round, "straight on" is somewhere else as well.
    if (v === 'mirrored') go('sit'); else deeper('near');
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
    if (all) sh.live({ parallax: s.parallax }); // replaces a last move of the slider that is still on its way
    if (deps.getMode() !== mode) sh.setMode(mode);
  }
  function finish() {
    if (step !== 'window') return;
    const { parallax, headFlip, cameraMirrored } = settings.value, lock = offerLock(), locked = lock || (!measured && settings.value.scaleLocked && strength.value === 1);
    log.event('calib3d-done', { parallax: strength.value, headFlip, cameraMirrored, flips, locked, late: Math.round(late) });
    if (parallax !== strength.value) sh.live({ parallax: strength.value });
    if (parallax !== strength.value || settings.value.scaleLocked !== locked) settings.set({ parallax: strength.value, scaleLocked: locked }); // its last move may still be on its way
    restore(false); close();
    sh.toast(lock ? 'Real scale is locked. You can unlock it in the settings.' : 'The 3D view is set up. You can repeat it in the settings at any time.', 'success');
  }
  function cancel() { log.event('calib3d-cancel', { step }); restore(true); close(); }

  return {
    el, cancel,
    open() {
      const s = settings.value;
      fresh = true; late = 0; off = false;
      before = { mode: deps.getMode(), s: { arWorkspace: s.arWorkspace, parallax: s.parallax, headFlip: s.headFlip, cameraMirrored: s.cameraMirrored, screenInches: s.screenInches, cameraFov: s.cameraFov, scaleLocked: s.scaleLocked, centred: s.centred } };
      remember(); moves = []; leans = []; flips = 0; measured = false; home = 0;
      if (before.mode !== 'workspace') sh.setMode('workspace');
      // The steps to the left and right find out about the direction; an old correction would only spoil the answer.
      settings.set({ arWorkspace: false, headFlip: false, ...(s.parallax < 0.3 ? { parallax: 1 } : {}) }); // switched off there is nothing to look at
      log.event('calib3d-start', { headFlip: s.headFlip, cameraMirrored: s.cameraMirrored, parallax: s.parallax, mouse: tracker.status.kind === 'simulated' });
      go('card');
    },
    /** True when the key was meant for this. */
    key(e: KeyboardEvent): boolean {
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (d && e.defaultPrevented) return true; // the slider or the card has the focus and has done it
      if (step === 'window' && d) { const v = Math.min(2, Math.max(0, strength.value + d * 0.05)); strength.set(+v.toFixed(2)); settings.set({ parallax: strength.value }); offerLock(); return true; }
      if (step === 'card' && d) { card.nudge(d * (e.shiftKey ? 10 : 1)); return true; }
      if (step === 'distance' && d) { nudge(d); return true; }
      if (e.repeat) return e.code === 'Space' || e.key === 'Enter';
      if (step === 'window' && e.code === 'KeyW') { flip(); return true; }
      if (e.code !== 'Space' && e.key !== 'Enter') return false;
      if (step === 'window') finish(); else next(e.code === 'Space' || ok.hidden === true);
      return true;
    },
    update(ctx: FrameContext) {
      t += ctx.dt; camera = ctx.screen.cameraX ?? 0;
      const sense = deps.head?.(), { eye, present: tracked } = ctx.tracking.head, st = tracker.status, present = sense ? sense.seen : tracked;
      const x = sense ? sense.absolute.x : eye.x * (ctx.settings.headFlip ? -1 : 1), z = sense ? sense.absolute.z : eye.z, y = sense ? sense.absolute.y : eye.y;
      if (present) { const k = fresh ? 1 : damp(14, ctx.dt); head.x += (x - head.x) * k; head.y += (y - head.y) * k; head.z += (z - head.z) * (fresh ? 1 : damp(6, ctx.dt)); }
      head.present = present; fresh = !present;
      if (st.kind === 'running') { late = sense?.lagMs ?? st.latencyMs; off = present && (sense ? sense.strength < 0.5 : late > TOO_LATE); }
      if (step === 'window') { if (off !== told) show(); return; }
      if (step === 'card') return;
      noFace = present ? 0 : noFace + ctx.dt;
      const p = step === 'sit' ? (t > 0.8 ? still.update(ctx.dt, head) : 0) : step === 'move' ? (move.update(ctx.dt, head), move.progress) : step === 'depth' ? (depth.update(ctx.dt, head), depth.progress) : 0;
      if (step === 'distance') showDistance();
      // Nearer is bigger, as in a mirror, only more so.
      if (step === 'depth') { const s = depth.asked === 'near' ? 1 : 2, e = depth.asked === 'near' ? 2 : 1; setVar(ring, '--size', s + (e - s) * p); setVar(ring, '--goal', e); }
      setVar(ring, '--p', p);
      setText(live, noFace > NO_FACE ? 'No face in view. Is there light on your face?' : present ? 'Face seen' : ' ');
      if (step === 'sit' ? p >= 1 : step === 'move' ? move.result : step === 'depth' && depth.result) next(false);
    },
  };
}
const round = (v: number) => Math.round(v * 100) / 100;
function remember() { try { localStorage.setItem(OFFERED, '1'); } catch { /* it is offered again next time */ } }
const offered = () => { try { return localStorage.getItem(OFFERED) !== null; } catch { return true; } };

/** Offers the calibration once, the first time the camera shows the hologram room. */
export function createOffer3d(sh: Shell) {
  const el = h('div', { class: 'panel offer for-workspace', role: 'status' }, h('span', {}, 'Fit the 3D view to you and lock the real scale? It takes about a minute.'),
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
