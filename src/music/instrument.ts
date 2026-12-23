import type * as THREE from 'three';
import type { AudioEngine, FrameContext, ScreenInfo, Vec3, World } from '../core/types';
import type { HandInput } from './machines';
import type { Painter } from './gfx';

/** Everything an instrument needs for one frame. One mutable instance, reused. */
export interface MusicFrame {
  ctx: FrameContext; dt: number; time: number; s: ScreenInfo;
  L: HandInput; R: HandInput; hands: readonly [HandInput, HandInput];
  /** effective (parallax-scaled) eye: what the user actually sees things from */
  eye: Vec3;
  paint: Painter; audio: AudioEngine; world: World;
  /** 0..1 fade-in after an instrument switch */
  fade: number;
  /** 0..1 fade-in of what stays across instruments (loop box) */
  fade2: number;
}
export interface Instrument {
  readonly root: THREE.Group;
  readonly title: string;
  readonly hint: string;
  /** True while a user is making sound with it (the hint hides). */
  readonly playing: boolean;
  enter(): void;
  /** Let go of every held voice and gesture. Called on switch and exit. */
  release(audio: AudioEngine): void;
  update(f: MusicFrame): void;
  readout(): string;
  dispose(): void;
}
export const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
export const copy3 = (o: Vec3, p: Vec3): void => { o.x = p.x; o.y = p.y; o.z = p.z; };
export const lerp3 = (o: Vec3, p: Vec3, k: number): void => { o.x += (p.x - o.x) * k; o.y += (p.y - o.y) * k; o.z += (p.z - o.z) * k; };
export const rnd = (a: number): number => (Math.random() * 2 - 1) * a;
/** Strip of `seg` quads: position.x runs 0..1 along it, position.y is -1 / +1 across. */
export function stripGeometry(T: typeof THREE, seg: number, instances: number): THREE.InstancedBufferGeometry {
  const g = new T.InstancedBufferGeometry(), pos = new Float32Array((seg + 1) * 6), idx: number[] = [];
  for (let i = 0; i <= seg; i++) {
    pos.set([i / seg, -1, 0, i / seg, 1, 0], i * 6);
    if (i < seg) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  g.setAttribute('position', new T.BufferAttribute(pos, 3)); g.setIndex(idx);
  g.setAttribute('aI', new T.InstancedBufferAttribute(Float32Array.from({ length: instances }, (_, i) => i), 1));
  g.instanceCount = instances;
  return g;
}
