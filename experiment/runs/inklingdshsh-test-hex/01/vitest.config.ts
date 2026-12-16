import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // The sandbox blocks child process spawning; worker threads keep everything in-process.
    pool: 'threads',
    testTimeout: 30000,
    hookTimeout: 30000,
    include: ['test/**/*.test.ts'],
  },
});
