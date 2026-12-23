export const ACCEPT = '.glb,.gltf,.bin,.obj,.mtl,.stl,.step,.stp,.p21,.iges,.igs,.png,.jpg,.jpeg,.webp,.avif,.bmp,.gif,.tga,.ktx2,.svg';
/** Not offered, but a model may refer to them, and then the loader should be the one to complain. */
const EXT = new Set([...ACCEPT.split(','), '.dds', '.tif', '.tiff']);
const MODEL = new Set(['.glb', '.gltf', '.obj', '.stl', '.step', '.stp', '.p21', '.iges', '.igs']);
const ext = (n: string) => n.slice(n.lastIndexOf('.')).toLowerCase();

/** Keeps what the loader understands; `models` counts the files that are models by themselves. */
export function sortFiles<T extends { name: string }>(files: readonly T[]) {
  const usable = files.filter(f => EXT.has(ext(f.name)));
  return { usable, models: usable.filter(f => MODEL.has(ext(f.name))).length, skipped: files.length - usable.length };
}

const MAX_FILES = 4000;
async function walk(entry: FileSystemEntry, out: File[]): Promise<void> {
  if (out.length >= MAX_FILES) return;
  if (entry.isFile) {
    const f = await new Promise<File>((ok, no) => (entry as FileSystemFileEntry).file(ok, no)).catch(() => null);
    if (f) {
      Object.defineProperty(f, 'webkitRelativePath', { value: entry.fullPath.replace(/^\//, ''), configurable: true });
      out.push(f);
    }
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  // readEntries hands out at most 100 at a time.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((ok, no) => reader.readEntries(ok, no)).catch(() => []);
    if (!batch.length || out.length >= MAX_FILES) return;
    for (const e of batch) await walk(e, out);
  }
}
/** Files of a drop, folders included. Must be called synchronously inside the drop event. */
export function collectDrop(dt: DataTransfer): Promise<File[]> {
  const entries = [...dt.items].filter(i => i.kind === 'file').map(i => i.webkitGetAsEntry());
  if (!entries.some(Boolean)) return Promise.resolve([...dt.files]);
  return (async () => { const out: File[] = []; for (const e of entries) if (e) await walk(e, out); return out; })();
}
