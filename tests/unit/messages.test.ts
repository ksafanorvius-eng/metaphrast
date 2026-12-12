import { describe, expect, it } from 'vitest';
import { isFromExtensionPage } from '../../src/shared/messages';

const ORIGIN = 'chrome-extension://abcdefghijklmnop/';

describe('isFromExtensionPage', () => {
  it('popup и страница настроек (она открыта во вкладке) — свои', () => {
    expect(isFromExtensionPage(`${ORIGIN}popup.html`, ORIGIN)).toBe(true);
    expect(isFromExtensionPage(`${ORIGIN}options.html`, ORIGIN)).toBe(true);
  });
  it('сайты и другие расширения — чужие', () => {
    expect(isFromExtensionPage('https://en.wikipedia.org/wiki/Python', ORIGIN)).toBe(false);
    expect(isFromExtensionPage('chrome-extension://otherextensionid/popup.html', ORIGIN)).toBe(false);
    expect(isFromExtensionPage(undefined, ORIGIN)).toBe(false);
  });
});
