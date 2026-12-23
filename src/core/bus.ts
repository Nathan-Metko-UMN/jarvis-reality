export class Emitter<M extends Record<string, any>> {
  private map = new Map<keyof M, Set<(d: any) => void>>();
  on<K extends keyof M>(k: K, cb: (d: M[K]) => void) {
    let s = this.map.get(k); if (!s) this.map.set(k, (s = new Set())); s.add(cb);
    return () => { s!.delete(cb); };
  }
  emit<K extends keyof M>(k: K, d: M[K]) { this.map.get(k)?.forEach(cb => cb(d)); }
}
