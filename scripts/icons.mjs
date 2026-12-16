// PNG-иконки расширения из icons/*.svg (ROADMAP шаг 10). Запуск: npm run icons
// Рендерит Chromium из Playwright (он уже есть для тестов). PNG хранятся в репозитории.
// 16 px — отдельный рисунок по пиксельной сетке (icons/icon-16.svg), остальные — из icons/icon.svg.
// 128 px — с прозрачным полем 16 px, как советует Chrome Web Store (знак 96×96).
import { chromium } from 'playwright';
import { readFile } from 'node:fs/promises';

const sizes = [
  { size: 16, src: 'icons/icon-16.svg', pad: 0 },
  { size: 32, src: 'icons/icon.svg', pad: 0 },
  { size: 48, src: 'icons/icon.svg', pad: 0 },
  { size: 128, src: 'icons/icon.svg', pad: 16 },
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const { size, src, pad } of sizes) {
    const svg = await readFile(src, 'utf8');
    const inner = size - pad * 2;
    const url = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<body style="margin:0;background:transparent"><img src="${url}" width="${inner}" height="${inner}" style="display:block;margin:${pad}px"></body>`,
    );
    await page.locator('img').evaluate((img) => img.decode());
    await page.screenshot({ path: `icons/icon-${size}.png`, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    console.log(`icons/icon-${size}.png`);
  }
} finally {
  await browser.close();
}
