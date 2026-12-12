import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // E2E-тесты Playwright (tests/e2e) запускаются отдельно: npm run test:e2e
    include: ['tests/unit/**/*.test.ts', 'packages/core/tests/**/*.test.ts'],
  },
});
