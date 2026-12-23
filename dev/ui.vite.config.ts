import { defineConfig } from 'vite';
/** Own cache directory: several module harnesses run dev servers from this checkout at the same time. */
export default defineConfig({
  root: '.', base: './', cacheDir: 'tests/out/ui/.vite', define: { __APP_VERSION__: '"0.1.0"' },
  server: { port: 5217, strictPort: true, hmr: false, host: '127.0.0.1', watch: { ignored: ['**/tests/out/**'] } },
  optimizeDeps: { entries: ['dev/ui.html'] },
});
