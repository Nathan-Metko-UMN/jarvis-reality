import type { Job, JobMap, JobName } from './geometry-jobs';

const IDLE_MS = 20_000;

/** Heavy mesh work off the render thread. Falls back to running inline where workers do not exist (unit tests). */
export class GeometryClient {
  private worker: Worker | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private readonly pending = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void }>();

  /** Buffers listed in `transfer` are moved to the worker and unusable afterwards. */
  async run<K extends JobName>(op: K, input: JobMap[K]['input'], transfer: Transferable[] = []): Promise<JobMap[K]['output']> {
    const job = { op, ...input } as Job;
    if (typeof Worker === 'undefined') return (await import('./geometry-jobs')).runJob(job).result as JobMap[K]['output'];
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const w = (this.worker ??= this.spawn());
    const id = ++this.seq;
    return new Promise((ok, fail) => { this.pending.set(id, { ok, fail }); w.postMessage({ id, job }, transfer); });
  }

  private spawn(): Worker {
    const w = new Worker(new URL('./geometry.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev) => {
      const { id, result, error } = ev.data;
      const p = this.pending.get(id);
      this.pending.delete(id);
      if (error) p?.fail(new Error(error)); else p?.ok(result);
      if (!this.pending.size) this.idle = setTimeout(() => this.stop('idle'), IDLE_MS);
    };
    w.onerror = (ev) => { ev.preventDefault?.(); this.stop(ev.message || 'geometry worker failed'); };
    return w;
  }

  private stop(reason: string): void {
    this.worker?.terminate(); this.worker = null;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const p of waiting) p.fail(new Error(reason));
  }

  dispose(): void { this.stop('disposed'); }
}
