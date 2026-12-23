import type { BufferAttribute } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { creaseNormals, featureEdges, shareCorners, shells, type Corners, type EdgeInput, type EdgeOutput } from './geometry';

export interface StlResult { position: Float32Array; normal: Float32Array; color: Float32Array | null }
export interface ShellResult { ofTriangle: Uint32Array; count: number }

export interface JobMap {
  edges: { input: EdgeInput; output: EdgeOutput };
  stl: { input: { data: ArrayBuffer }; output: StlResult };
  crease: { input: { position: Float32Array }; output: { normal: Float32Array } };
  share: { input: Corners; output: { index: Uint32Array; arrays: Float32Array[] } };
  shells: { input: { position: Float32Array; index: Uint32Array | null }; output: ShellResult };
}
export type JobName = keyof JobMap;
export type Job = { [K in JobName]: { op: K } & JobMap[K]['input'] }[JobName];

export function runJob(job: Job): { result: unknown; transfer: Transferable[] } {
  switch (job.op) {
    case 'edges': {
      const r = featureEdges(job);
      return { result: r, transfer: r.explode ? [r.position.buffer, r.explode.buffer] : [r.position.buffer] };
    }
    case 'stl': {
      const g = new STLLoader().parse(job.data);
      const position = (g.getAttribute('position') as BufferAttribute | undefined)?.array as Float32Array | undefined;
      if (!position?.length) throw new Error('no triangles');
      const color = ((g.getAttribute('color') as BufferAttribute | undefined)?.array as Float32Array | undefined) ?? null;
      const normal = creaseNormals(position);
      const result: StlResult = { position, normal, color };
      return { result, transfer: [position.buffer, normal.buffer, ...(color ? [color.buffer] : [])] };
    }
    case 'crease': {
      const normal = creaseNormals(job.position);
      return { result: { normal }, transfer: [normal.buffer] };
    }
    case 'share': {
      const r = shareCorners(job);
      return { result: r, transfer: [r.index.buffer, ...r.arrays.map((a) => a.buffer)] };
    }
    case 'shells': {
      const r = shells(job.position, job.index);
      return { result: r, transfer: [r.ofTriangle.buffer] };
    }
  }
}
