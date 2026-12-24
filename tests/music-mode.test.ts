import * as THREE from 'three';
import { beforeEach, describe, expect, it } from 'vitest';
import { INSTRUMENTS, type ArmState, type ChordParams, type FrameContext, type HandState, type InstrumentName, type MusicMode, type PluckParams, type Settings, type Side, type Vec3, type World } from '../src/core/types';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import { type FakeAudio, createFakeAudio } from '../dev/music-fake-audio';
import { createMusicMode } from '../src/music';
import { fromStage, lengthMidi } from '../src/music/mapping';
import { layout } from '../src/music/tunings';

const S = { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 }, DT = 1 / 60;
interface Pose { x: number; y: number; pinch?: 0 | 1 | 2 | 3 | 4; fist?: boolean; roll?: number; curl?: number[]; gesture?: HandState['gesture'] }
const REST = { left: { x: -0.5, y: -0.1, curl: [0.4, 0.4, 0.4, 0.4, 0.4] }, right: { x: 0.5, y: -0.1, curl: [0.4, 0.4, 0.4, 0.4, 0.4] } } satisfies Record<Side, Pose>;

/** Turns poses into hand states with the same edge flags the tracker gives. */
class Rig {
  audio: FakeAudio = createFakeAudio(); music: MusicMode; time = 0;
  hands: Record<Side, HandState>; ui = { left: false, right: false }; arms: Record<Side, ArmState>;
  settings: Settings = { ...DEFAULT_SETTINGS, key: 9, scale: 'minorPentatonic', pitchSnap: 1 };
  constructor(inst: InstrumentName) {
    const cam = new THREE.PerspectiveCamera(); cam.position.z = 6; cam.updateMatrixWorld();
    const world = { scene: new THREE.Scene(), camera: cam, renderer: { getPixelRatio: () => 1 }, pulse: () => {} } as unknown as World;
    this.hands = { left: this.blank('left'), right: this.blank('right') };
    const arm = (): ArmState => ({ present: false, extension: 0, raise: 0, elbow: 1.5, joints: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }] });
    this.arms = { left: arm(), right: arm() };
    this.music = createMusicMode(this.audio, world); this.music.instrument = inst; this.music.enter();
  }
  private blank(side: Side): HandState {
    const v = (): Vec3 => ({ x: 0, y: 0, z: 0 }), p = () => ({ strength: 0, down: false, pressed: false, released: false, heldFor: 9 });
    return { side, present: false, appeared: false, vanished: false, seen: { at: -1, x: 0, y: 0, distance: 0.5, scale: 6 }, confidence: 1, points: Array.from({ length: 21 }, v), palm: v(), velocity: v(), pinchPoint: v(), cursor: { x: 0, y: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, roll: 0, curl: [0, 0, 0, 0, 0], extended: [true, true, true, true, true], tap: [0, 0, 0, 0, 0], spread: 0.3, openness: 1, pinch: [p(), p(), p(), p()], gesture: 'none', gestureHeld: 0 };
  }
  private pose(h: HandState, p: Pose | null) {
    const was = h.present; h.present = !!p; h.appeared = !was && !!p; h.vanished = was && !p;
    h.pinch.forEach((s, i) => { const d = !!p && p.pinch === i + 1; s.pressed = d && !s.down; s.released = !d && s.down; s.down = d; s.strength = d ? 1 : 0; });
    if (!p) return;
    const at = fromStage(p.x, p.y, -2.5, S, { x: 0, y: 0, z: 0 }), old = { ...h.palm };
    Object.assign(h.palm, at); Object.assign(h.pinchPoint, at); h.points.forEach(q => Object.assign(q, at));
    if (was) { h.velocity.x = (at.x - old.x) / DT; h.velocity.y = (at.y - old.y) / DT; } else h.velocity.x = h.velocity.y = 0;
    h.roll = p.roll ?? 0; h.curl = (p.fist ? [1, 1, 1, 1, 1] : p.curl ?? [0, 0, 0, 0, 0]) as HandState['curl'];
    h.extended = h.curl.map(c => c < 0.5) as HandState['extended']; h.openness = 1 - h.curl.reduce((a, b) => a + b, 0) / 5;
    h.gesture = p.gesture ?? (p.fist ? 'fist' : p.pinch ? 'pinch' : h.openness > 0.8 ? 'open' : 'none');
  }
  async run(sec: number, l: Pose | null | ((t: number) => Pose | null), r: Pose | null | ((t: number) => Pose | null)) {
    for (let t = 0; t < sec; t += DT) {
      this.pose(this.hands.left, typeof l === 'function' ? l(t) : l); this.pose(this.hands.right, typeof r === 'function' ? r(t) : r);
      this.audio.tick(DT); this.time += DT;
      const head = { present: true, eye: { x: 0, y: 0, z: 6 }, yaw: 0, pitch: 0, roll: 0, mouthOpen: 0, smile: 0, browRaise: 0, blink: false };
      this.music.update({ dt: DT, time: this.time, tracking: { timestamp: 0, frameId: 0, hands: this.hands, arms: this.arms, head }, settings: this.settings, screen: S, audio: this.audio.analysis, uiCapture: this.ui, view: 'ar', video: null } as FrameContext);
      await Promise.resolve();
    }
  }
  /** args of the calls to `name` since the last clear */
  args(name: string) { return this.audio.calls.filter(c => c.name === name).map(c => c.args); }
  forget() { this.audio.calls.length = 0; }
}
const L = (x: number, y = 0, o: Partial<Pose> = {}): Pose => ({ x, y, pinch: 1, ...o });

const midi = (hz: number) => 69 + 12 * Math.log2(hz / 440);
/** a pointing finger that crosses strings, and a hand that only makes a shape */
const P = (x: number, y: number): Pose => ({ x, y, curl: [1, 0, 1, 1, 1] });
const up = (n: number, x: number, y = 0): Pose => ({ x, y, curl: [n > 4 ? 0 : 1, ...[1, 2, 3, 4].map(k => (n >= k ? 0 : 1))] });

describe('strings', () => {
  let r: Rig; const plucks = () => r.args('pluck').map(a => a[0] as PluckParams);
  /** a clean window with one string from x0 to x1 at height y */
  const one = async (x0 = -0.4, x1 = 0.4, y = 0) => {
    r.music.loadTuning(0); await r.run(0.4, { ...P(-0.1, y), pinch: 0 }, P(0.1, y)); await r.run(0.1, L(-0.1, y), L(0.1, y));
    await r.run(0.4, t => L(-0.1 + (x0 + 0.1) * Math.min(1, t * 4), y), t => L(0.1 + (x1 - 0.1) * Math.min(1, t * 4), y)); await r.run(0.1, L(x0, y), L(x1, y));
    await r.run(0.1, { ...P(x0, y) }, { ...P(x1, y) }); await r.run(0.5, null, null);
  };
  beforeEach(() => { r = new Rig('strings'); });
  it('is the default, greets with five strings, and one fast swipe plays the right three in order', async () => {
    const m = new Rig('strings'); expect(m.music.instrument).toBe('strings');
    await r.run(0.8, null, null); expect(r.audio.count('pluck')).toBe(0);
    await r.run(0.2, null, P(0.51, 0.9)); await r.run(0.2, null, t => P(0.51, 0.9 - t * 9)); // 1.8 stage units in 0.2 s
    const p = plucks(); expect(p.length).toBe(3); expect(p.map(x => Math.round(midi(x.freq)))).toEqual([64, 60, 57]);
    for (const x of p) { expect(x.velocity).toBeGreaterThan(0.9); expect(x.position).toBeLessThan(0.3); }
    expect(p[0].tone).toBeGreaterThan(p[2].tone); expect(r.music.readout().trim()).toBe(''); expect(r.music.readout()).toBeTruthy(); // in use, but the note stands at the string
  });
  it('one frame can jump across every string and still strums them in order', async () => {
    await r.run(0.4, null, P(0.62, 0.95)); r.forget(); await r.run(DT, null, P(0.62, -0.5)); await r.run(0.1, null, P(0.62, -0.5));
    expect(plucks().map(x => Math.round(midi(x.freq)))).toEqual([64, 60, 57]);
  });
  it('pull apart = a string; longer = lower; it stays, on a note of the scale', async () => {
    await one(-0.3, 0.3); await r.run(0.3, null, P(0, 0.4)); r.forget(); await r.run(0.15, null, t => P(0, 0.4 - t * 6)); const short = plucks()[0].freq;
    await one(-0.7, 0.7); await r.run(0.3, null, P(0, 0.4)); r.forget(); await r.run(0.15, null, t => P(0, 0.4 - t * 6)); const long = plucks()[0].freq;
    expect(long).toBeLessThan(short * 0.6);
    for (const f of [short, long]) { const m = midi(f); expect(Math.abs(m - Math.round(m))).toBeLessThan(0.01); expect([9, 0, 2, 4, 7]).toContain(Math.round(m) % 12); }
    expect(Math.abs(midi(long) - lengthMidi(0.7))).toBeLessThan(2.6);
  });
  it('hands that only touch the air leave nothing, and hands far apart do not make a string', async () => {
    r.music.loadTuning(0); await r.run(0.5, P(-0.02, 0), P(0.02, 0)); await r.run(0.3, L(-0.02), L(0.02)); await r.run(0.3, null, null);
    await r.run(2, P(-0.6, 0), P(0.6, 0)); await r.run(0.5, L(-0.6), L(0.6)); await r.run(0.8, null, null);
    await r.run(0.2, null, P(0, 0.5)); r.forget(); await r.run(0.2, null, t => P(0, 0.5 - t * 6)); expect(plucks()).toEqual([]);
  });
  it('a hand that was hidden behind the other one still gets its string once it is seen', async () => {
    r.music.loadTuning(0); await r.run(0.8, null, null); await r.run(1, P(-0.05, 0), null); await r.run(0.4, L(-0.1), null); await r.run(0.5, L(-0.3), L(0.3)); r.forget(); await r.run(0.3, null, null); await r.run(0.4, null, null);
    expect(plucks().length).toBe(1);
    await r.run(0.4, null, P(0, 0.5)); r.forget(); await r.run(0.3, null, t => P(0, 0.5 - t * 4)); expect(plucks().length).toBe(1);
  });
  it('never more than ten', async () => {
    r.music.loadTuning(4); await r.run(0.5, null, null); // eight upright strings
    for (const y of [-0.35, -0.5, -0.65]) { await r.run(0.3, P(-0.1, y), P(0.1, y)); await r.run(0.1, L(-0.1, y), L(0.1, y)); await r.run(0.4, t => L(-0.1 - t * 0.5, y), t => L(0.1 + t * 0.5, y)); await r.run(0.3, P(-0.3, y), P(0.3, y)); }
    await r.run(0.5, null, null); await r.run(0.2, null, P(0, 0)); r.forget(); await r.run(0.3, null, t => P(0, -t * 4)); expect(plucks().length).toBe(2);
  });
  it('the hand holding an end re-tunes live, sings softly, and plucks nothing', async () => {
    await one(); await r.run(0.3, null, P(0, 0.3)); await r.run(0.15, null, t => P(0, 0.3 - t * 6)); await r.run(0.2, null, null);
    await r.run(0.3, P(-0.4, 0), null); r.forget(); await r.run(0.1, L(-0.4), null); await r.run(0.5, t => L(-0.4 - Math.min(0.4, t)), null);
    const tone = r.audio.last.stretch!; expect(tone.level).toBeLessThan(0.3); const bends = r.args('bendPluck').map(a => a[1] as number);
    expect(bends.at(-1)!).toBeLessThan(bends[0] * 0.8); expect(plucks()).toEqual([]);
    await r.run(0.3, P(-0.8, 0), null); expect(r.audio.last.stretch).toBeNull(); expect(plucks().length).toBe(1); // hears where it ended up
  });
  it('the middle moves the whole string without changing its note; off the edge deletes it', async () => {
    await one(); const strum = async (y: number) => { await r.run(0.3, null, P(0.1, y + 0.3)); r.forget(); await r.run(0.15, null, t => P(0.1, y + 0.3 - t * 5)); await r.run(0.2, null, null); return plucks(); };
    const before = (await strum(0))[0].freq;
    await r.run(0.3, P(0, 0), null); await r.run(0.1, L(0), null); await r.run(0.6, t => L(0, Math.min(0.5, t)), null); await r.run(0.3, P(0, 0.5), null); await r.run(0.4, null, null);
    expect(await strum(0)).toEqual([]); expect((await strum(0.5))[0].freq).toBeCloseTo(before, 3);
    await r.run(0.3, P(0, 0.5), null); await r.run(0.1, L(0, 0.5), null); await r.run(0.6, t => L(0, 0.5 + Math.min(0.49, t)), null); await r.run(0.4, P(0, 0.99), null); await r.run(0.3, null, null);
    expect(await strum(0.5)).toEqual([]); expect(await strum(0.9)).toEqual([]);
  });
  it('a fist held on a string deletes it, a passing fist does not', async () => {
    const F: Pose = { x: 0, y: 0.02, fist: true };
    await one(); await r.run(0.35, F, null); await r.run(0.5, null, null); await r.run(0.3, null, P(0, 0.3)); r.forget(); await r.run(0.15, null, t => P(0, 0.3 - t * 6)); expect(plucks().length).toBe(1);
    // Closed elsewhere and carried onto the string: keeps it.
    await r.run(0.5, null, null); await r.run(0.6, { x: 0, y: 0.5, fist: true }, null); await r.run(1.4, t => ({ x: 0, y: Math.max(0.02, 0.5 - t), fist: true }), null);
    await r.run(0.5, null, null); await r.run(0.3, null, P(0, 0.3)); r.forget(); await r.run(0.15, null, t => P(0, 0.3 - t * 6)); expect(plucks().length).toBe(1);
    await r.run(0.5, null, null); await r.run(1.2, F, null); await r.run(0.6, null, null); await r.run(0.3, null, P(0, 0.3)); r.forget(); await r.run(0.15, null, t => P(0, 0.3 - t * 6)); expect(plucks()).toEqual([]);
  });
  it('resting fingers on a string, a hand appearing on one, and a hand on the interface play nothing', async () => {
    await one(); r.forget(); await r.run(1, null, t => P(0, 0.001 * Math.sin(t * 40))); expect(plucks()).toEqual([]);
    await r.run(0.8, null, null); r.ui.right = true; await r.run(0.2, null, P(0, 0.4)); await r.run(0.3, null, t => P(0, 0.4 - t * 4)); expect(plucks()).toEqual([]);
  });
  it('tracking loss does not strum: a hand that comes back elsewhere glides over silently', async () => {
    await one(); await r.run(0.3, null, P(0, 0.5)); r.forget(); await r.run(0.2, null, null); await r.run(0.4, null, P(0, -0.5)); expect(plucks()).toEqual([]);
  });
  it('a stroke goes on through a short dropout and still plays the string it passed unseen', async () => {
    await one(); await r.run(0.3, null, P(0, 0.6)); r.forget(); await r.run(0.1, null, t => P(0, 0.6 - t * 4)); await r.run(0.25, null, null); await r.run(0.4, null, t => P(0, -0.3 - Math.min(0.2, t))); expect(plucks().length).toBe(1);
  });
  it('strings follow a new key, except the tuning that is meant to stay', async () => {
    const all = async (t: number) => { r.music.loadTuning(t); await r.run(0.4, null, null); r.settings.key = 2; r.settings.scale = 'major'; await r.run(0.3, null, P(0.55, 0.97)); r.forget(); await r.run(0.3, null, y => P(0.55, 0.97 - y * 6)); await r.run(0.4, null, null); return plucks().map(p => Math.round(midi(p.freq))); };
    for (const m of await all(1)) expect([2, 4, 6, 7, 9, 11, 1]).toContain(m % 12);
    r.settings.key = 9; expect(await all(3)).toEqual([64, 59, 56, 52, 47, 40]);
  });
  it('every ready tuning is on screen, clear of the face, and clears again', async () => {
    expect(r.music.tunings.length).toBeGreaterThan(5);
    for (let i = 1; i < r.music.tunings.length; i++) {
      const s = layout(i, 9, 'minor'); expect(s.length).toBeGreaterThanOrEqual(5); expect(s.length).toBeLessThanOrEqual(8);
      for (const h of s) for (let u = 0; u <= 1; u += 0.05) {
        const x = h.ax + (h.bx - h.ax) * u, y = h.ay + (h.by - h.ay) * u;
        expect(x).toBeGreaterThan(-0.72); expect(x).toBeLessThan(0.74); /* the columns of the interface */ expect(y).toBeLessThan(0.85); expect(y).toBeGreaterThan(-0.6); expect((x / 0.24) ** 2 + ((y - 0.25) / 0.5) ** 2).toBeGreaterThan(1);
      }
    }
    await r.run(0.5, null, null); r.music.clearStrings(); await r.run(0.5, null, P(0.62, 0.95)); r.forget(); await r.run(0.2, null, t => P(0.62, 0.95 - t * 8)); expect(plucks()).toEqual([]);
  });
});

describe('chords', () => {
  const chord = (r: Rig, s: Side) => r.audio.last.chord[s];
  it('both hands sound together, an octave apart in register; a fist is silence', async () => {
    const r = new Rig('chords'); r.settings.scale = 'minor'; await r.run(0.4, up(1, -0.5), up(1, 0.5));
    const l = chord(r, 'left')!, h = chord(r, 'right')!; expect(l.notes[0] % 12).toBe(9); expect(Math.min(...h.notes)).toBeGreaterThan(Math.min(...l.notes) + 9); expect(r.music.readout()).toBe(' ');
    await r.run(0.4, up(1, -0.5), { x: 0.5, y: 0, fist: true }); expect(chord(r, 'right')).toBeNull(); expect(chord(r, 'left')).not.toBeNull();
  });
  it('five shapes, five chords; height is volume; a flicker of one frame changes nothing', async () => {
    const r = new Rig('chords'); r.settings.scale = 'minor'; const got = new Set<string>();
    for (let n = 1; n <= 5; n++) { await r.run(0.5, null, up(n, 0.5)); got.add(chord(r, 'right')!.notes.join()); } expect(got.size).toBe(5);
    r.forget(); await r.run(0.6, null, t => up(Math.round(t / DT) % 9 === 4 ? 3 : 5, 0.5)); expect(new Set(r.args('chord').map(a => (a[1] as ChordParams | null)?.notes.join())).size).toBe(1);
    const low = chord(r, 'right')!.level; await r.run(0.3, null, up(5, 0.5, 0.6)); expect(chord(r, 'right')!.level).toBeGreaterThan(low + 0.2);
  });
  it('passing over neighbours on the way from one to four fingers does not play them', async () => {
    const r = new Rig('chords'); await r.run(0.3, null, up(1, 0.5)); const a = chord(r, 'right')!.notes.join(); r.forget();
    await r.run(0.3, null, t => up(t < 0.05 ? 2 : t < 0.1 ? 3 : 4, 0.5)); const seen = [...new Set(r.args('chord').map(x => (x[1] as ChordParams).notes.join()))]; expect(seen[0]).toBe(a); expect(seen.length).toBe(2);
  });
  it('the rock sign is a chord here and never switches; a captured hand stops, the other goes on', async () => {
    const r = new Rig('chords'), rock: Pose = { x: 0.5, y: 0, curl: [1, 0, 1, 1, 0], gesture: 'rock' };
    await r.run(3, up(2, -0.5), rock); expect(r.music.instrument).toBe('chords'); expect(chord(r, 'right')).not.toBeNull();
    r.ui.right = true; await r.run(0.3, up(2, -0.5), rock); expect(chord(r, 'right')).toBeNull(); expect(chord(r, 'left')).not.toBeNull();
    await r.run(0.3, null, rock); expect(chord(r, 'left')).not.toBeNull(); await r.run(0.5, null, rock); expect(chord(r, 'left')).toBeNull();
    await r.run(0.3, up(2, -0.5), null); r.music.exit(); expect(chord(r, 'left')).toBeNull();
  });
});

describe('voice', () => {
  const v = (r: Rig) => r.audio.last.voice!, mic = (r: Rig) => r.audio.calls.filter(c => c.name.startsWith('voice.')).map(c => c.name);
  it('opens the microphone with the chosen device and closes it on every way out', async () => {
    const r = new Rig('stretch'); expect(mic(r)).toEqual([]); r.settings.micId = 'usb';
    r.music.instrument = 'voice'; await r.run(0.1, null, null); expect(r.args('voice.start')).toEqual([['usb']]);
    r.music.instrument = 'time'; expect(mic(r).at(-1)).toBe('voice.stop'); r.forget(); await r.run(0.3, null, null); expect(mic(r)).toEqual([]);
    r.music.instrument = 'voice'; await r.run(0.1, null, null); r.music.exit(); expect(mic(r)).toEqual(['voice.start', 'voice.stop']);
    r.forget(); r.music.enter(); await r.run(0.1, null, null); r.music.dispose(); expect(mic(r)).toEqual(['voice.start', 'voice.stop']);
    const s = new Rig('voice'); await s.run(0.1, null, null); await s.run(0.4, null, REST.right); await s.run(1.3, null, { x: 0.4, y: 0.1, gesture: 'rock', curl: [1, 0, 1, 1, 0] }); expect(s.music.instrument).toBe('time'); expect(s.audio.voice.state).toBe('off');
  });
  it('asks again after a refusal, when Voice is picked once more and when a microphone is plugged in', async () => {
    const media = new EventTarget(), had = Object.getOwnPropertyDescriptor(globalThis, 'navigator'); Object.defineProperty(globalThis, 'navigator', { value: { mediaDevices: media }, configurable: true });
    try {
      const r = new Rig('voice'), plug = () => media.dispatchEvent(new Event('devicechange')), starts = () => r.audio.count('voice.start'); let state = 'on';
      Object.defineProperty(r.audio.voice, 'state', { get: () => state, configurable: true });
      await r.run(0.1, null, null); expect(starts()).toBe(1); r.music.retryMicrophone(); plug(); await r.run(0.1, null, null); expect(starts()).toBe(1); // it works: leave it alone
      for (const s of ['denied', 'no-mic', 'error']) { state = s; await r.run(0.5, null, null); const n = starts(); r.music.retryMicrophone(); await r.run(0.1, null, null); expect(starts(), s).toBe(n + 1); }
      let n = starts(); r.music.instrument = 'voice'; await r.run(0.1, null, null); expect(starts()).toBe(++n);
      state = 'denied'; plug(); await r.run(0.1, null, null); expect(starts()).toBe(n); // Windows says no: another device changes nothing
      state = 'no-mic'; plug(); await r.run(0.1, null, null); expect(starts()).toBe(++n);
      r.music.instrument = 'time'; plug(); r.music.retryMicrophone(); await r.run(0.1, null, null); expect(starts()).toBe(n);
      r.music.instrument = 'voice'; await r.run(0.1, null, null); n = starts(); r.music.exit(); plug(); expect(starts()).toBe(n);
      r.music.enter(); r.music.dispose(); n = starts(); plug(); expect(starts()).toBe(n);
    } finally { if (had) Object.defineProperty(globalThis, 'navigator', had); else delete (globalThis as { navigator?: unknown }).navigator; }
  });
  it('never opens it while the mode is not on screen, and closes one that opens too late', async () => {
    const r = new Rig('stretch'); r.music.exit(); r.music.instrument = 'voice'; await r.run(0.2, null, null); expect(mic(r)).toEqual([]);
    let ready = () => {}; r.audio.voice.start = () => new Promise<void>(ok => { ready = () => { r.audio.mic.state = 'on'; ok(); }; });
    r.music.enter(); await r.run(0.1, null, null); r.music.exit(); ready(); await new Promise(ok => setTimeout(ok)); expect(r.audio.voice.state).toBe('off');
  });
  it('a new device is opened at once, a refused one is not asked for again and again', async () => {
    const r = new Rig('voice'); await r.run(0.2, null, null); r.settings.micId = 'b'; await r.run(0.2, null, null); expect(r.args('voice.start')).toEqual([[undefined], ['b']]);
    r.audio.mic.state = 'denied'; await r.run(0.5, null, null); expect(r.audio.count('voice.start')).toBe(2);
  });
  it('no hands = the plain voice; hands resting at the same height change neither pitch nor harmonies', async () => {
    const r = new Rig('voice'); r.audio.mic.pitch = 57; await r.run(0.3, null, null); expect(v(r)).toMatchObject({ dry: 1, pitch: 0, formant: 0, harmonies: [], vocoder: 0, freeze: 0, delay: 0, tune: 0 });
    await r.run(1, t => ({ x: -0.25, y: 0.03 * Math.sin(t * 9) }), t => ({ x: 0.25, y: 0.3 * Math.sin(t * 5), roll: 0.2 })); expect(v(r)).toMatchObject({ pitch: 0, formant: 0, harmonies: [], vocoder: 0, freeze: 0, delay: 0 });
    await r.run(0.8, { x: -0.8, y: 0.7 }, { x: 0.8, y: 0.7, fist: true }); expect(v(r).pitch).toBeGreaterThan(0);
    await r.run(1.5, null, null); expect(v(r)).toMatchObject({ dry: 1, pitch: 0, harmonies: [], vocoder: 0, freeze: 0, delay: 0, tune: 0 });
  });
  it('each hand does its own job', async () => {
    const r = new Rig('voice'); r.settings.scale = 'minor'; r.audio.mic.pitch = 57;
    await r.run(0.6, { x: -0.3, y: 0.8 }, null); expect(v(r).harmonies).toEqual([3, 7, 12]); expect(v(r).pitch).toBe(0); expect(v(r).delay).toBe(0);
    r.audio.mic.pitch = 60; await r.run(0.2, { x: -0.3, y: 0.2 }, null); expect(v(r).harmonies).toEqual([4]); // the third above C is E: always inside the key
    await r.run(0.6, null, { x: 0.3, y: 0.65 }); expect(v(r).pitch).toBe(7); await r.run(0.2, null, { x: 0.3, y: -0.5 }); expect(v(r).pitch).toBe(7); await r.run(0.4, null, { x: 0.3, y: -0.5 }); expect(v(r).pitch).toBe(-5);
    await r.run(0.8, null, { x: 0.3, y: 0, curl: [0.9, 0.9, 0.9, 0.9, 0.9] }); expect(v(r).vocoder).toBeGreaterThan(0.9); expect(v(r).carrier.length).toBeGreaterThan(2);
    await r.run(0.8, null, { x: 0.3, y: 0, roll: 1 }); expect(Math.abs(v(r).formant)).toBeGreaterThan(0.5);
  });
  it('apart = delay; left fist freezes and apart then widens it', async () => {
    const r = new Rig('voice'); await r.run(0.8, { x: -0.7, y: 0 }, { x: 0.7, y: 0 }); expect(v(r).delay).toBeGreaterThan(0.4); expect(v(r).reverb).toBe(0);
    await r.run(0.8, { x: -0.7, y: 0, fist: true }, { x: 0.7, y: 0 }); expect(v(r).freeze).toBe(1); expect(v(r).reverb).toBeGreaterThan(0.5);
    await r.run(0.8, { x: -0.2, y: 0 }, { x: 0.2, y: 0 }); expect(v(r)).toMatchObject({ freeze: 0, delay: 0 });
  });
  it('a hand on the interface keeps its values', async () => {
    const r = new Rig('voice'); await r.run(0.6, null, { x: 0.3, y: 0.65 }); r.ui.right = true; await r.run(0.6, null, { x: 0.3, y: -0.9 }); expect(v(r).pitch).toBe(7);
  });
});

describe('stretch', () => {
  let r: Rig; beforeEach(() => { r = new Rig('stretch'); });
  it('sounds only while pinched; farther is higher; always on the scale at full snap', async () => {
    await r.run(0.3, REST.left, REST.right); expect(r.audio.last.stretch).toBeNull();
    await r.run(0.6, L(-0.15), L(0.15)); const low = r.audio.last.stretch!; expect(low.level).toBeGreaterThan(0.3);
    await r.run(0.8, L(-0.6), L(0.6)); const high = r.audio.last.stretch!; expect(high.freq).toBeGreaterThan(low.freq * 2); expect(high.tension).toBeGreaterThan(low.tension);
    for (const s of [low, high]) { const m = 69 + 12 * Math.log2(s.freq / 440), d = Math.abs(m - Math.round(m)); expect(d).toBeLessThan(0.02); expect([9, 0, 2, 4, 7]).toContain(((Math.round(m) % 12) + 12) % 12); }
    await r.run(0.5, REST.left, REST.right); expect(r.audio.last.stretch).toBeNull();
  });
  it('one hand plays against an anchor, and losing one of two hands does not silence it', async () => {
    await r.run(0.6, null, L(0.4, 0.2)); expect(r.audio.last.stretch).not.toBeNull();
    await r.run(0.6, L(-0.4), L(0.4)); r.forget();
    await r.run(0.8, REST.left, L(0.4));
    expect(r.args('stretch').length).toBeGreaterThan(30); expect(r.args('stretch').every(a => a[0] !== null)).toBe(true);
  });
  it('rides through 0.4 s without tracking, then tails off', async () => {
    await r.run(0.6, L(-0.4), L(0.4)); const f = r.audio.last.stretch!.freq; r.forget();
    await r.run(0.4, null, null); expect(r.args('stretch').every(a => a[0] !== null)).toBe(true); expect(r.audio.last.stretch!.freq).toBeCloseTo(f, 1);
    await r.run(0.4, null, null); expect(r.audio.last.stretch).toBeNull();
  });
  it('height is brightness and roll difference is FM', async () => {
    await r.run(0.8, L(-0.4, -0.4), L(0.4, -0.4)); const a = r.audio.last.stretch!;
    await r.run(0.8, L(-0.4, 0.6, { roll: 0.5 }), L(0.4, 0.6, { roll: -0.5 })); const b = r.audio.last.stretch!;
    expect(b.brightness).toBeGreaterThan(a.brightness + 0.3); expect(b.fm).toBeGreaterThan(a.fm + 0.2);
  });
  it('switching or leaving releases the voice', async () => {
    await r.run(0.5, L(-0.4), L(0.4)); r.music.instrument = 'beat'; expect(r.audio.last.stretch).toBeNull();
    r.music.instrument = 'stretch'; await r.run(0.3, REST.left, REST.right); await r.run(0.4, L(-0.4), L(0.4)); expect(r.audio.last.stretch).not.toBeNull();
    r.music.exit(); expect(r.audio.last.stretch).toBeNull(); expect(r.music.root.visible).toBe(false); expect(r.music.readout()).toBe('');
  });
  it('ignores hands that belong to the 2D interface', async () => { r.ui.left = r.ui.right = true; await r.run(0.5, L(-0.4), L(0.4)); expect(r.audio.last.stretch).toBeNull(); });
});

describe('harmonics', () => {
  it('finger extension drives its own partial, palms apart stretch the series', async () => {
    const r = new Rig('harmonics');
    await r.run(1, { x: -0.42, y: 0, curl: [1, 1, 1, 1, 0] }, { x: 0.42, y: 0, curl: [0, 1, 1, 1, 1] });
    const a = r.audio.last.harmonics!; expect(Array.from(a.partials).map(p => (p > 0.5 ? 1 : 0))).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0]); expect(a.stretch).toBeCloseTo(1, 2);
    await r.run(1, { x: -0.8, y: 0.4 }, { x: 0.8, y: 0.4 }); const b = r.audio.last.harmonics!; expect(b.stretch).toBeGreaterThan(1.4); expect(b.root).toBeGreaterThan(a.root);
    await r.run(1.2, null, null); expect(r.audio.last.harmonics).toBeNull();
  });
});

describe('time', () => {
  it('fist captures once; pulling slows to a stop; opening lets go', async () => {
    const r = new Rig('time'), F = (x: number, y = 0): Pose => ({ x, y, fist: true });
    await r.run(0.5, REST.left, REST.right); await r.run(0.6, F(-0.3), F(0.3));
    expect(r.audio.count('captureGrain')).toBe(1); expect(r.audio.last.grain!.speed).toBeCloseTo(1, 1);
    await r.run(0.8, F(-0.5), F(0.5)); const s = r.audio.last.grain!.speed; expect(s).toBeLessThan(0.9); expect(s).toBeGreaterThan(0);
    await r.run(1, F(-0.95), F(0.95)); expect(r.audio.last.grain!.speed).toBe(0);
    await r.run(1.5, { x: -0.9, y: 0 }, { x: 0.9, y: 0 }); expect(r.audio.last.grain).toBeNull(); expect(r.audio.count('captureGrain')).toBe(1);
  });
});

describe('sculpt', () => {
  it('pulls one region with its neighbours, and two fists flatten it', async () => {
    const r = new Rig('sculpt');
    await r.run(0.4, null, REST.right); await r.run(0.8, null, t => L(0.03, -0.1 + Math.min(0.4, t)));
    await r.run(0.3, null, { ...REST.right, x: 0.03, y: 0.3 });
    const g = Array.from(r.audio.bandGains), top = g.indexOf(Math.max(...g)); expect(top === 3 || top === 4).toBe(true); expect(g[top]).toBeGreaterThan(5); expect(g[top - 1]).toBeGreaterThan(0.5); expect(g[top - 1]).toBeLessThan(g[top]);
    await r.run(0.6, { x: -0.4, y: 0, fist: true }, { x: 0.4, y: 0, fist: true }); await r.run(1.2, REST.left, REST.right);
    for (const v of r.audio.bandGains) expect(Math.abs(v)).toBeLessThan(0.1);
  });
  it('two pinches moved sideways shift all frequencies, and leaving takes the shift back', async () => {
    const r = new Rig('sculpt');
    await r.run(0.4, REST.left, REST.right); await r.run(0.3, L(-0.3), L(0.3)); await r.run(0.8, L(0.1), L(0.7));
    expect(Number(r.args('shift').at(-1)![0])).toBeGreaterThan(50);
    r.music.exit(); expect(r.args('shift').at(-1)![0]).toBe(0);
  });
});

describe('beat', () => {
  it('every finger pinch plays its own drum exactly once', async () => {
    const r = new Rig('beat'), got: string[] = [];
    for (const side of ['right', 'left'] as const) for (const p of [1, 2, 3, 4] as const) {
      r.forget(); const at: Pose = { ...REST[side], x: side === 'right' ? 0.42 : -0.42, y: -0.1 }, hit = { ...at, pinch: p };
      await r.run(0.4, side === 'left' ? at : null, side === 'right' ? at : null); r.forget();
      await r.run(0.25, side === 'left' ? hit : null, side === 'right' ? hit : null); await r.run(0.2, side === 'left' ? at : null, side === 'right' ? at : null);
      got.push(r.args('hit').map(a => a[0]).join('+'));
    }
    expect(got).toEqual(['kick', 'snare', 'hat', 'clap', 'tom', 'rim', 'openHat', 'crash']);
  });
  it('a quick tap counts although the tracker never calls it a pinch; a hand that only half closes does not', async () => {
    const r = new Rig('beat'), at: Pose = { ...REST.right, x: 0.42 }, rig = r as unknown as { pose(h: HandState, p: Pose | null): void }, pose = rig.pose.bind(r); let snare = 0;
    rig.pose = (h, p) => { pose(h, p); if (p) h.pinch[1].strength = snare; };
    await r.run(0.4, null, at); r.forget();
    for (let n = 0; n < 3; n++) { await r.run(0.15, null, t => { snare = Math.min(0.7, t * 9); return at; }); await r.run(0.15, null, t => { snare = Math.max(0, 0.7 - t * 9); return at; }); }
    expect(r.args('hit').map(a => a[0])).toEqual(['snare', 'snare', 'snare']);
    r.forget(); await r.run(1, null, t => { snare = t * 0.75; return at; }); expect(r.args('hit')).toEqual([]);
  });
  it('left open palm dials the groove; the beat keeps running after switching', async () => {
    const r = new Rig('beat'); await r.run(0.3, REST.left, null); await r.run(1, { x: -0.5, y: 0.5, gesture: 'four' }, null);
    expect(r.audio.count('generate')).toBeGreaterThan(0); expect(r.audio.drums.playing).toBe(true);
    r.music.instrument = 'stretch'; expect(r.audio.drums.playing).toBe(true); r.music.exit(); expect(r.audio.drums.playing).toBe(true);
  });
});

describe('arms and signs', () => {
  it('raising both hands builds up, dropping them fires one drop and restores the FX', async () => {
    const r = new Rig('harmonics'); await r.run(0.5, { x: -0.4, y: 0 }, { x: 0.4, y: 0 }); const before = { ...r.audio.fx };
    await r.run(4, { x: -0.4, y: 0.96 }, { x: 0.4, y: 0.96 }); expect(r.audio.fx.riser).toBeGreaterThan(0.2); expect(r.audio.fx.filter).toBeGreaterThan(0.5); expect(r.audio.count('drop')).toBe(0);
    await r.run(0.3, t => ({ x: -0.4, y: 0.96 - Math.min(1.2, t * 6) }), t => ({ x: 0.4, y: 0.96 - Math.min(1.2, t * 6) })); await r.run(2.5, REST.left, REST.right);
    expect(r.audio.count('drop')).toBe(1); expect(r.audio.fx.riser).toBeCloseTo(0, 2); expect(r.audio.fx.filter).toBeCloseTo(before.filter, 1); expect(r.audio.fx.reverb).toBeCloseTo(before.reverb, 1);
  });
  it('does nothing when the arm FX are off, and nothing while playing the string high and fast', async () => {
    const r = new Rig('harmonics'); r.settings.armFx = false; await r.run(3, { x: -0.4, y: 0.96 }, { x: 0.4, y: 0.96 }); await r.run(0.5, REST.left, REST.right); expect(r.audio.count('drop')).toBe(0); expect(r.audio.fx.riser).toBe(0);
    const p = new Rig('stretch'), y = (t: number) => 0.5 + 0.45 * Math.sin(t * 5); await p.run(6, t => L(-0.4, y(t)), t => L(0.4, y(t))); expect(p.audio.count('drop')).toBe(0); expect(p.audio.fx.riser).toBe(0);
  });
  it('leaving mid build-up puts the FX back', async () => {
    const r = new Rig('harmonics'); await r.run(4, { x: -0.4, y: 0.96 }, { x: 0.4, y: 0.96 }); expect(r.audio.fx.riser).toBeGreaterThan(0.2);
    r.music.exit(); expect(r.audio.fx.riser).toBe(0); expect(r.audio.fx.filter).toBeCloseTo(0.5, 2);
  });
  it('rock = next, phone = previous, and both notify', async () => {
    const r = new Rig('time'), seen: string[] = []; r.music.onInstrument(i => seen.push(i));
    const sign = (gesture: HandState['gesture']): Pose => ({ x: 0.4, y: 0.1, gesture, curl: gesture === 'phone' ? [0, 1, 1, 1, 0] : [1, 0, 1, 1, 0] });
    await r.run(0.4, null, REST.right); await r.run(1.3, null, sign('rock')); expect(r.music.instrument).toBe('beat');
    await r.run(0.6, null, REST.right); await r.run(1.3, null, sign('phone')); expect(r.music.instrument).toBe('time'); expect(seen).toEqual(['beat', 'time']);
  });
  it('cycles through everything, disposes cleanly', async () => {
    const r = new Rig('stretch'); for (const i of [...INSTRUMENTS, 'stretch'] as const) { r.music.instrument = i; expect(r.music.hint().length).toBeGreaterThan(20); await r.run(0.3, REST.left, REST.right); await r.run(0.4, L(-0.3), L(0.3)); }
    r.music.dispose(); expect(r.music.root.children.length).toBe(0); expect(r.audio.last.stretch).toBeNull();
  });
});
