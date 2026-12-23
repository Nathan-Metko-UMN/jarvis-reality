import type { DiagLog, MusicMode, Tracker, TrackerStatus, Workspace } from '../core/types';
import type { Flat } from './format';
import type { Diag } from './index';

/** Numbers, flags and a few known words. Never ids or names: those come from the user's files. */
const WORDS = new Set(['kind', 'reason', 'how', 'style', 'stage']);
export function harmless(d: any): Flat {
  const out: Flat = {};
  for (const [k, v] of Object.entries(d ?? {})) {
    if (k === 'side') out.hand = String(v);
    else if (k !== 'id' && (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && WORDS.has(k)))) out[k] = v as number;
  }
  return out;
}
/** Which control was used. Rows of devices and of opened models carry names, so they stay anonymous. */
export function controlName(el: Element): string {
  if (el.closest('.devices')) return 'a device';
  if (el.closest('.items')) return 'a model in the list';
  return (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || el.className).trim().slice(0, 60);
}

function watchStatus(log: DiagLog, source: string, t: Tracker) {
  let was = '';
  t.onStatus((s: TrackerStatus) => {
    const text = 'message' in s ? s.message : '', key = s.kind + text.replace(/\d+/g, ''); // not every percent of a download
    if (key === was) return;
    was = key;
    log.event('tracking', { source, status: s.kind, ...(text ? { message: text } : {}), ...('code' in s ? { code: s.code } : {}) });
  });
}

/** Everything worth a line that can be seen from outside, so that no module has to know about the log. */
export function watchApp(log: Diag, a: { camera: Tracker; sim: Tracker; music: MusicMode; workspace: Workspace; ui: HTMLElement }) {
  watchStatus(log, 'camera', a.camera); watchStatus(log, 'mouse', a.sim);
  a.music.onInstrument(i => log.event('instrument', { to: i }));
  a.workspace.on('grab', d => log.event('grab', harmless(d)));
  a.workspace.on('release', d => log.event('let-go', harmless(d)));
  a.workspace.on('change', d => {
    const items = a.workspace.items(), sel = items.find(i => i.selected);
    log.event('models', { ...harmless(d), count: items.length, triangles: items.reduce((n, i) => n + i.triangles, 0), ...(sel ? { explode: sel.explode ?? 0 } : {}) });
  });
  a.workspace.on('error', d => log.event('model-error', { text: String(d?.message ?? d).replaceAll(String(d?.name || '\0'), '[file]'), fatal: d?.fatal !== false }));

  a.ui.addEventListener('click', e => {
    const el = (e.target as Element).closest('button, [role=slider], [role=switch]');
    if (el) log.event('ui', { control: controlName(el), by: e.isTrusted ? 'mouse' : 'hand' });
  }, true);
  window.addEventListener('keydown', e => { if (!e.repeat && !(e.target as Element)?.closest?.('input, textarea')) log.event('key', { code: e.code }); }, true);
  addEventListener('fullscreenchange', () => log.event('fullscreen', { on: !!document.fullscreenElement }));
  addEventListener('jarvis:process-gone', e => log.event('process-gone', harmlessProcess((e as CustomEvent).detail)));

  const real = console.error;
  console.error = (...what: unknown[]) => { log.error(what.length === 1 ? what[0] : what.map(w => (w instanceof Error ? `${w.name}: ${w.message} ${(w.stack ?? '').split('\n')[1]?.trim() ?? ''}` : String(w))).join(' ')); real(...what); };
  addEventListener('error', e => log.error(e.error ?? e.message));
  addEventListener('unhandledrejection', e => log.error(e.reason));
}
const harmlessProcess = (d: any): Flat => ({ type: String(d?.type), reason: String(d?.reason) });
