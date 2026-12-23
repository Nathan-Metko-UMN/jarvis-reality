import * as THREE from 'three';
import { INSTRUMENTS, type AudioEngine, type FrameContext, type InstrumentName, type MusicMode, type World } from '../core/types';
import { damp } from '../core/math';
import { effectiveEye } from '../core/projection';
import { ArmFx } from './armfx';
import { type Instrument, type MusicFrame, TITLE, v3 } from './instrument';
import { BeatInstrument } from './instruments/beat';
import { ChordsInstrument } from './instruments/chords';
import { HarmonicsInstrument } from './instruments/harmonics';
import { SculptInstrument } from './instruments/sculpt';
import { StretchInstrument } from './instruments/stretch';
import { StringsInstrument } from './instruments/strings';
import { TimeInstrument } from './instruments/time';
import { VoiceInstrument } from './instruments/voice';
import { HandInput, SWITCH_HOLD, SwitchGesture } from './machines';
import { AMBER, Painter } from './paint';
import { TUNINGS } from './tunings';

class Music implements MusicMode {
  readonly name = 'music' as const;
  readonly root = new THREE.Group();
  readonly tunings = TUNINGS;
  private readonly paint = new Painter();
  private readonly L = new HandInput('left'); private readonly R = new HandInput('right');
  private readonly strings = new StringsInstrument();
  private readonly all: Record<InstrumentName, Instrument>;
  private readonly arms = new ArmFx();
  private readonly signs = [new SwitchGesture(), new SwitchGesture()] as const;
  private readonly subs = new Set<(i: InstrumentName) => void>();
  private readonly frame: MusicFrame;
  private cur: InstrumentName = 'strings'; private active = false;

  constructor(private readonly audio: AudioEngine, private readonly world: World) {
    this.root.name = 'music'; this.root.add(this.paint.root);
    const chords = new ChordsInstrument();
    this.all = {
      strings: this.strings, chords, stretch: new StretchInstrument(), voice: new VoiceInstrument(chords),
      time: new TimeInstrument(), beat: new BeatInstrument(audio), harmonics: new HarmonicsInstrument(), sculpt: new SculptInstrument(),
    };
    this.frame = {
      ctx: null as unknown as FrameContext, dt: 0, time: 0, s: { width: 3.32, height: 1.87, pxWidth: 1280, pxHeight: 720 },
      L: this.L, R: this.R, hands: [this.L, this.R], eye: v3(0, 0, 6), paint: this.paint, audio, fade: 0,
    };
  }

  get instrument(): InstrumentName { return this.cur; }
  set instrument(next: InstrumentName) {
    if (next === this.cur || !this.all[next]) return;
    this.letGo();
    this.cur = next; this.frame.fade = 0;
    if (this.active) this.all[next].enter(this.audio);
    for (const cb of this.subs) cb(next);
  }
  onInstrument(cb: (i: InstrumentName) => void): () => void { this.subs.add(cb); return () => this.subs.delete(cb); }
  readout(): string { return this.active ? this.all[this.cur].readout() : ''; }
  hint(): string { return this.all[this.cur].hint; }
  clearStrings(): void { this.strings.clear(); }
  loadTuning(i: number): void { this.strings.load(i); }

  enter(): void {
    this.active = true; this.root.visible = true; this.frame.fade = 0;
    this.L.reset(); this.R.reset(); this.signs.forEach(s => s.reset());
    this.all[this.cur].enter(this.audio);
  }
  exit(): void {
    if (this.active) { this.letGo(); this.arms.release(this.audio); }
    this.active = false; this.root.visible = false;
  }
  private letGo(): void {
    if (this.active) this.all[this.cur].release(this.audio);
    for (const h of this.frame.hands) { h.engaged = false; h.grip = false; h.fist = false; }
  }

  update(ctx: FrameContext): void {
    if (!this.active) return;
    const f = this.frame, { L, R } = this, { hands } = ctx.tracking, dt = ctx.dt, inst = this.all[this.cur];
    f.ctx = ctx; f.dt = dt; f.time = ctx.time; f.s = ctx.screen;
    effectiveEye(ctx.tracking.head.eye, ctx.settings.parallax, f.eye);
    f.fade += (1 - f.fade) * damp(7, dt);
    this.paint.begin(ctx, this.world.renderer.getPixelRatio());

    let turn: 0 | 1 | -1 = 0;
    for (let i = 0; i < 2; i++) {
      const h = f.hands[i], raw = i ? hands.right : hands.left, sign = this.signs[i], ui = i ? ctx.uiCapture.right : ctx.uiCapture.left;
      // In 'chords' the same finger shapes are chords; in 'harmonics' they are overtones, so the sign must be held longer there.
      const allowed = this.cur !== 'chords' && !h.engaged && !ui && !this.arms.building;
      turn = sign.update(dt, raw.present ? raw.gesture : 'none', h.speed, allowed, this.cur === 'harmonics' ? SWITCH_HOLD * 1.8 : SWITCH_HOLD) || turn;
      // While the arms do a build-up the hands are far from where they played: hold the notes instead of following.
      h.update(raw, !h.engaged && (ui || sign.active || this.arms.building), dt, f.s);
      h.project(f.eye, f.s);
    }
    if (turn) this.instrument = this.beside(turn);
    else {
      inst.update(f);
      this.arms.update(f, L.engaged || R.engaged || !inst.armsFree, ctx.uiCapture.left, ctx.uiCapture.right);
      this.drawSigns(f);
    }
    this.paint.end();
  }
  private beside(dir: number): InstrumentName { return INSTRUMENTS[(INSTRUMENTS.indexOf(this.cur) + dir + INSTRUMENTS.length) % INSTRUMENTS.length]; }

  private drawSigns(f: MusicFrame): void {
    for (let i = 0; i < 2; i++) {
      const g = this.signs[i], p = f.hands[i].at.palm, a = Math.min(1, (g.progress - 0.2) * 4);
      if (a <= 0) continue;
      f.paint.ring(p.x, p.y, 38, AMBER, a, g.progress, 2);
      f.paint.text(TITLE[this.beside(g.dir)], p.x, p.y + 56 * f.paint.u, AMBER, a, 0, true);
    }
  }

  dispose(): void {
    this.exit();
    for (const n of INSTRUMENTS) this.all[n].dispose?.();
    this.paint.dispose(); this.subs.clear(); this.root.removeFromParent(); this.root.clear();
  }
}

export function createMusicMode(audio: AudioEngine, world: World): MusicMode { return new Music(audio, world); }
