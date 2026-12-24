# Jarvis Reality – architecture

Electron + Vite + TypeScript + Three.js + MediaPipe Tasks + Web Audio. Everything runs locally and offline.

`src/core/types.ts` is the contract; `src/core/projection.ts` defines the shared off-axis geometry.
Modules only import from `src/core` and from their own folder (exceptions are listed below).

| Folder | Entry (`index.ts`) exports | Role |
|---|---|---|
| `tracking` | `createTracker()`, `createSimTracker()`, `replay()` | camera, MediaPipe workers, filters, gestures, head & arms, replay of recordings |
| `world` | `createWorld(canvas): World` | off-axis camera, hologram room, hand skeletons, bloom, resolution control |
| `workspace` | `createWorkspace(world): Workspace` | file loading, grab / scale / rotate / throw |
| `audio` | `createAudioEngine(): AudioEngine` | instruments, granular, FX, EQ, analysis; uses `audio/rhythm.ts` |
| `audio/rhythm.ts` | `createTransport`, `createDrums`, `createLooper`, `loadRhythmWorklets` | clock, drums, loop box |
| `music` | `createMusicMode(audio, world): MusicMode` | gesture → sound mapping and its visuals |
| `ui` | `createUI(deps): UI` | HUD, air-pinch buttons, settings, intro, gesture check |
| `diag` | `createDiag(deps): Diag` | the test log; may import tracking *types* |

## One animation frame (`src/main.ts`)

tracker → audio → ui → mode → world, each timed for the log. `core/pacer.ts` decides whether the 3D scene is drawn in this
frame; everything else runs every time, and a skipped scene gets the missed time later. `world.setLoad()` hears every frame how
hand tracking is doing, because rendering and MediaPipe share the graphics chip: on a weak one the scene has to give way.

`suspend()` / `resume()` stop the mode, microphone, beat and loops while the start screen covers everything (camera lost).
A minimised window only lets go of microphone and held notes. The audio engine sleeps after 5 s outside music mode when nothing plays.

## Audio

Live instruments + live drum hits → `playBus` (the looper records this); loops → `loopBus`; step sequencer → `beatBus`.
All three → mix → EQ/frequency shift → FX → limiter → speakers.
Worklets are bundled with `import url from './x.worklet.ts?worker&url'`, then `ctx.audioWorklet.addModule(url)`.

## Main process (`electron/main.cjs`)

Serves `dist/` as `app://jarvis`, without a preload script. It talks to the page with DOM events:
`jarvis:host` (screen rate, battery, processor, `lid`: the window is on the screen of a laptop, and `inches`: the diagonal of that screen from its EDID (`electron/screenSize.cjs`), 0 when Windows does not know), `jarvis:hidden` / `jarvis:shown`, `jarvis:saved`, `jarvis:process-gone`.
Downloads are saved without a dialog (`core/save.ts`): `.wav` to Music/Jarvis Reality, logs to Downloads.
While `settings.auto3d` is on, `core/auto3d.ts` writes `screenInches` and `parallax`; turn it off in tests that set them.
On closing it asks `window.__jarvisHost` first, so that a running recording is saved.

Development only: `JARVIS_DIST` runs another build, `JARVIS_SAVE_DIR` redirects saved files.

`tracking/reach.ts` makes every webcam alike: the palm is the ruler that says how many metres the picture is wide where the hands are
(`seen.span`), and how many world units a metre of hand movement is (`seen.scale`). Judge speeds and distances of hands in metres with
those, never in parts of the picture. `ScreenInfo.zoom` enlarges the camera view for wide lenses; the background and every hand point go
through `coverSize()`, which applies it. It means nothing in the hologram room. `tracking/picture.ts` brightens dark, pale and backlit
pictures before the hand model sees them.

## Test log and measuring

`diag/format.ts` documents the file and holds the reader; Node can import it directly:

```js
import { readLog } from './src/diag/format.ts';
const { summary, seconds, events, tasks, records, pictures } = await readLog(text);
```

`records` are the raw model results of the last five minutes, for `replay()` in `tracking/replay.ts`: that runs the user's own hands
through the current filters and gestures. Never put pictures, sound, names, paths or device ids into a log; `diag/privacy.ts` cleans texts.

The summary names the worst second with what happened just before it, and says how late the picture follows the head and whether it goes
the right way (`diag/head.ts` compares the measured face with the eye position every picture was drawn from).

- `npm run test:speed` – picture rate, hand results per second and graphics cost of the real app on a fake camera.
  `--scenes room,ar,music,heavy,ar-heavy,many`, `--gpu igpu|dgpu`, `--threads 8` (a laptop's processor), `--hz 120` (a fast panel).
- `npm run test:gestures` – recorded and synthetic hands through the real gesture code ([TESTING.md](TESTING.md)).
- `node scripts/smoke.mjs sim|camera` – clicks through the real app and takes screenshots.
