export type Child = Node | string | null | undefined | false;

/** Tiny element builder. `html` sets trusted markup (our own icons only), on* adds listeners. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'html') el.innerHTML = v as string;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

// Per-frame writers: they touch the DOM only when the value really changed.
const texts = new WeakMap<Node, string>();
export function setText(el: Node, v: string) {
  if (texts.get(el) === v) return;
  texts.set(el, v);
  // Changing the text node instead of replacing it spares the browser (and our own observer) work.
  const t = el.firstChild;
  if (t && t === el.lastChild && t.nodeType === 3) (t as Text).data = v; else el.textContent = v;
}
export function setClass(el: Element, name: string, on: boolean) {
  if (el.classList.contains(name) !== on) el.classList.toggle(name, on);
}
export function setAttr(el: Element, name: string, v: string) {
  if (el.getAttribute(name) !== v) el.setAttribute(name, v);
}
const vars = new WeakMap<HTMLElement, Record<string, number>>();
/** Numeric CSS variable, rounded to 1/200 so tiny jitters cost nothing. */
export function setVar(el: HTMLElement, name: string, v: number) {
  const q = Math.round(v * 200) / 200;
  let m = vars.get(el);
  if (!m) vars.set(el, m = {});
  if (m[name] !== q) { m[name] = q; el.style.setProperty(name, String(q)); }
}

/** Sizes a canvas' backing store to its CSS box. Returns false while it has no size. */
export function fitCanvas(c: HTMLCanvasElement, w: number, h: number): boolean {
  const k = Math.min(2, devicePixelRatio || 1), pw = Math.round(w * k), ph = Math.round(h * k);
  if (!pw || !ph) return false;
  if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
  return true;
}
