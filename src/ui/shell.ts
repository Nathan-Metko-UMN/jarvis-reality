import type { AudioEngine, ModeName, MusicMode, Settings, SettingsStore, Tracker, Workspace } from '../core/types';

export interface UIDeps {
  root: HTMLElement; settings: SettingsStore; tracker: Tracker; audio: AudioEngine; workspace: Workspace; music: MusicMode;
  getMode(): ModeName; setMode(m: ModeName): void;
  startCamera(deviceId?: string): Promise<void>; startMouseMode(): void;
  toggleFullscreen(): void; quit?(): void; version: string;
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
  calibrate(): void;
  setMode(m: ModeName): void;
  /** Controls moved, appeared or vanished. */
  layoutChanged(): void;
}
/** The setting that puts the camera picture behind everything in this mode. */
export const arKey = (m: ModeName) => (m === 'music' ? 'arMusic' : 'arWorkspace');
