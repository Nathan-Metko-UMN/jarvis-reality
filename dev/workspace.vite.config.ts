import { mergeConfig } from 'vite';
import base from '../vite.config';

/** Own cache directory, so this server can run next to other dev servers of the project. */
export default mergeConfig(base, {
  cacheDir: 'tests/out/workspace/vite-cache',
  server: { port: 5203, watch: { ignored: ['**/tests/out/**'] } },
  build: { outDir: 'tests/out/workspace/dist', emptyOutDir: true, rolldownOptions: { input: 'dev/workspace.html' } },
});
