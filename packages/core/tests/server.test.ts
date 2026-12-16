import { describe, expect, it, vi } from 'vitest';
import { LlmError, listModels } from '../src/llm-client';
import { PROFILES } from '../src/profiles';
import {
  OLLAMA_DEFAULT_CONTEXT,
  acceptsRequests,
  contextLimitFor,
  guessServerKind,
  probeServer,
  serverErrorText,
  serverRoot,
  withServerContext,
} from '../src/server';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

/** Фейковый сервер: путь → ответ; остальное — 404. */
function fakeServer(routes: Record<string, () => Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, ...(init ? { init } : {}) });
    const path = new URL(url).pathname;
    return routes[path]?.() ?? new Response('{"error":"Unexpected endpoint"}', { status: 404 });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

const HY = PROFILES['hy-mt3-7b'];

describe('адрес и догадка по порту', () => {
  it('serverRoot убирает /v1 и слэш в конце', () => {
    expect(serverRoot('http://localhost:11434/v1')).toBe('http://localhost:11434');
    expect(serverRoot('http://localhost:11434/v1/')).toBe('http://localhost:11434');
    expect(serverRoot('http://host/api')).toBe('http://host/api');
  });

  it('11434 — Ollama, 1234 — LM Studio, остальное — неизвестно', () => {
    expect(guessServerKind('http://localhost:11434/v1')).toBe('ollama');
    expect(guessServerKind('http://127.0.0.1:1234/v1')).toBe('lmstudio');
    expect(guessServerKind('http://localhost:8080/v1')).toBe('other');
    expect(guessServerKind('не адрес')).toBe('other');
  });
});

describe('listModels: что сообщает сервер о модели', () => {
  it('owned_by и meta.n_ctx (llama-server) попадают в ModelInfo', async () => {
    const { fetchImpl } = fakeServer({
      '/v1/models': () =>
        json({ data: [{ id: 'E:/m/Hy-MT3-7B-Q8_0.gguf', owned_by: 'llamacpp', meta: { n_ctx: 8192, n_ctx_train: 262144 } }] }),
    });
    expect(await listModels('http://localhost:8080/v1', { fetchImpl })).toEqual([
      { id: 'E:/m/Hy-MT3-7B-Q8_0.gguf', ownedBy: 'llamacpp', contextLength: 8192 },
    ]);
  });
});

describe('probeServer', () => {
  it('llama.cpp — по owned_by, контекст слота из списка моделей, без лишних запросов', async () => {
    const { fetchImpl, calls } = fakeServer({});
    const models = [{ id: 'm.gguf', ownedBy: 'llamacpp', contextLength: 8192 }];
    expect(await probeServer('http://localhost:8080/v1', 'm.gguf', models, { fetchImpl })).toEqual({
      kind: 'llamacpp',
      context: { tokens: 8192, perRequest: true },
    });
    expect(calls).toHaveLength(0);
  });

  it('Ollama: загруженная модель — контекст из /api/ps (имя с :latest)', async () => {
    const { fetchImpl } = fakeServer({
      '/api/version': () => json({ version: '0.40.22' }),
      '/api/ps': () => json({ models: [{ name: 'hy-mt3-7b:latest', model: 'hy-mt3-7b:latest', context_length: 16384 }] }),
    });
    expect(await probeServer('http://localhost:11434/v1', 'hy-mt3-7b:latest', [], { fetchImpl })).toEqual({
      kind: 'ollama',
      context: { tokens: 16384, perRequest: true },
    });
  });

  it('Ollama: модель не загружена — num_ctx из параметров модели (POST /api/show)', async () => {
    const { fetchImpl, calls } = fakeServer({
      '/api/version': () => json({ version: '0.40.22' }),
      '/api/ps': () => json({ models: [] }),
      '/api/show': () => json({ parameters: 'stop "<|eos|>"\nnum_ctx                        16384' }),
    });
    const info = await probeServer('http://localhost:11434/v1', 'hy-mt3-7b:latest', [], { fetchImpl });
    expect(info.context).toEqual({ tokens: 16384, perRequest: true });
    const show = calls.find((c) => c.url.endsWith('/api/show'));
    expect(show?.init?.method).toBe('POST');
    expect(JSON.parse(String(show?.init?.body))).toEqual({ model: 'hy-mt3-7b:latest' });
  });

  it('Ollama: ни загрузки, ни num_ctx — контекст по умолчанию 4096', async () => {
    const { fetchImpl } = fakeServer({
      '/api/version': () => json({ version: '0.40.22' }),
      '/api/ps': () => json({ models: [] }),
      '/api/show': () => json({ parameters: '' }),
    });
    const info = await probeServer('http://localhost:11434/v1', 'hy-mt3-7b:latest', [], { fetchImpl });
    expect(info).toEqual({ kind: 'ollama', context: { tokens: OLLAMA_DEFAULT_CONTEXT, perRequest: true } });
  });

  it('LM Studio: загруженная модель — общий контекст из /api/v0/models', async () => {
    const { fetchImpl } = fakeServer({
      '/api/v0/models': () =>
        json({ data: [{ id: 'hy-mt3-7b', state: 'loaded', loaded_context_length: 8192 }, { id: 'other', state: 'not-loaded' }] }),
    });
    expect(await probeServer('http://localhost:1234/v1', 'hy-mt3-7b', [], { fetchImpl })).toEqual({
      kind: 'lmstudio',
      context: { tokens: 8192, perRequest: false },
    });
  });

  it('LM Studio: модель не загружена — контекст неизвестен', async () => {
    const { fetchImpl } = fakeServer({ '/api/v0/models': () => json({ data: [{ id: 'hy-mt3-7b', state: 'not-loaded' }] }) });
    expect(await probeServer('http://localhost:1234/v1', 'hy-mt3-7b', [], { fetchImpl })).toEqual({ kind: 'lmstudio', context: null });
  });

  it('неизвестный сервер и сетевые ошибки — other без контекста, без исключений', async () => {
    const failing = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    expect(await probeServer('http://localhost:9999/v1', 'x', [], { fetchImpl: failing })).toEqual({ kind: 'other', context: null });
  });
});

describe('contextLimitFor', () => {
  it('сервер не сообщил — контекст профиля', () => {
    expect(contextLimitFor(HY, null, 2)).toBe(HY.contextLimit);
  });

  it('контекст на запрос (Ollama, llama.cpp) умножается на число параллельных запросов', () => {
    expect(contextLimitFor(HY, { tokens: 4096, perRequest: true }, 1)).toBe(4096);
    expect(contextLimitFor(HY, { tokens: 2048, perRequest: true }, 2)).toBe(4096);
  });

  it('общий контекст (LM Studio) — как есть', () => {
    expect(contextLimitFor(HY, { tokens: 4096, perRequest: false }, 2)).toBe(4096);
  });

  it('больше профиля не берётся', () => {
    expect(contextLimitFor(HY, { tokens: 262144, perRequest: false }, 1)).toBe(HY.contextLimit);
    expect(contextLimitFor(HY, { tokens: 16384, perRequest: true }, 2)).toBe(HY.contextLimit);
  });

  it('withServerContext: тот же профиль, если контекст не меньше', () => {
    expect(withServerContext(HY, null)).toBe(HY);
    const small = withServerContext(HY, { tokens: 4096, perRequest: true }, 1);
    expect(small.contextLimit).toBe(4096);
    expect(small.id).toBe(HY.id);
    expect(HY.contextLimit).not.toBe(4096);
  });
});

describe('acceptsRequests', () => {
  it('пустой POST: 403 — сервер не пускает расширение, 400 — пускает', async () => {
    const forbidden = fakeServer({ '/v1/chat/completions': () => new Response('', { status: 403 }) });
    expect(await acceptsRequests('http://localhost:11434/v1', { fetchImpl: forbidden.fetchImpl })).toBe(false);
    expect(forbidden.calls[0]?.init?.method).toBe('POST');
    expect(forbidden.calls[0]?.init?.body).toBe('{}');

    const ok = fakeServer({ '/v1/chat/completions': () => json({ error: { message: 'messages is required' } }, 400) });
    expect(await acceptsRequests('http://localhost:11434/v1', { fetchImpl: ok.fetchImpl })).toBe(true);
  });

  it('сетевая ошибка — не повод говорить про 403', async () => {
    const failing = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    expect(await acceptsRequests('http://localhost:11434/v1', { fetchImpl: failing })).toBe(true);
  });
});

describe('serverErrorText', () => {
  const ORIGIN = 'chrome-extension://abc';

  it('LM Studio — текст ядра без изменений', () => {
    const err = new LlmError('network', 'LM Studio не отвечает (…)');
    expect(serverErrorText(err, 'lmstudio', 'http://localhost:1234/v1', ORIGIN)).toBe(err.message);
  });

  it('Ollama: не отвечает, переполнение контекста с подробностями, 403 с OLLAMA_ORIGINS', () => {
    const url = 'http://localhost:11434/v1';
    expect(serverErrorText(new LlmError('network', 'LM Studio не отвечает'), 'ollama', url, ORIGIN)).toMatch(/^Ollama не отвечает/);
    const context = serverErrorText(
      new LlmError('context', 'Текст не помещается… (Сервер ответил ошибкой 400: request (6705 tokens) exceeds the available context size (4096 tokens), try increasing it.)'),
      'ollama',
      url,
      ORIGIN,
    );
    expect(context).toContain('num_ctx 16384');
    expect(context).toContain('OLLAMA_CONTEXT_LENGTH');
    expect(context).not.toContain('LM Studio');
    const forbidden = serverErrorText(new LlmError('http', 'Сервер ответил ошибкой 403 Forbidden.', 403), 'ollama', url, ORIGIN);
    expect(forbidden).toContain(`OLLAMA_ORIGINS=${ORIGIN}`);
    expect(serverErrorText(new LlmError('no-models', 'Загрузите модель в LM Studio.'), 'ollama', url)).toContain('ollama pull');
  });

  it('llama.cpp и другие серверы — без упоминания LM Studio', () => {
    const err = new LlmError('context', 'Текст не помещается в контекст модели: увеличьте Context Length при загрузке модели в LM Studio');
    expect(serverErrorText(err, 'llamacpp', 'http://localhost:8080/v1')).toContain('-c при запуске llama-server');
    expect(serverErrorText(err, 'other', 'http://host/v1')).not.toContain('LM Studio');
    expect(serverErrorText(new LlmError('network', 'LM Studio не отвечает'), 'other', 'http://host/v1')).toMatch(/^Сервер не отвечает/);
  });
});
