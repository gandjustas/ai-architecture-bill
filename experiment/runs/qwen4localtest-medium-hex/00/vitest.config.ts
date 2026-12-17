import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // All test files share one PostgreSQL database, so they must not run in parallel.
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});