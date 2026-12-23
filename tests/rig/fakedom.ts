/** Just enough of a browser for the real AirLayer and loop box to run in Node. Anything not needed by them does nothing. */
class Style { [k: string]: unknown; setProperty() {} }
export class El {
  readonly nodeType = 1; readonly style = new Style(); readonly dataset: Record<string, string> = {}; readonly children: El[] = []; readonly listeners = new Map<string, ((e: unknown) => void)[]>();
  readonly attrs = new Map<string, string>(); parentElement: El | null = null; hidden = false; disabled = false; textContent = ''; innerHTML = '';
  isConnected = true; width = 64; height = 64; clientWidth = 64; clientHeight = 64; scrollHeight = 64; scrollTop = 0; className = '';
  rect = { x: 0, y: 0, w: 0, h: 0 }; edge = ''; clicks = 0;
  private readonly names = new Set<string>();
  readonly classList = { add: (...n: string[]) => n.forEach((c) => this.names.add(c)), remove: (...n: string[]) => n.forEach((c) => this.names.delete(c)), contains: (n: string) => this.names.has(n), toggle: (n: string, on = !this.names.has(n)) => { if (on) this.names.add(n); else this.names.delete(n); return on; } };
  constructor(readonly tagName = 'div') {}
  append(...c: unknown[]) { for (const e of c) if (e instanceof El) { e.parentElement = this; this.children.push(e); } }
  setAttribute(k: string, v: string) { this.attrs.set(k, v); if (k.startsWith('data-')) this.dataset[k.slice(5)] = v; if (k === 'class') v.split(/\s+/).filter(Boolean).forEach((c) => this.names.add(c)); }
  getAttribute(k: string) { return this.attrs.get(k) ?? null; }
  removeAttribute(k: string) { this.attrs.delete(k); }
  addEventListener(k: string, f: (e: unknown) => void) { const l = this.listeners.get(k); if (l) l.push(f); else this.listeners.set(k, [f]); }
  insertAdjacentHTML() {} insertAdjacentElement() {} replaceChildren() {} prepend() {} blur() {} releasePointerCapture() {}
  removeEventListener() {} remove() {} setPointerCapture() {} focus() {}
  click() { this.clicks++; for (const f of this.listeners.get('click') ?? []) f({}); }
  animate() { return { cancel() {}, finished: Promise.resolve() }; }
  checkVisibility() { return !this.hidden; }
  getBoundingClientRect() { const { x, y, w, h } = this.rect; return { left: x, top: y, right: x + w, bottom: y + h, x, y, width: w, height: h }; }
  closest(q: string): El | null { if (q === '[data-edge]') return this.edge ? Object.assign(new El(), { dataset: { edge: this.edge } }) : null; return null; }
  querySelectorAll() { return [] as El[]; } querySelector() { return null; } matches() { return false; }
  getContext() { return new Proxy({}, { get: (o: Record<PropertyKey, unknown>, k) => o[k] ?? (() => ({ addColorStop() {} })), set: (o: Record<PropertyKey, unknown>, k, v) => { o[k] = v; return true; } }); }
}
export function installDom(width: number, height: number, now: () => number) {
  const g = globalThis as any, none = () => {};
  g.document ??= { createElement: (t: string) => new El(t), createElementNS: (_: string, t: string) => new El(t), createTextNode: (t: string) => ({ nodeType: 3, textContent: t }), body: new El('body'), documentElement: new El('html'), addEventListener: none, removeEventListener: none, visibilityState: 'visible' };
  g.innerWidth = width; g.innerHeight = height; g.devicePixelRatio = 1;
  g.addEventListener ??= none; g.removeEventListener ??= none;
  g.MutationObserver ??= class { observe() {} disconnect() {} };
  g.HTMLElement ??= El; g.HTMLButtonElement ??= El; g.Element ??= El;
  Object.defineProperty(performance, 'now', { value: now, configurable: true, writable: true });
}
