import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // E2E-тесты Playwright (tests/e2e) запускаются отдельно: npm run test:e2e. tests/docs — ссылки в документации (Node).
    include: ['tests/unit/**/*.test.ts', 'tests/docs/**/*.test.ts', 'packages/core/tests/**/*.test.ts'],
  },
});
