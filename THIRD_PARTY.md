# Third-party material

The code of Metaphrast is under the [MIT license](LICENSE). It contains or builds on the following material
from others. The extension has no third-party libraries at runtime.

## Hy-MT3 prompt templates

`packages/core/src/prompts.ts` contains the prompt templates of Hy-MT3 (Default, Delimiters, Terminology,
Structured Data, Style, Personalization), copied verbatim from the README of
[Tencent-Hunyuan/Hy-MT3](https://github.com/Tencent-Hunyuan/Hy-MT3) so that the model gets the prompts it was
trained on.

- Copyright © Tencent. Licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0)
  ([LICENSE.txt](https://github.com/Tencent-Hunyuan/Hy-MT3/blob/main/LICENSE.txt)).
- The model itself is not part of this project; you download it separately
  ([Hy-MT3-7B on Hugging Face](https://huggingface.co/tencent/Hy-MT3-7B), Apache-2.0).

## Dictionaries for language learning

The dictionaries are **not** in this repository. `npm run dict` builds compact files from the sources below
into `data/dict/`, and `npm run build` copies them into the extension. A build of the extension that contains
them is distributed under the same licenses, with attribution shown in the extension settings
(**Изучение языка → Словари**).

| Dictionary | Source | License |
|---|---|---|
| JMdict (Japanese) | [JMdict/EDICT project](https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project), © Electronic Dictionary Research and Development Group; converted to JSON by [jmdict-simplified](https://github.com/scriptin/jmdict-simplified) | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), [EDRDG licence](https://www.edrdg.org/edrdg/licence.html) |
| CC-CEDICT (Chinese) | [MDBG](https://www.mdbg.net/chinese/dictionary?page=cedict) | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |

The dictionary files built by `npm run dict` are adaptations of these works and are shared under
CC BY-SA 4.0. The EDRDG licence asks that distributed copies of JMdict be kept reasonably up to date; rebuild
the dictionaries with `npm run dict` before a release.

## Icons

The logo and the interface icons were drawn for this project (`icons/`, `src/shared/icons.ts`) and are under
the MIT license with the rest of the code.
