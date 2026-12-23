// Copies runtime wasm out of node_modules so the app works fully offline.
import { cpSync, mkdirSync } from 'node:fs';
mkdirSync('public/vendor/mediapipe', { recursive: true });
mkdirSync('public/vendor/occt', { recursive: true });
for (const f of ['vision_wasm_internal', 'vision_wasm_module_internal'])
  for (const e of ['js', 'wasm']) cpSync(`node_modules/@mediapipe/tasks-vision/wasm/${f}.${e}`, `public/vendor/mediapipe/${f}.${e}`);
for (const f of ['occt-import-js.js', 'occt-import-js.wasm', 'license.occt-import-js.txt', 'license.occt.txt'])
  cpSync(`node_modules/occt-import-js/dist/${f}`, `public/vendor/occt/${f}`);
