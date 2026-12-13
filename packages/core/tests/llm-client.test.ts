import { describe, expect, it, vi } from 'vitest';
import {
  LlmError,
  chatCompletion,
  completedParts,
  isRetryable,
  listModels,
  needsStrictDelimiter,
  parseJsonItems,
  splitByDelimiter,
  stripThink,
  translateBatch,
  type TranslateContext,
} from '../src/llm-client';
import { PROFILES } from '../src/profiles';

const BASE = 'http://localhost:1234/v1';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Ответ в формате SSE, как у LM Studio со stream: true. */
function sseResponse(content: string, chunkSize = 5): Response {
  const lines: string[] = [];
  for (let i = 0; i < content.length; i += chunkSize) {
    lines.push(`data: ${JSON.stringify({ choices: [{ delta: { content: content.slice(i, i + chunkSize) } }] })}\n\n`);
  }
  lines.push('data: [DONE]\n\n');
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // режем по байтам неровно, чтобы проверить сборку строк из кусков
      const bytes = encoder.encode(lines.join(''));
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

async function expectLlmError(promise: Promise<unknown>, kind: LlmError['kind']): Promise<LlmError> {
  const err = await promise.then(
    () => {
      throw new Error('ожидалась ошибка');
    },
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LlmError);
  expect((err as LlmError).kind).toBe(kind);
  return err as LlmError;
}

describe('listModels', () => {
  it('возвращает список моделей и вызывает GET {base}/models', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ object: 'list', data: [{ id: 'hy-mt3-7b', object: 'model' }, { id: 'gemma-3-12b' }] }),
    );
    const models = await listModels(BASE, { fetchImpl });
    expect(models).toEqual([{ id: 'hy-mt3-7b' }, { id: 'gemma-3-12b' }]);
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${BASE}/models`);
  });

  it('пропускает записи без id', async () => {
    const fetchImpl = async () => jsonResponse({ data: [{ id: 'a' }, {}, null, { id: 42 }, { id: '' }] });
    expect(await listModels(BASE, { fetchImpl })).toEqual([{ id: 'a' }]);
  });

  it('скрывает модели для эмбеддингов', async () => {
    const fetchImpl = async () =>
      jsonResponse({ data: [{ id: 'hy-mt3-7b' }, { id: 'text-embedding-nomic-embed-text-v1.5' }] });
    expect(await listModels(BASE, { fetchImpl })).toEqual([{ id: 'hy-mt3-7b' }]);
  });

  it('только эмбеддинги → no-models', async () => {
    const fetchImpl = async () => jsonResponse({ data: [{ id: 'text-embedding-nomic-embed-text-v1.5' }] });
    await expectLlmError(listModels(BASE, { fetchImpl }), 'no-models');
  });

  it('сетевая ошибка → понятное сообщение про LM Studio', async () => {
    const fetchImpl = async (): Promise<Response> => {
      throw new TypeError('Failed to fetch');
    };
    const err = await expectLlmError(listModels(BASE, { fetchImpl }), 'network');
    expect(err.message).toContain('LM Studio не отвечает');
    expect(err.message).toContain(BASE);
  });

  it('HTTP 500 → ошибка с кодом', async () => {
    const fetchImpl = async () => new Response('oops', { status: 500, statusText: 'Internal Server Error' });
    const err = await expectLlmError(listModels(BASE, { fetchImpl }), 'http');
    expect(err.message).toContain('500');
  });

  it('ответ не JSON → bad-response', async () => {
    const fetchImpl = async () => new Response('<html>not json</html>', { status: 200 });
    await expectLlmError(listModels(BASE, { fetchImpl }), 'bad-response');
  });

  it('JSON без data[] → bad-response', async () => {
    const fetchImpl = async () => jsonResponse({ models: ['a'] });
    await expectLlmError(listModels(BASE, { fetchImpl }), 'bad-response');
  });

  it('пустой список → no-models', async () => {
    const fetchImpl = async () => jsonResponse({ object: 'list', data: [] });
    const err = await expectLlmError(listModels(BASE, { fetchImpl }), 'no-models');
    expect(err.message).toContain('модели не загружены');
  });

  it('таймаут → timeout', async () => {
    const fetchImpl = (_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    const err = await expectLlmError(listModels(BASE, { fetchImpl, timeoutMs: 20 }), 'timeout');
    expect(err.message).toContain(BASE);
  });
});

describe('chatCompletion', () => {
  it('собирает текст из SSE-потока и шлёт stream: true', async () => {
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => sseResponse('Привет, мир! 你好'));
    const text = await chatCompletion(BASE, { model: 'm', messages: [] }, { fetchImpl });
    expect(text).toBe('Привет, мир! 你好');
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(`${BASE}/chat/completions`);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body))).toMatchObject({ model: 'm', stream: true });
  });

  it('понимает обычный JSON-ответ, если сервер не стримит', async () => {
    const fetchImpl = async () => jsonResponse({ choices: [{ message: { content: 'Ответ' } }] });
    expect(await chatCompletion(BASE, {}, { fetchImpl })).toBe('Ответ');
  });

  it('ошибка сервера с текстом из тела', async () => {
    const fetchImpl = async () => jsonResponse({ error: 'Model is not loaded' }, 400);
    const err = await expectLlmError(chatCompletion(BASE, {}, { fetchImpl }), 'http');
    expect(err.message).toContain('400');
    expect(err.message).toContain('Model is not loaded');
  });

  it('внешняя отмена → aborted', async () => {
    const controller = new AbortController();
    const fetchImpl = (_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    const promise = chatCompletion(BASE, {}, { fetchImpl, signal: controller.signal });
    controller.abort();
    await expectLlmError(promise, 'aborted');
  });
});

describe('повторы при временных ошибках', () => {
  /** Отвечает по очереди заданными ответами; число вызовов — calls. */
  function sequence(...responses: Array<() => Response>) {
    const state = { calls: 0 };
    const fetchImpl = async (): Promise<Response> => {
      const make = responses[Math.min(state.calls++, responses.length - 1)]!;
      return make();
    };
    return { state, fetchImpl };
  }
  const fail500 = () => new Response('oops', { status: 500 });
  const ok = () => sseResponse('Готово');

  it('isRetryable: сеть, таймаут, 5xx, 429 — да; 4xx, отмена, плохой ответ — нет', () => {
    expect(isRetryable(new LlmError('network', ''))).toBe(true);
    expect(isRetryable(new LlmError('timeout', ''))).toBe(true);
    expect(isRetryable(new LlmError('http', '', 503))).toBe(true);
    expect(isRetryable(new LlmError('http', '', 429))).toBe(true);
    expect(isRetryable(new LlmError('http', 'обрыв генерации'))).toBe(true);
    expect(isRetryable(new LlmError('http', '', 400))).toBe(false);
    expect(isRetryable(new LlmError('aborted', ''))).toBe(false);
    expect(isRetryable(new LlmError('bad-response', ''))).toBe(false);
    expect(isRetryable(new Error('x'))).toBe(false);
  });

  it('500, затем успех', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { state, fetchImpl } = sequence(fail500, ok);
    expect(await chatCompletion(BASE, {}, { fetchImpl, retryDelays: [0, 0] })).toBe('Готово');
    expect(state.calls).toBe(2);
    warn.mockRestore();
  });

  it('две неудачные попытки после первой — ошибка, всего 3 запроса', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { state, fetchImpl } = sequence(fail500);
    await expectLlmError(chatCompletion(BASE, {}, { fetchImpl, retryDelays: [0, 0] }), 'http');
    expect(state.calls).toBe(3);
    warn.mockRestore();
  });

  it('по умолчанию паузы 1 и 3 с', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const { state, fetchImpl } = sequence(fail500, fail500, ok);
      const promise = chatCompletion(BASE, {}, { fetchImpl });
      await vi.advanceTimersByTimeAsync(999);
      expect(state.calls).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(state.calls).toBe(2);
      await vi.advanceTimersByTimeAsync(2999);
      expect(state.calls).toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(await promise).toBe('Готово');
      expect(state.calls).toBe(3);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('ошибка 4xx не повторяется', async () => {
    const { state, fetchImpl } = sequence(() => jsonResponse({ error: 'Model not found' }, 404));
    await expectLlmError(chatCompletion(BASE, {}, { fetchImpl, retryDelays: [0, 0] }), 'http');
    expect(state.calls).toBe(1);
  });

  it('«Стоп» во время паузы перед повтором — сразу aborted', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const controller = new AbortController();
    const { state, fetchImpl } = sequence(fail500, ok);
    const promise = chatCompletion(BASE, {}, { fetchImpl, retryDelays: [60_000], signal: controller.signal });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await expectLlmError(promise, 'aborted');
    expect(state.calls).toBe(1);
    warn.mockRestore();
  });

  it('отмена закрывает поток генерации', async () => {
    const controller = new AbortController();
    let cancelled = false;
    const fetchImpl = async (_url: RequestInfo | URL, init?: RequestInit) => {
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: 'нач' } }] })}\n\n`));
          init?.signal?.addEventListener('abort', () => {
            cancelled = true;
            c.error(new DOMException('aborted', 'AbortError'));
          });
        },
      });
      return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
    };
    const promise = chatCompletion(BASE, {}, { fetchImpl, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await expectLlmError(promise, 'aborted');
    expect(cancelled).toBe(true);
  });
});

describe('разбор ответа', () => {
  it('completedParts: только части, после которых уже был разделитель', () => {
    expect(completedParts('Раз', '\n%%\n')).toEqual([]);
    expect(completedParts('Раз\n%%\nДв', '\n%%\n')).toEqual(['Раз']);
    expect(completedParts('Раз\n%%\nДва\n%', '\n%%\n')).toEqual(['Раз']);
    expect(completedParts('Раз\n%%\nДва\n%%\n', '\n%%\n')).toEqual(['Раз', 'Два']);
    expect(completedParts('%%\nРаз\n%%\nДва', '\n%%\n')).toEqual(['Раз']);
  });

  it('stripThink убирает рассуждения', () => {
    expect(stripThink('<think>hmm\nlong</think>\n\nОтвет')).toBe('Ответ');
    expect(stripThink('<think></think>Ответ')).toBe('Ответ');
    expect(stripThink('рассуждение без начала</think>Ответ')).toBe('Ответ');
    expect(stripThink('Просто ответ')).toBe('Просто ответ');
  });

  it('splitByDelimiter терпим к пробелам и краевым разделителям', () => {
    expect(splitByDelimiter('Один\n%%\nДва\n%%\nТри', '\n%%\n')).toEqual(['Один', 'Два', 'Три']);
    expect(splitByDelimiter('Один %% Два\n\n%%\n\nТри', '\n%%\n')).toEqual(['Один', 'Два', 'Три']);
    expect(splitByDelimiter('%%\nОдин\n%%\nДва\n%%', '\n%%\n')).toEqual(['Один', 'Два']);
    expect(splitByDelimiter('Один\n%%\n\n%%\nТри', '\n%%\n')).toEqual(['Один', '', 'Три']);
  });

  it('strict: «%%» внутри строки — текст, разделитель только на отдельной строке', () => {
    const answer = 'Пишите %% для знака процента.\n%%\nДва\n%%\nТри';
    expect(splitByDelimiter(answer, '\n%%\n', true)).toEqual(['Пишите %% для знака процента.', 'Два', 'Три']);
    expect(splitByDelimiter('%%\nОдин\n  %%  \nДва\n%%', '\n%%\n', true)).toEqual(['Один', 'Два']);
    expect(completedParts('Пишите %% для\n%%\nДв', '\n%%\n', true)).toEqual(['Пишите %% для']);
    expect(completedParts('Пишите %% для', '\n%%\n', true)).toEqual([]);
    expect(needsStrictDelimiter(['a', 'write %% here'], '\n%%\n')).toBe(true);
    expect(needsStrictDelimiter(['a', '100% sure'], '\n%%\n')).toBe(false);
  });

  it('parseJsonItems: id как число и строка, мусор вокруг JSON', () => {
    const map = parseJsonItems('Вот: {"items":[{"id":1,"text":"Раз"},{"id":"2","text":"Два"},{"id":3,"text":""}]} конец');
    expect([...map]).toEqual([
      [1, 'Раз'],
      [2, 'Два'],
    ]);
    expect(parseJsonItems('не JSON').size).toBe(0);
  });
});

// ---------- translateBatch ----------

interface FakeCall {
  body: Record<string, unknown>;
}

/** Фейковый сервер: answer(body, номер вызова) → текст ответа модели. */
function fakeServer(answer: (body: Record<string, unknown>, call: number) => string) {
  const calls: FakeCall[] = [];
  const fetchImpl = async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    calls.push({ body });
    return sseResponse(answer(body, calls.length));
  };
  return { calls, fetchImpl };
}

function userContent(body: Record<string, unknown>): string {
  const messages = body.messages as { role: string; content: string }[];
  return messages[messages.length - 1]!.content;
}

/** «Переводит» промпт Hy-MT3: каждый блок после инструкции → `RU:блок`, разделители сохраняются. */
function echoHy(body: Record<string, unknown>): string {
  const prompt = userContent(body);
  const text = prompt.slice(prompt.indexOf('\n\n') + 2);
  return text
    .split('\n%%\n')
    .map((part) => `RU:${part}`)
    .join('\n%%\n');
}

const items = [
  { id: '10', text: 'One.' },
  { id: '11', text: 'Two.' },
  { id: '12', text: 'Three.' },
];

function ctx(profileId: keyof typeof PROFILES, fetchImpl: typeof fetch, model = 'test-model'): TranslateContext {
  return { baseUrl: BASE, model, profile: PROFILES[profileId], sourceLang: 'en', targetLang: 'ru', fetchImpl, retryDelays: [] };
}

async function collect(promise: (onItem: (id: string, text: string) => void) => Promise<unknown>) {
  const out: Record<string, string> = {};
  await promise((id, text) => (out[id] = text));
  return out;
}

describe('translateBatch: режим delimiter (Hy-MT3)', () => {
  it('одним запросом, параметры профиля, без системного промпта', async () => {
    const server = fakeServer(() => 'Раз.\n%%\nДва.\n%%\nТри.');
    const out = await collect((onItem) => translateBatch(items, ctx('hy-mt3-7b', server.fetchImpl), onItem));
    expect(out).toEqual({ '10': 'Раз.', '11': 'Два.', '12': 'Три.' });
    expect(server.calls).toHaveLength(1);
    const body = server.calls[0]!.body;
    expect(body).toMatchObject({ model: 'test-model', temperature: 0.2, top_p: 0.6, top_k: 20, repeat_penalty: 1.05, max_tokens: 4096 });
    expect(body.messages).toHaveLength(1);
    expect(userContent(body)).toContain('One.\n%%\nTwo.\n%%\nThree.');
    expect(body.response_format).toBeUndefined();
  });

  it('«%%» в тексте страницы не ломает пачку', async () => {
    const withPercent = [
      { id: '1', text: 'Write %% for a percent sign.' },
      { id: '2', text: 'Two.' },
    ];
    const server = fakeServer(() => 'Пишите %% для знака процента.\n%%\nДва.');
    const out = await collect((onItem) => translateBatch(withPercent, ctx('hy-mt3-7b', server.fetchImpl), onItem));
    expect(out).toEqual({ '1': 'Пишите %% для знака процента.', '2': 'Два.' });
    expect(server.calls).toHaveLength(1);
  });

  it('текст, похожий на метки, сохраняется в переводе', async () => {
    const literal = [{ id: '1', text: 'In the template, write <1> for the first argument.' }];
    const server = fakeServer(() => 'В шаблоне пишите <1> для первого аргумента.');
    const out = await collect((onItem) => translateBatch(literal, ctx('hy-mt3-7b', server.fetchImpl), onItem));
    expect(out).toEqual({ '1': 'В шаблоне пишите <1> для первого аргумента.' });
    expect(server.calls).toHaveLength(1);
  });

  it('переполнение контекста: без повторов, пачка делится пополам', async () => {
    // Так отвечает LM Studio, когда контекст занят параллельными запросами.
    const overflow = () =>
      new Response(
        'data: {"error":{"code":500,"message":"Context size has been exceeded.","type":"server_error"}}\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    const calls: string[] = [];
    const fetchImpl = async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      calls.push(userContent(body));
      return calls.length === 1 ? overflow() : sseResponse(echoHy(body));
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await collect((onItem) =>
      translateBatch(items, { ...ctx('hy-mt3-7b', fetchImpl), retryDelays: [10, 10] }, onItem),
    );
    warn.mockRestore();
    expect(out).toEqual({ '10': 'RU:One.', '11': 'RU:Two.', '12': 'RU:Three.' });
    expect(calls).toHaveLength(3); // вся пачка (без повторов), затем [One, Two] и [Three]
  });

  it('переполнение контекста на одном блоке — понятная ошибка', async () => {
    const fetchImpl = async () => jsonResponse({ error: 'Context size has been exceeded.' }, 500);
    const err = await expectLlmError(
      translateBatch([items[0]!], { ...ctx('hy-mt3-7b', fetchImpl), retryDelays: [10] }, () => {}),
      'context',
    );
    expect(err.message).toContain('Context Length');
  });

  it('удаляет <think> перед разбором', async () => {
    const server = fakeServer(() => '<think>...</think>Раз.\n%%\nДва.\n%%\nТри.');
    const out = await collect((onItem) => translateBatch(items, ctx('hy-mt3-7b', server.fetchImpl), onItem));
    expect(out['10']).toBe('Раз.');
  });

  it('недостающие части → пачка делится пополам', async () => {
    const server = fakeServer((body, call) => (call === 1 ? 'Раз.\n%%\nДва и три.' : echoHy(body)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await collect((onItem) => translateBatch(items, ctx('hy-mt3-7b', server.fetchImpl), onItem));
    warn.mockRestore();
    expect(server.calls).toHaveLength(3); // вся пачка, затем [One, Two] и [Three]
    expect(out).toEqual({ '10': 'RU:One.', '11': 'RU:Two.', '12': 'RU:Three.' });
    expect(userContent(server.calls[1]!.body)).toContain('One.\n%%\nTwo.');
    expect(userContent(server.calls[2]!.body).startsWith('Translate the following text into Russian.')).toBe(true);
  });

  it('деление продолжается вплоть до одиночных блоков', async () => {
    // любая пачка из нескольких блоков ломается, одиночные — переводятся
    const server = fakeServer((body) => (userContent(body).includes('%%') ? 'сломано' : echoHy(body)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await collect((onItem) => translateBatch(items, ctx('hy-mt3-7b', server.fetchImpl), onItem));
    warn.mockRestore();
    expect(out).toEqual({ '10': 'RU:One.', '11': 'RU:Two.', '12': 'RU:Three.' });
    expect(server.calls).toHaveLength(5); // [3] → [2] → [1],[1]; [1]
  });

  it('лишние части → тоже деление пополам', async () => {
    const server = fakeServer((body, call) => (call === 1 ? 'А\n%%\nБ\n%%\nВ\n%%\nГ' : echoHy(body)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await collect((onItem) => translateBatch(items, ctx('hy-mt3-7b', server.fetchImpl), onItem));
    warn.mockRestore();
    expect(server.calls).toHaveLength(3);
    expect(Object.keys(out)).toHaveLength(3);
  });

  it('пустой ответ на одиночный блок → ошибка', async () => {
    const server = fakeServer(() => '  ');
    await expectLlmError(translateBatch([items[0]!], ctx('hy-mt3-7b', server.fetchImpl), () => {}), 'bad-response');
  });
});

/** SSE-поток, который тест дописывает сам: push(текст), затем close(). */
function controlledSse() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const encoder = new TextEncoder();
  return {
    response: new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }),
    push: (text: string) =>
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`)),
    close: () => {
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 5));

describe('translateBatch: стриминг (delimiter)', () => {
  it('часть отдаётся, как только пришёл разделитель после неё', async () => {
    const sse = controlledSse();
    const fetchImpl = async () => sse.response;
    const got: string[] = [];
    const promise = translateBatch(items, ctx('hy-mt3-7b', fetchImpl), (id, text) => got.push(`${id}=${text}`));

    sse.push('Раз.\n%');
    await settle();
    expect(got).toEqual([]);
    sse.push('%\nДв');
    await settle();
    expect(got).toEqual(['10=Раз.']);
    sse.push('а.\n%%\nТри.');
    await settle();
    expect(got).toEqual(['10=Раз.', '11=Два.']);
    sse.close();
    const result = await promise;
    expect(got).toEqual(['10=Раз.', '11=Два.', '12=Три.']); // без дублей в конце
    expect(result.get('12')).toEqual({ text: 'Три.', plain: false });
  });

  it('разделители сбиты — показанные части перезаписываются после деления пачки', async () => {
    let call = 0;
    const fetchImpl = async (_url: RequestInfo | URL, init?: RequestInit) => {
      call++;
      if (call === 1) return sseResponse('А\n%%\nБ\n%%\nВ\n%%\nГ'); // 4 части на 3 блока
      return sseResponse(echoHy(JSON.parse(String(init?.body)) as Record<string, unknown>));
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const got: string[] = [];
    const result = await translateBatch(items, ctx('hy-mt3-7b', fetchImpl), (id, text) => got.push(`${id}=${text}`));
    warn.mockRestore();
    expect(got.slice(0, 3)).toEqual(['10=А', '11=Б', '12=В']); // показаны во время стриминга
    expect(Object.fromEntries([...result].map(([id, r]) => [id, r.text]))).toEqual({
      '10': 'RU:One.',
      '11': 'RU:Two.',
      '12': 'RU:Three.',
    });
    expect(got.slice(-3).sort()).toEqual(['10=RU:One.', '11=RU:Two.', '12=RU:Three.']);
  });

  it('незакрытые рассуждения во время стриминга не показываются', async () => {
    const sse = controlledSse();
    const fetchImpl = async () => sse.response;
    const got: string[] = [];
    const promise = translateBatch(items.slice(0, 2), ctx('hy-mt3-7b', fetchImpl), (id, text) => got.push(`${id}=${text}`));
    sse.push('<think>A\n%%\nB\n%%\n');
    await settle();
    expect(got).toEqual([]);
    sse.push('</think>Раз.\n%%\nДва.');
    sse.close();
    await promise;
    expect(got).toEqual(['10=Раз.', '11=Два.']);
  });
});

describe('translateBatch: проверка меток', () => {
  const marked = [
    { id: '1', text: 'Read <1>the docs</1> first.' },
    { id: '2', text: 'Plain text.' },
  ];

  it('метки на месте — блоки отдаются сразу, без повтора', async () => {
    const server = fakeServer(() => 'Прочитайте <1>документацию</1>.\n%%\nПростой текст.');
    const out: [string, string, boolean][] = [];
    await translateBatch(marked, ctx('hy-mt3-7b', server.fetchImpl), (id, text, plain) => out.push([id, text, plain]));
    expect(server.calls).toHaveLength(1);
    expect(out).toEqual([
      ['1', 'Прочитайте <1>документацию</1>.', false],
      ['2', 'Простой текст.', false],
    ]);
  });

  it('метки потеряны → блок переводится отдельно', async () => {
    const server = fakeServer((_body, call) =>
      call === 1 ? 'Прочитайте документацию.\n%%\nПростой текст.' : 'Сначала прочитайте <1>документацию</1>.',
    );
    const out: [string, string, boolean][] = [];
    await translateBatch(marked, ctx('hy-mt3-7b', server.fetchImpl), (id, text, plain) => out.push([id, text, plain]));
    expect(server.calls).toHaveLength(2);
    expect(userContent(server.calls[1]!.body).endsWith('\n\nRead <1>the docs</1> first.')).toBe(true);
    expect(out).toEqual([
      ['2', 'Простой текст.', false],
      ['1', 'Сначала прочитайте <1>документацию</1>.', false],
    ]);
  });

  it('и повтор без меток → простой текст с plain = true', async () => {
    const server = fakeServer((_body, call) =>
      call === 1 ? 'Прочитайте <1>документацию.\n%%\nПростой текст.' : 'Прочитайте <2>документацию</2>.',
    );
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const out: [string, string, boolean][] = [];
    await translateBatch(marked, ctx('hy-mt3-7b', server.fetchImpl), (id, text, plain) => out.push([id, text, plain]));
    info.mockRestore();
    expect(out).toContainEqual(['1', 'Прочитайте документацию.', true]);
  });

  it('json-режим тоже проверяет метки', async () => {
    const server = fakeServer((_body, call) =>
      call === 1
        ? JSON.stringify({ items: [{ id: 1, text: 'Прочитайте документацию.' }, { id: 2, text: 'Простой текст.' }] })
        : JSON.stringify({ items: [{ id: 1, text: 'Прочитайте <1>документацию</1>.' }] }),
    );
    const out: Record<string, string> = {};
    await translateBatch(marked, ctx('general', server.fetchImpl), (id, text) => (out[id] = text));
    expect(server.calls).toHaveLength(2);
    expect(out['1']).toBe('Прочитайте <1>документацию</1>.');
  });
});

describe('translateBatch: режим json (general)', () => {
  it('JSON с локальными id и response_format', async () => {
    const server = fakeServer(() => JSON.stringify({ items: [{ id: 1, text: 'Раз.' }, { id: 2, text: 'Два.' }, { id: 3, text: 'Три.' }] }));
    const out = await collect((onItem) => translateBatch(items, ctx('general', server.fetchImpl), onItem));
    expect(out).toEqual({ '10': 'Раз.', '11': 'Два.', '12': 'Три.' });
    const body = server.calls[0]!.body;
    expect(body).toMatchObject({ temperature: 0.2, top_p: 0.9 });
    expect(body.response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'translation', strict: true } });
    expect(JSON.parse(userContent(body))).toEqual({
      items: [
        { id: 1, text: 'One.' },
        { id: 2, text: 'Two.' },
        { id: 3, text: 'Three.' },
      ],
    });
  });

  it('пропущенные id дозапрашиваются', async () => {
    const server = fakeServer((_body, call) =>
      call === 1
        ? JSON.stringify({ items: [{ id: 1, text: 'Раз.' }, { id: 3, text: 'Три.' }] })
        : JSON.stringify({ items: [{ id: 1, text: 'Два.' }] }),
    );
    const out = await collect((onItem) => translateBatch(items, ctx('general', server.fetchImpl), onItem));
    expect(out).toEqual({ '10': 'Раз.', '11': 'Два.', '12': 'Три.' });
    expect(JSON.parse(userContent(server.calls[1]!.body))).toEqual({ items: [{ id: 1, text: 'Two.' }] });
  });

  it('если и повтор не вернул id — ошибка, готовые блоки уже отданы', async () => {
    const server = fakeServer(() => JSON.stringify({ items: [{ id: 1, text: 'Раз.' }] }));
    const out: Record<string, string> = {};
    const err = await expectLlmError(
      translateBatch(items, ctx('general', server.fetchImpl), (id, text) => (out[id] = text)),
      'bad-response',
    );
    expect(err.message).toContain('1 из 2');
    expect(out['10']).toBe('Раз.');
    expect(out['11']).toBe('Раз.'); // в повторе локальный id 1 — это блок 11
    expect(out['12']).toBeUndefined();
  });

  it('/no_think только для Qwen3', async () => {
    const server = fakeServer(() => JSON.stringify({ items: [{ id: 1, text: 'Раз.' }] }));
    await translateBatch([items[0]!], ctx('general', server.fetchImpl, 'qwen3.8-27b'), () => {});
    await translateBatch([items[0]!], ctx('general', server.fetchImpl, 'gemma-3-12b'), () => {});
    expect(userContent(server.calls[0]!.body).endsWith('\n/no_think')).toBe(true);
    expect(userContent(server.calls[1]!.body)).not.toContain('/no_think');
  });
});

describe('translateBatch: контекст и стиль (ROADMAP шаг 3)', () => {
  it('контекст и стиль доходят до промпта Hy-MT3, точный стиль ставит temperature 0.1', async () => {
    const server = fakeServer(() => 'Раз.\n%%\nДва.\n%%\nТри.');
    await translateBatch(items, { ...ctx('hy-mt3-7b', server.fetchImpl), background: 'Before.', style: 'precise' }, () => {});
    const body = server.calls[0]!.body;
    expect(userContent(body).startsWith('[Background Information]\nBefore.\n\nPlease accurately translate')).toBe(true);
    expect(userContent(body)).toContain('Note that the translation style must strictly conform to [technical documentation');
    expect(body).toMatchObject({ temperature: 0.1, top_p: 0.6 });
  });

  it('без контекста и в обычном стиле запрос такой же, как раньше', async () => {
    const a = fakeServer(() => 'Раз.\n%%\nДва.\n%%\nТри.');
    const b = fakeServer(() => 'Раз.\n%%\nДва.\n%%\nТри.');
    await translateBatch(items, ctx('hy-mt3-7b', a.fetchImpl), () => {});
    await translateBatch(items, { ...ctx('hy-mt3-7b', b.fetchImpl), style: 'normal' }, () => {});
    expect(b.calls[0]!.body).toEqual(a.calls[0]!.body);
  });

  it('повтор блока со сломанными метками получает в контекст блоки перед ним в пачке', async () => {
    const marked = [
      { id: '1', text: 'Mara Quill opened the ledger and looked at the captain for a while.' },
      { id: '2', text: 'Read <1>the docs</1> first.' },
    ];
    const server = fakeServer((_body, call) =>
      call === 1 ? 'Мара открыла книгу.\n%%\nПрочитайте документацию.' : 'Сначала прочитайте <1>документацию</1>.',
    );
    await translateBatch(marked, { ...ctx('hy-mt3-7b', server.fetchImpl), background: '' }, () => {});
    expect(server.calls).toHaveLength(2);
    expect(userContent(server.calls[1]!.body)).toBe(
      '[Background Information]\nMara Quill opened the ledger and looked at the captain for a while.\n\n' +
        'Please translate the following text into Russian, taking the provided background information into consideration.\n\n' +
        '[Source Text]\nRead <1>the docs</1> first.',
    );
  });

  it('контекст выключен — повтор блока без контекста, как раньше', async () => {
    const marked = [
      { id: '1', text: 'Mara Quill opened the ledger and looked at the captain for a while.' },
      { id: '2', text: 'Read <1>the docs</1> first.' },
    ];
    const server = fakeServer((_body, call) =>
      call === 1 ? 'Мара открыла книгу.\n%%\nПрочитайте документацию.' : 'Сначала прочитайте <1>документацию</1>.',
    );
    await translateBatch(marked, ctx('hy-mt3-7b', server.fetchImpl), () => {});
    expect(userContent(server.calls[1]!.body).startsWith('Translate the following text into Russian.')).toBe(true);
  });

  it('пачка поделена пополам — вторая половина получает в контекст первую', async () => {
    const long = [
      { id: '1', text: 'Mara Quill opened the ledger and looked at the captain for a while.' },
      { id: '2', text: 'The captain did not sit down and kept his papers in his hands.' },
      { id: '3', text: 'Three.' },
      { id: '4', text: 'Four.' },
    ];
    const server = fakeServer((body, call) => (call === 1 ? 'сбой' : echoHy(body)));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await translateBatch(long, { ...ctx('hy-mt3-7b', server.fetchImpl), background: '' }, () => {});
    warn.mockRestore();
    expect(userContent(server.calls[1]!.body).startsWith('Please accurately translate')).toBe(true);
    expect(userContent(server.calls[2]!.body)).toContain(
      '[Background Information]\nMara Quill opened the ledger and looked at the captain for a while.\n\nThe captain did not sit down',
    );
  });

  it('JSON-профиль: поле context и стиль в системном промпте', async () => {
    const server = fakeServer(() => JSON.stringify({ items: [{ id: 1, text: 'Раз.' }] }));
    await translateBatch([items[0]!], { ...ctx('general', server.fetchImpl), background: 'Before.', style: 'literary' }, () => {});
    const body = server.calls[0]!.body;
    expect(JSON.parse(userContent(body))).toEqual({ context: 'Before.', items: [{ id: 1, text: 'One.' }] });
    const system = (body.messages as { content: string }[])[0]!.content;
    expect(system).toContain('- Style: literary translation');
  });
});
