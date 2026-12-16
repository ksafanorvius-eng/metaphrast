// Витрина (ROADMAP шаг 11, часть Е): npm run showcase → docs/images/. Не тесты: снимки с настоящей моделью.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 300_000,
  workers: 1,
  reporter: 'list',
});
