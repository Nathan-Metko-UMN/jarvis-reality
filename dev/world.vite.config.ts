import { defineConfig } from 'vite';
// Own cache dir, so this harness server can run next to other dev servers: npx vite --config dev/world.vite.config.ts
export default defineConfig({
  root: '.', base: './', cacheDir: 'node_modules/.vite-world',
  server: { port: 5212, strictPort: true, host: '127.0.0.1' },
  optimizeDeps: { entries: ['dev/world.html'] },
});
