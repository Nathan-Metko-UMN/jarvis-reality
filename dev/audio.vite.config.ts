import { resolve } from 'node:path';
import { defineConfig } from 'vite';
const root = resolve(import.meta.dirname, '..');
export default defineConfig({
  root, base: './', publicDir: false, cacheDir: resolve(root, 'tests/out/audio/.vite'),
  server: { port: 5214, strictPort: true, host: '127.0.0.1', hmr: false, watch: null },
  build: { target: 'chrome140', outDir: resolve(root, 'tests/out/audio/dist'), emptyOutDir: true, rollupOptions: { input: resolve(root, 'dev/audio.html') } },
  worker: { format: 'es' },
});
