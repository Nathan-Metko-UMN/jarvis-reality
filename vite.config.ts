import { readFileSync } from 'node:fs';
import { configDefaults, defineConfig } from 'vitest/config';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(version) },
  server: { port: 5199, strictPort: true, host: '127.0.0.1' },
  build: { target: 'chrome140', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
  // tests/out holds scratch files; its tests only run when they are named on the command line.
  test: {
    include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 30_000, // the sound tests render seconds of audio and take their time on a busy machine
    exclude: [...configDefaults.exclude, ...(process.argv.some(a => /tests[\\/]out/.test(a)) ? [] : ['tests/out/**'])],
  },
});
