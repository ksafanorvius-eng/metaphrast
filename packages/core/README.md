# @lm-translate/core

Движок перевода LM Translate без Chrome и DOM. Его используют service worker и content script расширения и скрипт замеров (`npm run bench`). Позже на нём будут работать субтитры, боковая панель и CLI для книг (см. `docs/ROADMAP.md`).

Пакет приватный и подключается через npm workspaces. Отдельной сборки нет: потребитель (esbuild, Vitest) собирает исходники TS из `src/`. Синтаксис TS — только стираемый (`erasableSyntaxOnly`), поэтому ядро можно запускать и в Node с вырезанием типов.

## Публичный API (`src/index.ts`)

| Модуль | Главное |
| --- | --- |
| `llm-client` | `listModels`, `translateBatch` (стриминг, ретраи, деление пачки, проверка меток), `LlmError` |
| `translator` | `lookupCached` → `translateAndStore`: «найти в кэше → перевести остальное → записать в кэш» |
| `profiles` | `PROFILES`, `resolveProfile`, `effectiveBatchTokens`, `batchTokensLimit` |
| `prompts` | шаблоны Hy-MT3 (дословно из README Hy-MT3: Default, Delimiters, Terminology, Structured Data 2, Style, Personalization) и JSON-промпты |
| `batcher` | `makeBatches`, `splitLongText`, `PartsAssembler` |
| `markers` | метки `<1>…</1>` / `<x2/>`: `tokenize`, `validateMarkers`, `stripMarkers`, `plainFallback` |
| `lang` | `LANGUAGES`, `languageName`, `normalizeLangCode`, `estimateTokens`, `isAlreadyInLanguage` |
| `glossary` | `findTerms`, `termsSignature`, CSV (хранение — у потребителя) |
| `cache` | `TranslationCache` (IndexedDB, LRU 50 МБ; фабрику IndexedDB можно передать), `cacheKey` |
| `queue` | `TaskQueue<Owner>`: приоритеты, параллельность, отмена по владельцу |
| `context` | `pickBackground`: 1–2 предыдущих абзаца как контекст пачки |
| `styles` | `STYLES`: обычный, художественный, точный (описания для промптов, параметры) |
| `terms` | `extractTerms`: модель выписывает имена и термины для глоссария; `parseTerms`, `filterTerms` |

## Правила

- Никаких `chrome.*`, `document`, DOM-типов и импортов из `src/` расширения. Проверяют `tsconfig.json` пакета (lib `ES2022` + `WebWorker`, без типов chrome) и тест `tests/core-boundary.test.ts`.
- Нет зависимостей в рантайме.
- Тесты: `tests/*.test.ts` (Vitest, окружение Node). `tests/node-smoke.test.ts` прогоняет публичный API в чистом Node против HTTP-сервера.
