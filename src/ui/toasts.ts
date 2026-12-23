import { h, setClass, setText, setVar } from './dom';
import { icon } from './icons';
import type { ToastKind } from './shell';

export function createToasts(root: HTMLElement) {
  const box = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  root.append(box);
  const timers = new Set<number>();
  const sticky = new Map<string, { el: HTMLElement; text: HTMLElement; bar: HTMLElement }>();
  const remove = (el: HTMLElement) => {
    el.classList.add('bye');
    const t = window.setTimeout(() => { timers.delete(t); el.remove(); }, 220);
    timers.add(t);
  };
  return {
    toast(message: string, kind: ToastKind = 'info') {
      const same = [...box.children].find(c => c.lastElementChild?.textContent === message && !c.classList.contains('bye'));
      if (same) same.remove();
      const el = h('div', { class: `toast ${kind}`, html: kind === 'info' ? '' : icon(kind === 'error' ? 'warn' : 'check') }, h('span', {}, message));
      box.append(el);
      while (box.children.length > 4) box.firstElementChild!.remove();
      const t = window.setTimeout(() => { timers.delete(t); remove(el); }, kind === 'error' ? 7000 : 2600 + message.length * 25);
      timers.add(t);
    },
    progress(key: string, label: string, fraction?: number | null) {
      let s = sticky.get(key);
      if (fraction === undefined) { if (s) { sticky.delete(key); remove(s.el); } return; }
      if (!s) {
        const text = h('span'), bar = h('i', { class: 'load' }, h('b'));
        s = { text, bar, el: h('div', { class: 'toast busy' }, bar, text) };
        sticky.set(key, s); box.prepend(s.el);
      }
      setText(s.text, label);
      setClass(s.bar, 'unknown', fraction === null);
      if (fraction !== null) setVar(s.bar, '--p', fraction);
    },
    clearProgress() { for (const s of sticky.values()) remove(s.el); sticky.clear(); },
    dispose() { for (const t of timers) clearTimeout(t); box.remove(); },
  };
}
