// Минимальные типы jsdom для скрипта замеров (пакет без собственных типов, @types/jsdom не ставим).
declare module 'jsdom' {
  export class JSDOM {
    constructor(html?: string, options?: { url?: string; contentType?: string });
    readonly window: Window & typeof globalThis;
  }
}
