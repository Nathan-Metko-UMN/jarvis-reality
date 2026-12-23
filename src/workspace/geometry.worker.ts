import { runJob, type Job } from './geometry-jobs';

const post = self.postMessage.bind(self) as (m: unknown, t?: Transferable[]) => void;
self.onmessage = (ev: MessageEvent<{ id: number; job: Job }>) => {
  const { id, job } = ev.data;
  try {
    const { result, transfer } = runJob(job);
    post({ id, result }, transfer);
  } catch (e) {
    post({ id, error: e instanceof Error ? e.message : String(e) });
  }
};
