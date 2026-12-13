import { describe, expect, it, vi } from 'vitest';
import { estimateTokens } from '../src/lang';
import { PROFILES } from '../src/profiles';
import {
  TERMS_MAX_ANSWER_TOKENS,
  extractTerms,
  filterTerms,
  mergeTerms,
  parseTerms,
  termsChunks,
  termsSourceText,
  type TermsContext,
} from '../src/terms';

describe('termsSourceText', () => {
  it('абзацы без меток по строкам, пустые пропускаются', () => {
    expect(termsSourceText(['Read <1>the docs</1>.', '  ', 'Mara  met\nOdren.'])).toBe('Read the docs.\nMara met Odren.');
  });

  it('не больше лимита токенов, с начала страницы', () => {
    const paragraphs = Array.from({ length: 50 }, (_, i) => `Paragraph ${i} about Mara Quill and the harbor of Kestrel Bay.`);
    const text = termsSourceText(paragraphs, 100);
    expect(estimateTokens(text)).toBeLessThanOrEqual(100);
    expect(text.startsWith('Paragraph 0 ')).toBe(true);
  });

  it('первый абзац длиннее лимита — его начало', () => {
    const long = Array.from({ length: 100 }, (_, i) => `Sentence ${i}.`).join(' ');
    const text = termsSourceText([long], 50);
    expect(text.length).toBeGreaterThan(0);
    expect(long.startsWith(text)).toBe(true);
  });
});

describe('termsChunks', () => {
  it('короткий текст — один кусок', () => {
    expect(termsChunks('One.\nTwo.')).toEqual(['One.\nTwo.']);
  });

  it('куски не больше лимита и примерно равные (без крошечного хвоста)', () => {
    const lines = Array.from({ length: 23 }, (_, i) => `Line ${i} tells about Mara and the lighthouse keeper.`);
    const chunks = termsChunks(lines.join('\n'), 100);
    const sizes = chunks.map(estimateTokens);
    expect(sizes.every((s) => s <= 100)).toBe(true);
    expect(Math.min(...sizes)).toBeGreaterThan(Math.max(...sizes) / 2);
    expect(chunks.join('\n')).toBe(lines.join('\n'));
  });
});

describe('parseTerms', () => {
  it('строки «X translates to Y», с нумерацией и запятыми', () => {
    expect(parseTerms('1. Mara Quill translates to Мара Квилл\n- Kestrel Bay, translates to, Кестрел-Бэй.\nПросто текст\n')).toEqual([
      { source: 'Mara Quill', target: 'Мара Квилл' },
      { source: 'Kestrel Bay', target: 'Кестрел-Бэй' },
    ]);
  });

  it('китайская форма и многословные строки: термин — первая часть, перевод — последняя', () => {
    expect(parseTerms('王女士 —— госпожа Ван, 翻译成 госпожа Ван\n北站 翻译成 Северный вокзал')).toEqual([
      { source: '王女士', target: 'госпожа Ван' },
      { source: '北站', target: 'Северный вокзал' },
    ]);
  });

  it('стрелки и тире, кавычки по краям убираются', () => {
    expect(parseTerms('«Silverwake» → «Сильвервейк»\n健太 - Кэнта')).toEqual([
      { source: 'Silverwake', target: 'Сильвервейк' },
      { source: '健太', target: 'Кэнта' },
    ]);
  });

  it('JSON по схеме; target со всей строкой «X translates to Y» тоже понимается', () => {
    expect(
      parseTerms(
        JSON.stringify({
          terms: [
            { source: 'Tobin', target: 'Тобин' },
            { source: 'Odren Vale', target: 'Odren Vale translates to Одрен Вейл' },
            { source: 1, target: 'x' },
          ],
        }),
      ),
    ).toEqual([
      { source: 'Tobin', target: 'Тобин' },
      { source: 'Odren Vale', target: 'Одрен Вейл' },
    ]);
  });

  it('рассуждения <think> отбрасываются', () => {
    expect(parseTerms('<think>Mara translates to x</think>Tobin translates to Тобин')).toEqual([{ source: 'Tobin', target: 'Тобин' }]);
  });
});

describe('mergeTerms', () => {
  it('один термин — самый частый перевод, порядок по первому появлению', () => {
    expect(
      mergeTerms([
        [
          { source: 'Ilsa', target: 'Ильза' },
          { source: 'Tobin', target: 'Тобин' },
        ],
        [{ source: 'ilsa', target: 'Ильса' }],
        [{ source: 'Ilsa', target: 'Ильса' }],
      ]),
    ).toEqual([
      { source: 'Ilsa', target: 'Ильса' },
      { source: 'Tobin', target: 'Тобин' },
    ]);
  });

  it('при равенстве — встреченный первым', () => {
    expect(mergeTerms([[{ source: 'A', target: 'Б' }], [{ source: 'A', target: 'В' }]])).toEqual([{ source: 'A', target: 'Б' }]);
  });
});

describe('filterTerms', () => {
  const text = 'Mara Quill went to Kestrel Bay by boat. The API was down. 私は駅で健太に会った。';

  it('оставляет термины из текста и отбрасывает выдумки', () => {
    expect(
      filterTerms(
        [
          { source: 'Mara Quill', target: 'Мара Квилл' },
          { source: 'John Smith', target: 'Джон Смит' },
          { source: 'Mara', target: 'Мара' },
        ],
        text,
      ),
    ).toEqual([
      { source: 'Mara Quill', target: 'Мара Квилл' },
      { source: 'Mara', target: 'Мара' },
    ]);
  });

  it('отбрасывает «перевод» без изменений, фразы, пустые и известные по глоссарию', () => {
    expect(
      filterTerms(
        [
          { source: 'API', target: 'api' },
          { source: 'Mara Quill went to Kestrel Bay by boat', target: 'Мара Квилл поплыла в Кестрел-Бэй' },
          { source: 'Kestrel Bay', target: '' },
          { source: 'kestrel bay', target: 'Кестрел-Бэй' },
        ],
        text,
        [{ source: 'Kestrel Bay', target: 'залив Кестрел' }],
      ),
    ).toEqual([]);
  });

  it('китайский и японский: один знак — обычное слово, отбрасывается', () => {
    expect(
      filterTerms(
        [
          { source: '私', target: 'я' },
          { source: '健太', target: 'Кэнта' },
        ],
        text,
      ),
    ).toEqual([{ source: '健太', target: 'Кэнта' }]);
  });
});

describe('extractTerms', () => {
  function server(answers: string[]) {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const content = answers[bodies.length - 1] ?? '{"terms":[]}';
      return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { headers: { 'Content-Type': 'application/json' } });
    });
    return { bodies, fetchImpl };
  }

  function ctx(profileId: keyof typeof PROFILES, fetchImpl: typeof fetch): TermsContext {
    return { baseUrl: 'http://x/v1', model: 'm', profile: PROFILES[profileId], sourceLang: 'en', targetLang: 'ru', fetchImpl, retryDelays: [] };
  }

  it('Hy-MT3: Personalization, ответ по JSON-схеме, temperature 0, ограничение ответа', async () => {
    const { bodies, fetchImpl } = server([JSON.stringify({ terms: [{ source: 'Mara', target: 'Мара' }] })]);
    const found = await extractTerms('Mara met Odren.', ctx('hy-mt3-7b', fetchImpl));
    expect(found).toEqual([{ source: 'Mara', target: 'Мара' }]);
    const body = bodies[0]!;
    expect(body).toMatchObject({ temperature: 0, max_tokens: TERMS_MAX_ANSWER_TOKENS, top_p: 0.6 });
    expect(body.response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'terms', strict: true } });
    const messages = body.messages as { role: string; content: string }[];
    expect(messages).toHaveLength(1);
    expect(messages[0]!.content.startsWith('[Source Text]\nMara met Odren.\n\n[Translation Tasks]\n1. ')).toBe(true);
  });

  it('JSON-профиль: системный промпт поиска имён', async () => {
    const { bodies, fetchImpl } = server([JSON.stringify({ terms: [{ source: 'Odren', target: 'Одрен' }] })]);
    const found = await extractTerms('Mara met Odren.', ctx('general', fetchImpl));
    expect(found).toEqual([{ source: 'Odren', target: 'Одрен' }]);
    const messages = bodies[0]!.messages as { role: string; content: string }[];
    expect(messages[0]!.role).toBe('system');
    expect(messages[1]!.content).toBe('Mara met Odren.');
  });

  it('длинный текст — куски по очереди, ход поиска, слияние и фильтр по всему тексту', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => (i === 0 ? 'Mara met Odren.' : `Line ${i} is about the harbor and the ships in it.`));
    const { bodies, fetchImpl } = server([
      'Mara translates to Мара\nGhost translates to Призрак',
      'Mara translates to Мара\nOdren translates to Одрен',
    ]);
    const progress: [number, number][] = [];
    const found = await extractTerms(lines.join('\n'), ctx('hy-mt3-7b', fetchImpl), (done, total) => progress.push([done, total]));
    expect(bodies.length).toBeGreaterThanOrEqual(2);
    expect(progress[0]).toEqual([0, bodies.length]);
    expect(progress.at(-1)).toEqual([bodies.length, bodies.length]);
    expect(found).toEqual([
      { source: 'Mara', target: 'Мара' },
      { source: 'Odren', target: 'Одрен' },
    ]);
  });

  it('известные по глоссарию термины не возвращаются', async () => {
    const { fetchImpl } = server(['Mara translates to Мара\nOdren translates to Одрен']);
    const found = await extractTerms('Mara met Odren.', { ...ctx('hy-mt3-7b', fetchImpl), glossary: [{ source: 'mara', target: 'Мэра' }] });
    expect(found).toEqual([{ source: 'Odren', target: 'Одрен' }]);
  });
});
