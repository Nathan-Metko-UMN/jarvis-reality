# Jarvis Reality – architecture

Electron + Vite + TypeScript + Three.js + MediaPipe Tasks + Web Audio. Everything runs locally and offline.

`src/core/types.ts` is the contract; `src/core/projection.ts` defines the shared off-axis geometry.
Modules only import from `src/core` and from their own folder (exceptions are listed below).

| Folder | Entry (`index.ts`) exports | Role |
|---|---|---|
| `tracking` | `createTracker(): Tracker`, `createSimTracker(): SimTracker` | camera, MediaPipe worker, filters, gestures, head & arms |
| `world` | `createWorld(canvas): World` | off-axis camera, hologram room, hand skeletons, bloom, pulses |
| `workspace` | `createWorkspace(world): Workspace` | file loading, grab / scale / rotate / throw |
| `audio` | `createAudioEngine(): AudioEngine` | instruments, granular, FX, EQ, analysis; uses `audio/rhythm.ts` |
| `audio/rhythm.ts` | `createTransport(ctx)`, `createDrums(ctx, transport, liveOut, beatOut)`, `createLooper(ctx, input, output, transport)`, `loadRhythmWorklets(ctx)` | clock, drums, loop box |
| `music` | `createMusicMode(audio, world): MusicMode` | gesture → sound mapping and its visuals |
| `ui` | `createUI(deps): UI` | HUD, air-pinch buttons, settings, intro |

Audio graph: live instruments + live drum hits → `playBus` (the looper records this) ; loops → `loopBus`; step
sequencer → `beatBus`. All three → mix → EQ/frequency shift → FX → limiter → speakers.

Audio worklets are bundled with `import url from './x.worklet.ts?worker&url'` then `ctx.audioWorklet.addModule(url)`.
