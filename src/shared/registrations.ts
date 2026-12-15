/**
 * Какие скрипты расширение регистрирует для загрузки на страницах заранее (ROADMAP шаги 4 и 5).
 * Чистая логика без chrome.*: service worker сверяет с ней то, что зарегистрировано.
 * - content.js — для перевода при наведении (все сайты или только localhost без доступа ко всем сайтам)
 *   и для автоперевода субтитров YouTube;
 * - youtube-hook.js — перехват субтитров в MAIN world YouTube с document_start: иначе первый запрос
 *   плеера к субтитрам прошёл бы раньше перехвата.
 * - те же два скрипта во встроенных плеерах YouTube (iframe на чужих сайтах, ROADMAP шаг 8): курсы
 *   academy.claude.com встраивают видео с youtube-nocookie.com. Встроенный плеер — фрейм, поэтому allFrames.
 */

export const CONTENT_SCRIPT_ID = 'lmt-content';
export const YOUTUBE_HOOK_ID = 'lmt-youtube-hook';
export const LOCAL_MATCHES = ['http://localhost/*', 'http://127.0.0.1/*'];
export const ALL_MATCHES = ['http://*/*', 'https://*/*'];
export const YOUTUBE_MATCHES = ['https://www.youtube.com/*', 'https://m.youtube.com/*'];
export const EMBED_CONTENT_ID = 'lmt-content-embed';
export const EMBED_HOOK_ID = 'lmt-youtube-hook-embed';
/** Адреса встроенного плеера YouTube. */
export const EMBED_MATCHES = ['https://www.youtube-nocookie.com/embed/*', 'https://www.youtube.com/embed/*'];
/** Доступ, который нужен для встроенного плеера сверх youtube.com. */
export const EMBED_ORIGINS = ['https://www.youtube-nocookie.com/*'];
/** Всё, что запрашивается для субтитров YouTube: сам YouTube и встроенные плееры. */
export const YOUTUBE_ORIGINS = [...YOUTUBE_MATCHES, ...EMBED_ORIGINS];

export interface RegistrationSettings {
  hoverEnabled: boolean;
  youtubeAuto: boolean;
}

export interface Access {
  /** Доступ ко всем сайтам (<all_urls>). */
  allSites: boolean;
  /** Доступ к youtube.com. */
  youtube: boolean;
  /** Доступ к youtube-nocookie.com (встроенные плееры). Нет поля — нет доступа. */
  embeds?: boolean;
}

export interface PlannedScript {
  id: string;
  matches: string[];
  excludeMatches?: string[];
  js: string[];
  css?: string[];
  runAt: 'document_start' | 'document_idle';
  world?: 'MAIN';
  allFrames?: boolean;
  persistAcrossSessions: boolean;
}

export function plannedScripts(settings: RegistrationSettings, access: Access): PlannedScript[] {
  const youtube = settings.youtubeAuto && (access.youtube || access.allSites);
  // Встроенный плеер — и youtube-nocookie.com, и youtube.com/embed: нужен доступ к обоим.
  const embeds = settings.youtubeAuto && (access.allSites || (access.youtube && access.embeds === true));
  const matches = new Set<string>();
  if (settings.hoverEnabled) for (const m of access.allSites ? ALL_MATCHES : LOCAL_MATCHES) matches.add(m);
  // youtube.com уже входит в https://*/*; отдельно — только когда доступа ко всем сайтам нет.
  if (youtube && !(settings.hoverEnabled && access.allSites)) for (const m of YOUTUBE_MATCHES) matches.add(m);
  const scripts: PlannedScript[] = [];
  if (matches.size > 0) {
    scripts.push({
      id: CONTENT_SCRIPT_ID,
      matches: [...matches],
      // Адрес встроенного плеера, открытый как страница, берёт скрипты из регистрации для плееров.
      ...(embeds ? { excludeMatches: EMBED_MATCHES } : {}),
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
      ...(embeds ? { excludeMatches: ['https://www.youtube.com/embed/*'] } : {}),
      js: ['youtube-hook.js'],
      runAt: 'document_start',
      world: 'MAIN',
      persistAcrossSessions: true,
    });
  }
  if (embeds) {
    scripts.push({
      id: EMBED_CONTENT_ID,
      matches: EMBED_MATCHES,
      js: ['content.js'],
      css: ['content.css'],
      runAt: 'document_idle',
      allFrames: true,
      persistAcrossSessions: true,
    });
    scripts.push({
      id: EMBED_HOOK_ID,
      matches: EMBED_MATCHES,
      js: ['youtube-hook.js'],
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: true,
      persistAcrossSessions: true,
    });
  }
  return scripts;
}
