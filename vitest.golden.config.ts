import { defineConfig } from 'vitest/config';

// Golden-master suite: needs GOLDEN_DATABASE_URL (see apps/api/test/golden/README.md).
export default defineConfig({
  test: {
    include: ['apps/api/test/golden/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 120_000,
  },
});
