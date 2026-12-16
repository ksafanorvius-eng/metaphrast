# Metaphrast

[![CI](https://github.com/ksafanorvius-eng/metaphrast/actions/workflows/ci.yml/badge.svg)](https://github.com/ksafanorvius-eng/metaphrast/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Русская версия](README.ru.md)

<p align="center">
  <img src="docs/images/demo.gif" width="840" alt="An English article is translated into Russian in place, then the page is scrolled down">
  <br>
  <sub>Hy-MT3-7B in LM Studio on an RTX 4080. Sped up 2×, pauses shortened.</sub>
</p>

A browser extension (Chrome, Edge) that translates web pages with a language model running **on your own
computer** — through [LM Studio](https://lmstudio.ai/), [Ollama](https://ollama.com/), llama.cpp or any other
server with an OpenAI-compatible API. Page text goes only to the server you set; nothing is sent to the cloud.

It is tuned for [Hy-MT3-7B](https://github.com/Tencent-Hunyuan/Hy-MT3), Tencent's open translation model
that fits on a consumer GPU, and also works with general chat models. The extension offers 34 languages,
including Kazakh.

The interface is in English and Russian: it follows the browser language and can be switched in the settings
(**General → Interface language**).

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

<table>
  <tr>
    <td><img src="docs/images/translate-page.png" alt="Page translated into Russian, popup with progress"></td>
    <td><img src="docs/images/selection.png" alt="Card with the translation of a selected quote"></td>
  </tr>
  <tr>
    <td><img src="docs/images/assistant.png" alt="Page summary in the side panel"></td>
    <td><img src="docs/images/subtitles.png" alt="Video with original and translated subtitles"></td>
  </tr>
  <tr>
    <td><img src="docs/images/learn.png" alt="Japanese text with furigana and a word analysis card"></td>
    <td><img src="docs/images/kazakh.png" alt="English article with Kazakh translation under each paragraph"></td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
  subgraph browser [Browser]
    page["Content script<br/>finds text blocks, puts<br/>the translation back"]
    ui["Popup, side panel,<br/>settings"]
    sw["Service worker<br/>queue, cache, glossaries"]
    core[["@metaphrast/core<br/>prompts, batches, markers,<br/>answer checks"]]
  end
  server[("Model server on your computer<br/>LM Studio, Ollama, llama.cpp")]
  page -- "text with markers" --> sw
  ui --> sw
  sw --- core
  sw -- "OpenAI-compatible API" --> server
```

The page never talks to the model itself: the content script collects text, and only the service worker sends
requests to the server address from the settings.

## Engineering notes

- **Model output never becomes HTML.** Links, bold text and inline code go to the model as numbered markers
  (`<1>…</1>`, `<x2/>`). The answer must contain exactly the same markers; it is then rebuilt with DOM methods,
  not `innerHTML`. A block whose markers come back broken is translated again on its own, and the last resort
  is plain text without formatting.
- **The translation engine has no browser in it.** [`packages/core`](packages/core) knows nothing about
  `chrome.*` or the DOM (a test checks the boundary), so the same code runs in Node for benchmarks.
- **Visible text first.** A priority queue sends blocks on the screen first; scrolling moves new blocks to the
  front, and “Stop” cancels everything that belongs to the tab.
- **Settings chosen by measurement.** Batch size, parallel requests and temperature were picked from benchmarks
  on real pages ([`docs/benchmark.md`](docs/benchmark.md), in Russian). For example, a batch is limited to
  1,200 tokens: a 2,000-token batch does not fit in the answer limit, gets cut off and costs 66 % more time.
- **Tested.** More than 800 unit tests (Vitest) and 110 end-to-end tests that load the extension into Chromium with
  a mock model server (Playwright), on every push in CI. The pictures above are made by a script with the real
  model (`npm run showcase`).
- **Two interface languages, checked by the compiler.** The English dictionary has the type of the Russian one,
  so a missing string or parameter is a build error.
- **No runtime dependencies.** TypeScript, Manifest V3, built with esbuild; the extension ships no libraries.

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

The address is set in the extension settings (**General → Server address**; buttons fill in the usual address
for each server). **Check** shows which server answered. All three were tested with
Hy-MT3-7B Q8_0 on an RTX 4080 (December 2026: LM Studio, Ollama 0.40, llama.cpp b13360).

### LM Studio — `http://localhost:1234/v1`

Download the model, load it, start the server on the **Developer** tab. For parallel requests raise
*Max Concurrent Predictions* in the model settings; the context (*Context Length*) is shared between them.

### Ollama — `http://localhost:11434/v1`

Create the model from a GGUF file (Ollama uses the chat template stored in the file):

```
# Modelfile
FROM ./Hy-MT3-7B-Q8_0.gguf
PARAMETER num_ctx 16384
```

```sh
ollama create hy-mt3-7b -f Modelfile
```

- **Context:** without `num_ctx` Ollama gives the model only 4096 tokens. Translation still works, but the
  assistant gets much less of the page. `OLLAMA_CONTEXT_LENGTH=16384` does the same for all models.
- **Parallel requests:** Ollama runs one request at a time unless `OLLAMA_NUM_PARALLEL=2` is set.
- **Access:** Ollama rejects requests from browser extensions unless they are listed in `OLLAMA_ORIGINS`.
  Metaphrast removes the `Origin` header from its own requests to the server you set (a
  `declarativeNetRequest` rule limited to this extension and this address), so no setup is needed. Websites
  are still rejected by Ollama.

### llama.cpp — `http://localhost:8080/v1`

```sh
llama-server -m Hy-MT3-7B-Q8_0.gguf --alias hy-mt3-7b --jinja -c 16384 -np 2 -ngl 99
```

`--jinja` uses the chat template from the file, `--alias` gives the model a short name (otherwise it is the
file path), `-c` is the total context shared by `-np` parallel slots.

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
npm run showcase     # README and store pictures with a real model (LM Studio running) → docs/images/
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
