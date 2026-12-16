/**
 * @metaphrast/core — движок перевода без Chrome и DOM: клиент к OpenAI-совместимому серверу
 * (LM Studio, Ollama, llama.cpp), профили моделей и промпты, пачки, метки и проверка ответа,
 * глоссарий, кэш, очередь. Работает в service worker, content script и Node 18+.
 */
export * from './assistant';
export * from './batcher';
export * from './cache';
export * from './context';
export * from './glossary';
export * from './glossary-presets';
export * from './lang';
export * from './llm-client';
export * from './markers';
export * from './profiles';
export * from './prompts';
export * from './queue';
export * from './server';
export * from './styles';
export * from './subtitles';
export * from './terms';
export * from './translator';
export * from './types';
export * from './learn-dict';
export * from './learn-deinflect';
export * from './learn-japanese';
export * from './learn-chinese';
export * from './learn-word';
export * from './learn-anki';
