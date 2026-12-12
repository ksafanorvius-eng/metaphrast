import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as core from '../src/index';
import { fakeChatAnswer } from './fake-server';

/**
 * Ядро в чистом Node, без jsdom и Chrome: публичный API, настоящий fetch к HTTP-серверу, кэш.
 * Так будет работать CLI для книг (ROADMAP шаг 9).
 */
let server: Server;
let baseUrl: string;
let chatRequests = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'gemma-3-12b' }] }));
      chatRequests++;
      res.end(JSON.stringify(fakeChatAnswer(body)));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('ядро в Node', () => {
  it('нет DOM и Chrome в окружении теста', () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
    expect(typeof (globalThis as { chrome?: unknown }).chrome).toBe('undefined');
  });

  it('модели → профиль → пачки → перевод → кэш', async () => {
    const models = await core.listModels(baseUrl);
    expect(models).toEqual([{ id: 'gemma-3-12b' }]);
    const model = models[0]!.id;
    const profile = core.resolveProfile(model, '');
    expect(profile.id).toBe('general');

    const assembler = new core.PartsAssembler();
    const paragraphs = ['The <1>lighthouse</1> stood on the cliff.', 'Nobody had lit it for years.'];
    const items = paragraphs.flatMap((text, i) => assembler.split(`p${i}`, text, core.effectiveBatchTokens(profile, 0)));
    const batches = core.makeBatches(items, core.effectiveBatchTokens(profile, 0));
    expect(batches).toHaveLength(1);

    const cache = new core.TranslationCache({ indexedDB: new IDBFactory() });
    const translate = async () => {
      const out = new Map<string, string>();
      for (const batch of batches) {
        const { hits, work } = await core.lookupCached(batch, { profile, model, targetLang: 'ru', cache });
        for (const [id, text] of hits) out.set(id, text);
        if (work.length === 0) continue;
        const ctx = { baseUrl, model, profile, sourceLang: 'en', targetLang: 'ru' };
        await core.translateAndStore(work, ctx, (id, text) => out.set(id, text), { cache });
      }
      return out;
    };

    const first = await translate();
    expect(first.get('p0')).toBe('[RU] The <1>lighthouse</1> stood on the cliff.');
    expect(core.validateMarkers(paragraphs[0]!, first.get('p0')!)).toBe(true);
    expect(chatRequests).toBe(1);

    await new Promise((r) => setTimeout(r, 50)); // фоновая запись в кэш
    const second = await translate();
    expect(second).toEqual(first);
    expect(chatRequests).toBe(1); // второй раз — целиком из кэша
  });
});
