/** Помощник при чтении (ROADMAP шаг 6): какой текст получает модель и что у неё спрашивается. */
import { describe, expect, it, vi } from 'vitest';
import {
  ANSWER_TOKENS,
  AssistantInputError,
  assistantTextTokens,
  buildAssistantMessages,
  chunkParagraphs,
  keywordStems,
  runAssistant,
  selectForExplain,
  selectForQuestion,
  selectForWho,
  tailWithin,
  textBeforeSelection,
  type Complete,
} from '../src/assistant';
import { estimateTokens } from '../src/lang';
import type { ChatMessage } from '../src/prompts';

/** Абзац примерно на n токенов (английский: ≈4 знака на токен). */
const para = (label: string, tokens = 100) => `${label} ${'lorem ipsum dolor sit amet '.repeat(Math.ceil((tokens * 4) / 27))}`.trim();

function fakeModel(answer = (m: ChatMessage[]) => `ответ ${m.length}`) {
  const calls: { messages: ChatMessage[]; maxTokens: number }[] = [];
  const complete: Complete = vi.fn(async (messages, maxTokens, onText) => {
    calls.push({ messages, maxTokens });
    const text = answer(messages);
    onText?.(text.slice(0, 3));
    onText?.(text);
    return text;
  });
  return { calls, complete };
}

const userText = (m: ChatMessage[]) => m.find((x) => x.role === 'user')!.content;

describe('промпт', () => {
  it('ответ на целевом языке, только по тексту; заголовок и /no_think', () => {
    const messages = buildAssistantMessages('Some text.', 'Answer the question.', 'ru', 'A title', '/no_think');
    expect(messages[0]!.content).toContain('Write the answer in Russian.');
    expect(messages[0]!.content).toContain('If the text does not contain the answer, say so');
    expect(messages[1]!.content).toBe('[Title]\nA title\n\n[Text]\nSome text.\n\n[Task]\nAnswer the question.\nWrite the answer in Russian. /no_think');
  });

  it('доля контекста на запрос: делится между параллельными запросами', () => {
    expect(assistantTextTokens(8192, 1, 'short')).toBe(Math.floor(8192 * 0.9 - ANSWER_TOKENS.short - 300));
    expect(assistantTextTokens(8192, 2, 'detailed')).toBe(Math.floor(8192 * 0.45 - ANSWER_TOKENS.detailed - 300));
    expect(assistantTextTokens(2048, 4, 'detailed')).toBe(500);
  });
});

describe('части текста', () => {
  it('абзацы не разрываются, части не больше предела', () => {
    const paragraphs = Array.from({ length: 10 }, (_, i) => para(`p${i}`, 100));
    const chunks = chunkParagraphs(paragraphs, 350);
    expect(chunks.flat()).toEqual(paragraphs);
    for (const chunk of chunks) expect(chunk.reduce((s, p) => s + estimateTokens(p) + 1, 0)).toBeLessThanOrEqual(350);
  });

  it('абзац длиннее части делится по предложениям', () => {
    const long = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} is here.`).join(' ');
    const chunks = chunkParagraphs([long], 50);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat().join(' ')).toBe(long);
  });

  it('конец текста в пределах', () => {
    const paragraphs = ['a'.repeat(400), 'b'.repeat(400), 'c'.repeat(400)];
    expect(tailWithin(paragraphs, 210)).toEqual([paragraphs[1], paragraphs[2]]);
  });
});

describe('вопрос по тексту', () => {
  const paragraphs = Array.from({ length: 30 }, (_, i) => para(`p${i}`, 200));
  paragraphs[22] = `${para('p22', 150)} The lighthouse keeper Fennick has never missed a night.`;

  it('помещается — весь текст', () => {
    expect(selectForQuestion(paragraphs.slice(0, 3), 'Who is Fennick?', [], 5000)).toEqual(paragraphs.slice(0, 3));
  });

  it('не помещается — части со словами вопроса и видимые; по порядку, пропуски отмечены «…»', () => {
    const picked = selectForQuestion(paragraphs, 'Who is the keeper Fennick?', [5], 1300);
    expect(picked.some((p) => p.includes('Fennick'))).toBe(true);
    expect(picked.some((p) => p.startsWith('p5 '))).toBe(true);
    expect(picked).toContain('…');
    const order = picked.filter((p) => p !== '…').map((p) => Number(/^p(\d+)/.exec(p)![1]));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(picked.filter((p) => p !== '…').reduce((s, p) => s + estimateTokens(p) + 1, 0)).toBeLessThanOrEqual(1300);
  });

  it('основы слов: регистр, склонения, служебные слова', () => {
    expect([...keywordStems('Who is the keeper Fennick? Кто такой Фенник, Фенника?')]).toEqual(['keepe', 'fenni', 'такой', 'фенни']);
  });
});

describe('объяснение и «кто это?»', () => {
  it('объяснение: абзац с фрагментом и соседи, ближние раньше', () => {
    const paragraphs = Array.from({ length: 9 }, (_, i) => para(`p${i}`, 100));
    expect(selectForExplain(paragraphs, 4, 10_000)).toEqual(paragraphs.slice(2, 7));
    expect(selectForExplain(paragraphs, 4, 320)).toEqual(paragraphs.slice(3, 6));
  });

  it('«кто это?»: последние абзацы, первое и поздние упоминания; только переданный текст', () => {
    const paragraphs = Array.from({ length: 40 }, (_, i) => para(`p${i}`, 100));
    paragraphs[3] = 'p3 Harl Bessick was the cart master who worked for Lady Corvane.';
    paragraphs[20] = "p20 Bessick's cart was late again.";
    const picked = selectForWho(paragraphs, 'Bessick', 700);
    expect(picked).toContain(paragraphs[3]);
    expect(picked).toContain(paragraphs[20]);
    expect(picked).toContain(paragraphs[39]);
    expect(picked).toContain('…');
  });
});

describe('текст до выделения', () => {
  it('абзацы до выделения и абзац с ним — до конца выделения', () => {
    const paragraphs = ['a', 'b', 'Here is Bessick. Later he stole oil.', 'd'];
    expect(textBeforeSelection(paragraphs, 2, 'Here is Bessick'.length)).toEqual(['a', 'b', 'Here is Bessick']);
    expect(textBeforeSelection(paragraphs, 2, 0)).toEqual(['a', 'b', 'Here is Bessick. Later he stole oil.']);
    expect(textBeforeSelection(paragraphs, -1, 0)).toEqual(paragraphs);
  });
});

describe('runAssistant', () => {
  const limits = { textTokens: 1000, length: 'short' as const };

  it('вопрос: один запрос, вопрос в задании, ответ по мере генерации', async () => {
    const { calls, complete } = fakeModel();
    const onText = vi.fn();
    const answer = await runAssistant(
      { task: 'question', paragraphs: ['Mara keeps the ledgers.'], question: 'Who keeps the ledgers?', targetLang: 'ru' },
      limits,
      complete,
      { onText },
    );
    expect(answer).toBe('ответ 2');
    expect(calls).toHaveLength(1);
    expect(userText(calls[0]!.messages)).toContain('Question: Who keeps the ledgers?');
    expect(calls[0]!.maxTokens).toBe(ANSWER_TOKENS.short);
    expect(onText).toHaveBeenLastCalledWith('ответ 2');
  });

  it('вопрос к длинному тексту на другом языке: части ищутся по переводу вопроса', async () => {
    const paragraphs = Array.from({ length: 30 }, (_, i) => para(`p${i}`, 200));
    paragraphs[17] = `${para('p17', 150)} The keeper Fennick lit the lamp.`;
    const { calls, complete } = fakeModel();
    const translateQuery = vi.fn(async () => 'Who is Fennick?');
    await runAssistant({ task: 'question', paragraphs, question: 'Кто такой Фенник?', targetLang: 'ru' }, limits, complete, { translateQuery });
    expect(translateQuery).toHaveBeenCalledWith('Кто такой Фенник?');
    expect(userText(calls[0]!.messages)).toContain('The keeper Fennick lit the lamp.');
    expect(userText(calls[0]!.messages)).toContain('Question: Кто такой Фенник?');
  });

  it('вопрос к короткому тексту — без перевода вопроса', async () => {
    const { complete } = fakeModel();
    const translateQuery = vi.fn(async () => 'x');
    await runAssistant({ task: 'question', paragraphs: ['Short.'], question: 'Что?', targetLang: 'ru' }, limits, complete, { translateQuery });
    expect(translateQuery).not.toHaveBeenCalled();
  });

  it('пересказ длинного текста — по частям, затем общий; по мере генерации — только итог', async () => {
    const paragraphs = Array.from({ length: 24 }, (_, i) => para(`p${i}`, 100));
    const { calls, complete } = fakeModel((m) => (userText(m).includes('This is part') ? 'part summary' : 'final summary'));
    const onText = vi.fn();
    const stages: string[] = [];
    const answer = await runAssistant({ task: 'summary', paragraphs, targetLang: 'ru' }, limits, complete, { onText, onStage: (s) => stages.push(s) });
    expect(answer).toBe('final summary');
    const parts = calls.filter((c) => userText(c.messages).includes('This is part'));
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(calls).toHaveLength(parts.length + 1);
    expect(userText(calls.at(-1)!.messages)).toContain('These are summaries of consecutive parts of one text.');
    expect(userText(calls.at(-1)!.messages)).toContain('Part 1: part summary');
    expect(onText.mock.calls.every(([t]) => String(t).startsWith('fin'))).toBe(true);
    expect(stages[0]).toBe(`Читаю текст по частям: 0 из ${parts.length}`);
    expect(stages).toContain(`Читаю текст по частям: ${parts.length} из ${parts.length}`);
    expect(stages.at(-1)).toBe('Пишу пересказ');
  });

  it('части читаются одновременно (сколько разрешено), итог — по порядку текста', async () => {
    const paragraphs = Array.from({ length: 24 }, (_, i) => para(`p${i}`, 100));
    let running = 0;
    let peak = 0;
    const complete: Complete = async (messages) => {
      const text = userText(messages);
      if (!text.includes('This is part')) return 'final';
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return `summary of ${/part (\d+) of/.exec(text)![1]}`;
    };
    const finalText: string[] = [];
    await runAssistant({ task: 'summary', paragraphs, targetLang: 'ru' }, { ...limits, parallel: 2 }, async (m, t, o) => {
      const answer = await complete(m, t, o);
      if (answer === 'final') finalText.push(userText(m));
      return answer;
    });
    expect(peak).toBe(2);
    expect(finalText[0]).toMatch(/Part 1: summary of 1\n\nPart 2: summary of 2\n\nPart 3: summary of 3/);
  });

  it('пересказ короткого текста — один запрос', async () => {
    const { calls, complete } = fakeModel();
    await runAssistant({ task: 'summary', paragraphs: ['One.', 'Two.'], targetLang: 'en' }, limits, complete);
    expect(calls).toHaveLength(1);
    expect(userText(calls[0]!.messages)).toContain('[Text]\nOne.\n\nTwo.');
    expect(userText(calls[0]!.messages)).toContain('Write the answer in English.');
  });

  it('«кто это?»: только переданный текст, предупреждение «не угадывать дальше»', async () => {
    const { calls, complete } = fakeModel();
    await runAssistant({ task: 'who', paragraphs: ['Bessick drove the cart.'], fragment: 'Bessick', targetLang: 'ru' }, limits, complete);
    const text = userText(calls[0]!.messages);
    expect(text).toContain('Who or what is "Bessick"?');
    expect(text).toContain('do not guess what happens later');
    expect(text).toContain('[Text]\nBessick drove the cart.');
  });

  it('объяснение: фрагмент в задании, текст вокруг', async () => {
    const { calls, complete } = fakeModel();
    await runAssistant({ task: 'explain', paragraphs: ['a', 'He kicked the bucket.', 'c'], focus: 1, fragment: 'kicked the bucket', targetLang: 'ru' }, limits, complete);
    expect(userText(calls[0]!.messages)).toContain('Explain the fragment "kicked the bucket"');
    expect(userText(calls[0]!.messages)).toContain('[Text]\na\n\nHe kicked the bucket.\n\nc');
  });

  it('«что тут произошло?»: конец прочитанного', async () => {
    const paragraphs = Array.from({ length: 30 }, (_, i) => para(`p${i}`, 100));
    const { calls, complete } = fakeModel();
    await runAssistant({ task: 'recap', paragraphs, targetLang: 'ru' }, { textTokens: 350, length: 'detailed' }, complete);
    const text = userText(calls[0]!.messages);
    expect(text).toContain('p29 ');
    expect(text).not.toContain('p0 ');
    expect(calls[0]!.maxTokens).toBe(ANSWER_TOKENS.detailed);
  });

  it('нечего спросить — понятная ошибка без запроса', async () => {
    const { calls, complete } = fakeModel();
    await expect(runAssistant({ task: 'explain', paragraphs: ['x'], targetLang: 'ru' }, limits, complete)).rejects.toBeInstanceOf(AssistantInputError);
    await expect(runAssistant({ task: 'question', paragraphs: ['x'], question: ' ', targetLang: 'ru' }, limits, complete)).rejects.toThrow('Напишите вопрос.');
    await expect(runAssistant({ task: 'summary', paragraphs: [' '], targetLang: 'ru' }, limits, complete)).rejects.toThrow('На странице нет текста.');
    expect(calls).toHaveLength(0);
  });
});
