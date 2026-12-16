import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Интеграционные тесты работают с одной базой — файлы запускаем последовательно.
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 30000,
  },
});
