import { describe, expect, it } from 'vitest';
import { MIN_BATCH_TOKENS, PROFILES, batchTokensLimit, effectiveBatchTokens, resolveProfile } from '../../src/shared/profiles';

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

  it('размер пачки из профиля не больше предела профиля', () => {
    for (const profile of Object.values(PROFILES)) {
      expect(profile.maxBatchTokens).toBeLessThanOrEqual(batchTokensLimit(profile));
    }
  });
});
