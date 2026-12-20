// Ролики для Reels (docs/steps/promo-reels.md): npm run promo → bench-out/promo/. Не тесты: съёмка с настоящей моделью.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 600_000,
  workers: 1,
  reporter: 'list',
});
