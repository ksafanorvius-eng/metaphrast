/** Текст файла как строка: `import html from './page.html?raw'` (Vite, Vitest). */
declare module '*.html?raw' {
  const content: string;
  export default content;
}
