import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.ts'],
    // Test files share one database, so they must not run in parallel.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
