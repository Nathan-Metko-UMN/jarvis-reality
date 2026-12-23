import { clamp } from '../core/math';
import { bindGesture } from './airdom';
import { h, setAttr, setClass, setText, setVar } from './dom';
import { icon, type IconName } from './icons';

export interface ButtonOptions { icon?: IconName; label?: string; title?: string; class?: string; onclick(): void }
export function button(o: ButtonOptions): HTMLButtonElement {
  const el = h('button', {
    type: 'button', class: `btn ${o.label ? '' : 'icon-only'} ${o.class ?? ''}`, 'data-air': true,
    title: o.title, 'aria-label': o.label ? null : o.title, onclick: () => { el.blur(); o.onclick(); },
  });
  if (o.icon) el.insertAdjacentHTML('beforeend', icon(o.icon));
  if (o.label) el.append(h('span', {}, o.label));
  return el;
}

export interface SliderOptions {
  label: string; min: number; max: number; step: number; value: number;
  format(v: number): string;
  onInput(v: number): void;
  hint?: string; class?: string;
}
export interface Slider { el: HTMLElement; set(v: number): void; readonly value: number }
export function slider(o: SliderOptions): Slider {
  const val = h('output'), track = h('div', { class: 'track' }, h('i'), h('b'));
  const bar = h('div', { class: 'bar', role: 'slider', tabindex: 0, 'aria-label': o.label, 'aria-valuemin': o.min, 'aria-valuemax': o.max }, track);
  const el = h('div', { class: `slider ${o.class ?? ''}` }, h('div', { class: 'cap' }, h('span', {}, o.label), val), bar,
    o.hint && h('p', { class: 'hint' }, o.hint));
  let value = o.value, raw = 0, x0 = 0, from = 0, dragging = false;
  const show = () => {
    setVar(track, '--p', (value - o.min) / (o.max - o.min));
    setText(val, o.format(value)); setAttr(bar, 'aria-valuenow', String(value)); setAttr(bar, 'aria-valuetext', o.format(value));
  };
  const put = (v: number) => {
    if (el.classList.contains('locked')) return;
    const q = clamp(+(o.min + Math.round((v - o.min) / o.step) * o.step).toFixed(4), o.min, o.max);
    if (q !== value) { value = q; show(); o.onInput(q); }
  };
  bindGesture(bar, {
    start(x, _y, _extra, air) {
      const r = track.getBoundingClientRect(), at = o.min + clamp((x - r.left) / r.width) * (o.max - o.min);
      dragging = true; x0 = x;
      // Grabbing near the knob keeps the value; elsewhere the knob jumps to the finger.
      // A hand always moves the knob from where it is: a pinch is too coarse to place it.
      raw = from = air || Math.abs(at - value) < (o.max - o.min) * 0.08 ? value : at;
      setClass(el, 'dragging', true); put(raw);
    },
    move(x) { raw = from + (x - x0) / track.getBoundingClientRect().width * (o.max - o.min); put(raw); },
    end() { dragging = false; setClass(el, 'dragging', false); },
  });
  bar.addEventListener('keydown', e => {
    const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 }[e.key];
    if (d) { e.preventDefault(); put(value + d * o.step); }
  });
  show();
  return { el, set(v) { if (!dragging && v !== value) { value = v; show(); } }, get value() { return value; } };
}

export interface Stepper { el: HTMLElement; set(text: string): void }
/** ‹ value › : works with a pinch where a dropdown list would not. */
export function stepper(label: string, onStep: (d: 1 | -1) => void): Stepper {
  const val = h('output');
  const mk = (d: 1 | -1) => button({ icon: d < 0 ? 'left' : 'chevron', title: `${label}: ${d < 0 ? 'previous' : 'next'}`, class: 'step', onclick: () => onStep(d) });
  const el = h('div', { class: 'stepper' }, h('span', { class: 'lbl' }, label), h('div', { class: 'step-row' }, mk(-1), val, mk(1)));
  return { el, set: t => setText(val, t) };
}

export interface Segmented<T> { el: HTMLElement; set(v: T): void }
export function segmented<T extends string | number>(label: string, options: readonly { value: T; label: string }[], onPick: (v: T) => void): Segmented<T> {
  const btns = options.map(o => {
    const b = h('button', { type: 'button', class: 'seg', 'data-air': true, role: 'radio', onclick: () => { b.blur(); onPick(o.value); } }, o.label);
    return b;
  });
  const el = h('div', { class: 'segmented', role: 'radiogroup', 'aria-label': label }, ...btns);
  return { el, set(v) { btns.forEach((b, i) => { const on = options[i].value === v; setClass(b, 'on', on); setAttr(b, 'aria-checked', String(on)); }); } };
}

export function toggle(label: string, hint: string, onChange: (on: boolean) => void) {
  const el = h('button', { type: 'button', class: 'toggle', 'data-air': true, role: 'switch', onclick: () => { el.blur(); onChange(el.getAttribute('aria-checked') !== 'true'); } },
    h('span', { class: 'sw' }, h('i')), h('span', { class: 'tx' }, h('b', {}, label), h('small', {}, hint)));
  return { el, set(on: boolean) { setAttr(el, 'aria-checked', String(on)); setClass(el, 'on', on); } };
}

/** Icon with a word under it: the building block of the two edge columns. */
export function tile(ic: IconName, label: string, title: string, onclick: () => void, cls = '') {
  return button({ icon: ic, label, title, class: `tile ${cls}`, onclick });
}

/** Pick one of the connected cameras or microphones; call fill() whenever it is shown. */
export function deviceList(o: {
  icon: IconName; none: string; fallback: string; list(): Promise<{ id: string; label: string }[]>; current(): string; pick(id: string): void; changed(): void;
}) {
  const el = h('div', { class: 'devices' });
  const say = (t: string) => { el.replaceChildren(h('p', { class: 'hint' }, t)); o.changed(); };
  function fill() {
    o.list().then(list => {
      if (!list.length) { say(o.none); return; }
      const id = o.current(), known = list.some(x => x.id === id);
      el.replaceChildren(...list.map((d, i) => {
        const b = h('button', { type: 'button', class: `item ${known ? (d.id === id ? 'on' : '') : i ? '' : 'on'}`, 'data-air': true, html: icon(o.icon), onclick: () => { b.blur(); o.pick(d.id); fill(); } },
          h('span', {}, d.label || `${o.fallback} ${i + 1}`));
        return b;
      }));
      o.changed();
    }, () => say(o.none));
  }
  return { el, fill };
}
