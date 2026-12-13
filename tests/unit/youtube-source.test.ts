/** Список дорожек от скрипта перехвата: со страницы принимаются только записи правильного вида. */
import { describe, expect, it } from 'vitest';
import { HOOK_SOURCE, hookTracks, type HookMessage } from '../../src/youtube/protocol';

const message = (tracks: unknown): HookMessage => ({ source: HOOK_SOURCE, type: 'timedtext', url: '/api/timedtext?v=x', body: '', tracks } as HookMessage);

describe('hookTracks', () => {
  it('нет списка — пусто', () => {
    expect(hookTracks(message(undefined))).toEqual([]);
    expect(hookTracks(message('en'))).toEqual([]);
  });

  it('мусор отбрасывается', () => {
    const good = { lang: 'en', kind: 'asr', variant: 'unified' };
    expect(hookTracks(message([good, null, { lang: 5 }, { lang: '', kind: '', variant: '' }, { lang: 'ru', kind: '' }]))).toEqual([good]);
  });
});
