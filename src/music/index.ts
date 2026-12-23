import * as THREE from 'three';
import type { AudioEngine, FrameContext, InstrumentName, MusicMode, World } from '../core/types';
import { damp } from '../core/math';
import { effectiveEye } from '../core/projection';
import { ArmFx } from './armfx';
import { AMBER, CYAN, ICE, Painter } from './gfx';
import { type Instrument, type MusicFrame, v3 } from './instrument';
import { BeatInstrument } from './instruments/beat';
import { HarmonicsInstrument } from './instruments/harmonics';
import { SculptInstrument } from './instruments/sculpt';
import { StretchInstrument } from './instruments/stretch';
import { TimeInstrument } from './instruments/time';
import { LoopBox } from './loopbox';
import { HandInput, SWITCH_HOLD, SwitchGesture } from './machines';

export const INSTRUMENTS: readonly InstrumentName[] = ['stretch', 'harmonics', 'time', 'sculpt', 'beat'];

/** Beyond the shared contract: lets the host move the 3D loop box out of the way of on-screen controls, or hide it. */
export interface MusicModeWithLayout extends MusicMode {
  /** inset: distance from the bottom edge as a fraction of the window height */
  readonly loopBox: { visible: boolean; inset: number };
}

class Music implements MusicModeWithLayout {
  readonly name = 'music' as const;
  readonly root = new THREE.Group();
  private readonly paint = new Painter();
  private readonly L = new HandInput('left'); private readonly R = new HandInput('right');
  private readonly all: Record<InstrumentName, Instrument>;
  private readonly loops: LoopBox; private readonly arms: ArmFx;
  private readonly signs = [new SwitchGesture(), new SwitchGesture()] as const;
  private readonly subs = new Set<(i: InstrumentName) => void>();
  private readonly frame: MusicFrame;
  private cur: InstrumentName = 'stretch'; private active = false;
  private title = 9; private idle = 0; private hint = 0;
  private readonly engaged = [false, false];

  constructor(private readonly audio: AudioEngine, private readonly world: World) {
    this.root.name = 'music';
    const p = this.paint;
    this.all = {
      stretch: new StretchInstrument(p.uTime, p.uWave), harmonics: new HarmonicsInstrument(p.uTime, p.uWave), time: new TimeInstrument(p.uTime),
      sculpt: new SculptInstrument(p.uTime), beat: new BeatInstrument(p.uTime, audio),
    };
    this.loops = new LoopBox(p.uTime); this.arms = new ArmFx(p.uTime);
    for (const n of INSTRUMENTS) { this.all[n].root.visible = n === this.cur; this.root.add(this.all[n].root); }
    this.root.add(this.loops.root, this.arms.root, p.root);
    this.frame = {
      ctx: null as unknown as FrameContext, dt: 0, time: 0, s: { width: 3.32, height: 1.87, pxWidth: 1, pxHeight: 1 }, L: this.L, R: this.R, hands: [this.L, this.R],
      eye: v3(0, 0, 6), paint: p, audio, world, fade: 0, fade2: 0,
    };
  }

  get instrument(): InstrumentName { return this.cur; }
  set instrument(next: InstrumentName) {
    if (next === this.cur || !this.all[next]) return;
    this.letGo();
    this.all[this.cur].root.visible = false;
    this.cur = next;
    this.all[next].root.visible = true;
    this.frame.fade = 0; this.title = 0; this.idle = 0;
    if (this.active) this.all[next].enter();
    for (const cb of this.subs) cb(next);
  }
  onInstrument(cb: (i: InstrumentName) => void): () => void { this.subs.add(cb); return () => this.subs.delete(cb); }
  get loopBox() { return this.loops.layout; }
  readout(): string { return this.active ? this.all[this.cur].readout() : ''; }

  enter(): void {
    this.active = true; this.root.visible = true;
    this.L.reset(); this.R.reset(); this.loops.reset(); this.signs.forEach(s => s.reset());
    this.frame.fade = this.frame.fade2 = 0; this.title = 0; this.idle = 0;
    this.all[this.cur].enter();
  }
  exit(): void {
    if (this.active) { this.letGo(); this.arms.release(this.audio); }
    this.loops.reset();
    this.active = false; this.root.visible = false;
  }
  private letGo(): void {
    this.all[this.cur].release(this.audio);
    for (const h of this.frame.hands) { h.engaged = false; h.grip = false; h.fist = false; }
  }

  update(ctx: FrameContext): void {
    if (!this.active) return;
    const f = this.frame, { L, R, paint } = this, { hands } = ctx.tracking, dt = ctx.dt, inst = this.all[this.cur];
    f.ctx = ctx; f.dt = dt; f.time = ctx.time; f.s = ctx.screen;
    effectiveEye(ctx.tracking.head.eye, ctx.settings.parallax, f.eye);
    f.fade += (1 - f.fade) * damp(5, dt); f.fade2 += (1 - f.fade2) * damp(4, dt);
    paint.begin(ctx, ctx.audio, this.world.camera, this.world.renderer.getPixelRatio());

    this.engaged[0] = L.engaged; this.engaged[1] = R.engaged;
    this.loops.interact(f, this.engaged, ctx.uiCapture);
    let turn: 0 | 1 | -1 = 0, turnAt = 0;
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], raw = i ? hands.right : hands.left, sign = this.signs[i], ui = i ? ctx.uiCapture.right : ctx.uiCapture.left;
      // Spread fingers are notes in 'harmonics', so the sign has to be held longer there.
      const t = sign.update(dt, raw.present ? raw.gesture : 'none', h.speed, !h.engaged && !this.loops.captured[i] && !ui && !this.arms.building, this.cur === 'harmonics' ? SWITCH_HOLD * 1.8 : SWITCH_HOLD);
      if (t) { turn = t; turnAt = i; }
      // While the arms do a build-up the hands are far from where they played: hold the notes instead of following.
      h.update(raw, !h.engaged && (this.loops.captured[i] || ui || sign.active || this.arms.building), dt, f.s);
    }
    if (turn) {
      this.instrument = INSTRUMENTS[(INSTRUMENTS.indexOf(this.cur) + turn + INSTRUMENTS.length) % INSTRUMENTS.length];
      this.world.pulse(turnAt === 0 ? hands.left.palm : hands.right.palm, 0.5);
    } else {
      inst.update(f);
      this.arms.update(f, L.engaged || R.engaged, this.loops.captured);
    }
    this.loops.draw(f);
    this.captions(f);
    paint.end();
  }

  private captions(f: MusicFrame): void {
    const { paint, s, dt } = f, inst = this.all[this.cur];
    this.title += dt;
    if (this.title < 1.8) {
      const a = Math.min(1, this.title * 6) * Math.min(1, (1.8 - this.title) * 2.2);
      paint.text.write(inst.title, 0, s.height * 0.05, 0.2, s.height * 0.17 * (1 + 0.04 * this.title), CYAN, a, 0, 0.12 + 0.05 * this.title);
    }
    this.idle = inst.playing ? 0 : this.idle + dt;
    this.hint += ((this.idle > 1.6 && this.title > 1.6 ? 1 : 0) - this.hint) * damp(4, dt);
    paint.text.write(inst.hint, 0, -s.height * 0.255, -0.4, s.height * 0.034, ICE, this.hint * (0.5 + 0.12 * Math.sin(f.time * 2.4)), 0, 0.08);
    for (let i = 0; i < 2; i++) {
      const g = this.signs[i], h = i ? f.ctx.tracking.hands.right : f.ctx.tracking.hands.left;
      if (g.progress <= 0.02) continue;
      paint.ret.add(h.palm, 0.46, AMBER, Math.min(1, g.progress * 4), g.progress, 1, 0.2);
      const next = INSTRUMENTS[(INSTRUMENTS.indexOf(this.cur) + g.dir + INSTRUMENTS.length) % INSTRUMENTS.length];
      paint.text.write(this.all[next].title, h.palm.x, h.palm.y + 0.72, h.palm.z, 0.16, AMBER, g.progress, 0, 0.06);
      paint.text.write(g.dir > 0 ? 'NEXT' : 'PREVIOUS', h.palm.x, h.palm.y + 0.88, h.palm.z, 0.07, ICE, g.progress * 0.8, 0, 0.2);
    }
  }

  dispose(): void {
    if (this.active) this.exit();
    for (const n of INSTRUMENTS) this.all[n].dispose();
    this.loops.dispose(); this.arms.dispose(); this.paint.dispose();
    this.subs.clear(); this.root.removeFromParent(); this.root.clear();
  }
}

export function createMusicMode(audio: AudioEngine, world: World): MusicModeWithLayout { return new Music(audio, world); }
