import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(version) },
  server: { port: 5199, strictPort: true, host: '127.0.0.1' },
  build: { target: 'chrome140', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
