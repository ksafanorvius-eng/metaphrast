import { describe, expect, it } from 'vitest';
import { HY_DELIMITER } from '../src/profiles';
import { buildGeneralMessages, buildHyPrompt } from '../src/prompts';

describe('buildHyPrompt', () => {
  it('один блок — английский шаблон Default Translation', () => {
    expect(buildHyPrompt(['Hello, world.'], 'en', 'ru', HY_DELIMITER)).toBe(
      'Translate the following text into Russian. Note that you should only output the translated result without any additional explanation:\n\nHello, world.',
    );
  });

  it('несколько блоков — шаблон Delimiters с разделителем', () => {
    expect(buildHyPrompt(['One.', 'Two.'], 'ja', 'ru', HY_DELIMITER)).toBe(
      'Please accurately translate the following text into Russian.\nYou must retain the exact same number of delimiters in the translation. Strictly do not omit, escape, or translate these symbols, and pay close attention to their placement.\n\nOne.\n%%\nTwo.',
    );
  });

  it('китайский источник — китайский шаблон и китайское название языка', () => {
    expect(buildHyPrompt(['今天天气很好。'], 'zh', 'ru', HY_DELIMITER)).toBe(
      '将以下文本翻译为 俄语，注意只需要输出翻译后的结果，不要额外解释：\n\n今天天气很好。',
    );
    expect(buildHyPrompt(['一', '二'], 'zh', 'ru', HY_DELIMITER)).toBe(
      '请将以下文本准确翻译为 俄语。\n你必须在译文中保留等量的分隔符，绝对不可遗漏、转义或翻译该符号，并注意分隔符的位置。\n\n一\n%%\n二',
    );
  });

  it('казахский: английское название из README Hy-MT3 — Cyrillic Kazakh', () => {
    expect(buildHyPrompt(['Привет, мир.'], 'ru', 'kk', HY_DELIMITER)).toBe(
      'Translate the following text into Cyrillic Kazakh. Note that you should only output the translated result without any additional explanation:\n\nПривет, мир.',
    );
  });

  it('казахский в китайском шаблоне — 西里尔哈萨克语', () => {
    expect(buildHyPrompt(['今天天气很好。'], 'zh', 'kk', HY_DELIMITER)).toBe(
      '将以下文本翻译为 西里尔哈萨克语，注意只需要输出翻译后的结果，不要额外解释：\n\n今天天气很好。',
    );
  });

  it('плейсхолдеры в тексте страницы не подставляются', () => {
    const prompt = buildHyPrompt(['Use {target_lang} and $& here'], 'en', 'ru', HY_DELIMITER);
    expect(prompt.endsWith('\n\nUse {target_lang} and $& here')).toBe(true);
  });
});

describe('buildHyPrompt с глоссарием (шаблон Terminology)', () => {
  const terms = [
    { source: 'pull request', target: 'пулл-реквест' },
    { source: 'API', target: 'API' },
  ];

  it('один блок — английский шаблон Terminology целиком', () => {
    expect(buildHyPrompt(['Open a pull request for the API.'], 'en', 'ru', HY_DELIMITER, terms)).toBe(
      'Reference the following translations:\npull request translates to пулл-реквест\nAPI translates to API\n\n' +
        'Translate the following text into Russian. Note that you must ONLY output the translated result without any additional explanation:\n\n' +
        'Open a pull request for the API.',
    );
  });

  it('один блок — китайский шаблон Terminology', () => {
    expect(buildHyPrompt(['神经网络'], 'zh', 'ru', HY_DELIMITER, [{ source: '神经网络', target: 'нейросеть' }])).toBe(
      '参考下面的翻译：\n神经网络 翻译成 нейросеть\n将以下文本翻译为 俄语，注意只需要输出翻译后的结果，不要额外解释：\n\n神经网络',
    );
  });

  it('пачка — термины из Terminology, затем шаблон Delimiters', () => {
    expect(buildHyPrompt(['One API.', 'Two.'], 'en', 'ru', HY_DELIMITER, [terms[1]!])).toBe(
      'Reference the following translations:\nAPI translates to API\n\n' +
        'Please accurately translate the following text into Russian.\nYou must retain the exact same number of delimiters in the translation. Strictly do not omit, escape, or translate these symbols, and pay close attention to their placement.\n\n' +
        'One API.\n%%\nTwo.',
    );
  });

  it('пустой список терминов — обычные шаблоны', () => {
    expect(buildHyPrompt(['Hi.'], 'en', 'ru', HY_DELIMITER, [])).toBe(buildHyPrompt(['Hi.'], 'en', 'ru', HY_DELIMITER));
  });

  it('спецсимволы замены в терминах не подставляются', () => {
    const prompt = buildHyPrompt(['x'], 'en', 'ru', HY_DELIMITER, [{ source: "$&{text}", target: "$'" }]);
    expect(prompt).toContain("$&{text} translates to $'\n");
  });
});

describe('buildGeneralMessages', () => {
  it('системный промпт с языками и JSON в user-сообщении', () => {
    const [system, user] = buildGeneralMessages([{ id: 1, text: 'Hello' }], 'en', 'ru');
    expect(system?.role).toBe('system');
    expect(system?.content.startsWith('You are a professional translator. Translate every item from English into Russian.')).toBe(true);
    expect(system?.content).toContain('Write natural, fluent Russian, not word-for-word.');
    expect(system?.content).not.toContain('{glossary_block}');
    expect(system?.content.endsWith('No explanations, notes or text outside the JSON.')).toBe(true);
    expect(user).toEqual({ role: 'user', content: '{"items":[{"id":1,"text":"Hello"}]}' });
  });

  it('казахский для JSON-профилей — Kazakh (Cyrillic)', () => {
    const [system] = buildGeneralMessages([{ id: 1, text: 'Сәлем' }], 'kk', 'ru');
    expect(system?.content.startsWith('You are a professional translator. Translate every item from Kazakh (Cyrillic) into Russian.')).toBe(true);
    const [back] = buildGeneralMessages([{ id: 1, text: 'Привет' }], 'ru', 'kk');
    expect(back?.content).toContain('Write natural, fluent Kazakh (Cyrillic), not word-for-word.');
  });

  it('глоссарий — блок «Use these translations for terms:» в конце системного промпта', () => {
    const [system] = buildGeneralMessages([{ id: 1, text: 'API' }], 'en', 'ru', undefined, [
      { source: 'API', target: 'АПИ' },
      { source: 'pod', target: 'под' },
    ]);
    expect(system?.content.endsWith('No explanations, notes or text outside the JSON.\nUse these translations for terms:\nAPI → АПИ\npod → под')).toBe(
      true,
    );
  });

  it('/no_think добавляется, если передан', () => {
    const [, user] = buildGeneralMessages([{ id: 1, text: 'Hi' }], 'en', 'ru', '/no_think');
    expect(user?.content).toBe('{"items":[{"id":1,"text":"Hi"}]}\n/no_think');
  });
});
