/** Промпты с контекстом, стилем и поиском имён (ROADMAP шаг 3). */
import { describe, expect, it } from 'vitest';
import { HY_DELIMITER } from '../src/profiles';
import {
  HY_BACKGROUND_EN,
  HY_BACKGROUND_ZH,
  HY_STYLE_EN,
  HY_STYLE_ZH,
  buildGeneralMessages,
  buildGeneralTermsMessages,
  buildHyPrompt,
  buildHyTermsPrompt,
} from '../src/prompts';
import { STYLES, activeStyle, isStyleId } from '../src/styles';

const DELIMITERS_EN =
  'Please accurately translate the following text into Russian.\nYou must retain the exact same number of delimiters in the translation. Strictly do not omit, escape, or translate these symbols, and pay close attention to their placement.';
const LITERARY = STYLES.literary.en;

describe('шаблоны README Hy-MT3 (дословно, оформление markdown убрано)', () => {
  it('Structured Data 2', () => {
    expect(HY_BACKGROUND_EN).toBe(
      '[Background Information]\n{background_text}\n\nPlease translate the following text into {target_lang}, taking the provided background information into consideration.\n\n[Source Text]\n{source_text}',
    );
    expect(HY_BACKGROUND_ZH).toBe('【背景信息】\n{background_text}\n\n请结合背景信息将以下文本翻译为 {target_lang}。\n\n【待翻译文本】\n{source_text}');
  });

  it('Style', () => {
    expect(HY_STYLE_EN).toBe(
      'Please translate the following text into {target_lang}. Note that the translation style must strictly conform to [{target_style}]:\n\n{source_text}',
    );
    expect(HY_STYLE_ZH).toBe('请将以下文本翻译为 {target_lang}。\n注意翻译的风格要严格符合【{target_style}】\n\n{source_text}');
  });
});

describe('buildHyPrompt: контекст', () => {
  it('один блок — шаблон Structured Data 2 целиком', () => {
    expect(buildHyPrompt(['"You are tired," he said.'], 'en', 'ru', HY_DELIMITER, [], { background: 'Mara was the clerk.' })).toBe(
      '[Background Information]\nMara was the clerk.\n\nPlease translate the following text into Russian, taking the provided background information into consideration.\n\n[Source Text]\n"You are tired," he said.',
    );
  });

  it('китайский — китайский шаблон', () => {
    expect(buildHyPrompt(['他说。'], 'zh', 'ru', HY_DELIMITER, [], { background: '她是店员。' })).toBe(
      '【背景信息】\n她是店员。\n\n请结合背景信息将以下文本翻译为 俄语。\n\n【待翻译文本】\n他说。',
    );
  });

  it('пачка — начало Structured Data 2, затем шаблон Delimiters', () => {
    expect(buildHyPrompt(['One.', 'Two.'], 'en', 'ru', HY_DELIMITER, [], { background: 'Before.' })).toBe(
      `[Background Information]\nBefore.\n\n${DELIMITERS_EN}\n\nOne.\n%%\nTwo.`,
    );
  });

  it('пачка с терминами: контекст, термины, инструкция', () => {
    expect(
      buildHyPrompt(['Mara came.', 'Two.'], 'en', 'ru', HY_DELIMITER, [{ source: 'Mara', target: 'Мара' }], { background: 'Before.' }),
    ).toBe(`[Background Information]\nBefore.\n\nReference the following translations:\nMara translates to Мара\n\n${DELIMITERS_EN}\n\nMara came.\n%%\nTwo.`);
  });

  it('один блок с терминами: контекст, затем шаблон Terminology', () => {
    const prompt = buildHyPrompt(['Mara came.'], 'en', 'ru', HY_DELIMITER, [{ source: 'Mara', target: 'Мара' }], { background: 'Before.' });
    expect(prompt.startsWith('[Background Information]\nBefore.\n\nReference the following translations:\nMara translates to Мара\n\n')).toBe(true);
    expect(prompt.endsWith('without any additional explanation:\n\nMara came.')).toBe(true);
  });

  it('пустой контекст — промпт как без него', () => {
    expect(buildHyPrompt(['One.', 'Two.'], 'en', 'ru', HY_DELIMITER, [], { background: '  ' })).toBe(
      buildHyPrompt(['One.', 'Two.'], 'en', 'ru', HY_DELIMITER),
    );
  });

  it('плейсхолдеры и $& в контексте и тексте не подставляются', () => {
    const prompt = buildHyPrompt(['Text {background_text} $&'], 'en', 'ru', HY_DELIMITER, [], { background: 'Bg {target_lang} {source_text}' });
    expect(prompt).toContain('\nBg {target_lang} {source_text}\n');
    expect(prompt.endsWith('[Source Text]\nText {background_text} $&')).toBe(true);
  });
});

describe('buildHyPrompt: стиль', () => {
  it('один блок — шаблон Style целиком', () => {
    expect(buildHyPrompt(['Hello.'], 'en', 'ru', HY_DELIMITER, [], { style: 'literary' })).toBe(
      `Please translate the following text into Russian. Note that the translation style must strictly conform to [${LITERARY}]:\n\nHello.`,
    );
  });

  it('китайский — китайское описание стиля', () => {
    expect(buildHyPrompt(['你好。'], 'zh', 'ru', HY_DELIMITER, [], { style: 'precise' })).toBe(
      `请将以下文本翻译为 俄语。\n注意翻译的风格要严格符合【${STYLES.precise.zh}】\n\n你好。`,
    );
  });

  it('пачка — фраза о стиле после инструкции Delimiters', () => {
    expect(buildHyPrompt(['One.', 'Two.'], 'en', 'ru', HY_DELIMITER, [], { style: 'literary' })).toBe(
      `${DELIMITERS_EN}\nNote that the translation style must strictly conform to [${LITERARY}].\n\nOne.\n%%\nTwo.`,
    );
  });

  it('один блок с контекстом — фраза о стиле после инструкции Structured Data 2', () => {
    expect(buildHyPrompt(['Hi.'], 'en', 'ru', HY_DELIMITER, [], { style: 'precise', background: 'Bg.' })).toBe(
      '[Background Information]\nBg.\n\nPlease translate the following text into Russian, taking the provided background information into consideration.\n' +
        `Note that the translation style must strictly conform to [${STYLES.precise.en}].\n\n[Source Text]\nHi.`,
    );
  });

  it('normal — промпт как без стиля', () => {
    expect(buildHyPrompt(['One.', 'Two.'], 'en', 'ru', HY_DELIMITER, [], { style: 'normal' })).toBe(
      buildHyPrompt(['One.', 'Two.'], 'en', 'ru', HY_DELIMITER),
    );
    expect(buildHyPrompt(['One.'], 'en', 'ru', HY_DELIMITER, [], { style: 'normal' })).toBe(buildHyPrompt(['One.'], 'en', 'ru', HY_DELIMITER));
  });
});

describe('стили', () => {
  it('normal ничего не меняет, точный — temperature 0.1', () => {
    expect(activeStyle('normal')).toBeNull();
    expect(activeStyle(undefined)).toBeNull();
    expect(activeStyle('precise')?.params).toEqual({ temperature: 0.1 });
    expect(activeStyle('literary')?.params).toEqual({});
  });

  it('isStyleId', () => {
    expect(['normal', 'literary', 'precise'].every(isStyleId)).toBe(true);
    expect(isStyleId('toString')).toBe(false);
    expect(isStyleId('')).toBe(false);
  });
});

describe('buildGeneralMessages: контекст и стиль', () => {
  it('контекст — поле context в JSON и правило в системном промпте', () => {
    const [system, user] = buildGeneralMessages([{ id: 1, text: 'Hi' }], 'en', 'ru', undefined, [], { background: 'Before.' });
    expect(JSON.parse(user!.content)).toEqual({ context: 'Before.', items: [{ id: 1, text: 'Hi' }] });
    expect(system!.content).toContain('"context" is the preceding text of the page, for reference only');
  });

  it('стиль — правило Style перед глоссарием', () => {
    const [system] = buildGeneralMessages([{ id: 1, text: 'API' }], 'en', 'ru', undefined, [{ source: 'API', target: 'АПИ' }], {
      style: 'precise',
    });
    expect(system!.content.endsWith(`No explanations, notes or text outside the JSON.\n- Style: ${STYLES.precise.en}.\nUse these translations for terms:\nAPI → АПИ`)).toBe(
      true,
    );
  });

  it('без контекста и стиля — как раньше', () => {
    expect(buildGeneralMessages([{ id: 1, text: 'Hi' }], 'en', 'ru', undefined, [], { style: 'normal', background: '' })).toEqual(
      buildGeneralMessages([{ id: 1, text: 'Hi' }], 'en', 'ru'),
    );
  });
});

describe('промпты поиска имён', () => {
  it('Hy-MT3 — шаблон Personalization: текст, задача, перевод последним пунктом', () => {
    const prompt = buildHyTermsPrompt('Mara met Odren.', 'en', 'ru');
    expect(prompt.startsWith('[Source Text]\nMara met Odren.\n\n[Translation Tasks]\n1. Do not translate the [Source Text].')).toBe(true);
    expect(prompt).toContain("then 'translates to', then its Russian translation, one per line.");
    expect(prompt.endsWith('\n2. Translate the [Source Text] into Russian.')).toBe(true);
  });

  it('китайский — китайский шаблон и нумерация «1、»', () => {
    const prompt = buildHyTermsPrompt('王女士说。', 'zh', 'ru');
    expect(prompt.startsWith('【待翻译文本】\n王女士说。\n\n【翻译任务】\n1、不要翻译')).toBe(true);
    expect(prompt.endsWith('\n2、将【待翻译文本】翻译为 俄语。')).toBe(true);
  });

  it('JSON-профили — системный промпт с языками и текст в user', () => {
    const [system, user] = buildGeneralTermsMessages('Mara met Odren.', 'en', 'ru', '/no_think');
    expect(system!.content.startsWith('You build a glossary for translating a book or a website from English into Russian.')).toBe(true);
    expect(user).toEqual({ role: 'user', content: 'Mara met Odren.\n/no_think' });
  });
});
