import type { WorkspaceItemInfo } from '../core/types';
import { button, panel, slider } from './controls';
import { h, setClass } from './dom';
import { icon } from './icons';
import type { Shell } from './shell';

/** The loader's progress detail is loosely typed; accept a number, a string or the usual field names. */
export function readProgress(d: any): { key: string; label: string; fraction: number | null; done: boolean } {
  if (typeof d === 'number') return { key: 'load', label: 'Loading', fraction: Math.min(1, d), done: d >= 1 };
  if (typeof d === 'string') return { key: 'load', label: d, fraction: null, done: !d };
  const o = d ?? {}, name = o.name ?? o.file ?? o.fileName;
  let f = o.fraction ?? o.progress ?? o.value ?? o.ratio ?? (o.total ? o.loaded / o.total : null);
  f = typeof f === 'number' && Number.isFinite(f) ? Math.min(1, Math.max(0, f)) : null;
  const note = o.message ?? o.stage ?? o.label;
  return {
    key: String(name ?? 'load'), label: note ? (name && !String(note).includes(name) ? `${name}: ${note}` : String(note)) : `Loading ${name ?? 'file'}`,
    fraction: f, done: o.done === true || (o.done === undefined && f !== null && f >= 1),
  };
}
export const errorText = (d: any): string => typeof d === 'string' ? d : String(d?.message ?? d?.error?.message ?? d?.error ?? 'Something went wrong with that file');
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

export function createWorkspacePanel(sh: Shell) {
  const ws = sh.deps.workspace;
  const list = h('div', { class: 'items', 'data-air': 'scroll', role: 'listbox', 'aria-label': 'Loaded objects' });
  const empty = h('p', { class: 'empty' }, 'Nothing here yet. Drop a 3D file anywhere on the screen, or start with a sample.');
  const samples = h('div', { class: 'samples' }, ...(['reactor', 'gear', 'drone', 'cube'] as const).map(k =>
    button({ icon: k, label: k[0].toUpperCase() + k.slice(1), class: 'tile', title: `Add the ${k} sample`, onclick: () => ws.addSample(k) })));
  const act = (ic: Parameters<typeof icon>[0], label: string, title: string, fn: () => void, cls = '') => button({ icon: ic, label, title, class: `tile ${cls}`, onclick: fn });
  const explodes = new Map<string, number>();
  let selected: string | null = null;
  const explode = slider({ label: 'Explode', min: 0, max: 1, step: 0.01, value: 0, format: v => `${Math.round(v * 100)}%`,
    onInput: v => { if (selected) explodes.set(selected, v); ws.setExplode(v); } });
  const name = h('div', { class: 'sel-name' });
  const tools = h('div', { class: 'sel-tools' }, name,
    h('div', { class: 'tiles' },
      act('style', 'Style', 'Original, hologram or wireframe', () => ws.cycleStyle()),
      act('duplicate', 'Copy', 'Duplicate the selected object', () => ws.duplicateSelected()),
      act('reset', 'Reset', 'Back to its starting place and size', () => ws.resetSelected()),
      act('trash', 'Delete', 'Delete the selected object (Del)', () => ws.removeSelected(), 'warn')),
    explode.el);
  const p = panel('Objects', 'side ws',
    h('div', { class: 'row head-row' }, button({ icon: 'open', label: 'Open files', class: 'primary', title: 'Open 3D files (Ctrl+O)', onclick: () => sh.openFiles() }),
      button({ icon: 'undo', title: 'Undo (Ctrl+Z)', onclick: () => ws.undo() })),
    samples, empty, list, tools);
  const formats = h('p', { class: 'formats' }, 'GLB, GLTF, OBJ, STL, STEP and IGES');
  p.body.append(formats);

  const rows = new Map<string, HTMLButtonElement>();
  let signature = '';
  function render() {
    const items = ws.items(), sig = items.map(i => `${i.id}|${i.name}|${i.triangles}`).join('\n');
    if (sig !== signature) {
      signature = sig;
      const grew = items.length > rows.size;
      rows.clear();
      list.replaceChildren(...items.map(row));
      if (grew) list.scrollTop = list.scrollHeight;
      for (const id of explodes.keys()) if (!rows.has(id)) explodes.delete(id);
      sh.layoutChanged();
    }
    const sel = items.find(i => i.selected) ?? null;
    for (const [id, b] of rows) { setClass(b, 'on', id === sel?.id); b.setAttribute('aria-selected', String(id === sel?.id)); }
    empty.hidden = items.length > 0; list.hidden = !items.length; tools.hidden = !sel;
    if (sel) name.textContent = sel.name;
    if ((sel?.id ?? null) !== selected) { selected = sel?.id ?? null; explode.set(selected ? explodes.get(selected) ?? 0 : 0); }
  }
  function row(i: WorkspaceItemInfo) {
    const b = h('button', { type: 'button', class: 'item', 'data-air': true, role: 'option', title: i.name, onclick: () => { b.blur(); ws.select(ws.items().find(x => x.id === i.id)?.selected ? null : i.id); render(); } },
      h('span', { class: 'nm' }, i.name), h('small', {}, `${compact.format(i.triangles)} tris`));
    rows.set(i.id, b);
    return b;
  }
  const offs = [
    ws.on('change', render),
    ws.on('progress', d => { const r = readProgress(d); sh.progress(r.key, r.label, r.done ? undefined : r.fraction); }),
    ws.on('error', d => { sh.toast(errorText(d), 'error'); }),
  ];
  render();
  return { el: p.el, dispose() { for (const f of offs) f(); } };
}
