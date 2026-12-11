import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    setupFiles: ['./tests/helpers/setup.ts'],
    // Integration tests share one Postgres instance; running files in parallel
    // would let fixtures from one file interfere with another's assertions.
    // Concurrency *within* a test (the point of these tests) is unaffected.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    include: ['tests/**/*.test.ts'],
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('.', import.meta.url)) },
  },
});
