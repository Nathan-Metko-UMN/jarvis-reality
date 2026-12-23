import { defineConfig } from 'vite';
// Own cache dir, so this harness server can run next to other dev servers: npx vite --config dev/music.vite.config.ts
export default defineConfig({
  root: '.', base: './', cacheDir: 'node_modules/.vite-music',
  server: { port: 5216, strictPort: true, host: '127.0.0.1', watch: { ignored: ['**/tests/**'] } },
  optimizeDeps: { entries: ['dev/music.html'] }, worker: { format: 'es' },
});
