import { resolve } from 'node:path';
import { defineConfig } from 'vite';
const root = resolve(import.meta.dirname, '..');
// Own server and cache: npx vite --config dev/voice.vite.config.ts, then /dev/voice.html
export default defineConfig({
  root, base: './', publicDir: false, cacheDir: resolve(root, 'tests/out/voice/.vite'),
  server: { port: 5215, strictPort: true, host: '127.0.0.1', hmr: false, watch: null },
  optimizeDeps: { entries: ['dev/voice.html'] },
  build: { target: 'chrome140', outDir: resolve(root, 'tests/out/voice/dist'), emptyOutDir: true, rollupOptions: { input: resolve(root, 'dev/voice.html') } },
  worker: { format: 'es' },
});
