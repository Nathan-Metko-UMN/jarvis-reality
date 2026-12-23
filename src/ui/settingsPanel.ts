import { DEFAULT_SETTINGS } from '../core/settings';
import type { Settings } from '../core/types';
import { clamp } from '../core/math';
import { bindGesture } from './airdom';
import { button, segmented, slider, toggle, type SliderOptions } from './controls';
import { h, setAttr, setClass } from './dom';
import { icon } from './icons';
import type { Shell } from './shell';
import { CARD_MM, cardPxFor, inchesFromCard } from './tempo';

type NumKey = 'screenInches' | 'cameraFov' | 'parallax' | 'smoothing' | 'reach' | 'bloom' | 'masterVolume';
const pct = (v: number) => `${Math.round(v * 100)}%`;

export function createSettingsPanel(sh: Shell) {
  const { settings, tracker } = sh.deps;
  const sliders: [NumKey, ReturnType<typeof slider>][] = [];
  const num = (key: NumKey, o: Omit<SliderOptions, 'value' | 'onInput'>) => {
    const s = slider({ ...o, value: settings.value[key], onInput: v => sh.live({ [key]: v }) });
    sliders.push([key, s]);
    return s.el;
  };
  const quality = segmented('Quality', [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }] as const, v => settings.set({ quality: v }));
  const armFx = toggle('Arm effects', 'In music mode, raising and stretching your arms adds filter, echo and reverb.', on => settings.set({ armFx: on }));
  const showCam = toggle('Camera preview', 'Small mirrored picture with your tracked hands.', on => settings.set({ showCamera: on }));
  const cams = h('div', { class: 'cam-list' });
  const group = (title: string, ...c: Node[]) => h('section', { class: 'group' }, h('h3', {}, title), ...c);
  const scroll = h('div', { class: 'drawer-body', 'data-air': 'scroll' },
    group('Camera', cams, num('cameraFov', { label: 'Camera view angle', min: 50, max: 110, step: 1, format: v => `${v}°`, hint: 'How wide your webcam sees. Most laptops are 65 to 80.' }), showCam.el),
    group('Screen and depth',
      num('screenInches', { label: 'Screen size', min: 10, max: 75, step: 0.1, format: v => `${v.toFixed(1)}"`, hint: 'Diagonal of your display. It makes the 3D window effect true to life.' }),
      button({ label: 'Measure with a bank card', class: 'small', onclick: () => sh.calibrate() }),
      num('parallax', { label: 'Head depth effect', min: 0, max: 2, step: 0.05, format: v => (v ? `${v.toFixed(2)}x` : 'Off'), hint: 'How much the view moves with your head. 1x is physically correct.' })),
    group('Hands',
      num('smoothing', { label: 'Smoothing', min: 0, max: 1, step: 0.05, format: pct, hint: 'Higher is steadier, lower reacts faster.' }),
      num('reach', { label: 'Reach', min: 0.6, max: 2, step: 0.05, format: v => `${v.toFixed(2)}x`, hint: 'Higher means smaller hand movements cross the whole screen.' })),
    group('Picture',
      num('bloom', { label: 'Glow', min: 0, max: 1, step: 0.05, format: pct }),
      h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Quality'), quality.el, h('p', { class: 'hint' }, 'Choose Low or Medium if the picture stutters.'))),
    group('Sound', num('masterVolume', { label: 'Volume', min: 0, max: 1, step: 0.01, format: pct }), armFx.el),
    h('div', { class: 'row' }, button({ label: 'Reset settings', class: 'small ghost', onclick: () => {
      const { seenIntro: _s, cameraId: _c, screenInches: _i, ...rest } = DEFAULT_SETTINGS;
      settings.set(rest); sh.toast('Settings are back to normal. Camera and screen size were kept.', 'success');
    } })));
  const el = h('aside', { class: 'drawer panel-look', 'data-air': 'surface', 'aria-label': 'Settings' },
    h('header', {}, h('h2', {}, 'Settings'), button({ icon: 'close', title: 'Close settings (Esc)', onclick: () => sh.toggleSettings(false) })), scroll);

  function listCams() {
    cams.replaceChildren(h('p', { class: 'hint' }, 'Looking for cameras...'));
    tracker.listCameras().then(list => {
      const current = settings.value.cameraId;
      cams.replaceChildren(...(list.length ? list.map((c, i) => {
        const on = c.id === current || (!list.some(x => x.id === current) && i === 0);
        const b = h('button', { type: 'button', class: `item cam ${on ? 'on' : ''}`, 'data-air': true, html: icon('camera'), onclick: () => {
          settings.set({ cameraId: c.id });
          void sh.deps.startCamera(c.id).then(listCams, () => { /* the status shows the reason */ });
        } }, h('span', { class: 'nm' }, c.label || `Camera ${i + 1}`));
        return b;
      }) : [h('p', { class: 'hint' }, 'No camera found.')]));
      sh.layoutChanged();
    }, () => cams.replaceChildren(h('p', { class: 'hint' }, 'The camera list is not available.')));
  }
  function sync(s: Readonly<Settings>) {
    for (const [k, c] of sliders) c.set(s[k]);
    quality.set(s.quality); armFx.set(s.armFx); showCam.set(s.showCamera);
  }
  sync(settings.value);
  return { el, sync, opened: listCams };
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
