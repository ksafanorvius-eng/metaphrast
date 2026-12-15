/**
 * Встроенный глоссарий «ИИ и разработка» (ROADMAP шаг 8): курсы по ИИ (academy.claude.com), документация,
 * статьи. Замер шага 8: без него одни и те же термины переводятся по-разному в соседних абзацах
 * («партнёр по размышлениям» / «для размышлений», «хук» / «крючок»), а Claude становится «Клодом».
 *
 * Термины ищутся без учёта регистра и целыми словами (glossary.findTerms), поэтому множественное число —
 * отдельная строка. Сюда не входят слова, у которых вне ИИ другое значение и которые модель и так
 * переводит верно (commit как глагол, branch, issue, terminal).
 * Глоссарий пользователя и сайта важнее встроенного: при совпадении термина побеждают они.
 */
import { cleanGlossary, type GlossaryEntry } from './glossary';

export const AI_PRESET_TITLE = 'ИИ и разработка';

/** Названия, которые не переводятся. */
const KEEP: readonly string[] = [
  'Claude', 'Anthropic', 'Claude.ai', 'Claude Code', 'Claude Desktop', 'Claude Cowork', 'Claude Tag',
  'Claude Design', 'Claude Platform', 'Claude Academy', 'Claude API', 'Claude for Microsoft 365',
  'Claude 101', 'Claude Code 101', 'Claude Platform 101', 'Claude Code in Action', 'Messages API',
  'AI Fluency', 'Model Context Protocol', 'MCP', 'CLAUDE.md', 'Opus', 'Sonnet', 'Haiku', 'LLM', 'RAG',
];

/** Термин → перевод (английский → русский). */
const EN_RU: ReadonlyArray<readonly [string, string]> = [
  // Модели и промпты
  ['prompt', 'промпт'],
  ['prompts', 'промпты'],
  ['system prompt', 'системный промпт'],
  ['prompt engineering', 'промпт-инжиниринг'],
  ['prompt injection', 'промпт-инъекция'],
  ['jailbreak', 'джейлбрейк'],
  ['token', 'токен'],
  ['tokens', 'токены'],
  ['context window', 'контекстное окно'],
  ['large language model', 'большая языковая модель'],
  ['large language models', 'большие языковые модели'],
  ['hallucination', 'галлюцинация'],
  ['hallucinations', 'галлюцинации'],
  ['fine-tuning', 'дообучение'],
  ['embedding', 'эмбеддинг'],
  ['embeddings', 'эмбеддинги'],
  ['chain of thought', 'цепочка рассуждений'],
  ['extended thinking', 'расширенное мышление'],
  ['Constitutional AI', 'Конституционный ИИ'],
  ['chatbot', 'чат-бот'],
  ['AI assistant', 'ИИ-ассистент'],
  ['thinking partner', 'партнёр по размышлениям'],
  // Агенты и инструменты
  ['agent', 'агент'],
  ['agents', 'агенты'],
  ['agentic', 'агентный'],
  ['subagent', 'субагент'],
  ['subagents', 'субагенты'],
  ['tool use', 'использование инструментов'],
  ['tool call', 'вызов инструмента'],
  ['tool calls', 'вызовы инструментов'],
  ['MCP server', 'MCP-сервер'],
  ['MCP servers', 'MCP-серверы'],
  ['skill', 'навык'],
  ['skills', 'навыки'],
  ['connector', 'коннектор'],
  ['connectors', 'коннекторы'],
  ['plugin', 'плагин'],
  ['plugins', 'плагины'],
  ['artifact', 'артефакт'],
  ['artifacts', 'артефакты'],
  ['hook', 'хук'],
  ['hooks', 'хуки'],
  ['slash command', 'слеш-команда'],
  ['slash commands', 'слеш-команды'],
  ['sandbox', 'песочница'],
  ['knowledge base', 'база знаний'],
  ['Enterprise Search', 'корпоративный поиск'],
  ['search box', 'строка поиска'],
  ['search bar', 'строка поиска'],
  ['use case', 'сценарий использования'],
  ['use cases', 'сценарии использования'],
  ['workflow', 'рабочий процесс'],
  ['workflows', 'рабочие процессы'],
  // Разработка
  ['pull request', 'пул-реквест'],
  ['pull requests', 'пул-реквесты'],
  ['commits', 'коммиты'],
  ['commit message', 'сообщение коммита'],
  ['repository', 'репозиторий'],
  ['repositories', 'репозитории'],
  ['repo', 'репозиторий'],
  ['codebase', 'кодовая база'],
  ['API key', 'API-ключ'],
  ['API keys', 'API-ключи'],
  ['endpoint', 'эндпоинт'],
  ['endpoints', 'эндпоинты'],
  ['rate limit', 'лимит запросов'],
  ['rate limits', 'лимиты запросов'],
];

/** Встроенный глоссарий для языка перевода; для других языков, кроме русского, его пока нет. */
export function presetGlossary(targetLang: string): GlossaryEntry[] {
  if (targetLang !== 'ru') return [];
  return cleanGlossary([...KEEP.map((name) => ({ source: name, target: name })), ...EN_RU.map(([source, target]) => ({ source, target }))]);
}

/**
 * Глоссарий для перевода: встроенный (если включён) + пользователя. При совпадении термина
 * побеждает пользователь: его строки идут последними (cleanGlossary оставляет последнюю пару).
 */
export function withPreset(user: readonly GlossaryEntry[], targetLang: string | null): GlossaryEntry[] {
  if (!targetLang) return cleanGlossary(user);
  return cleanGlossary([...presetGlossary(targetLang), ...user]);
}
