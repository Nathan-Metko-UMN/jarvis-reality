import { DEFAULT_SETTINGS } from '../core/settings';
import type { Settings } from '../core/types';
import { clamp } from '../core/math';
import { bindGesture } from './airdom';
import { button, deviceList, segmented, slider, toggle, type SliderOptions } from './controls';
import { h, setAttr, setClass } from './dom';
import { createMicList } from './microphone';
import type { Shell } from './shell';
import { effectsText } from './soundPanel';
import { CARD_MM, cardPxFor, inchesFromCard } from './tempo';

type NumKey = 'screenInches' | 'cameraFov' | 'parallax' | 'smoothing' | 'reach' | 'bloom' | 'masterVolume' | 'cameraDim' | 'effects';
type FlagKey = 'arMusic' | 'arWorkspace' | 'showCamera' | 'armFx' | 'cameraMirrored' | 'headFlip';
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
  const flag = (key: FlagKey, label: string, hint: string) => {
    const t = toggle(label, hint, on => settings.set({ [key]: on }));
    flags.push([key, t]);
    return t.el;
  };
  const quality = segmented('Quality', [{ value: 'auto', label: 'Auto' }, { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] as const, v => settings.set({ quality: v }));
  const cams = deviceList({
    icon: 'camera', none: 'No camera found.', fallback: 'Camera',
    list: () => tracker.listCameras(), current: () => settings.value.cameraId, changed: () => sh.layoutChanged(),
    pick(id) { settings.set({ cameraId: id }); void sh.deps.startCamera(id).catch(() => { /* the start screen shows the reason */ }); },
  });
  const mics = createMicList(sh);
  const group = (title: string, ...c: Node[]) => h('section', { class: 'group' }, h('h3', {}, title), ...c);
  const scroll = h('div', { class: 'drawer-body', 'data-air': 'scroll' },
    group('Test',
      h('div', { class: 'row' }, button({ label: 'Gesture check', class: 'small', title: 'A guided test, a little over a minute', onclick: () => sh.check() }), button({ label: 'Save log', class: 'small', title: 'Write the test log (L)', onclick: () => void sh.saveLog() })),
      h('p', { class: 'hint' }, 'The log is a file you can send when something feels wrong. It holds hand, face and arm points and speed numbers, no picture and no sound.')),
    group('Look',
      flag('arMusic', 'Camera picture in Music', 'You see yourself and play in the air around you.'),
      flag('arWorkspace', 'Camera picture in Workspace', 'Off: a hologram room that follows your head.'),
      num('cameraDim', { label: 'Camera dimming', min: 0, max: 1, step: 0.05, format: v => (v === 0 ? 'Natural' : v === 1 ? 'Almost black' : pct(v)) }),
      num('effects', { label: 'Visual effects', min: 0, max: 1, step: 0.05, format: effectsText, hint: 'From calm, thin lines to a full light show.' }),
      num('bloom', { label: 'Glow', min: 0, max: 1, step: 0.05, format: pct }),
      h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Quality'), quality.el, h('p', { class: 'hint' }, 'Auto keeps enough graphics power free for hand tracking. Choose Low if it still stutters.'))),
    group('Camera', cams.el, num('cameraFov', { label: 'Camera view angle', min: 50, max: 110, step: 1, format: v => `${v}°`, hint: 'How wide your webcam sees. Most laptops are 65 to 80.' }),
      flag('cameraMirrored', 'Camera picture is mirrored', 'Turn this on if you move your hand to the right and it goes left on the screen. Some cameras already flip their picture.'),
      flag('showCamera', 'Small camera preview', 'Shown in the hologram room.')),
    group('Sound', h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Microphone, for the Voice instrument'), mics.el),
      num('masterVolume', { label: 'Volume', min: 0, max: 1, step: 0.01, format: pct }),
      flag('armFx', 'Arm effects', 'Raising and stretching your arms adds filter, echo and reverb.')),
    group('Hands',
      num('smoothing', { label: 'Smoothing', min: 0, max: 1, step: 0.05, format: pct, hint: 'Higher is steadier, lower reacts faster.' }),
      num('reach', { label: 'Reach', min: 0.6, max: 2, step: 0.05, format: v => `${v.toFixed(2)}x`, hint: 'In the hologram room: higher means less hand travel.' })),
    group('Screen and depth',
      button({ label: '3D calibration', class: 'small', title: 'Fit the 3D view to you, about 20 seconds (C)', onclick: () => sh.calibrate3d() }),
      num('screenInches', { label: 'Screen size', min: 10, max: 75, step: 0.1, format: v => `${v.toFixed(1)}"`, hint: 'Diagonal of your display. It makes the 3D window effect true to life.' }),
      button({ label: 'Measure with a bank card', class: 'small', onclick: () => sh.calibrate() }),
      flag('headFlip', 'Turn the head effect around', 'Turn this on if the room moves the wrong way when you move your head.'),
      num('parallax', { label: 'Head depth effect', min: 0, max: 2, step: 0.05, format: v => (v ? `${v.toFixed(2)}x` : 'Off'), hint: 'How much the room moves with your head. 1x is physically correct.' })),
    h('p', { class: 'hint' }, PRIVACY),
    button({ label: 'Reset settings', class: 'small ghost', onclick: () => {
      const { seenIntro: _s, cameraId: _c, micId: _m, screenInches: _i, ...rest } = DEFAULT_SETTINGS;
      settings.set(rest); sh.toast('Settings are back to normal. Devices and screen size were kept.', 'success');
    } }));
  const el = h('aside', { class: 'panel drawer', 'data-air': 'surface', 'aria-label': 'Settings', onopen: () => { cams.fill(); mics.fill(); } },
    h('header', {}, h('h2', {}, 'Settings'), button({ icon: 'close', title: 'Close settings (Esc)', onclick: () => sh.closePanel() })), scroll);

  function sync(s: Readonly<Settings>) {
    for (const [k, c] of sliders) c.set(s[k]);
    for (const [k, c] of flags) c.set(s[k]);
    quality.set(s.quality);
  }
  sync(settings.value);
  return { el, sync };
}

/** Drag the outline until it is as big as a real bank card: that gives the true size of the display. */
export function createCalibration(sh: Shell, close: () => void) {
  const { settings } = sh.deps;
  const dw = () => screen.width || innerWidth, dh = () => screen.height || innerHeight;
  let px = 300, from = 0, x0 = 0;
  const size = h('output'), card = h('div', { class: 'card-box' }, h('i', { class: 'chip-ic' }), h('span', {}, 'Bank card'));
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
  handle.addEventListener('keydown', e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); put(px + (e.key === 'ArrowLeft' ? -1 : 1)); } });
  const save = () => { settings.set({ screenInches: Math.round(inchesFromCard(px, dw(), dh()) * 10) / 10 }); sh.toast(`Screen size set to ${settings.value.screenInches.toFixed(1)} inches.`, 'success'); close(); };
  const el = h('div', { class: 'screen calib' }, h('div', { class: 'calib-body' },
    h('h2', {}, 'Match the box to a real card'),
    h('p', {}, 'Hold a bank card flat against the screen. Drag the right edge until the outline is exactly the same width.'),
    h('div', { class: 'card-area' }, card), size,
    h('div', { class: 'row' }, button({ label: 'Cancel', class: 'ghost', onclick: close }), button({ label: 'Save size', class: 'primary', onclick: save }))));
  return { el, open() { put(cardPxFor(settings.value.screenInches, dw(), dh())); }, save };
}
