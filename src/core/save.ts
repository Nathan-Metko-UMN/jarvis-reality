/** What electron/main.cjs reports about every finished download (event 'jarvis:saved'). */
interface SavedDetail { url: string; ok: boolean; path: string }
const LIMIT_MS = 60e3;
/** Recordings that could not be written yet, whoever tried it: closing the app must not throw them away. */
export const unsavedTakes = new Set<Blob>();

/**
 * Saves a file without a dialog: recordings land in Music, logs in Downloads (electron/main.cjs decides by extension).
 * Resolves to the path once the file is complete, or rejects with a readable message; the caller still has the blob then.
 * In a plain browser there is no answer, so it resolves to a neutral text.
 */
export function saveFile(blob: Blob, name: string): Promise<string> {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = name; a.hidden = true;
  document.body.append(a);
  const saved = new Promise<string>((resolve, reject) => {
    if (!/Electron/.test(navigator.userAgent)) { a.click(); setTimeout(() => resolve('your downloads folder'), 500); return; }
    const stop = (done: () => void) => { clearTimeout(timer); removeEventListener('jarvis:saved', heard); done(); };
    const heard = (e: Event) => {
      const d = (e as CustomEvent<SavedDetail>).detail;
      if (d.url === url) stop(() => (d.ok ? resolve(d.path) : reject(new Error('Check that the disk is not full and that the folder can be written to.'))));
    };
    const timer = setTimeout(() => stop(() => reject(new Error('Writing the file took too long.'))), LIMIT_MS);
    addEventListener('jarvis:saved', heard);
    a.click();
  });
  saved.then(() => unsavedTakes.delete(blob), () => { if (name.endsWith('.wav')) unsavedTakes.add(blob); });
  return saved.finally(() => { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30e3); });
}
