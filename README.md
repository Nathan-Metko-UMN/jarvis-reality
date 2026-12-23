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

Tips: sit about 60 cm from the screen with your face and hands in view and light in front of you. The 3D view sets itself up:
Windows knows how big the screen is, and the camera sees where you sit. Settings → **Set up by itself** turns that off, if you
want to change the size or the strength by hand. Only how wide your camera sees has to be assumed (Settings → **Camera view angle**).

Swing an open hand quickly to one side to change pages: Workspace to Music, then from instrument to instrument. Both hands jump
between Music and Workspace, and one hand up switches the camera picture in Workspace. Settings → **Big swipes** turns this off.

**The room looks most real** in full screen (F11), with one eye closed: two eyes can tell that a screen is flat, one cannot. A camera
far to the side, as on a laptop next to the monitor, is noticed; for one that is only a little off, turn on Settings → **The camera is not on this screen**. On newer
laptops, turn off *Automatic framing* and *Eye contact* for the camera in the Windows settings if the app says it could not do that itself.

**R** takes where you sit now as your seat (only needed when the camera is on a monitor or not on this screen), **P** shows the speed and **H** shows all gestures.
Recordings are saved in your Music folder under *Jarvis Reality*.

## Something feels slow or wrong?

Settings → **Gesture check** takes you through a few gestures and shows which ones were recognised. Then press **L** (or
Settings → **Save log**): a file `jarvis-log_….json` appears in your Downloads folder, and you can send it along with your report.
It holds hand, face and arm points, speed numbers and which controls you used, never pictures or sound. Nothing is sent by itself.

## Build it

```
npm install
npm run app      # build and run
npm test         # unit tests
npm run test:speed      # frame rate and tracking speed of the built app
npm run test:gestures   # how dependable the gestures are, with simulated hands
npm run dist     # make the EXEs in release/
node tests/window/film.mjs                       # the 3D view against a real window, needs Blender: film a drawn head,
node tests/window/play.mjs mine                  # play it to the app,
node tests/window/report.mjs mine                # how far off the picture is,
node tests/window/show.mjs mine=dist             # and see it: tests/out/window/show
python tests/window/compare.py "mine=My build"    # in millimetres, with a film side by side
```

The window test covers a full-screen window on a laptop, and with `FILM=tilted TILT=15` and `play.mjs mine set dist best desk` a camera that looks
down as on a monitor. The delay of a real camera and screen is not in its numbers; `report.mjs hidden=75 mine` adds 75 ms for them.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Third-party licences are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
