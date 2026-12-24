/**
 * Shared contracts. Every module talks to the others ONLY through these types.
 *
 * WORLD SPACE: 1 unit = 10 cm of real space. The physical screen is the plane z = 0,
 * centred on the origin. +x = user's right, +y = up, +z = OUT of the screen toward the
 * user. The room/holograms live mostly at z < 0 ("behind the glass"); z > 0 pops out.
 * The visible part of the plane z=0 is exactly `ScreenInfo.width x ScreenInfo.height` units.
 *
 * MIRRORING: tracking output is already mirrored so that the user's right hand appears on the
 * right of the screen. 'left' / 'right' always mean the USER'S anatomical hands.
 */
import type * as THREE from 'three';

export interface Vec3 { x: number; y: number; z: number }
export interface Quat { x: number; y: number; z: number; w: number }
export type Side = 'left' | 'right';

/** 0 thumb, 1 index, 2 middle, 3 ring, 4 pinky */
export type FingerIndex = 0 | 1 | 2 | 3 | 4;

export type GestureName =
  | 'none' | 'open' | 'fist' | 'point' | 'peace' | 'three' | 'four'
  | 'thumbsUp' | 'thumbsDown' | 'rock' | 'phone' | 'pinch' | 'gun';

/** Thumb-to-fingertip pinch, one per non-thumb finger. Hysteresis + debounce already applied. */
export interface PinchState {
  /** 0 = far apart, 1 = touching */
  strength: number;
  /** Thumb to finger in palm lengths, as judged: about 0.2 to 0.35 when they touch. */
  gap?: number;
  down: boolean;
  /** true only for the single render frame on which it changed */
  pressed: boolean;
  released: boolean;
  /** seconds since `down` last changed */
  heldFor: number;
}

export interface HandState {
  side: Side;
  /** False when not tracked. All other fields keep last-known values while absent;
   *  pinches are released (with one `released` frame) after a short grace period. */
  present: boolean;
  /** true only on the frame it (re)appears / disappears */
  appeared: boolean;
  vanished: boolean;
  confidence: number;
  /** 21 MediaPipe landmarks in WORLD SPACE units, smoothed, ready to draw. */
  points: Vec3[];
  /** Palm centre, world space. */
  palm: Vec3;
  /** The palm as the last camera picture showed it, neither smoothed nor held still while the hand is lost: when it was taken
   *  (ms, -1 = never), metres to the user's right of and above the middle of the picture, metres from the camera. */
  seen: { at: number; x: number; y: number; distance: number; /** screen units (on the glass) for one metre of hand, whatever the camera */ scale: number; /** metres across the picture where the hands are */ span?: number; /** place of the palm in the mirrored picture, 0..1 */ u?: number; v?: number };
  /** Palm velocity in units/s. */
  velocity: Vec3;
  /** Midpoint of thumb tip & index tip: the grab point, world space. Stable while pinching. */
  pinchPoint: Vec3;
  /** Where this hand points on screen, normalised 0..1 from top-left (for DOM hit tests). */
  cursor: { x: number; y: number };
  /** Palm orientation. Identity = open palm facing the camera, fingers up. */
  rotation: Quat;
  /** Hand roll in radians about the view axis. 0 = fingers up, + = counter-clockwise on screen. */
  roll: number;
  /** Per-finger curl, 0 = straight, 1 = fully curled. */
  curl: [number, number, number, number, number];
  /** Per-finger extended flags with hysteresis. */
  extended: [boolean, boolean, boolean, boolean, boolean];
  /** A finger "tap" (quick curl and return, or quick downward strike) this frame, 0 = none else velocity 0..1. */
  tap: [number, number, number, number, number];
  /** 0 = fingers together, 1 = fingers fully fanned. */
  spread: number;
  /** 0 = fist, 1 = flat open hand. */
  openness: number;
  /** index, middle, ring, pinky */
  pinch: [PinchState, PinchState, PinchState, PinchState];
  gesture: GestureName;
  /** Seconds the current gesture has been held. */
  gestureHeld: number;
}

export interface ArmState {
  present: boolean;
  /** 0 = wrist at shoulder, 1 = arm fully straight */
  extension: number;
  /** -1 = hanging straight down, 0 = horizontal, 1 = straight up */
  raise: number;
  /** elbow angle in radians, PI = straight */
  elbow: number;
  /** normalised mirrored image coordinates (0..1, y down) of shoulder, elbow, wrist */
  joints: [Vec3, Vec3, Vec3];
}

export interface HeadState {
  present: boolean;
  /** Where the scene is drawn from: the eyes, in units of 10 cm from the middle of the picture, smoothed. (0, 0, 6) until somebody
   *  is seen. When the face is lost it stays for some seconds, then goes back to where the user sat. */
  eye: Vec3;
  /** Where the eyes are when the user sits still, without jumps. Hands are put into the room as seen from here. Missing: straight ahead. */
  seat?: Vec3;
  /** radians; + yaw = user turned to their right, + pitch = looking up */
  yaw: number; pitch: number; roll: number;
  mouthOpen: number;
  smile: number;
  browRaise: number;
  /** true for one frame */
  blink: boolean;
}

export interface TrackingFrame {
  /** performance.now() ms of the camera frame that produced the current raw data */
  timestamp: number;
  /** increments for every new camera result (render frames between them share the id) */
  frameId: number;
  hands: { left: HandState; right: HandState };
  arms: { left: ArmState; right: ArmState };
  head: HeadState;
}

export type TrackerStatus =
  | { kind: 'idle' } | { kind: 'loading'; message: string }
  | { kind: 'running'; fps: number; latencyMs: number }
  | { kind: 'simulated' }
  | { kind: 'error'; message: string; code: 'no-camera' | 'denied' | 'busy' | 'model' | 'unknown' };

/** What recentring did. 'same': the view needs no such help, because it is drawn from the measured place anyway. */
export type Recentred = 'nobody' | 'same' | 'set';
export interface Tracker {
  readonly status: TrackerStatus;
  /** Live, mutable: read it inside update(), do not retain nested references across frames. */
  readonly frame: TrackingFrame;
  /** 'ar': every hand point projects (from NEUTRAL_EYE) exactly onto its place in the cover-fitted, mirrored picture. */
  view: ViewName;
  /** <video> showing the raw (un-mirrored) camera, for the preview. Null in simulation. */
  readonly video: HTMLVideoElement | null;
  start(deviceId?: string): Promise<void>;
  stop(): void;
  listCameras(): Promise<{ id: string; label: string }[]>;
  /** Call once per render frame BEFORE anything reads `frame`: interpolates, filters, sets edge flags. */
  update(dt: number, nowMs: number): void;
  /** The user sits here now. */
  recenter(): Recentred;
  configure(s: Settings, screen: ScreenInfo): void;
  onStatus(cb: (s: TrackerStatus) => void): () => void;
}

/** loading: models are still being prepared. resultFps: hand results per second. cameraFps: pictures the camera really delivers. */
export interface TrackingLoad { loading: boolean; resultFps: number; cameraFps: number; latencyMs: number }

/** Physical screen size in world units (10 cm). */
/** Place on the floor, half sizes and darkness 0..1. */
export interface FloorShadow { x: number; z: number; across: number; along: number; dark: number }
export interface ScreenInfo {
  width: number; height: number; pxWidth: number; pxHeight: number;
  /** Where the camera is, from the middle of the picture: the top edge of the display unless told otherwise. */
  cameraX?: number; cameraY?: number;
  /** Height and width of the whole display. */
  display?: number; displayWidth?: number;
  /** It is the screen of a laptop, and the camera is the one in its lid: it looks straight out of the screen. */
  lid?: boolean;
  /** The camera is certainly not on this screen: it is the one of the laptop, and the window is on a monitor. */
  elsewhere?: boolean;
  /** Kept up to date by the tracker: how far the camera picture is enlarged beyond filling the screen (1 = not). A camera that
   *  sees very wide, or somebody sitting far away, would otherwise need huge movements in the camera view. */
  zoom?: number;
}

export interface Settings {
  cameraId: string;
  /** Diagonal of the display in inches. */
  screenInches: number;
  /** Horizontal camera field of view, degrees. */
  cameraFov: number;
  /** Multiplier for head-parallax, 0..2. 1 = physically correct. */
  parallax: number;
  /** 0 = responsive, 1 = very smooth */
  smoothing: number;
  /** How much hand travel is needed to cross the screen. 1 = default, higher = less travel. */
  reach: number;
  /** 0..1 */
  bloom: number;
  /** 'auto' picks by graphics chip and keeps adapting so that hand tracking always gets enough of it. */
  quality: 'auto' | 'low' | 'medium' | 'high';
  /** The camera (or its driver) already delivers a mirrored picture: everything sideways would be the wrong way round. */
  cameraMirrored: boolean;
  /** Reverse the head-tracked 3D effect sideways. */
  headFlip: boolean;
  showCamera: boolean;
  masterVolume: number;
  bpm: number;
  key: number;           // 0..11, 0 = C
  scale: ScaleName;
  /** 0 = free glide, 1 = hard snap to scale notes */
  pitchSnap: number;
  armFx: boolean;
  /** Show the mirrored camera picture behind everything (AR), per mode. */
  arMusic: boolean; arWorkspace: boolean;
  /** 0 = natural camera picture, 1 = almost black */
  cameraDim: number;
  /** 0 = clean (thin lines only), 1 = full light show. Scales every decorative effect. */
  effects: number;
  /** Audio input for the voice instrument; '' = system default. */
  micId: string;
  /** Big open-handed swipes change the page. */
  swipes: boolean;
  /** The app sets the 3D view up by itself (core/auto3d.ts): screenInches as Windows knows it, and parallax 1. */
  auto3d: boolean;
  /** screenInches is what Windows says about the screen the window is on, not a guess or set by hand. */
  sizeKnown: boolean;
  /** The camera that cameraFov belongs to; '' = not known. */
  scaleCamera: string;
  /** View angles of the other cameras, by id, where they are not the usual one. */
  cameraAngles: Readonly<Record<string, number>>;
  /** Draw the room as if the user sat exactly in front of the middle, for a camera that is not on top of this screen. The head
   *  tracker does so by itself when they sit so far beside the camera that it cannot be there. */
  centred: boolean;
  /** Which eye the room is drawn for: the point between both, or the one that is open. */
  eyes: 'both' | 'left' | 'right';
  seenIntro: boolean;
}

export type ScaleName = 'minorPentatonic' | 'majorPentatonic' | 'minor' | 'major' | 'dorian' | 'phrygian' | 'chromatic';
export type ModeName = 'workspace' | 'music';
/** 'room' = hologram room with head-tracked perspective. 'ar' = the user's mirrored camera picture fills the
 *  screen and hand points sit exactly on the real hands (no head parallax, or they would drift apart). */
export type ViewName = 'room' | 'ar';

export interface SettingsStore {
  readonly value: Readonly<Settings>;
  set(patch: Partial<Settings>): void;
  subscribe(cb: (s: Readonly<Settings>, changed: Partial<Settings>) => void): () => void;
}

/** Handed to every module's update() once per render frame. */
export interface FrameContext {
  dt: number;          // seconds, clamped to 0.1
  time: number;        // seconds since start
  tracking: TrackingFrame;
  settings: Readonly<Settings>;
  screen: ScreenInfo;
  audio: AudioAnalysis;
  view: ViewName;
  /** Raw un-mirrored camera picture, null without a camera (mouse mode). */
  video: HTMLVideoElement | null;
  /** Hands currently captured by the 2D UI (hovering/pressing a control). Scene interactions must
   *  ignore a hand whose flag is true, unless that hand is already mid-grab. */
  uiCapture: { left: boolean; right: boolean };
}

// ───────────────────────────── modes & world ─────────────────────────────

export interface Mode {
  readonly name: ModeName;
  /** Root added to the scene by main; toggle visibility in enter/exit. */
  readonly root: THREE.Group;
  enter(): void;
  exit(): void;
  update(ctx: FrameContext): void;
  dispose(): void;
}

export interface World {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  /** Expanding ring + particle burst at a world position. strength 0..1 */
  pulse(at: Vec3, strength: number, color?: number): void;
  setMode(mode: ModeName): void;
  /** Off-axis camera from ctx.tracking.head.eye, animates the room, hand skeletons, then renders with bloom. */
  update(ctx: FrameContext): void;
  resize(pxWidth: number, pxHeight: number, screen: ScreenInfo): void;
  applySettings(s: Readonly<Settings>): void;
  /** Told every frame how hand tracking is doing, so rendering can make room for it on a weak GPU. Null: no camera tracking. */
  setLoad(load: Readonly<TrackingLoad> | null): void;
  /** Soft shadows on the floor of the hologram room, one per model. */
  setShadows?(list: readonly FloorShadow[]): void;
  dispose(): void;
}

// ───────────────────────────── workspace ─────────────────────────────

/** explode: 0..1, how far the model is taken apart right now */
export interface WorkspaceItemInfo { id: string; name: string; triangles: number; selected: boolean; explode: number }

export interface Workspace extends Mode {
  readonly name: 'workspace';
  /** Accepts everything the user picked/dropped at once so .gltf+.bin+textures and .obj+.mtl resolve. */
  loadFiles(files: File[]): Promise<void>;
  addSample(kind: 'reactor' | 'gear' | 'drone' | 'cube'): void;
  items(): WorkspaceItemInfo[];
  select(id: string | null): void;
  removeSelected(): void;
  duplicateSelected(): void;
  resetSelected(): void;
  /** cycles original -> hologram -> wireframe */
  cycleStyle(): void;
  /** 0..1: separates the selected model's parts */
  setExplode(amount: number): void;
  undo(): void;
  on(event: 'change' | 'progress' | 'error' | 'grab' | 'release', cb: (detail: any) => void): () => void;
}

// ───────────────────────────── audio ─────────────────────────────

/** Always valid, even before audio starts (all zeros). Refilled in place each frame. */
export interface AudioAnalysis {
  /** 64 log-spaced bands, 40 Hz..16 kHz, 0..1 */
  bands: Float32Array;
  /** 512 time-domain samples -1..1 of the master */
  waveform: Float32Array;
  level: number; bass: number; mid: number; treble: number;
  /** 0..1 position inside the current beat / bar */
  beatPhase: number; barPhase: number;
  /** true for one frame on every beat */
  beat: boolean;
}

export type DrumName = 'kick' | 'snare' | 'hat' | 'openHat' | 'clap' | 'tom' | 'rim' | 'crash';

export interface Transport {
  readonly running: boolean;
  bpm: number;
  /** AudioContext time of the next boundary (strictly in the future). */
  nextBeat(): number; nextBar(): number; nextSixteenth(): number;
  /** context time -> bars since start (float) */
  positionBars(at?: number): number;
  start(): void; stop(): void;
  /** Look-ahead scheduler callback: step counts 16ths from start, `when` is ctx time. */
  onStep(cb: (step: number, when: number) => void): () => void;
}

/** Instrument 1: a string stretched between the hands. */
export interface StretchParams {
  freq: number;          // Hz, already scale-snapped by the caller
  level: number;         // 0..1
  tension: number;       // 0..1 -> formant/bite, how stretched
  brightness: number;    // 0..1 -> filter
  fm: number;            // 0..1 -> metallic FM amount
  vibrato: number;       // 0..1
  unison: number;        // 0..1 -> width / detune
  pan: number;           // -1..1
}
/** Instrument 2: ten fingers = ten partials whose spacing can be stretched. */
export interface HarmonicParams {
  root: number;          // Hz
  partials: ArrayLike<number>; // 10 levels 0..1
  /** partial n sits at root * n^stretch. 1 = natural harmonics, 0.6..1.6 */
  stretch: number;
  level: number; shimmer: number; pan: number;
}
/** Instrument 3: freeze recent sound and pull time apart. */
export interface GrainParams {
  position: number;      // 0..1 inside the captured buffer (scrub)
  /** playback speed: 1 = normal, 0 = frozen, negative = reverse */
  speed: number;
  pitch: number;         // semitones -24..24
  size: number;          // grain seconds 0.02..0.4
  spray: number;         // 0..1 random position scatter
  level: number;
}
export interface FxParams {
  /** 0..1, 0.5 = open; <0.5 low-pass closes, >0.5 high-pass rises */
  filter: number;
  resonance: number; reverb: number; delay: number; crush: number; width: number;
  /** 0..1 noise riser for build-ups */
  riser: number;
}

/** A plucked string: rings and decays by itself. */
export interface PluckParams {
  freq: number;
  velocity: number;      // 0..1
  /** 0 = plucked at the middle (round), 1 = near the end (thin, bright) */
  position: number;
  /** 0..1 string material: 0 = nylon/harp, 1 = steel/electric */
  tone: number;
  pan: number;
  /** seconds to -60 dB, 0.3..12 */
  decay: number;
}
/** A sustained polyphonic chord, one per hand. Changing `notes` glides/crossfades voices without retriggering common notes. */
export interface ChordParams {
  notes: readonly number[]; // midi, up to 6
  level: number;         // 0..1
  brightness: number;    // 0..1
  /** 0 = warm pad, 1 = plucky keys attack on each change */
  attack: number;
  /** 0..1 slow movement */
  motion: number;
  pan: number;
}
/** Live microphone effect. All 0 except dry = untouched voice. */
export interface VoiceParams {
  dry: number;           // 0..1
  /** shift of the lead voice in semitones, -24..24, formants preserved */
  pitch: number;
  /** -1..1: smaller/larger throat, independent of pitch */
  formant: number;
  /** up to 4 added voices in semitones relative to the sung note */
  harmonies: readonly number[];
  harmonyLevel: number;  // 0..1
  /** 0..1 pull of the lead voice to the nearest scale note (tuned by key/scale below) */
  tune: number;
  key: number; scale: ScaleName;
  /** 0..1 vocoder/robot amount; the carrier plays `carrier` midi notes */
  vocoder: number;
  carrier: readonly number[];
  /** 0..1: hold the current vowel endlessly */
  freeze: number;
  delay: number; reverb: number; // 0..1 sends
}
export interface VoiceInput {
  readonly state: 'off' | 'starting' | 'on' | 'denied' | 'no-mic' | 'error';
  /** Asks for the microphone. Never called unless the user opens the voice instrument. */
  start(deviceId?: string): Promise<void>;
  /** Releases the microphone completely. */
  stop(): void;
  set(p: VoiceParams): void;
  listInputs(): Promise<{ id: string; label: string }[]>;
  /** input level 0..1 */
  readonly level: number;
  /** detected midi note (fractional), or 0 when unvoiced */
  readonly pitch: number;
  /** true for a few seconds after the speakers fed back into the microphone */
  readonly feedback: boolean;
}

export type LoopState = 'empty' | 'armed' | 'recording' | 'playing' | 'overdub' | 'muted';
export interface LoopTrackInfo {
  state: LoopState; bars: number; volume: number;
  /** 0..1 playhead inside the loop, or record progress */
  progress: number;
  /** 64 peak values 0..1 */
  peaks: Float32Array;
  /** current output level 0..1 */
  level: number;
}
export const LOOP_TRACKS = 6;
export interface Looper {
  readonly tracks: readonly LoopTrackInfo[];
  /** New-loop length in bars. */
  bars: 1 | 2 | 4 | 8;
  /** empty->armed(starts at next bar, records exactly `bars`, then plays); armed->cancel;
   *  recording->finish at the next bar; playing->muted; muted->playing (both at the next 16th). */
  toggle(i: number): void;
  overdub(i: number): void;
  clear(i: number): void;
  /** Reverts the last overdub or clear of that track. */
  undo(i: number): void;
  setVolume(i: number, v: number): void;
  clearAll(): void;
  update(): void;
}

export interface Drums {
  /** Live hit. quantize: snaps to the nearest 16th if that is still ahead, else plays now. */
  hit(name: DrumName, velocity: number, quantize?: boolean): void;
  /** 8 lanes x 16 steps, velocity 0..1 (0 = off). Lane order = DRUM_LANES. */
  readonly pattern: Float32Array[];
  setStep(lane: number, step: number, velocity: number): void;
  /** 0..1: fills the pattern with a musical groove of growing density. */
  generate(density: number, style: number): void;
  readonly styles: readonly string[];
  clear(): void;
  playing: boolean;
  /** current 16th 0..15 or -1 */
  readonly step: number;
  /** UI/visual hook: fired at (about) the audible time of every hit, live or sequenced */
  onHit(cb: (name: DrumName, velocity: number) => void): () => void;
}
export const DRUM_LANES: readonly DrumName[] = ['kick', 'snare', 'hat', 'openHat', 'clap', 'tom', 'rim', 'crash'];

export interface AudioEngine {
  readonly ctx: AudioContext;
  readonly ready: boolean;
  start(): Promise<void>;
  suspend(): Promise<void>;
  readonly transport: Transport;
  readonly drums: Drums;
  readonly looper: Looper;
  readonly analysis: AudioAnalysis;
  /** Continuous control; null = release (natural tail). Smoothed internally, call every frame. */
  stretch(p: StretchParams | null): void;
  harmonics(p: HarmonicParams | null): void;
  grain(p: GrainParams | null): void;
  /** Rings one string; returns an id valid while it sounds. 16-voice polyphony, oldest stolen softly. */
  pluck(p: PluckParams): number;
  /** Re-tune a sounding string (stretching it after the pluck). Ignored if it has died. */
  bendPluck(id: number, freq: number): void;
  mutePluck(id: number): void;
  chord(hand: Side, p: ChordParams | null): void;
  readonly voice: VoiceInput;
  /** Freeze the last `seconds` of everything audible (pre-FX) into the grain buffer. Returns 128 peaks for drawing.
   *  If the recent audio is silent, a built-in rich pad texture is used instead so there is always something to stretch. */
  captureGrain(seconds?: number): Promise<Float32Array>;
  /** 8-band EQ on the whole mix (centres 60,150,350,800,1.8k,4k,8k,14k), dB -24..+18. */
  setBand(index: number, db: number): void;
  readonly bandGains: Float32Array;
  /** Shift every frequency of the loop+beat mix by Hz (single-sideband), 0 = off. */
  setFrequencyShift(hz: number): void;
  setFx(p: Partial<FxParams>): void;
  readonly fx: Readonly<FxParams>;
  /** One-shot impact for "drops". */
  drop(strength: number): void;
  /** Record the master to a 16-bit WAV. */
  startCapture(): void;
  stopCapture(): Promise<Blob>;
  readonly capturing: boolean;
  setVolume(v: number): void;
  update(dt: number): void;
}

// ───────────────────────────── music mode ─────────────────────────────

export type InstrumentName = 'strings' | 'chords' | 'stretch' | 'voice' | 'time' | 'beat' | 'harmonics' | 'sculpt';
/** Dock order. The last two live behind a "More" button. */
export const INSTRUMENTS: readonly InstrumentName[] = ['strings', 'chords', 'stretch', 'voice', 'time', 'beat', 'harmonics', 'sculpt'];
export const MAIN_INSTRUMENTS = 6;
export interface MusicMode extends Mode {
  readonly name: 'music';
  instrument: InstrumentName;
  onInstrument(cb: (i: InstrumentName) => void): () => void;
  /** Short live text for the HUD, e.g. "A3  ·  220 Hz". '' when idle. */
  readout(): string;
  /** One short how-to line for the current instrument; the UI shows it until the instrument has been used. */
  hint(): string;
  /** strings only: remove every string / load a tuning by index */
  clearStrings(): void;
  readonly tunings: readonly string[];
  loadTuning(i: number): void;
  /** Voice only: try the microphone again after it was missing, blocked or failed. Does nothing in other instruments. */
  retryMicrophone(): void;
}

// ───────────────────────────── test log ─────────────────────────────

/** Records what happened for a log file the user can send to the developer. Hand, face and arm POINTS only:
 *  never pictures, never sound. Nothing is ever uploaded. */
export interface DiagLog {
  /** Something worth a line, e.g. event('grab', { hand: 'right', kind: 'pinch' }). Cheap; safe to call from anywhere. */
  event(name: string, data?: Record<string, string | number | boolean>): void;
  /** Guided gesture check: from now on the user is trying to do `id`. Ends the previous task. */
  beginTask(id: string, prompt: string): void;
  endTask(result: 'done' | 'missed' | 'skipped'): void;
  /** Writes the file. Resolves to where it was saved, or rejects with a readable message. */
  save(): Promise<string>;
  /** Set when the app did not close as it should last time: saves the short log that session left behind (no points in it). */
  saveLast?: (() => Promise<string>) | null;
}
