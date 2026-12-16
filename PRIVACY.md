# Privacy policy — Metaphrast

*Last updated: December 16, 2026*

Metaphrast is a browser extension that translates web pages with a language model on a server **you**
choose — usually on your own computer (LM Studio, Ollama, llama.cpp). The extension has no servers of its own,
no analytics, no advertising and no accounts.

## What leaves your browser

- **Text you translate or ask about** — page text, selected text, text in input fields, video subtitles,
  questions to the assistant — is sent **only to the server address set in the extension settings**
  (by default `http://localhost:1234/v1`, a server on your computer). If you enter the address of a server on
  another machine, the text goes there; what that server does with it is up to its owner.
- **YouTube subtitles.** On a video page the extension reads the subtitles the YouTube player requests, and may
  request the same subtitle file from YouTube again. This goes to YouTube, as when you turn subtitles on yourself.

Nothing else is sent anywhere. The developer receives no data.

## What is stored on your computer

| What | Where | Why |
|---|---|---|
| Settings (server address, languages, sites for automatic translation, shortcuts…) | `chrome.storage.sync` | If browser sync is on, the browser syncs them between your devices through your browser account, like other extension settings. |
| Translation cache (original text and translation) | IndexedDB of the extension, up to 50 MB | Pages you have already translated open without new requests. Can be turned off and cleared in the settings. |
| Glossaries, saved words (“My words”) | `chrome.storage.local` | Your own terms and vocabulary for Anki export. |
| Names found on a page, not yet accepted | `chrome.storage.session` | Cleared when the browser closes. |

All of this is removed when you remove the extension.

## Permissions

- **Access to `localhost`** — to talk to the model server on your computer.
- **Access to all sites** (optional, asked only when you turn on a feature that needs it) — automatic
  translation of sites and languages, translation on hover, subtitles in embedded YouTube videos.
- **`activeTab`, `scripting`** — to translate the page you asked to translate.
- **`contextMenus`, `sidePanel`** — the context menu items and the assistant panel.
- **`storage`, `unlimitedStorage`** — settings, glossaries, saved words and the translation cache.
- **`declarativeNetRequestWithHostAccess`** — removes the `Origin` header from the extension's own requests to
  the model server you set, so that Ollama accepts them without extra setup. It applies to no other requests
  and does not read or change web pages.

## Contact

Questions and reports: <https://github.com/ksafanorvius-eng/metaphrast/issues>
