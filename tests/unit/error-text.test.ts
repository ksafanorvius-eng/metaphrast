/**
 * Тексты ошибок сервера модели на языке интерфейса (ROADMAP шаг 11): подсказка для своего сервера,
 * русские тексты — как у ядра.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { LlmError } from '@metaphrast/core';
import { llmErrorText, serverLabel } from '../../src/shared/error-text';
import { setUiLanguage } from '../../src/shared/i18n';

const ORIGIN = 'chrome-extension://abc';
const OLLAMA = 'http://localhost:11434/v1';

afterEach(() => setUiLanguage('ru'));

describe('llmErrorText по-русски', () => {
  it('LM Studio — тексты ядра', () => {
    const network = new LlmError('network', 'LM Studio не отвечает (http://localhost:1234/v1): запустите сервер на вкладке Developer и проверьте адрес в настройках.', undefined, 'network', ['http://localhost:1234/v1']);
    expect(llmErrorText(network, 'lmstudio', 'http://localhost:1234/v1')).toBe(network.message);
    const empty = new LlmError('bad-response', 'Модель вернула пустой перевод.', undefined, 'empty-translation');
    expect(llmErrorText(empty, 'lmstudio', '')).toBe(empty.message);
    const missing = new LlmError('bad-response', 'Модель не вернула перевод для 2 из 5 блоков.', undefined, 'missing-blocks', [2, 5]);
    expect(llmErrorText(missing, 'other', '')).toBe(missing.message);
  });

  it('Ollama: не отвечает, переполнение контекста с ответом сервера, 403 с OLLAMA_ORIGINS, нет моделей', () => {
    expect(llmErrorText(new LlmError('network', '', undefined, 'network', [OLLAMA]), 'ollama', OLLAMA, ORIGIN)).toMatch(/^Ollama не отвечает/);
    const context = llmErrorText(
      new LlmError('context', '', 400, 'context', ['request (6705 tokens) exceeds the available context size (4096 tokens)']),
      'ollama',
      OLLAMA,
      ORIGIN,
    );
    expect(context).toContain('num_ctx 16384');
    expect(context).toContain('OLLAMA_CONTEXT_LENGTH');
    expect(context).toContain('(request (6705 tokens)');
    expect(context).not.toContain('LM Studio');
    expect(llmErrorText(new LlmError('http', '', 403, 'http', ['403 Forbidden', '']), 'ollama', OLLAMA, ORIGIN)).toContain(`OLLAMA_ORIGINS=${ORIGIN}`);
    expect(llmErrorText(new LlmError('no-models', ''), 'ollama', OLLAMA)).toContain('ollama pull');
  });

  it('llama.cpp и другие серверы — без LM Studio', () => {
    const context = new LlmError('context', '', 400, 'context', []);
    expect(llmErrorText(context, 'llamacpp', 'http://localhost:8080/v1')).toContain('-c при запуске llama-server');
    expect(llmErrorText(context, 'other', 'http://host/v1')).not.toContain('LM Studio');
    expect(llmErrorText(new LlmError('network', '', undefined, 'network', ['http://host/v1']), 'other', '')).toMatch(/^Сервер не отвечает \(http:\/\/host\/v1\)/);
    expect(llmErrorText(new LlmError('http', '', 500, 'http', ['500 Internal Server Error', 'boom']), 'other', '')).toBe(
      'Сервер ответил ошибкой 500 Internal Server Error: boom.',
    );
  });

  it('остановка помощника и отмена перевода', () => {
    expect(llmErrorText(new LlmError('aborted', '', undefined, 'aborted', ['stopped']), 'lmstudio', '')).toBe('Остановлено.');
    expect(llmErrorText(new LlmError('aborted', 'Перевод отменён.'), 'lmstudio', '')).toBe('Перевод отменён.');
  });
});

describe('llmErrorText по-английски', () => {
  it('тексты и подсказки — по-английски', () => {
    setUiLanguage('en');
    expect(llmErrorText(new LlmError('network', '', undefined, 'network', [OLLAMA]), 'ollama', OLLAMA)).toBe(
      `Ollama is not responding (${OLLAMA}): start Ollama and check the address in the settings.`,
    );
    expect(llmErrorText(new LlmError('timeout', '', undefined, 'timeout', [OLLAMA, 120]), 'ollama', OLLAMA)).toBe(
      `The server ${OLLAMA} did not respond within 120 s.`,
    );
    expect(llmErrorText(new LlmError('bad-response', '', undefined, 'missing-blocks', [2, 5]), 'lmstudio', '')).toBe(
      'The model did not translate 2 of 5 blocks.',
    );
    expect(llmErrorText(new LlmError('bad-response', '', undefined, 'bad-url'), 'lmstudio', '')).toContain('Invalid server address');
    expect(serverLabel('other')).toBe('The server');
  });
});
