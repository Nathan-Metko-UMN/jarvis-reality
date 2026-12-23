import { defineConfig } from 'vitest/config';
export default defineConfig({
  base: './',
  server: { port: 5199, strictPort: true, host: '127.0.0.1' },
  build: { target: 'chrome140', chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
});
