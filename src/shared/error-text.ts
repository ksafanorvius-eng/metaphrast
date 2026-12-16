/**
 * Текст ошибки сервера модели на языке интерфейса (ROADMAP шаг 11): по коду и параметрам LlmError ядра,
 * с подсказкой для своего сервера (LM Studio, Ollama, llama.cpp).
 */
import type { LlmError, ServerKind } from '@metaphrast/core';
import { t } from './i18n';

/** Название сервера для текста: «Ollama», «llama.cpp», «LM Studio» или «Сервер». */
export function serverLabel(kind: ServerKind): string {
  if (kind === 'lmstudio') return 'LM Studio';
  if (kind === 'ollama') return 'Ollama';
  if (kind === 'llamacpp') return 'llama.cpp';
  return t('e_server_other');
}

const str = (value: string | number | undefined): string => (value === undefined ? '' : String(value));

export function llmErrorText(err: LlmError, kind: ServerKind, baseUrl: string, extensionOrigin = ''): string {
  const [p0, p1] = err.params;
  switch (err.code) {
    case 'network': {
      const url = str(p0) || baseUrl;
      if (kind === 'lmstudio') return t('e_network_lmstudio', url);
      if (kind === 'ollama') return t('e_network_ollama', url);
      if (kind === 'llamacpp') return t('e_network_llamacpp', url);
      return t('e_network_other', url);
    }
    case 'timeout':
      return t('e_timeout', str(p0) || baseUrl, Number(p1) || 0);
    case 'context': {
      const hint =
        kind === 'lmstudio'
          ? t('e_context_lmstudio')
          : kind === 'ollama'
            ? t('e_context_ollama')
            : kind === 'llamacpp'
              ? t('e_context_llamacpp')
              : t('e_context_other');
      return p0 ? `${hint} (${str(p0)})` : hint;
    }
    case 'http':
      if (kind === 'ollama' && err.status === 403 && extensionOrigin) return t('e_ollama_origins', extensionOrigin);
      return t('e_http', str(p0) || str(err.status), str(p1));
    case 'no-models':
      if (kind === 'lmstudio') return t('e_no_models_lmstudio');
      if (kind === 'ollama') return t('e_no_models_ollama');
      return t('e_no_models', serverLabel(kind));
    case 'bad-json':
      return t('e_bad_json');
    case 'bad-api':
      return t('e_bad_api');
    case 'bad-chat-response':
      return t('e_bad_chat_response');
    case 'no-content':
      return t('e_no_content');
    case 'empty-translation':
      return t('e_empty_translation');
    case 'missing-blocks':
      return t('e_missing_blocks', Number(p0) || 0, Number(p1) || 0);
    case 'bad-url':
      return t('o_bad_url');
    case 'aborted':
      return p0 === 'stopped' ? t('e_stopped') : t('e_aborted');
    default:
      return err.message;
  }
}
