/**
 * Доступ к серверу модели (ROADMAP шаг 11, часть Б).
 *
 * - Ollama отвечает 403 на POST-запросы с заголовком `Origin: chrome-extension://…`, пока пользователь не
 *   впишет расширение в OLLAMA_ORIGINS. Сессионное правило declarativeNetRequest убирает Origin только
 *   у запросов самого расширения и только к адресу сервера из настроек — сайты Ollama по-прежнему не пускает.
 * - Какой это сервер и сколько контекста у модели (probeServer ядра) — с коротким кэшем.
 */
import { guessServerKind, probeServer, type ModelInfo, type ServerInfo, type ServerKind } from '@metaphrast/core';

const LOG = '[Metaphrast]';
const ORIGIN_RULE_ID = 1;
const INFO_CACHE_MS = 15_000;

let ruleFor: string | null = null;
let ruleUpdate: Promise<void> = Promise.resolve();

/** Адрес сервера → начало адреса для urlFilter: «|http://localhost:11434/». */
export function serverOriginFilter(serverUrl: string): string | null {
  try {
    const url = new URL(serverUrl);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return `|${url.origin}/`;
  } catch {
    return null;
  }
}

/** Ставит правило «без Origin» для этого сервера (одно правило — для последнего адреса). */
export function ensureOriginRule(serverUrl: string): Promise<void> {
  const filter = serverOriginFilter(serverUrl);
  if (filter === null || filter === ruleFor) return ruleUpdate;
  ruleFor = filter;
  const dnr = chrome.declarativeNetRequest;
  if (!dnr?.updateSessionRules) return ruleUpdate;
  ruleUpdate = ruleUpdate
    .then(() =>
      dnr.updateSessionRules({
        removeRuleIds: [ORIGIN_RULE_ID],
        addRules: [
          {
            id: ORIGIN_RULE_ID,
            priority: 1,
            action: {
              type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
              requestHeaders: [{ header: 'origin', operation: 'remove' as chrome.declarativeNetRequest.HeaderOperation }],
            },
            condition: {
              urlFilter: filter,
              initiatorDomains: [chrome.runtime.id],
              resourceTypes: ['xmlhttprequest', 'other'] as chrome.declarativeNetRequest.ResourceType[],
            },
          },
        ],
      }),
    )
    .catch((err: unknown) => {
      ruleFor = null;
      console.warn(LOG, 'Правило для запросов к серверу не установлено:', err);
    });
  return ruleUpdate;
}

let infoCache: { key: string; at: number; info: ServerInfo } | null = null;
/** Последний известный вид сервера по адресу — для текста ошибок, когда сервер не отвечает. */
const kinds = new Map<string, ServerKind>();

/** Вид сервера и контекст модели; кэш 15 с, чтобы не спрашивать сервер на каждую пачку. */
export async function serverInfo(
  serverUrl: string,
  model: string,
  models: readonly ModelInfo[],
  fresh = false,
): Promise<ServerInfo> {
  const key = `${serverUrl}\n${model}`;
  if (!fresh && infoCache && infoCache.key === key && Date.now() - infoCache.at < INFO_CACHE_MS) return infoCache.info;
  const info = await probeServer(serverUrl, model, models);
  infoCache = { key, at: Date.now(), info };
  kinds.set(serverUrl, info.kind);
  return info;
}

export function knownServerKind(serverUrl: string): ServerKind {
  return kinds.get(serverUrl) ?? guessServerKind(serverUrl);
}

/** Адрес расширения для OLLAMA_ORIGINS. */
export function extensionOrigin(): string {
  return `chrome-extension://${chrome.runtime.id}`;
}
