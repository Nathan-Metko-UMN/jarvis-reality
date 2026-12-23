import type { WorkspaceItemInfo } from '../core/types';
import { slider, tile } from './controls';
import { h, setClass } from './dom';
import type { Shell } from './shell';

/** The loader's progress detail is loosely typed; accept a number, a string or the usual field names. */
export function readProgress(d: any): { key: string; label: string; fraction: number | null; done: boolean; cancel?: () => void } {
  if (typeof d === 'number') return { key: 'load', label: 'Loading', fraction: Math.min(1, d), done: d >= 1 };
  if (typeof d === 'string') return { key: 'load', label: d, fraction: null, done: !d };
  const o = d ?? {}, name = o.name ?? o.file ?? o.fileName;
  let f = o.fraction ?? o.progress ?? o.value ?? o.ratio ?? (o.total ? o.loaded / o.total : null);
  f = typeof f === 'number' && Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : null;
  const note = o.message ?? o.stage ?? o.label;
  return {
    key: String(o.id ?? name ?? 'load'), label: note ? (name && !String(note).includes(name) ? `${name}: ${note}` : String(note)) : `Loading ${name ?? 'file'}`,
    fraction: f, done: o.done === true || (o.done === undefined && f !== null && f >= 1),
    cancel: typeof o.cancel === 'function' ? o.cancel : undefined,
  };
}
export function errorText(d: any): string {
  if (typeof d === 'string') return d;
  const m = String(d?.message ?? d?.error?.message ?? d?.error ?? 'Something went wrong with that file.');
  return d?.name && d.name !== 'Error' && !m.includes(d.name) ? `${d.name}: ${m}` : m;
}

/** Workspace mode: a column of tools on the right edge, and a list on the left once there is more than one model. */
export function createWorkspacePanel(sh: Shell) {
  const ws = sh.deps.workspace;
  /** A tool that opens a small panel beside itself. */
  const slot = (btn: HTMLElement, panel: HTMLElement) => h('div', { class: 'slot' }, btn, panel);

  const samples = h('div', { class: 'panel samples', 'data-air': 'surface', 'aria-label': 'Samples', hidden: true }, ...(['reactor', 'gear', 'drone', 'cube'] as const).map(k =>
    tile(k, k[0].toUpperCase() + k.slice(1), `Add the ${k} sample`, () => { ws.addSample(k); sh.closePanel(); })));
  const add = tile('add', 'Add', 'Add a sample model', () => sh.togglePanel(samples, add));

  const explodes = new Map<string, number>();
  let selected: string | null = null;
  const amount = slider({ label: 'Pull the parts apart', min: 0, max: 1, step: 0.01, value: 0, format: v => `${Math.round(v * 100)}%`,
    onInput: v => { if (selected) explodes.set(selected, v); ws.setExplode(v); } });
  const apart = h('div', { class: 'panel explode', 'data-air': 'surface', 'aria-label': 'Explode', hidden: true }, amount.el);
  const explode = tile('explode', 'Explode', 'Pull the parts of the selected model apart', () => sh.togglePanel(apart, explode));

  const forSelection = [
    tile('style', 'Style', 'Original, hologram or wireframe', () => ws.cycleStyle()),
    slot(explode, apart),
    tile('duplicate', 'Copy', 'Duplicate the selected model', () => ws.duplicateSelected()),
    tile('reset', 'Reset', 'Back to its starting place and size', () => ws.resetSelected()),
    tile('trash', 'Delete', 'Delete the selected model (Del)', () => ws.removeSelected()),
  ];
  // Stays after a delete, when nothing is selected any more but there is something to take back.
  const undo = tile('undo', 'Undo', 'Undo the last change (Ctrl+Z)', () => ws.undo());
  const tools = h('nav', { class: 'column right tools-col', 'aria-label': 'Models' }, tile('open', 'Open', 'Open 3D files (Ctrl+O)', () => sh.openFiles()), slot(add, samples), h('hr'), ...forSelection, undo);
  const line = tools.querySelector('hr')!;

  const list = h('div', { class: 'column left items', 'data-air': 'scroll', role: 'listbox', 'aria-label': 'Loaded models' });
  const empty = h('div', { class: 'hintline' }, h('span', { class: 'how' }, 'Open a 3D file, drop one anywhere, or add a sample.'));

  const rows = new Map<string, HTMLButtonElement>();
  let signature = '', count = 0, removed = false;
  function render() {
    const items = ws.items(), sig = items.map(i => `${i.id}|${i.name}`).join('\n');
    if (sig !== signature) {
      signature = sig;
      removed = items.length < count;
      const grew = items.length > count; count = items.length;
      rows.clear();
      list.replaceChildren(...items.map(row));
      if (grew) list.scrollTop = list.scrollHeight;
      for (const id of explodes.keys()) if (!rows.has(id)) explodes.delete(id);
    }
    const sel = items.find(i => i.selected) ?? null;
    for (const [id, b] of rows) { setClass(b, 'on', id === sel?.id); b.setAttribute('aria-selected', String(id === sel?.id)); }
    empty.hidden = count > 0; list.hidden = count < 2;
    for (const el of forSelection) el.hidden = !sel;
    undo.hidden = !sel && !removed; line.hidden = undo.hidden;
    if (!sel && !apart.hidden) sh.closePanel();
    if ((sel?.id ?? null) !== selected) { selected = sel?.id ?? null; amount.set(selected ? explodes.get(selected) ?? 0 : 0); }
    sh.layoutChanged();
  }
  function row(i: WorkspaceItemInfo) {
    const b = h('button', { type: 'button', class: 'item', 'data-air': true, role: 'option', title: i.name, onclick: () => { b.blur(); ws.select(ws.items().find(x => x.id === i.id)?.selected ? null : i.id); render(); } }, h('span', {}, i.name));
    rows.set(i.id, b);
    return b;
  }
  const offs = [
    ws.on('change', render),
    ws.on('progress', d => { const r = readProgress(d); sh.progress(r.key, r.label, r.done ? undefined : r.fraction, r.cancel); }),
    ws.on('error', d => { sh.toast(errorText(d), d?.fatal === false ? 'info' : 'error'); }),
  ];
  render();
  return { tools, list, empty, dispose() { for (const f of offs) f(); } };
}
