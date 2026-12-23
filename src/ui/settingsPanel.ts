import { openedCamera } from '../core/auto3d';
import { DEFAULT_SETTINGS } from '../core/settings';
import type { Settings } from '../core/types';
import { clamp } from '../core/math';
import { bindGesture } from './airdom';
import { button, deviceList, segmented, slider, toggle, type SliderOptions } from './controls';
import { h, setAttr, setClass, setText } from './dom';
import { createMicList } from './microphone';
import type { Shell } from './shell';
import { effectsText } from './soundPanel';
import { CARD_MM, cardPxFor, inchesFromCard } from './tempo';

type NumKey = 'screenInches' | 'cameraFov' | 'parallax' | 'smoothing' | 'reach' | 'bloom' | 'masterVolume' | 'cameraDim' | 'effects';
type FlagKey = 'arMusic' | 'arWorkspace' | 'showCamera' | 'armFx' | 'cameraMirrored' | 'headFlip' | 'swipes' | 'auto3d' | 'centred';
/** What the app sets by itself. */
const AUTOMATIC: ReadonlySet<NumKey> = new Set(['screenInches', 'parallax']);
const FOV_MIN = 40, FOV_MAX = 120;
const pct = (v: number) => `${Math.round(v * 100)}%`;
export const PRIVACY = 'Video and sound never leave this computer.';

export function createSettingsPanel(sh: Shell) {
  const { settings, tracker } = sh.deps;
  const sliders: [NumKey, ReturnType<typeof slider>][] = [], flags: [FlagKey, ReturnType<typeof toggle>][] = [];
  const num = (key: NumKey, o: Omit<SliderOptions, 'value' | 'onInput'>) => {
    const s = slider({ ...o, value: settings.value[key], onInput: v => sh.live({ [key]: v }) });
    sliders.push([key, s]);
    return s.el;
  };
  const flag = (key: FlagKey, label: string, hint: string, also: (on: boolean) => Partial<Settings> = () => ({})) => {
    const t = toggle(label, hint, on => settings.set({ [key]: on, ...also(on) }));
    flags.push([key, t]);
    return t.el;
  };
  const size = button({ label: 'Measure with a bank card', class: 'small', onclick: () => sh.calibrate() });
  const quality = segmented('Quality', [{ value: 'auto', label: 'Auto' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] as const, v => settings.set({ quality: v }));
  const eyes = segmented('Draw the room for', [{ value: 'both', label: 'Both eyes' }, { value: 'left', label: 'Left eye' }, { value: 'right', label: 'Right eye' }] as const, v => settings.set({ eyes: v }));
  const cams = deviceList({
    icon: 'camera', none: 'No camera found.', fallback: 'Camera',
    list: () => tracker.listCameras(), current: () => openedCamera(tracker.video) || settings.value.cameraId, changed: () => sh.layoutChanged(),
    pick(id) {
      settings.set({ cameraId: id });
      void sh.deps.startCamera(id).catch(() => { /* the start screen shows the reason */ }); },
  });
  const mics = createMicList(sh), away = h('p', { class: 'hint' }), from = h('p', { class: 'hint' });
  const group = (title: string, ...c: Node[]) => h('section', { class: 'group' }, h('h3', {}, title), ...c);
  const scroll = h('div', { class: 'drawer-body', 'data-air': 'scroll' },
    group('Test',
      h('div', { class: 'row' }, button({ label: 'Gesture check', class: 'small', title: 'A guided test, about a minute and a half', onclick: () => sh.check() }), button({ label: 'Save log', class: 'small', title: 'Write the test log (L)', onclick: () => void sh.saveLog() })),
      h('p', { class: 'hint' }, 'The log is a file you can send when something feels wrong. It holds hand, face and arm points and speed numbers, no picture and no sound.')),
    group('Look',
      flag('arMusic', 'Camera picture in Music', 'You see yourself and play in the air around you.'),
      flag('arWorkspace', 'Camera picture in Workspace', 'Off: a hologram room that follows your head.'),
      num('cameraDim', { label: 'Camera dimming', min: 0, max: 1, step: 0.05, format: v => (v === 0 ? 'Natural' : v === 1 ? 'Almost black' : pct(v)) }),
      num('effects', { label: 'Visual effects', min: 0, max: 1, step: 0.05, format: effectsText, hint: 'From calm, thin lines to a full light show.' }),
      num('bloom', { label: 'Glow', min: 0, max: 1, step: 0.05, format: pct }),
      h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Quality'), quality.el, h('p', { class: 'hint' }, 'Auto keeps enough graphics power free for hand tracking. Choose Low if it still stutters.'))),
    group('Camera', cams.el, num('cameraFov', { label: 'Camera view angle', min: FOV_MIN, max: FOV_MAX, step: 1, format: v => `${Math.round(v)}°`, hint: 'How wide your webcam sees. Cameras do not tell, so the app starts with a typical value.' }), away,
      flag('cameraMirrored', 'Camera picture is mirrored', 'Turn this on if you move your hand to the right and it goes left on the screen. Some cameras already flip their picture.'),
      flag('showCamera', 'Small camera preview', 'Shown in the hologram room.')),
    group('Sound', h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Microphone, for the Voice instrument'), mics.el),
      num('masterVolume', { label: 'Volume', min: 0, max: 1, step: 0.01, format: pct }),
      flag('armFx', 'Arm effects', 'Raising and stretching your arms adds filter, echo and reverb.')),
    group('Hands',
      flag('swipes', 'Big swipes', 'Swing an open hand to change pages: Workspace, then each instrument.'),
      num('smoothing', { label: 'Smoothing', min: 0, max: 1, step: 0.05, format: pct, hint: 'Higher is steadier, lower reacts faster.' }),
      num('reach', { label: 'Reach', min: 0.6, max: 2, step: 0.05, format: v => `${v.toFixed(2)}x`, hint: 'In the hologram room: higher means less hand travel.' })),
    group('Screen and depth',
      flag('auto3d', 'Set up by itself', 'The app takes the size of your screen from Windows, sees where you sit, and shows everything as through a real window. Turn this off to change it by hand.'),
      num('screenInches', { label: 'Screen size', min: 10, max: 75, step: 0.1, format: v => `${v.toFixed(1)}"` }), from,
      size,
      h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Draw the room for'), eyes.el, h('p', { class: 'hint' }, 'With one eye closed the room looks deepest, because two eyes can tell that a screen is flat.')),
      flag('centred', 'The camera is not on this screen', 'The app notices a camera that stands far to one side. Turn this on for one that stands closer: the room is then drawn as if you sat right in front of the middle.'),
      flag('headFlip', 'Turn the head effect around', 'Turn this on if the room moves the wrong way when you move your head.'),
      num('parallax', { label: 'Head depth effect', min: 0, max: 2, step: 0.05, format: v => (v ? `${v.toFixed(2)}x` : 'Off'), hint: 'How much the room moves with your head. 1x is what a real window does.' })),
    h('p', { class: 'hint' }, PRIVACY),
    button({ label: 'Reset settings', class: 'small ghost', onclick: () => {
      const { seenIntro: _s, cameraId: _c, micId: _m, screenInches: _i, centred: _e, cameraMirrored: _r, cameraFov: _f, scaleCamera: _k, sizeKnown: _z, cameraAngles: _g, ...rest } = DEFAULT_SETTINGS;
      settings.set(rest); sh.toast('Settings are back to normal and the 3D view sets itself up. Devices and what is known about your camera were kept.', 'success');
    } }));
  const el = h('aside', { class: 'panel drawer', 'data-air': 'surface', 'aria-label': 'Settings', onopen: () => { cams.fill(); mics.fill(); } },
    h('header', {}, h('h2', {}, 'Settings'), button({ icon: 'close', title: 'Close settings (Esc)', onclick: () => sh.closePanel() })), scroll);

  function sync(s: Readonly<Settings>) {
    for (const [k, c] of sliders) c.set(s[k]);
    for (const [k, c] of flags) c.set(s[k]);
    for (const [k, c] of sliders) if (AUTOMATIC.has(k)) setClass(c.el, 'locked', s.auto3d && (k === 'parallax' ? s.parallax !== 0 : s.sizeKnown));
    size.disabled = s.auto3d && s.sizeKnown;
    setText(from, s.sizeKnown ? 'The diagonal of your screen, from Windows.' : s.auto3d ? 'The diagonal of your screen. Windows does not know it, so please set it here.' : 'The diagonal of your screen.');
    quality.set(s.quality); eyes.set(s.eyes);
  }
  sync(settings.value);
  return {
    el, sync,
    /** While the panel is open. */
    update() {
      const head = tracker.status.kind === 'running' ? sh.deps.head?.() : undefined, cm = head?.seen ? Math.round(head.absolute.z * 10) : 0;
      setText(away, !head ? '' : cm ? `With this angle your eyes seem to be ${(cm / 2.54).toFixed(0)} in (${cm} cm) from the screen. If that is not right, move the slider until it is.` : 'No face in view.');
    },
  };
}

/** An outline to drag until it is as big as a real bank card: that gives the true size of the display. */
export function createCard(sh: Shell) {
  const { settings } = sh.deps;
  const dw = () => screen.width || innerWidth, dh = () => screen.height || innerHeight;
  let px = 300, first = 300, from = 0, x0 = 0;
  const size = h('output'), card = h('div', { class: 'card-box' }, h('i', { class: 'chip-ic' }), h('span', {}, 'Card'));
  const handle = h('div', { class: 'card-handle', role: 'slider', 'aria-label': 'Card width', tabindex: 0 }, h('i'));
  card.append(handle);
  const show = () => {
    card.style.width = `${px}px`; card.style.height = `${px * CARD_MM.h / CARD_MM.w}px`;
    const inches = inchesFromCard(px, dw(), dh());
    size.textContent = `${inches.toFixed(1)}" screen`; setAttr(handle, 'aria-valuetext', size.textContent);
  };
  const lim = () => [cardPxFor(75, dw(), dh()), Math.min(cardPxFor(10, dw(), dh()), innerWidth * 0.8)] as const;
  const put = (v: number) => { px = clamp(v, ...lim()); show(); };
  bindGesture(handle, {
    start(x) { x0 = x; from = px; setClass(card, 'dragging', true); },
    move(x) { put(from + (x - x0) * 2); }, // the card is centred, so both edges move
    end() { setClass(card, 'dragging', false); sh.layoutChanged(); },
  });
  return {
    el: h('div', { class: 'card-tool' }, h('div', { class: 'card-area' }, card), size),
    open() { put(cardPxFor(settings.value.screenInches, dw(), dh())); first = px; },
    /** by so many pixels */
    nudge(d: number) { put(px + d); },
    save() { if (px !== first) settings.set({ screenInches: Math.round(inchesFromCard(px, dw(), dh()) * 10) / 10 }); },
  };
}
/** The same on its own, from the settings. */
export function createCalibration(sh: Shell, close: () => void) {
  const { settings } = sh.deps, card = createCard(sh);
  const save = () => { card.save(); sh.toast(`Screen size set to ${settings.value.screenInches.toFixed(1)} inches.`, 'success'); close(); };
  const el = h('div', { class: 'screen calib' }, h('div', { class: 'calib-body' },
    h('h2', {}, 'Match the box to a real card'), h('p', {}, CARD_HOW), card.el,
    h('div', { class: 'row' }, button({ label: 'Cancel', class: 'ghost', onclick: close }), button({ label: 'Save size', class: 'primary', onclick: save }))));
  return { el, open: card.open, nudge: card.nudge, save };
}
export const CARD_HOW = 'Hold any bank card or driver\u2019s license flat against the screen. Drag the right edge, or press the left and right arrow keys, until the outline is exactly as wide.';
