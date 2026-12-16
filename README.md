# Metaphrast

[Русская версия](README.ru.md)

A browser extension (Chrome, Edge) that translates web pages with a language model running **on your own
computer** — through [LM Studio](https://lmstudio.ai/), [Ollama](https://ollama.com/), llama.cpp or any other
server with an OpenAI-compatible API. Page text goes only to the server you set; nothing is sent to the cloud.

It is tuned for [Hy-MT3-7B](https://github.com/Tencent-Hunyuan/Hy-MT3), Tencent's open translation model
that fits on a consumer GPU, and also works with general chat models. The extension offers 34 languages,
including Kazakh.

> The interface is in Russian for now; English is coming (see [roadmap](docs/ROADMAP.md), step 11).

## Features

- **Page translation** — in place of the original or under it; the visible part first, then the rest; links,
  bold text and formatting stay where they were. Already-translated pages come from a local cache.
- **Selected text** — a card with the translation (context menu or <kbd>Alt+T</kbd> with a selection).
- **Hover** — hold <kbd>Alt</kbd> over a paragraph to translate just that paragraph.
- **Input fields** — <kbd>Alt+I</kbd> translates what you typed into the language of the conversation.
- **YouTube subtitles** — a second line under the original subtitles, also in YouTube videos embedded in other
  sites (online courses).
- **Assistant** in the side panel (<kbd>Alt+Q</kbd>) — summary of the page, questions about the text,
  “explain” and “who is this?” for a selection.
- **Language learning** (<kbd>Alt+L</kbd>) — click a word for reading, dictionary form, grammar and meaning in
  context; furigana for Japanese and pinyin for Chinese; save words and export them to Anki.
- **Quality for real texts** — previous paragraphs as context (gender, names, “you” forms), per-site glossaries
  with name extraction, translation styles (normal, literary, precise), a built-in AI/dev glossary,
  original names next to translated button labels.
- **Automatic translation** of chosen sites or languages; light and dark theme.

## Install

The extension is not in the stores yet. Install from source:

1. Install [Node.js](https://nodejs.org/) 24 or newer.
2. `npm ci`
3. Optional, for language learning: `npm run dict` (downloads JMdict; CC-CEDICT must be downloaded by hand,
   the script tells you where to put it).
4. `npm run build` — the extension is built into `dist/`.
5. Open `chrome://extensions` (or `edge://extensions`), turn on **Developer mode**, click **Load unpacked**
   and select `dist/`.

## Model server

The address is set in the extension settings (**Основное → Адрес сервера**).

| Server | Address | Notes |
|---|---|---|
| LM Studio | `http://localhost:1234/v1` | Start the server on the **Developer** tab and load the model. For parallel requests raise *Max Concurrent Predictions*. |
| Ollama | `http://localhost:11434/v1` | Not yet tested end to end; Ollama may reject requests from extensions until `OLLAMA_ORIGINS` allows them. |
| llama.cpp | `http://localhost:8080/v1` | `llama-server -m model.gguf --jinja`; not yet tested end to end. |

Ollama and llama.cpp support is being verified in step 11 of the [roadmap](docs/ROADMAP.md).

The model is picked by name: a name containing `hy-mt` uses the Hy-MT3 prompts verbatim from the
[Hy-MT3 README](https://github.com/Tencent-Hunyuan/Hy-MT3); any other model gets a general prompt with
structured (JSON) output.

## Privacy

Page text is sent only to the server address you set in the settings (by default `localhost`). The extension
has no analytics and no servers of its own. See [PRIVACY.md](PRIVACY.md).

## Development

```sh
npm run build        # dist/
npm run watch        # rebuild on change
npm run typecheck
npm test             # unit tests (Vitest)
npm run test:e2e     # end-to-end tests in Chromium with a mock model server (Playwright)
npm run ui-shots     # screenshots of the UI in light and dark theme → bench-out/ui/
npm run bench        # speed and quality benchmarks against a real server
```

- `packages/core` (`@metaphrast/core`) — the translation engine: client, prompts, batching, markup markers,
  cache. No `chrome.*` and no DOM.
- `src/` — everything that works with the browser and the page: service worker, content scripts, popup,
  side panel, settings.
- Plans and decisions for each step are in [`docs/`](docs/ROADMAP.md) (in Russian).

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE). Third-party data and prompts: [THIRD_PARTY.md](THIRD_PARTY.md).
