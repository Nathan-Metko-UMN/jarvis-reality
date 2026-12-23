import { DirectionalLight, Euler, Group, HemisphereLight, type Light, Quaternion, Vector3 } from 'three';
import type { FloorShadow, FrameContext, ScreenInfo, Side, Vec3, Workspace, WorkspaceItemInfo, World } from '../core/types';
import { HAND_Z_NEUTRAL, NEUTRAL_EYE, effectiveEye } from '../core/projection';
import { clamp, damp } from '../core/math';
import { type BuildInput, type ModelAsset, buildAsset } from './build';
import { Decor } from './decor';
import { createEnvironment } from './environment';
import { FileSet, LoadError } from './files';
import { GeometryClient } from './geometry-client';
import { type GrabKind, type InteractionHost, Interactor, type Pose, type ReleaseInfo, type ReleaseReason, worldHalf } from './interaction';
import { ModelLoader } from './loaders';
import { Model, STYLES, type StyleName } from './model';
import { Warmup } from './warmup';
import { SAMPLE_NAMES, SAMPLE_TILT, type SampleKind, buildSample } from './samples';

/** As deep as the hands are: near enough to the glass that both eyes, which see the flat screen there, do not object much. */
const HOME_Z = HAND_Z_NEUTRAL;
/** Files open in a three-quarter view: seen straight on, a CAD part is just a rectangle. */
const FILE_TILT = [0.24, -0.5, 0] as const;
const HISTORY = 60, SIZE = new Vector3();
const SHADOWS = 4, NO_SHADOW: FloorShadow = { x: 0, z: 0, across: 1, along: 1, dark: 0 };
/** deleted models kept in memory for undo, in triangles */
const TRASH_TRIANGLES = 6e6;

type Entry =
  | { kind: 'pose'; poses: Pose[] }
  | { kind: 'style'; model: Model; style: StyleName }
  | { kind: 'explode'; model: Model; amount: number }
  | { kind: 'reset'; model: Model; pose: Pose; amount: number }
  | { kind: 'delete'; model: Model; index: number }
  | { kind: 'add'; model: Model };

export interface ProgressDetail {
  id: number; name: string; stage: string;
  /** 0..1 */
  progress: number;
  /** last event of this load, successful or not */
  done: boolean;
  cancel(): void;
}
export interface GrabDetail { id: string; name: string; side: Side; hands: number; kind: GrabKind; position: Vec3 }
export interface ReleaseDetail { id: string; name: string; side: Side; thrown: boolean; reason: ReleaseReason; kind: GrabKind; /** seconds it was held */ held: number }
export interface ErrorDetail { name: string; message: string; fatal: boolean }
export interface ChangeDetail { items: WorkspaceItemInfo[]; reason: 'add' | 'remove' | 'select' | 'style' | 'explode' | 'move' }

export interface JarvisWorkspace extends Workspace {
  /** Stop the running load and everything queued behind it. */
  cancelLoading(): void;
  readonly loading: boolean;
}

type EventName = 'change' | 'progress' | 'error' | 'grab' | 'release';

class WorkspaceImpl implements JarvisWorkspace, InteractionHost {
  readonly name = 'workspace' as const;
  readonly root = new Group();
  readonly bodies: Model[] = [];
  selected: Model | null = null;

  private readonly geometry = new GeometryClient();
  private readonly loader: ModelLoader;
  private readonly interactor = new Interactor(this);
  private readonly decor = new Decor();
  private readonly warmup: Warmup;
  /** dissolving models: still drawn, no longer interactive */
  private readonly leaving = new Set<Model>();
  private readonly history: Entry[] = [];
  private readonly listeners = new Map<EventName, Set<(d: any) => void>>();
  private env: ReturnType<typeof createEnvironment> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private abort = new AbortController();
  private jobs = 0;
  private jobId = 0;
  private busy: { fraction: number; spot: Vector3 } | null = null;
  private entered = false;
  private disposed = false;
  private screen: ScreenInfo = { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 };
  private readonly eye: Vec3 = { ...NEUTRAL_EYE };
  private explodeUndoAt = -9;
  private time = 0;

  constructor(private readonly world: World) {
    this.root.name = 'workspace';
    this.root.visible = false;
    this.loader = new ModelLoader(world.renderer ?? null, this.geometry);
    this.warmup = new Warmup(world);
    this.root.add(this.decor.group);
    // The world normally lights its room and provides reflections; bring our own only if it does not.
    let lit = false;
    world.scene?.traverse((o) => { lit ||= (o as Light).isLight === true; });
    if (lit) return;
    const key = new DirectionalLight(0xe6f7ff, 1.9), rim = new DirectionalLight(0xffb347, 0.45), cool = new DirectionalLight(0x35e0ff, 0.7);
    key.position.set(-3, 5, 7); rim.position.set(5, 1.5, -6); cool.position.set(-6, -1, -4);
    this.root.add(new HemisphereLight(0xa8dcf5, 0x0a1a28, 0.55), key, rim, cool);
  }

  // ───────────── mode ─────────────

  enter(): void {
    this.root.visible = true;
    if (!this.entered) {
      this.entered = true;
      if (!this.bodies.length && !this.jobs) this.sample('reactor', false);
    }
  }
  exit(): void { this.interactor.releaseAll(); this.root.visible = false; this.world.setShadows?.([]); }
  /** What casts a shadow, straight below it, wider and weaker the higher it floats: the floor has room for four, so held and selected models come first, then the latest. Each keeps its
   *  place while it fades in or out. */
  private readonly cast: { body: Model | null; dark: number }[] = Array.from({ length: SHADOWS }, () => ({ body: null, dark: 0 }));
  private shadows(dt: number): FloorShadow[] {
    const { cast, bodies } = this, chosen: Model[] = [];
    const take = (b: Model) => { if (chosen.length < SHADOWS && !chosen.includes(b)) chosen.push(b); };
    for (const b of bodies) if (b.held) take(b);
    for (const b of bodies) if (b === this.selected) take(b);
    for (let i = bodies.length - 1; i >= 0; i--) take(bodies[i]);
    for (const b of chosen) if (!cast.some((c) => c.body === b)) { const free = cast.find((c) => !c.body); if (free) { free.body = b; free.dark = 0; } }
    return cast.map((c) => {
      const b = c.body;
      if (!b) return NO_SHADOW;
      c.dark += ((chosen.includes(b) ? 1 : 0) - c.dark) * damp(8, dt);
      if (c.dark < 0.02 && !chosen.includes(b)) { c.body = null; return NO_SHADOW; }
      const wh = worldHalf(b, SIZE), up = Math.max(0, b.position.y - wh.y + this.screen.height / 2);
      return { x: b.position.x, z: b.position.z, across: wh.x + 0.25 * up, along: wh.z + 0.25 * up, dark: (0.8 * c.dark) / (1 + 0.5 * up) };
    });
  }

  update(ctx: FrameContext): void {
    const { dt, tracking } = ctx;
    this.time = ctx.time;
    this.screen = ctx.screen;
    effectiveEye(tracking.head.eye, ctx.settings.parallax, this.eye);
    effectiveEye(tracking.head.seat ?? NEUTRAL_EYE, ctx.settings.parallax, this.interactor.seat);
    this.interactor.update(tracking.hands, this.eye, ctx.screen, ctx.uiCapture, dt);
    for (const m of this.bodies) m.update(dt, ctx.time);
    for (const m of this.leaving) m.update(dt, ctx.time);
    this.world.setShadows?.(this.shadows(dt));
    this.decor.update(this.bodies, this.selected, this.eye, ctx.screen, ctx.time, dt);
    const del = this.interactor.deleteTarget;
    this.decor.deleting.update(del ? this.interactor.deleteProgress : null, del?.position ?? null, 1.25, ctx.time, dt);
    this.decor.loading.update(this.busy?.fraction ?? null, this.busy?.spot ?? null, 0.85, ctx.time, dt);
  }

  // ───────────── loading ─────────────

  loadFiles(files: File[]): Promise<void> {
    const list = Array.from(files);
    if (!list.length || this.disposed) return Promise.resolve();
    const set = new FileSet(list), signal = this.abort.signal;
    for (const p of set.problems) this.emit('error', { name: p.name, message: p.message, fatal: true } satisfies ErrorDetail);
    this.jobs += set.models.length;
    const run = this.queue.then(async () => {
      for (const f of set.models) { await this.loadOne(f, set, signal); this.jobs--; }
    });
    this.queue = run.catch((e) => { console.error('[workspace]', e); });
    return this.queue;
  }

  private async loadOne(file: File, set: FileSet, signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.disposed) return;
    const name = file.name.replace(/\.[^.]+$/, ''), id = ++this.jobId;
    this.busy = { fraction: 0, spot: this.freeSpot(0.8) };
    const report = (stage: string, progress: number, done = false) => {
      if (this.busy) this.busy.fraction = progress;
      this.emit('progress', { id, name: file.name, stage, progress, done, cancel: () => this.cancelLoading() } satisfies ProgressDetail);
    };
    const fail = (message: string) => this.emit('error', { name: file.name, message, fatal: true } satisfies ErrorDetail);
    try {
      const m = await this.loader.load(file, set, (stage, f) => { if (!signal.aborted) report(stage, f); }, signal);
      signal.throwIfAborted();
      report('Building', 0.86);
      const asset = await buildAsset(m, this.geometry, (f) => report('Building', 0.86 + 0.14 * f));
      if (signal.aborted || this.disposed) { asset.release(); return; }
      const model = await this.prepare(name, asset, () => signal.aborted);
      if (!model) return;
      this.spawn(model, new Quaternion().setFromEuler(new Euler(...FILE_TILT)));
      for (const w of m.warnings) this.emit('error', { name: file.name, message: `${file.name} loaded, but some files are missing. ${w}`, fatal: false } satisfies ErrorDetail);
    } catch (e) {
      if (signal.aborted) return;
      if (e instanceof LoadError) fail(/^["“]/.test(e.message) || e.message.startsWith('The ') ? e.message : `"${file.name}" ${e.message}`);
      else {
        console.error('[workspace]', e);
        fail(/memory|allocation|array length/i.test(String((e as Error)?.message)) ? `"${file.name}" is too large for the available memory.` : `"${file.name}" could not be loaded. The file may be damaged.`);
      }
    } finally {
      this.busy = null;
      report(signal.aborted ? 'Cancelled' : 'Done', 1, true);
    }
  }

  cancelLoading(): void {
    this.abort.abort();
    this.abort = new AbortController();
    this.loader.cancel();
  }
  get loading() { return this.jobs > 0; }

  addSample(kind: SampleKind): void { this.sample(kind, true); }

  /** undoable: the user asked for it. The model that is there at the start is not a step to take back. */
  private sample(kind: SampleKind, undoable: boolean): void {
    const input: BuildInput = { root: buildSample(kind), unit: '' };
    this.jobs++;
    // samples go through the same queue-free builder, so they behave exactly like loaded files
    buildAsset(input, this.geometry).then((asset) => this.prepare(SAMPLE_NAMES[kind], asset, () => false)).then((m) => {
      this.jobs--;
      if (!m) return;
      const [x, y, z] = SAMPLE_TILT[kind];
      this.spawn(m, new Quaternion().setFromEuler(new Euler(x, y, z)), undoable);
    }).catch((e) => { this.jobs--; console.error('[workspace] sample:', e); });
  }

  /** A finished model that can be shown without a hitch, or null if it is not wanted any more. */
  private async prepare(name: string, asset: ModelAsset, stop: () => boolean): Promise<Model | null> {
    if (this.disposed) { asset.release(); return null; }
    const m = this.instantiate(name, asset);
    if (!this.warmup.idle) {
      await this.warmup.model(m.root, () => this.disposed || stop());
      if (this.disposed || stop()) { m.dispose(); return null; }
      void this.warmup.looks(this.decor.group);
    }
    return m;
  }

  private spawn(m: Model, rot: Quaternion, undoable = true): Model {
    m.quaternion.copy(rot); m.setScale(1);
    const wh = worldHalf(m, new Vector3());
    // the longest side is 2.2 units, but on a small laptop screen the room is only 1.9 units high
    const s = Math.min(1, (0.86 * this.screen.height) / (2 * wh.y), (0.72 * this.screen.width) / (2 * wh.x));
    const spot = this.freeSpot(wh.length() * s * 0.75);
    m.place(spot, rot, s);
    this.include(m, this.bodies.length);
    if (undoable) this.push({ kind: 'add', model: m });
    this.select(m.id, 'add');
    this.world.pulse?.(m.position, 0.5);
    return m;
  }

  private instantiate(name: string, asset: ModelAsset): Model {
    if (!this.env && this.world.renderer && !this.world.scene.environment) this.env = createEnvironment(this.world.renderer);
    return new Model(name, asset, this.geometry, this.env?.texture ?? null);
  }

  private include(m: Model, index: number): void {
    this.leaving.delete(m);
    this.bodies.splice(Math.min(index, this.bodies.length), 0, m);
    this.root.add(m.root);
  }

  /** The most open place near the middle of the room, inside what the user can see. */
  private freeSpot(radius: number): Vector3 {
    const hw = this.screen.width / 2, hh = this.screen.height / 2;
    let best = new Vector3(0, 0, HOME_Z), score = -Infinity;
    if (this.bodies.length) for (const z of [HOME_Z, -3.6, -4.8, -6]) for (const x of [0, -0.6, 0.6, -0.95, 0.95]) for (const y of [0, 0.45, -0.45]) {
      const p = new Vector3(x * hw, y * hh, z);
      let gap = Infinity;
      for (const b of this.bodies) {
        const wh = worldHalf(b, new Vector3()), k = (NEUTRAL_EYE.z - z) / (NEUTRAL_EYE.z - b.position.z);
        // compare as seen on screen: standing behind another model is not free
        const flat = Math.hypot(p.x - b.position.x * k, p.y - b.position.y * k) - Math.max(wh.x, wh.y) * k - radius;
        gap = Math.min(gap, flat);
      }
      const s = Math.min(gap, 0.15) * 3 + (HOME_Z - z) * -0.12 - Math.abs(x) * 0.05 - Math.abs(y) * 0.12;
      if (s > score) { score = s; best = p; }
    }
    return best;
  }

  // ───────────── editing ─────────────

  items(): WorkspaceItemInfo[] {
    return this.bodies.map((m) => ({ id: m.id, name: m.name, triangles: m.asset.triangles, selected: m === this.selected, explode: m.explode }));
  }

  select(id: string | null, reason: ChangeDetail['reason'] = 'select'): void {
    const m = id === null ? null : this.bodies.find((b) => b.id === id) ?? null;
    if (m === this.selected && reason === 'select') return;
    this.selected = m;
    this.changed(reason);
  }

  removeSelected(): void { if (this.selected) this.remove(this.selected); }

  private remove(m: Model): void {
    const index = this.bodies.indexOf(m);
    if (index < 0) return;
    this.interactor.releaseAll(m);
    this.bodies.splice(index, 1);
    this.deselect(m);
    this.leaving.add(m);
    m.dissolve(() => { this.leaving.delete(m); m.root.removeFromParent(); if (!this.disposed && !this.shares(m)) m.asset.freeGpu(); });
    this.push({ kind: 'delete', model: m, index });
    this.world.pulse?.(m.position, 0.8, 0xffb347);
    this.changed('remove');
  }
  /** A single model left over needs no choosing; among several, guessing could make the next Delete hit the wrong one. */
  private deselect(m: Model): void { if (this.selected === m) this.selected = this.bodies.length === 1 ? this.bodies[0] : null; }
  private shares(m: Model): boolean { return this.bodies.some((b) => b.asset === m.asset); }

  duplicateSelected(): void {
    const src = this.selected;
    if (!src) return;
    const m = this.instantiate(src.name, src.asset), pose = src.pose();
    const spot = this.freeSpot(worldHalf(src, new Vector3()).length() * 0.75);
    m.place(spot, pose.q, pose.s);
    m.explode = src.explode;
    if (src.style !== 'original') m.setStyle(src.style);
    this.include(m, this.bodies.length);
    this.push({ kind: 'add', model: m });
    this.select(m.id, 'add');
  }

  resetSelected(): void {
    const m = this.selected;
    if (!m) return;
    this.interactor.releaseAll(m);
    this.push({ kind: 'reset', model: m, pose: m.pose(), amount: m.explode });
    m.explode = 0;
    m.glideTo(m.home.p, m.home.q, m.home.s);
    this.changed('move');
  }

  cycleStyle(): void {
    const m = this.selected;
    if (!m) return;
    this.push({ kind: 'style', model: m, style: m.style });
    m.setStyle(STYLES[(STYLES.indexOf(m.style) + 1) % STYLES.length]);
    this.changed('style');
  }

  setExplode(amount: number): void {
    const m = this.selected;
    if (!m) return;
    const last = this.history[this.history.length - 1];
    // a slider sends dozens of values: one undo step for the whole drag
    if (!(last?.kind === 'explode' && last.model === m && this.time - this.explodeUndoAt < 0.8)) this.push({ kind: 'explode', model: m, amount: m.explode });
    this.explodeUndoAt = this.time;
    m.explode = clamp(amount);
  }

  private push(e: Entry): void {
    this.history.push(e);
    let kept = 0;
    for (let i = this.history.length - 1; i >= 0; i--) { const h = this.history[i]; if (h.kind === 'delete') kept += h.model.asset.triangles; }
    while (this.history.length > HISTORY || (kept > TRASH_TRIANGLES && this.history.length > 1)) {
      const old = this.history.shift()!;
      if (old.kind === 'delete') { kept -= old.model.asset.triangles; this.destroy(old.model); }
    }
  }

  /** Gone for good: forget every trace in the history as well. */
  private destroy(m: Model): void {
    this.leaving.delete(m);
    for (let i = this.history.length - 1; i >= 0; i--) {
      const h = this.history[i];
      if (h.kind === 'pose') { h.poses = h.poses.filter((p) => p.body !== m); if (!h.poses.length) this.history.splice(i, 1); }
      else if (h.model === m) this.history.splice(i, 1);
    }
    m.dispose();
  }

  undo(): void {
    // a move in progress becomes the newest entry, so it is what gets undone
    this.interactor.releaseAll();
    const e = this.history.pop();
    if (!e) return;
    switch (e.kind) {
      case 'pose':
        for (const p of e.poses) (p.body as Model).glideTo(p.p, p.q, p.s);
        this.changed('move');
        break;
      case 'reset':
        e.model.explode = e.amount; e.model.glideTo(e.pose.p, e.pose.q, e.pose.s);
        this.changed('move');
        break;
      case 'style': e.model.setStyle(e.style); this.changed('style'); break;
      case 'explode': e.model.explode = e.amount; this.changed('explode'); break;
      case 'delete':
        e.model.revive(); this.include(e.model, e.index); this.selected = e.model;
        this.changed('add');
        break;
      case 'add': {
        const i = this.bodies.indexOf(e.model);
        if (i >= 0) this.bodies.splice(i, 1);
        this.deselect(e.model);
        this.leaving.add(e.model);
        e.model.dissolve(() => this.destroy(e.model));
        this.changed('remove');
      }
    }
  }

  // ───────────── from the hands ─────────────

  onGrab(b: Model, side: Side, hands: number, at: Vector3, kind: GrabKind): void {
    b.stopGlide();
    this.select(b.id);
    this.world.pulse?.(at, hands > 1 ? 0.35 : 0.22);
    this.emit('grab', { id: b.id, name: b.name, side, hands, kind, position: { x: at.x, y: at.y, z: at.z } } satisfies GrabDetail);
  }
  onRelease(b: Model, side: Side, info: ReleaseInfo): void {
    this.emit('release', { id: b.id, name: b.name, side, ...info } satisfies ReleaseDetail);
  }
  onMoved(before: Pose[]): void { this.push({ kind: 'pose', poses: before }); this.changed('move'); }
  onDoublePinch(b: Model): void { this.select(b.id); this.cycleStyle(); this.world.pulse?.(b.position, 0.4); }
  onDelete(b: Model): void { this.remove(b); }
  onExplodeEnd(b: Model, from: number): void {
    if (Math.abs(b.explode - from) > 0.01) { this.push({ kind: 'explode', model: b, amount: from }); this.changed('explode'); }
  }

  // ───────────── events ─────────────

  on(event: EventName, cb: (detail: any) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(cb);
    return () => set.delete(cb);
  }
  private emit(event: EventName, detail: unknown): void {
    for (const cb of this.listeners.get(event) ?? []) { try { cb(detail); } catch (e) { console.error(`[workspace] ${event} listener:`, e); } }
  }
  private changed(reason: ChangeDetail['reason']): void { this.emit('change', { items: this.items(), reason } satisfies ChangeDetail); }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelLoading();
    this.interactor.releaseAll();
    const all = new Set<Model>([...this.bodies, ...this.leaving]);
    for (const h of this.history) if (h.kind !== 'pose') all.add(h.model);
    for (const m of all) m.dispose();
    this.bodies.length = 0; this.history.length = 0; this.leaving.clear(); this.listeners.clear();
    this.selected = null;
    this.warmup.dispose(); this.decor.dispose(); this.loader.dispose(); this.geometry.dispose(); this.env?.dispose();
    this.root.removeFromParent();
  }
}

export const createWorkspace = (world: World): JarvisWorkspace => new WorkspaceImpl(world);
