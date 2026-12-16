// Снимки интерфейса (ROADMAP шаг 10): npm run ui-shots → bench-out/ui/. Не тесты: только картинки для сравнения.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  timeout: 120_000,
  workers: 1,
  reporter: 'list',
});
