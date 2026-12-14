/** Словари режима изучения в service worker (ROADMAP шаг 7): чтение файла расширения, заголовок, ошибки. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { jaDictText } from '../../packages/core/tests/learn-fixtures';

async function gzip(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Файлы «расширения»: путь → содержимое (сжатое); остальных нет. */
async function setup(files: Record<string, Uint8Array<ArrayBuffer>>) {
  vi.resetModules();
  const requested: string[] = [];
  vi.stubGlobal('chrome', { runtime: { getURL: (path: string) => `chrome-extension://test/${path}` } });
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace('chrome-extension://test/', '');
    requested.push(path);
    const body = files[path];
    // Chrome на несуществующий файл расширения отвечает ошибкой сети.
    if (!body) throw new TypeError('Failed to fetch');
    return new Response(body);
  });
  const module = await import('../../src/background/dictionaries');
  return { ...module, requested };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('словари в service worker', () => {
  it('словарь читается один раз и остаётся в памяти', async () => {
    const { getJaDictionary, requested } = await setup({ 'dict/ja.dict.gz': await gzip(jaDictText()) });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const [a, b] = await Promise.all([getJaDictionary(), getJaDictionary()]);
    expect(a).toBe(b);
    expect(a?.lookup('暮らす')[0]?.kana[0]?.text).toBe('くらす');
    expect(await getJaDictionary()).toBe(a);
    expect(requested).toEqual(['dict/ja.dict.gz']);
  });

  it('сведения о словаре — по заголовку, без загрузки всего файла', async () => {
    const { dictionaryInfo } = await setup({ 'dict/ja.dict.gz': await gzip(jaDictText()) });
    const info = await dictionaryInfo('ja');
    expect(info).toMatchObject({ lang: 'ja', installed: true, loaded: false, loadMs: null, error: null });
    expect(info.header).toMatchObject({ source: 'JMdict', sourceDate: '2026-12-07', attribution: expect.stringContaining('CC BY-SA') });
  });

  it('с загрузкой — время загрузки; заголовок без таблицы чтений', async () => {
    const { dictionaryInfo } = await setup({ 'dict/ja.dict.gz': await gzip(jaDictText()) });
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const info = await dictionaryInfo('ja', true);
    expect(info.loaded).toBe(true);
    expect(info.loadMs).toBeGreaterThanOrEqual(0);
    expect(info.header).not.toHaveProperty('charReadings');
  });

  it('нет файла — словаря нет, без ошибки', async () => {
    const { getZhDictionary, dictionaryInfo } = await setup({});
    expect(await getZhDictionary()).toBeNull();
    expect(await dictionaryInfo('zh', true)).toMatchObject({ installed: false, loaded: false, header: null, error: null });
  });

  it('повреждённый файл — понятная ошибка, следующая попытка читает файл снова', async () => {
    const { getJaDictionary, dictionaryInfo, requested } = await setup({ 'dict/ja.dict.gz': await gzip('{"format":"other"}\n') });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await getJaDictionary()).toBeNull();
    expect((await dictionaryInfo('ja')).error).toMatch(/не файл словаря/i);
    await getJaDictionary();
    expect(requested.filter((p) => p === 'dict/ja.dict.gz').length).toBeGreaterThanOrEqual(2);
  });
});
