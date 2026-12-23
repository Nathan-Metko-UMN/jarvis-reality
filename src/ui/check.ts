import type { FrameContext, InstrumentName, ModeName, Vec3 } from '../core/types';
import { effectiveEye, projectToScreen } from '../core/projection';
import { button } from './controls';
import { CHECK_TASKS, CUBE, describe, PracticeCube, type CheckTask, type Judge, type Sight } from './checkTasks';
import { h, setClass, setText, setVar } from './dom';
import { arrow, diagram, hand, PICTURES } from './hands';
import { icon } from './icons';
import type { Meter } from './meter';
import type { Shell } from './shell';

const L = 'left' as const;
const box = (x: number, y: number, r: number) => `<path class="obj" d="M${x - r} ${y - r}h${2 * r}v${2 * r}h${-2 * r}zM${x - r} ${y - r}l${r * .5} ${-r * .5}h${2 * r}l${-r * .5} ${r * .5}M${x + r} ${y + r}l${r * .5} ${-r * .5}v${-2 * r}"/>`;
const PICTURE: Record<string, string> = {
  'big-swipe': PICTURES.swipeSide, 'big-both': PICTURES.swipeBoth,
  'open-both': diagram(hand('spread', { x: 58, y: 58, scale: .8, side: L }) + hand('spread', { x: 142, y: 58, scale: .8 }), 'Two open hands'),
  'pinch-hold': diagram(hand('pinch', { x: 100, y: 60, scale: .9 }), 'Thumb and index finger touch'),
  'let-go': diagram(hand('pinch', { x: 54, y: 60, scale: .72, dim: true }) + arrow('M88 58H112') + hand('spread', { x: 150, y: 60, scale: .72 }), 'Open the fingers'),
  'move-left': diagram(box(96, 52, 18) + hand('pinch', { x: 142, y: 62, scale: .75 }) + arrow('M66 52H22'), 'Pinch the cube and move left'),
  turn: diagram(box(78, 52, 18) + hand('pinch', { x: 124, y: 62, scale: .75 }) + arrow('M156 24C176 34 182 58 170 78'), 'Pinch the cube and turn the hand'),
  push: diagram(box(100, 26, 9) + hand('pinch', { x: 114, y: 76, scale: .7 }) + arrow('M56 92 76 30') + '<path class="thin" d="M44 8H156V20H44z"/>', 'Pinch the cube and move it toward the screen'),
  pull: diagram(box(84, 66, 21) + hand('pinch', { x: 136, y: 74, scale: .8 }) + arrow('M52 24 32 88') + '<path class="thin" d="M44 6H156V16H44z"/>', 'Pinch the cube and move it toward you'),
  bigger: PICTURES.scale2,
  point: diagram(hand('point', { x: 100, y: 64, scale: .9 }), 'Index finger up'),
  fist: diagram(hand('fist', { x: 100, y: 58, scale: .95 }), 'A closed hand'),
  count: diagram(hand('point', { x: 44, y: 62, scale: .66 }) + hand('three', { x: 100, y: 62, scale: .66 }) + hand('spread', { x: 158, y: 62, scale: .66 }), 'One, more, all five fingers'),
  swipe: diagram(hand('point', { x: 100, y: 66, scale: .74 }) + arrow('M150 26H50', true), 'Swipe left and right'),
};
/** The prompt can be read before the clock starts; afterwards the answer stays for a moment. */
const READ = 0.9, ANSWER = 0.8;
type Phase = 'card' | 'task' | 'answer' | 'result';
type Outcome = 'done' | 'missed' | 'skipped';

/** Guided test of what the camera recognises. Everything happens in its own layer, the scene behind keeps running untouched. */
export function createCheck(sh: Shell, meter: Meter, close: () => void) {
  const { deps } = sh, { log, music } = deps;
  const still = (b: HTMLButtonElement) => { b.dataset.air = 'none'; return b; }; // pinches belong to the tasks

  const card = h('div', { class: 'check-card panel' },
    h('h2', {}, 'Gesture check'),
    h('p', {}, `${CHECK_TASKS.length} short tasks, about a minute and a half. Do what the big line says; the app shows whether it saw it. Nothing in your scene changes.`),
    h('p', { class: 'hint only-mouse' }, 'You are using the mouse. The check is about your real hands: restart the app and use the camera.'),
    h('div', { class: 'row' }, button({ label: 'Cancel', class: 'ghost', onclick: () => stop() }), button({ label: 'Start', class: 'primary big', onclick: () => begin() })));

  const count = h('span', { class: 'lbl' }), prompt = h('h2'), tip = h('p'), picture = h('div', { class: 'check-pic' }), live = h('b'), clock = h('i', { class: 'load' }, h('b'));
  const ring = h('div', { class: 'check-ring', html: `<svg viewBox="-50 -50 100 100"><circle r="45"/><circle class="arc" r="45" pathLength="100"/></svg>${icon('check')}${icon('close')}` });
  const cube = h('div', { class: 'cube3', 'aria-hidden': 'true' }, ...['f', 'k', 'l', 'r', 't', 'b'].map(c => h('i', { class: c })));
  const run = h('div', { class: 'check-run' }, cube,
    h('header', {}, count, prompt, tip),
    h('footer', {}, h('div', { class: 'check-see' }, picture, ring, h('div', { class: 'check-live', role: 'status' }, live, clock)),
      h('div', { class: 'row' }, still(button({ label: 'Skip (Space)', class: 'small', onclick: () => finish('skipped') })), still(button({ label: 'Stop (Esc)', class: 'small ghost', onclick: () => stop() })))));

  const score = h('h2'), speed = h('p'), marks = h('ul', { class: 'check-marks' }), where = h('p', { class: 'hint' });
  const save = button({ label: 'Save log', class: 'primary big', onclick: () => void store() });
  const result = h('div', { class: 'check-card panel' }, h('header', {}, h('span', { class: 'lbl' }, 'Gesture check'), button({ icon: 'close', title: 'Close (Esc)', onclick: () => stop() })),
    score, speed, marks, save, where);
  const el = h('div', { class: 'screen check', role: 'dialog', 'aria-label': 'Gesture check' }, card, run, result);

  const model = new PracticeCube(), eye: Vec3 = { x: 0, y: 0, z: 6 };
  const sight: Sight = { frame: deps.tracker.frame, cube: model, eye, screen: { width: 3, height: 2, pxWidth: 1, pxHeight: 1 }, dt: 0, view: 'room' };
  let phase: Phase = 'card', index = 0, t = 0, task: CheckTask = CHECK_TASKS[0], judge: Judge = () => 0, outcomes: Outcome[] = [], running = false;
  let before: { mode: ModeName; instrument: InstrumentName } | null = null;

  function show(p: Phase) { phase = p; card.hidden = p !== 'card'; run.hidden = p !== 'task' && p !== 'answer'; result.hidden = p !== 'result'; sh.layoutChanged(); }

  function begin() {
    before = { mode: deps.getMode(), instrument: music.instrument };
    if (music.instrument === 'voice') music.instrument = 'chords'; // it would open the microphone for nothing
    outcomes = []; running = true; meter.mark();
    log.event('check-start', { tasks: CHECK_TASKS.length });
    next(0);
  }
  function next(i: number) {
    index = i; t = 0; task = CHECK_TASKS[i]; judge = task.judge();
    if (deps.getMode() !== task.mode) sh.setMode(task.mode);
    model.home(); cube.hidden = !task.cube;
    setText(count, `${i + 1} of ${CHECK_TASKS.length}`); setText(prompt, task.prompt); setText(tip, task.tip); setText(live, ' ');
    picture.innerHTML = PICTURE[task.id];
    setVar(ring, '--p', 0); setVar(clock, '--p', 1); ring.dataset.is = '';
    log.beginTask(task.id, task.prompt);
    show('task');
  }
  function finish(o: Outcome) {
    if (phase !== 'task') return;
    outcomes[index] = o; log.endTask(o);
    // What the cube did tells a wrong direction from a missed grab.
    const n = (v: number) => Math.round(v * 100) / 100, { pos } = model;
    log.event('check-task', { id: task.id, result: o, seconds: n(t), ...(task.cube ? { grabs: model.grabs, drops: model.drops, x: n(pos.x), y: n(pos.y), depth: n(pos.z + 2.5), turned: n(model.turned), size: n(model.size) } : {}) });
    ring.dataset.is = o; if (o === 'done') setVar(ring, '--p', 1);
    setText(live, o === 'done' ? 'Recognised' : o === 'missed' ? 'Not recognised this time' : 'Skipped');
    phase = 'answer'; t = 0;
  }
  function restore() {
    if (!before) return;
    if (deps.getMode() !== before.mode) sh.setMode(before.mode);
    if (music.instrument !== before.instrument) music.instrument = before.instrument;
    before = null;
  }
  function report() {
    const done = outcomes.filter(o => o === 'done').length, { picture: p, results: r } = meter.mean();
    running = false;
    log.event('check-end', { recognised: done, tasks: CHECK_TASKS.length, pictures: Math.round(p), results: Math.round(r) });
    restore();
    score.textContent = `${done} of ${CHECK_TASKS.length} recognised`;
    speed.textContent = `${Math.round(p)} fps, tracking ${Math.round(r)}/s`;
    marks.replaceChildren(...CHECK_TASKS.map((c, i) => h('li', { class: outcomes[i], html: icon(outcomes[i] === 'done' ? 'check' : 'close') }, h('span', {}, c.prompt))));
    where.textContent = 'Send that file to whoever is helping you, by mail or in the chat. It holds the points of your hands, face and arms and speed numbers, no picture and no sound.';
    show('result');
  }
  async function store() {
    save.disabled = true;
    const path = await sh.saveLog(true); // the card itself says where
    save.disabled = false;
    if (path) where.textContent = `Saved to ${path}. Send that file to whoever is helping you. It holds the points of your hands, face and arms and speed numbers, no picture and no sound.`;
    sh.layoutChanged();
  }
  /** Ends it from wherever it is. */
  function stop() {
    if (phase === 'task') { outcomes[index] = 'skipped'; log.endTask('skipped'); }
    if (running) log.event('check-stopped', { at: index + 1 });
    running = false; phase = 'card';
    restore(); close();
  }

  return {
    el, stop,
    open() { setClass(el, 'mouse', deps.tracker.status.kind === 'simulated'); show('card'); },
    confirm() { if (phase === 'card') begin(); else if (phase === 'result') void store(); else finish('skipped'); },
    update(ctx: FrameContext) {
      if (phase !== 'task' && phase !== 'answer') return;
      t += ctx.dt;
      sight.frame = ctx.tracking; sight.screen = ctx.screen; sight.dt = ctx.dt; sight.view = ctx.view;
      effectiveEye(ctx.tracking.head.eye, ctx.settings.parallax, eye);
      model.update(ctx.tracking.hands, eye, ctx.screen);
      if (task.cube) place(ctx);
      if (phase === 'answer') { if (t > ANSWER) { if (index + 1 < CHECK_TASKS.length) next(index + 1); else report(); } return; }
      const p = judge(sight);
      setVar(ring, '--p', p); setVar(clock, '--p', 1 - Math.max(0, t - READ) / task.seconds);
      setText(live, describe(sight, task));
      if (p >= 1) finish('done'); else if (t > READ + task.seconds) finish('missed');
    },
  };

  function place(ctx: FrameContext) {
    const { pos, rot } = model, s = ctx.screen, at = projectToScreen(pos, eye, s);
    const px = CUBE * model.size * eye.z / Math.max(.5, eye.z - pos.z) * innerHeight / s.height / 100;
    // CSS has y down: the same turn, seen in a mirrored y axis.
    const angle = 2 * Math.acos(Math.max(-1, Math.min(1, rot.w))), k = Math.sin(angle / 2) || 1;
    cube.style.transform = `translate(${(at.x * innerWidth).toFixed(1)}px,${(at.y * innerHeight).toFixed(1)}px) scale(${px.toFixed(3)}) perspective(600px) rotate3d(${(-rot.x / k).toFixed(4)},${(rot.y / k).toFixed(4)},${(-rot.z / k).toFixed(4)},${angle.toFixed(4)}rad)`;
    setClass(cube, 'held', model.holders.length > 0);
  }
}
