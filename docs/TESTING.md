# Testing gestures

One command says how dependable every gesture is:

```
node scripts/gestures.mjs
```

Virtual people reach, pinch, turn, throw, press buttons and play music. Their hands become the raw messages a hand model
would send, mistakes and delays included, and those go through the real code: `TrackingCore`, then the workspace, the music
mode or the button pointer. No camera, no window, no sound. It takes well under a minute on a PC with free cores.

## Reading the table

- One line per gesture and view. The four numbers are the share of attempts that worked at 30, 20, 12 and 7 hand results per
  second. 7 is a computer that is too busy drawing.
- `react ms`: from fingers closing (or opening) to the app doing it, at the best and at the worst rate. The camera delay is included.
- `error`: position, angle or size error of the typical attempt. For the idle lines, unwanted events per minute.
- `extra`: unwanted events per attempt. The last column names the two most frequent failures.
- `ALL GESTURES` is the plain mean of the lines without the idle ones. It is a summary for comparing runs, not a promise about people.
- `Directions` lists every axis that moves or turns the wrong way. Expectations are written in tests/rig/directions.ts from
  the camera's point of view: in the room a hand that comes toward the camera goes into the scene, in the camera view
  (a mirror) it comes nearer.

## Other webcams

```
node scripts/gestures.mjs --cameras                             the same gestures through seven kinds of webcam
node scripts/gestures.mjs --cameras narrow,dim --only throw     some of them
node scripts/gestures.mjs --smooth usual,dim                    how steady and how even the drawn hand is
```

`usual` is a 70 degree HD webcam, which is what the app assumes; it is never told which one it has. `narrow` sees 54 degrees,
`wide` 92, `4:3` is an old 640 x 480 one, `lid` looks up from a laptop, `above` looks down from a monitor and `dim` is a dark
room: 15 results a second, long exposure, more noise. They are defined in tests/rig/sensor.ts.

`--smooth` holds a hand still and then swings it. `still` is how far it strays on the screen within a fifth of a second (95 of
100 moments), `ms late` and `px off` compare the drawn course with the true one, `uneven` is how much its speed flutters.

## Changing something

```
node scripts/gestures.mjs --out before.json                     before the change
node scripts/gestures.mjs --compare before.json                 after it: what got better or worse beyond chance
node scripts/gestures.mjs --only grab,place --n 200             fewer gestures, more attempts
node scripts/gestures.mjs --only throw --ideal                  perfect camera: what still fails is a rule in the app
node scripts/gestures.mjs --trace grab-pinch,ar,7,3             one attempt, step by step
node scripts/gestures.mjs --directions                          only the directions
```

An attempt has the same person and the same luck in every run, so two runs differ only by the code, as long as the script of the
gesture did not change either. `--compare` uses two standard errors; with nearly 300 numbers in a full run, expect a few false alarms. Repeat
those with `--only` and a larger `--n`. `--by` shows the four people separately. `--help` lists the rest.

`npx vitest run tests/rig` is the short version: all directions, ten gestures with a perfect camera, five with a real
one, seven through other webcams, steadiness in the dark, and a log replay. Its limits are far below normal; a failure means that something is broken.

## A log from a real person

The app saves test logs with the hand data in them (never pictures). Then:

```
node scripts/gestures.mjs --log <file>
```

The recorded hands go through today's code and the guided tasks are judged again by the app's own rules. `then` is what
happened on that computer, `now` what this version makes of the same movements. It also prints tracking rate, delay, gaps
and lost hands. The person reacted to the old version, so a task can miss `now` only because they were steering by something else.

## How it works

| File in tests/rig | |
|---|---|
| person.ts, hand.ts | movements (minimum jerk, tremor, finger timing) and the hand skeleton; four people |
| sensor.ts | camera and model mistakes; the conditions |
| app.ts | the app without its window. The only file that knows how it is wired together |
| act.ts, workspace.ts, buttons.ts, music.ts | the gestures and what counts as success |
| directions.ts, replayLog.ts, report.ts | directions, logs, tables |
| layout.json | where the buttons are. After a change to the interface: `npm run build`, then `node tests/rig/capture.mjs` |

The model mistakes were fitted to MediaPipe's answers on a rendered clip whose true hand positions are known: offset per
person, slow wander, jitter, depth noise, more of each for bent and overlapping fingers. Run over the same
movements, the tracking code recognises open hands and fists equally often with real and simulated answers; a held pinch
is seen in 88 % of the pictures instead of 98 to 100 %, so the rig is somewhat too hard on pinches. Motion blur, dropouts and
swapped hands are estimates.

## What it cannot show

- Real people. Skin, sleeves, rings, light, background and camera quality are not in it; the fit rests on rendered hands.
- Learning, tiredness, misunderstanding. Virtual people know every gesture and correct their aim perfectly calmly.
- Success rates in your room. Use the numbers to compare two versions, not as a forecast.
- Frame rate, delay, looks and sound. Rates and delays are assumed here; measure them in the app or read them from a log.
- The hand proportions are the ones src/tracking/handModel.ts uses. An error shared by both would not show up.
- Arm effects, menus, file loading, the harmonics and sculpt instruments, and the hand signs for next and previous instrument are not covered.
