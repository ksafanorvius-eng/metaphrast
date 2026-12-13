import { describe, expect, it } from 'vitest';
import { MIN_BATCH_TOKENS, PROFILES, batchTokensLimit, effectiveBatchTokens, resolveProfile } from '../src/profiles';

describe('resolveProfile', () => {
  it('Hy-MT3 7B по имени модели', () => {
    expect(resolveProfile('hy-mt3-7b').id).toBe('hy-mt3-7b');
    expect(resolveProfile('tencent/Hy-MT3-7B-GGUF').id).toBe('hy-mt3-7b');
  });
  it('Hy-MT3 30B-A3B по имени модели', () => {
    expect(resolveProfile('Hy-MT3-30B-A3B-GGUF').id).toBe('hy-mt3-30b');
    expect(resolveProfile('hy-mt3-a3b-q4_k_m').id).toBe('hy-mt3-30b');
  });
  it('остальные модели — general', () => {
    expect(resolveProfile('inceptionai/Llama-3.1-Sherkala-8B-Chat-GGUF').id).toBe('sherkala');
    expect(resolveProfile('sherkala-8b-chat').id).toBe('sherkala');
    expect(resolveProfile('issai/LLama-3.1-KazLLM-1.0-8B-GGUF').id).toBe('kazllm');
    expect(resolveProfile('kaz-llm-8b-q8_0').id).toBe('kazllm');
    expect(resolveProfile('llama-3.1-8b-instruct').id).toBe('general');
    expect(resolveProfile('qwen3.8-27b').id).toBe('general');
    expect(resolveProfile('gemma-3-12b-it').id).toBe('general');
  });
  it('ручной выбор важнее имени', () => {
    expect(resolveProfile('hy-mt3-7b', 'general').id).toBe('general');
    expect(resolveProfile('gemma-3-12b-it', 'hy-mt3-30b').id).toBe('hy-mt3-30b');
    expect(resolveProfile('hy-mt3-7b', '').id).toBe('hy-mt3-7b');
    expect(resolveProfile('hy-mt3-1.8b').id).toBe('hy-mt3-7b');
  });
  it('параметры Hy-MT3 7B — из README, temperature — по замерам этапа 5', () => {
    expect(resolveProfile('hy-mt3-7b').params).toEqual({
      temperature: 0.2,
      top_p: 0.6,
      top_k: 20,
      repeat_penalty: 1.05,
      max_tokens: 4096,
    });
  });
});

describe('effectiveBatchTokens', () => {
  const hy = PROFILES['hy-mt3-7b'];

  it('0 — размер из профиля', () => {
    expect(effectiveBatchTokens(hy, 0)).toBe(hy.maxBatchTokens);
  });

  it('значение из настроек ограничено снизу и контекстом модели сверху', () => {
    expect(effectiveBatchTokens(hy, 800)).toBe(800);
    expect(effectiveBatchTokens(hy, 50)).toBe(MIN_BATCH_TOKENS);
    expect(effectiveBatchTokens(hy, 100_000)).toBe(batchTokensLimit(hy));
    expect(batchTokensLimit(hy)).toBeLessThan(hy.contextLimit / 2);
  });

  it('при параллельных запросах предел меньше: контекст делится между ними', () => {
    expect([1, 2, 3, 4].map((c) => batchTokensLimit(hy, c))).toEqual([1200, 1000, 600, 500]);
    expect(effectiveBatchTokens(hy, 0, 4)).toBe(500);
    expect(effectiveBatchTokens(hy, 300, 4)).toBe(300);
    // Четыре запроса (текст + перевод) укладываются в контекст.
    expect(4 * batchTokensLimit(hy, 4) * 3.6).toBeLessThanOrEqual(hy.contextLimit);
  });

  it('казахские профили: JSON, контекст 8192, пачка 1200', () => {
    for (const id of ['sherkala', 'kazllm'] as const) {
      const p = PROFILES[id];
      expect(p.mode).toBe('json');
      expect(p.contextLimit).toBe(8192);
      expect(effectiveBatchTokens(p, 0)).toBe(1200);
    }
  });

  it('свой коэффициент «выход/вход» у профиля уменьшает пачку', () => {
    const base = PROFILES.sherkala;
    expect(batchTokensLimit({ ...base, outputPerInputToken: 4 })).toBeLessThan(batchTokensLimit(base));
  });

  it('размер пачки из профиля не больше предела профиля', () => {
    for (const profile of Object.values(PROFILES)) {
      expect(profile.maxBatchTokens).toBeLessThanOrEqual(batchTokensLimit(profile));
    }
  });
});

describe('предел пачки с местом под контекст (ROADMAP шаг 3)', () => {
  const hy = PROFILES['hy-mt3-7b'];

  it('контекст 300 токенов уменьшает предел только там, где его ограничивает контекст модели', () => {
    expect([1, 2, 3, 4].map((c) => batchTokensLimit(hy, c, 300))).toEqual([1200, 900, 500, 400]);
    expect(effectiveBatchTokens(hy, 0, 2, 300)).toBe(900);
  });

  it('без резерва — прежние числа', () => {
    expect([1, 2, 3, 4].map((c) => batchTokensLimit(hy, c, 0))).toEqual([1200, 1000, 600, 500]);
  });

  it('с контекстом четыре запроса тоже укладываются в контекст модели', () => {
    expect(4 * (batchTokensLimit(hy, 4, 300) * 3.6 + 300)).toBeLessThanOrEqual(hy.contextLimit);
  });
});
