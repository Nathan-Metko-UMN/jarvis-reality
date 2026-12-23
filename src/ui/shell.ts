import type { AudioEngine, DiagLog, ModeName, MusicMode, Settings, SettingsStore, Tracker, Workspace } from '../core/types';

/** The head as the tracker measures it (tracking/headTracker.ts), before the 3D effect smooths, turns around or fades it. */
export interface HeadSense {
  readonly seen: boolean;
  /** Eye position from the middle of the picture, units of 10 cm. */
  readonly absolute: { x: number; y: number; z: number };
}
export interface UIDeps {
  root: HTMLElement; settings: SettingsStore; tracker: Tracker; audio: AudioEngine; workspace: Workspace; music: MusicMode;
  getMode(): ModeName; setMode(m: ModeName): void;
  startCamera(deviceId?: string): Promise<void>; startMouseMode(): void;
  toggleFullscreen(): void; quit?(): void; version: string;
  /** The start screen covers everything again (camera lost): releases microphone and held notes, stops beat and loops, pauses the mode. */
  suspend(): void;
  /** Undoes suspend(). Does nothing when not suspended. */
  resume(): void;
  log: DiagLog;
  /** Pictures of the 3D scene really drawn per second, if known; without it the UI counts animation frames. */
  pictureFps?(): number;
  /** The head as measured. */
  head?(): Readonly<HeadSense>;
  /** Optional native file dialog. Chromium refuses to open <input type=file> without a real click or key press,
   *  so without this an air pinch on "Open" can only explain what to do. */
  pickFiles?(): Promise<File[] | null>;
}
export type ToastKind = 'info' | 'error' | 'success';

/** What the panels may ask of the UI as a whole. */
export interface Shell {
  readonly deps: UIDeps;
  toast(message: string, kind?: ToastKind): void;
  /** Sticky toast with a bar. fraction null = unknown length; undefined closes it. */
  progress(key: string, label: string, fraction?: number | null, cancel?: () => void): void;
  /** Settings writes from dragging controls, merged so the whole app is not reconfigured on every pixel. */
  live(patch: Partial<Settings>): void;
  openFiles(): void;
  loadFiles(files: File[]): void;
  recenter(): void;
  toggleHelp(on?: boolean): void;
  /** Opens a panel (or closes it if it is open). Only one is open at a time; it closes on Esc and when a click
   *  or pinch lands anywhere else. The panel gets an 'open' event. */
  togglePanel(panel: HTMLElement, opener: HTMLElement): void;
  closePanel(): void;
  /** Screen size with a bank card. */
  calibrate(): void;
  /** The guided gesture check. */
  check(): void;
  /** Writes the test log and tells the user where it is. Resolves to its path, or '' when that failed. */
  saveLog(quiet?: boolean): Promise<string>;
  setMode(m: ModeName): void;
  /** Controls moved, appeared or vanished. */
  layoutChanged(): void;
}
/** The setting that puts the camera picture behind everything in this mode. */
export const arKey = (m: ModeName) => (m === 'music' ? 'arMusic' : 'arWorkspace');
