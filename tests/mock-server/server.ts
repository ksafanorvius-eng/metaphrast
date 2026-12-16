/**
 * Фейковый OpenAI-совместимый сервер для тестов без видеокарты (SPEC.md, «Тестирование»).
 *
 * - GET  /v1/models            → одна модель `hy-mt3-mock` (профиль Hy-MT3 выбирается автоматически)
 * - POST /v1/chat/completions  → предсказуемый «перевод» `[RU] исходный текст`, метки и разделители сохраняются;
 *                                термины глоссария из промпта заменяются на их перевод;
 *                                поиск имён (json_schema «terms») — слова с заглавной буквы из текста;
 *                                поддерживает stream: true, задержку, потерю меток и ошибку 500
 * - GET  /fixtures/<файл>      → тестовые страницы из tests/fixtures
 * - GET  /api/timedtext?v=…    → дорожка субтитров tests/fixtures/youtube/<v>.<lang>.json или <v>.json, как у YouTube:
 *                                без параметра pot — пустой ответ
 * - промпт помощника (ROADMAP шаг 6)  → задание и края полученного текста вместо перевода
 * - ollama: true (ROADMAP шаг 11)     → как Ollama: /api/version, /api/ps (контекст contextLength), 403 на POST
 *                                с Origin расширения (поэтому расширение убирает Origin правилом declarativeNetRequest)
 *
 * Каждый запрос к модели записывается в `requests`: когда начался, чем закончился, оборвал ли его клиент.
 * Запуск вручную: `node tests/mock-server/server.ts [порт]` (Node 23.6+ понимает TypeScript без сборки).
 */
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MOCK_MODEL = 'hy-mt3-mock';
const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const DELIMITER = /\n%%\n/;

export interface MockConfig {
  /** Пауза между кусками потока, мс. */
  chunkDelayMs: number;
  /** Размер куска потока, символов. */
  chunkSize: number;
  /** Первые N запросов к модели получают HTTP 500. */
  fail500: number;
  /** Отвечать без меток <1>…</1> — для проверки запасных вариантов. */
  loseMarkers: boolean;
  /** Вести себя как Ollama (ROADMAP шаг 11). */
  ollama: boolean;
  /** Контекст модели, который сообщает «Ollama» в /api/ps. */
  contextLength: number;
}

export interface MockRequest {
  id: number;
  startedAt: number;
  endedAt: number | null;
  /** Клиент закрыл соединение до конца ответа («Стоп», остановка service worker). */
  aborted: boolean;
  status: number;
  /** Текст для перевода из запроса. */
  input: string;
  /** Все сообщения запроса целиком (системное и user) — для проверки промпта. */
  prompt: string;
}

export interface MockServer {
  url: string;
  config: MockConfig;
  requests: MockRequest[];
  /** Сколько POST-запросов отклонено с 403 из-за Origin расширения (режим ollama). */
  forbidden: number;
  active(): MockRequest[];
  close(): Promise<void>;
}

const MARKERS = /<\s*\/?\s*\d+\s*>|<\s*x\s*\d+\s*\/?\s*>/gi;

type Terms = [source: string, target: string][];

/** Термины из промпта: «X translates to Y» (Hy-MT3) или «X → Y» (JSON-профиль). */
function termsOf(prompt: string): Terms {
  const terms: Terms = [];
  for (const m of prompt.matchAll(/^(.+) translates to (.+)$/gm)) terms.push([m[1]!, m[2]!]);
  const block = prompt.split('Use these translations for terms:\n')[1];
  if (block) for (const m of block.matchAll(/^(.+) → (.+)$/gm)) terms.push([m[1]!, m[2]!]);
  return terms;
}

/** «Переводит» один блок: `[RU] текст`, термины глоссария — как указано. */
function fakeTranslate(text: string, config: MockConfig, terms: Terms = []): string {
  let out = `[RU] ${text}`;
  for (const [source, target] of terms) out = out.split(source).join(target);
  return config.loseMarkers ? out.replace(MARKERS, '') : out;
}

interface ChatBody {
  messages?: { role: string; content: string }[];
  stream?: boolean;
  response_format?: { json_schema?: { name?: string } };
}

/** Текст из промпта поиска имён: Personalization (Hy-MT3) или user-сообщение (JSON-профиль). */
function termsSource(user: string): string {
  const match = /^\[Source Text\]\n([\s\S]*)\n\n\[Translation Tasks\]/.exec(user);
  return match ? match[1]! : user;
}

/** «Имена»: слова и сочетания с заглавной буквы (не короче 4 знаков), перевод — `имя (рус.)`. */
function fakeTerms(text: string): string {
  const names = new Set(text.match(/\b[A-Z][a-z]+(?: [A-Z][a-z]+)*\b/g) ?? []);
  const terms = [...names].filter((n) => n.length >= 4).map((source) => ({ source, target: `${source} (рус.)` }));
  return JSON.stringify({ terms });
}

/**
 * Задача помощника (ROADMAP шаг 6) — узнаётся по системному промпту. input — текст, который получила
 * модель; ответ — задание и края текста (чтобы тесты видели, что ушло модели), с разметкой для показа.
 */
function assistantAnswer(user: string): { input: string; output: string } | null {
  const match = /\[Text\]\n([\s\S]*?)\n\n\[Task\]\n([\s\S]*?)\nWrite the answer in/.exec(user);
  if (!match) return null;
  const [, text, task] = match as unknown as [string, string, string];
  if (task.startsWith('This is part')) return { input: text, output: `Пересказ части: ${text.slice(0, 30)}` };
  const firstLine = task.split('\n').find((l) => l.startsWith('Question:')) ?? task.split('\n')[0]!;
  return {
    input: text,
    output: `**Ответ помощника.** ${firstLine}\n\n- Начало текста: ${text.slice(0, 40)}\n- Конец текста: ${text.slice(-40)}`,
  };
}

/** Ответ модели на запрос: Hy-MT3 (текст после инструкции, части через %%) или JSON-режим. */
function answer(body: ChatBody, config: MockConfig): { input: string; output: string; prompt: string } {
  const messages = body.messages ?? [];
  const user = messages[messages.length - 1]?.content ?? '';
  const prompt = messages.map((m) => m.content).join('\n');
  const terms = termsOf(prompt);
  if (messages[0]?.content.startsWith('You are a reading assistant')) {
    const assistant = assistantAnswer(user);
    if (assistant) return { ...assistant, prompt };
  }
  // Режим изучения (ROADMAP шаг 7): выбор значения — номер (последний из списка), слово в предложении.
  const senses = /\nDictionary senses:\n([\s\S]*?)\n\nWhich sense is used in the sentence\?/.exec(user);
  if (senses) return { input: user, output: String(senses[1]!.split('\n').length), prompt };
  const word = /^Sentence: [\s\S]*\n\nTranslate only the word "(.+?)" as it is used/.exec(user);
  if (word) return { input: user, output: `«слово ${word[1]}»`, prompt };
  if (body.response_format?.json_schema?.name === 'terms') {
    const input = termsSource(user);
    return { input, output: fakeTerms(input), prompt };
  }
  if (body.response_format) {
    const json = JSON.parse(user.replace(/\n\/no_think$/, '')) as { items: { id: number; text: string }[] };
    const items = json.items.map(({ id, text }) => ({ id, text: fakeTranslate(text, config, terms) }));
    return { input: user, output: JSON.stringify({ items }), prompt };
  }
  // Текст — после последней пустой строки: перед инструкцией может стоять блок терминов.
  // В шаблоне с контекстом (Structured Data 2) у одного блока ещё заголовок «[Source Text]».
  const input = user.slice(user.lastIndexOf('\n\n') + 2).replace(/^(?:\[Source Text\]|【待翻译文本】)\n/, '');
  return {
    input,
    prompt,
    output: input
      .split(DELIMITER)
      .map((part) => fakeTranslate(part, config, terms))
      .join('\n%%\n'),
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  let data = '';
  for await (const chunk of req) data += chunk;
  return data;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

export async function startMockServer(port = 0, overrides: Partial<MockConfig> = {}): Promise<MockServer> {
  const config: MockConfig = { chunkDelayMs: 0, chunkSize: 8, fail500: 0, loseMarkers: false, ollama: false, contextLength: 4096, ...overrides };
  let forbidden = 0;
  const requests: MockRequest[] = [];

  async function chat(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = JSON.parse(await readBody(req)) as ChatBody;
    // Пустой запрос (проверка доступа из «Проверить») — 400, как у настоящих серверов; в requests не попадает.
    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'messages is required' } }));
      return;
    }
    const { input, output, prompt } = answer(body, config);
    const record: MockRequest = {
      id: requests.length + 1,
      startedAt: Date.now(),
      endedAt: null,
      aborted: false,
      status: 200,
      input,
      prompt,
    };
    requests.push(record);
    let finished = false;
    res.on('close', () => {
      record.endedAt ??= Date.now();
      if (!finished) record.aborted = true;
    });

    if (config.fail500 > 0) {
      config.fail500--;
      record.status = 500;
      finished = true;
      res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'mock failure' }));
      return;
    }

    if (!body.stream) {
      finished = true;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: output } }] }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    for (let i = 0; i < output.length; i += config.chunkSize) {
      if (res.destroyed) return;
      const delta = output.slice(i, i + config.chunkSize);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`);
      if (config.chunkDelayMs) await sleep(config.chunkDelayMs);
    }
    if (res.destroyed) return;
    finished = true;
    res.end('data: [DONE]\n\n');
  }

  async function fixture(path: string, res: ServerResponse): Promise<void> {
    // Папка — её index.html (встроенный плеер: /fixtures/youtube/embed/?v=…, как youtube.com/embed/…).
    const file = normalize(join(FIXTURES, decodeURIComponent(path), path.endsWith('/') ? 'index.html' : ''));
    if (!file.startsWith(normalize(FIXTURES))) {
      res.writeHead(403).end();
      return;
    }
    try {
      const data = await readFile(file);
      res.writeHead(200, { 'Content-Type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' }).end(data);
    } catch {
      res.writeHead(404).end('not found');
    }
  }

  /** Субтитры как у YouTube: без токена плеера (pot) — пустое тело при статусе 200. */
  async function timedtext(url: URL, res: ServerResponse): Promise<void> {
    const id = url.searchParams.get('v') ?? '';
    let body = '';
    if (url.searchParams.get('pot') && /^[\w-]+$/.test(id)) {
      // Дорожка на конкретном языке (<v>.<lang>.json), иначе общая (<v>.json).
      const lang = url.searchParams.get('lang') ?? '';
      const own = /^[\w-]+$/.test(lang) ? await readFile(join(FIXTURES, 'youtube', `${id}.${lang}.json`), 'utf8').catch(() => null) : null;
      body = own ?? (await readFile(join(FIXTURES, 'youtube', `${id}.json`), 'utf8').catch(() => ''));
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end(body);
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const handle = async () => {
      // Ollama не пускает POST с Origin, которого нет в OLLAMA_ORIGINS (по умолчанию — расширений нет).
      if (config.ollama && req.method === 'POST' && /^(chrome|moz)-extension:/.test(req.headers.origin ?? '')) {
        forbidden++;
        res.writeHead(403).end();
        return;
      }
      if (config.ollama && req.method === 'GET' && url.pathname === '/api/version') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ version: 'mock' }));
        return;
      }
      if (config.ollama && req.method === 'GET' && url.pathname === '/api/ps') {
        const models = [{ name: MOCK_MODEL, model: MOCK_MODEL, context_length: config.contextLength }];
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ models }));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: MOCK_MODEL, object: 'model' }] }));
      } else if (req.method === 'POST' && url.pathname === '/v1/chat/completions') {
        await chat(req, res);
      } else if (req.method === 'GET' && url.pathname === '/api/timedtext') {
        await timedtext(url, res);
      } else if (req.method === 'GET' && url.pathname.startsWith('/fixtures/')) {
        await fixture(url.pathname.slice('/fixtures/'.length), res);
      } else {
        res.writeHead(404).end('not found');
      }
    };
    handle().catch((err: unknown) => {
      console.error('[mock-server]', err);
      if (!res.headersSent) res.writeHead(500).end();
    });
  });

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;

  return {
    // localhost, а не 127.0.0.1: в host_permissions расширения есть оба, но страницы тестов открываем через localhost
    url: `http://localhost:${actualPort}`,
    config,
    requests,
    get forbidden() {
      return forbidden;
    },
    active: () => requests.filter((r) => r.endedAt === null),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// Запуск вручную: node tests/mock-server/server.ts [порт]
if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  const port = Number(process.argv[2] ?? 4321);
  const server = await startMockServer(port, { chunkDelayMs: 30 });
  console.log(`mock-server: ${server.url}/v1 (модель ${MOCK_MODEL}), страницы: ${server.url}/fixtures/article.html`);
}
