/**
 * Какие скрипты расширение регистрирует для загрузки на страницах заранее (ROADMAP шаги 4 и 5).
 * Чистая логика без chrome.*: service worker сверяет с ней то, что зарегистрировано.
 * - content.js — для перевода при наведении (все сайты или только localhost без доступа ко всем сайтам)
 *   и для автоперевода субтитров YouTube;
 * - youtube-hook.js — перехват субтитров в MAIN world YouTube с document_start: иначе первый запрос
 *   плеера к субтитрам прошёл бы раньше перехвата.
 */

export const CONTENT_SCRIPT_ID = 'lmt-content';
export const YOUTUBE_HOOK_ID = 'lmt-youtube-hook';
export const LOCAL_MATCHES = ['http://localhost/*', 'http://127.0.0.1/*'];
export const ALL_MATCHES = ['http://*/*', 'https://*/*'];
export const YOUTUBE_MATCHES = ['https://www.youtube.com/*', 'https://m.youtube.com/*'];

export interface RegistrationSettings {
  hoverEnabled: boolean;
  youtubeAuto: boolean;
}

export interface Access {
  /** Доступ ко всем сайтам (<all_urls>). */
  allSites: boolean;
  /** Доступ к youtube.com. */
  youtube: boolean;
}

export interface PlannedScript {
  id: string;
  matches: string[];
  js: string[];
  css?: string[];
  runAt: 'document_start' | 'document_idle';
  world?: 'MAIN';
  persistAcrossSessions: boolean;
}

export function plannedScripts(settings: RegistrationSettings, access: Access): PlannedScript[] {
  const youtube = settings.youtubeAuto && (access.youtube || access.allSites);
  const matches = new Set<string>();
  if (settings.hoverEnabled) for (const m of access.allSites ? ALL_MATCHES : LOCAL_MATCHES) matches.add(m);
  // youtube.com уже входит в https://*/*; отдельно — только когда доступа ко всем сайтам нет.
  if (youtube && !(settings.hoverEnabled && access.allSites)) for (const m of YOUTUBE_MATCHES) matches.add(m);
  const scripts: PlannedScript[] = [];
  if (matches.size > 0) {
    scripts.push({
      id: CONTENT_SCRIPT_ID,
      matches: [...matches],
      js: ['content.js'],
      css: ['content.css'],
      runAt: 'document_idle',
      persistAcrossSessions: true,
    });
  }
  if (youtube) {
    scripts.push({
      id: YOUTUBE_HOOK_ID,
      matches: YOUTUBE_MATCHES,
      js: ['youtube-hook.js'],
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true,
    });
  }
  return scripts;
}
