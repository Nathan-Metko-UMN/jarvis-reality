# Jarvis Reality

A hologram workspace you control with your bare hands. A webcam tracks your hands, arms and face, and AR mode draws right on top of your own camera picture:

- **Workspace** – open 3D files (GLB, GLTF, OBJ, STL, STEP, IGES), then grab, turn, scale, throw and explode them.
- **Head-tracked 3D** – the picture follows your eyes, so the screen looks like a window into a real room.
- **Music** – hang strings in the air and pluck them, play chords with finger shapes, stretch a note between your hands, bend and
  harmonise your own voice, freeze and stretch time, drum with your fingertips, and layer it all in a six-track loop box.

Everything runs on your computer. Video and sound never leave it. The microphone is only used while the Voice instrument is open.

## Run it

Download the latest `Jarvis-Reality-…-portable.exe` from [Releases](../../releases) and double-click it.
The app is not code-signed, so Windows SmartScreen may warn you: choose **More info → Run anyway**.
It needs Windows 10 or 11 (64-bit) and a webcam. No webcam? Choose **Use mouse instead**.

Tips: sit about 60 cm from the screen with your face and hands in view and light in front of you. Set your screen size in
Settings, then press **R** while looking straight at the screen. Press **H** for all gestures.

## Build it

```
npm install
npm run app      # build and run
npm test         # unit tests
npm run dist     # make the EXEs in release/
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Third-party licences are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
