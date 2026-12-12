import { describe, expect, it } from 'vitest';
import { resolveProfile } from '../../src/shared/profiles';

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
  });
  it('параметры Hy-MT3 7B — из README', () => {
    expect(resolveProfile('hy-mt3-7b').params).toEqual({
      temperature: 0.7,
      top_p: 0.6,
      top_k: 20,
      repeat_penalty: 1.05,
      max_tokens: 4096,
    });
  });
});
