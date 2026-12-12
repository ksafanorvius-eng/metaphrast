# ROADMAP шаг 1: ядро в отдельном пакете `packages/core`

## Зачем

Субтитры YouTube, боковая панель, перевод при наведении и CLI для книг (шаги 4–9 ROADMAP) будут переводить текст тем же движком, что и расширение. Сейчас движок разбросан по `src/background`, `src/shared` и `src/content`, а часть логики — поиск в кэше и запись в него — живёт прямо в service worker. После шага ядро — это отдельный пакет. Он не знает про Chrome и DOM и одинаково работает в service worker, в content script и в Node.

Поведение расширения для пользователя **не меняется**: это чистый перенос кода и одна небольшая выделенная функция.

## Что входит в ядро

| Модуль ядра | Откуда | Что делает |
| --- | --- | --- |
| `llm-client.ts` | `src/background/llm-client.ts` | Запросы к OpenAI-совместимому API, стриминг, ретраи, деление пачки |
| `profiles.ts` | `src/shared/profiles.ts` | Профили моделей, лимиты пачки |
| `prompts.ts` | `src/shared/prompts.ts` | Шаблоны Hy-MT3 (дословно) и JSON-промпт |
| `markers.ts` | `src/shared/markers.ts` | Метки `<1>…</1>`, проверка ответа, запасной вариант «простой текст» |
| `batcher.ts` | `src/content/batcher.ts` | Сборка пачек, деление длинных блоков, сборка частей |
| `lang.ts` | `src/shared/lang.ts` | Языки, оценка токенов, проверка «уже на целевом языке» |
| `glossary.ts` | чистая часть `src/shared/glossary.ts` | Поиск терминов в пачке, подпись для ключа кэша, CSV |
| `cache.ts` | `src/background/cache.ts` | Кэш в IndexedDB с LRU. IndexedDB передаётся параметром, как сейчас в тестах |
| `queue.ts` | `src/background/queue.ts` | Очередь задач с приоритетами, параллельностью и отменой. Владелец задач — любой тип, а не только порт Chrome |
| `translator.ts` | **новый**, выделен из `acceptBatch`/`runBatch` в service worker | «Найти в кэше → перевести остальное → записать в кэш» |
| `types.ts` | `BatchItem`, `ModelInfo` из `src/shared/types.ts` | Общие типы |
| `index.ts` | новый | Публичный API пакета (реэкспорт) |

### Что остаётся в расширении

- Всё, что работает со страницей: `collector`, `segmenter`, `renderer`, `observers`, `selection-card`, `work-timer`, `content.ts`.
- Всё, что работает с Chrome:
  - `service-worker.ts` — порты, вкладки, меню, «Стоп», keep-alive;
  - `settings.ts` — `chrome.storage.sync`;
  - `messages.ts`;
  - хранение глоссария в `chrome.storage.local`: `getGlossary`/`saveGlossary` переезжают в новый `src/shared/glossary-storage.ts`.
- Типы `ConnectionStatus` и `TranslationProgress` — это интерфейс расширения, они остаются в `src/shared/types.ts`.

### Новая функция `translator.ts`

Сейчас эта логика написана прямо в service worker, и CLI или субтитрам пришлось бы её копировать. Сигнатуры:

```ts
/** Ключи кэша и готовые переводы; work — блоки, которых нет в кэше. */
lookupCached(items, { profile, model, targetLang, glossary, cache }): Promise<{ hits: Map<id, text>; work: WorkItem[] }>
/** Переводит блоки через translateBatch, отдаёт их по мере готовности и пишет в кэш только переводы с целыми метками. */
translateAndStore(work, context, onItem): Promise<BatchResult>
```

Service worker вызывает их там, где сейчас код написан вручную. Два шага остаются раздельными: найденное в кэше по-прежнему отдаётся сразу, до очереди к модели. Сама очередь, порты и «Стоп» остаются в service worker.

## Как устроен пакет

```
packages/core/
  package.json      # "@lm-translate/core", private, type: module, sideEffects: false,
                    # exports: { ".": "./src/index.ts" } — исходники TS, без отдельной сборки
  tsconfig.json     # lib: ES2022 + WebWorker, types: [] — нет chrome и нет document/Element
  src/*.ts
  tests/*.test.ts   # юнит-тесты модулей ядра (переезжают из tests/unit)
```

- **Подключение:** через `npm workspaces` в корневом `package.json` (`"workspaces": ["packages/*"]`). Это встроенная возможность npm, новых зависимостей нет. Расширение импортирует `@lm-translate/core`; esbuild и TypeScript находят пакет через ссылку в `node_modules`.
- **Граница пакета проверяется автоматически:**
  - `tsconfig` ядра без типов Chrome и DOM: `chrome.*`, `document` или `HTMLElement` в ядре — ошибка проверки типов. Lib `WebWorker` даёт `fetch`, `crypto.subtle`, `AbortController`, `IndexedDB` — всё это есть и в service worker, и в Node 18+;
  - тест `core-boundary.test.ts` проверяет, что файлы ядра не импортируют ничего из `src/` и не обращаются к `chrome.` и `document`.
- **Content script не тянет лишнего:** `sideEffects: false` и ESM позволяют esbuild выбросить неиспользуемые модули. В `content.js` по-прежнему не должно быть клиента к LM Studio.

## Какие файлы меняются

- **Новые:** `packages/core/{package.json,tsconfig.json,src/*.ts,tests/*.test.ts}`, `src/shared/glossary-storage.ts`, `docs/steps/step-1.md`.
- **Переносятся** (через `git mv`, чтобы сохранилась история): модули из таблицы выше и их тесты:
  - `batcher`, `cache`, `glossary`, `lang`, `llm-client`, `markers`, `profiles`, `prompts`, `queue`;
  - `tests/unit/*.test.ts` для них → `packages/core/tests/`.
- **Меняются импорты:**
  - `src/background/service-worker.ts` — заодно использует `translator.ts`;
  - `src/content/*.ts`, `src/options/options.ts`, `src/popup/popup.ts`, `src/shared/{settings,messages,types}.ts`;
  - `scripts/bench/benchmark.ts`, оставшиеся тесты в `tests/unit/`.
- **Конфигурация:**
  - корневой `package.json`: `workspaces`, в `typecheck` добавляется `tsc -p packages/core`;
  - `tsconfig.json`: include;
  - `vitest.config.ts`: `packages/core/tests/**`;
  - `package-lock.json` (ссылка на workspace).
- `build.mjs` не меняется. `manifest.json`, popup, options, стили — тоже.
- Документация: в `CLAUDE.md` добавить строку «ядро — `packages/core`, без chrome/DOM». Плюс короткий `packages/core/README.md` с публичным API.

## Критерии готовности

1. **Все 236 старых юнит-тестов проходят.** Тесты ядра переезжают в `packages/core/tests`, меняются только пути импорта. Число и названия тестов те же, плюс новые.
2. **Все 29 E2E-тестов проходят без правок в самих тестах.** Допускается правка только пути импорта типов в `tests/e2e/extension.ts`, если понадобится.
3. Ошибок проверки типов нет, включая новый `tsc -p packages/core`.
4. В `packages/core/src` нет `chrome.`, `document`, DOM-типов и импортов из `src/` — проверяют tsconfig и тест границы.
5. Размер `dist/content.js` практически не изменился (сейчас 62 463 байт, допуск ±2 КБ), и в нём нет строки `chat/completions`. Размер `background.js` (сейчас 61 771) тоже примерно прежний.
6. Скрипт замеров работает поверх ядра: `npm run bench -- --dry` даёт то же деление на пачки, что до шага.
7. В рантайме не добавлено ни одной зависимости.
8. Ручная проверка в Chrome:
   - перевод страницы;
   - «Стоп»;
   - повторный перевод из кэша;
   - перевод выделенного;
   - глоссарий;
   - настройки и popup с таймером.

   Всё должно работать как раньше.

## Какие тесты добавить

- `packages/core/tests/translator.test.ts`:
  - `lookupCached` находит записи и возвращает остальное в `work`;
  - при выключенном кэше всё уходит в `work`;
  - смена глоссария меняет ключ;
  - `translateAndStore` пишет в кэш только переводы с целыми метками (`plain: false`);
  - ошибка кэша не мешает переводу.
- `packages/core/tests/core-boundary.test.ts`: в файлах ядра нет импортов вне пакета, `chrome.` и `document`.
- `packages/core/tests/node-smoke.test.ts`: публичный API импортируется в чистом Node (без jsdom). Пачка переводится против встроенного в тест крошечного HTTP-сервера, кэш работает на `fake-indexeddb`. Так проверяется, что ядро годится для CLI (шаг 9 ROADMAP).

## Порядок работы

1. Прогнать `npm test` и `npm run test:e2e` до изменений и зафиксировать результат — 236 и 29.
2. Создать пакет, включить workspaces и `npm install`, перенести модули через `git mv`, поправить импорты. Сборка, проверка типов и тесты должны пройти, пока без нового кода.
3. Выделить `translator.ts`, перевести на него service worker, добавить новые тесты.
4. Проверить размеры бандлов и `bench --dry`, сравнить с результатом из пункта 1.
5. Обновить `CLAUDE.md` и README ядра. Сборка, все тесты, коммит `ROADMAP шаг 1: ядро в packages/core`.

## Чего в шаге нет

- Поддержки Ollama и llama.cpp, новых профилей, казахского языка — это шаги 2 и 10.
- Отдельной сборки ядра в JS и публикации в npm: пакет приватный, потребители собирают его из исходников.
- Хранилища кэша для Node (файл, SQLite). Понадобится в шаге 9, а `cache.ts` уже принимает свою реализацию IndexedDB.
- Двух недоделанных пунктов SPEC (свой профиль, язык для каждой пачки) — это отдельная задача.

## Итог (выполнено)

| Критерий | Результат |
| --- | --- |
| Старые юнит-тесты | 236 — все проходят (тесты ядра переехали в `packages/core/tests`, изменились только пути импорта) |
| Новые тесты | +35: `translator` (8), `core-boundary` (25 — по два на файл ядра + проверка набора), `node-smoke` (2) |
| E2E | 29 из 29, сами тесты не менялись |
| Проверка типов | без ошибок, включая `tsc -p packages/core` |
| `dist/content.js` | 62 463 → 62 483 байт; `chat/completions` в нём нет |
| `dist/background.js` | 61 771 → 62 972 байт (+1,2 КБ — `translator.ts`) |
| `npm run bench -- --dry` | деление на пачки совпадает с исходным побайтно |
| Зависимости в рантайме | не добавлены |

Отличия от плана:
- В ядре включён `erasableSyntaxOnly`: три класса — `LlmError`, `TaskQueue`, `PartsAssembler` — переписаны с параметров-свойств конструктора на обычные поля. Иначе не проходила проверка типов E2E-тестов, которые через `messages.ts` видят типы ядра. Плюс: ядро теперь запускается в Node с вырезанием типов, без сборки.
- Тесты ядра проверяются в `tsconfig.node.json` (там есть типы Node, нужные `node-smoke`), а не в корневом `tsconfig.json`. Корневой не менялся.
- Скрипт замеров собирает ядро внутрь бандла: `external: ['jsdom']` вместо `packages: 'external'`.
