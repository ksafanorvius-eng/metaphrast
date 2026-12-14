// @vitest-environment jsdom
/** Подгонка высоты блоков под длинный перевод: что меняется и как возвращается. */
import { afterEach, describe, expect, it } from 'vitest';
import { HeightFixer } from '../../src/content/height-fixer';

/** Раскладки в jsdom нет: высоту содержимого и блока задаём сами. */
function geometry(el: HTMLElement, content: number, box: number): void {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => content });
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => box });
}

afterEach(() => document.body.replaceChildren());

describe('подгонка высоты', () => {
  it('переполненный блок и переполненный контейнер; возврат — как было, вплоть до атрибута style', () => {
    document.body.innerHTML = '<ul id="ul" style="color: red; height: 100px !important"><li id="a">a</li><li id="b">b</li></ul>';
    const ul = document.getElementById('ul')!;
    const a = document.getElementById('a')!;
    const b = document.getElementById('b')!;
    geometry(a, 52, 26);
    geometry(b, 26, 26);
    geometry(ul, 130, 100);
    const fixer = new HeightFixer();
    fixer.fit(a);
    fixer.fit(b);
    fixer.flush();
    expect(a.getAttribute('style')).toBe('height: auto !important; max-height: none !important; min-height: 26px !important;');
    expect(b.hasAttribute('style')).toBe(false);
    expect(ul.style.getPropertyValue('height')).toBe('auto');
    expect(fixer.size).toBe(2);

    fixer.restore(a);
    expect(a.hasAttribute('style')).toBe(false);
    // Контейнер нашёлся и при проверке b — он вернётся, когда оригинал показан у обоих.
    expect(ul.style.getPropertyValue('height')).toBe('auto');
    fixer.restore(b);
    expect(ul.style.getPropertyValue('height')).toBe('100px');
    expect(ul.style.getPropertyPriority('height')).toBe('important');
    expect(ul.style.getPropertyValue('color')).toBe('red');
    expect(fixer.size).toBe(0);
  });

  it('общий контейнер возвращается, когда показан оригинал у всех его блоков', () => {
    document.body.innerHTML = '<ul id="ul"><li id="a">a</li><li id="b">b</li></ul>';
    const ul = document.getElementById('ul')!;
    const [a, b] = [document.getElementById('a')!, document.getElementById('b')!];
    geometry(a, 26, 26);
    geometry(b, 26, 26);
    geometry(ul, 130, 100);
    const fixer = new HeightFixer();
    fixer.fit(a);
    fixer.fit(b);
    fixer.flush();
    fixer.restore(a);
    expect(ul.style.getPropertyValue('height')).toBe('auto');
    fixer.restore(b);
    expect(ul.hasAttribute('style')).toBe(false);
  });

  it('блок, который сайт обрезает сам, не трогается — и выше него тоже', () => {
    document.body.innerHTML = '<div id="outer"><p id="p" style="overflow: hidden">long</p></div>';
    const p = document.getElementById('p')!;
    const outer = document.getElementById('outer')!;
    geometry(p, 52, 26);
    geometry(outer, 60, 26);
    const fixer = new HeightFixer();
    fixer.fit(p);
    fixer.flush();
    expect(p.getAttribute('style')).toBe('overflow: hidden');
    expect(outer.hasAttribute('style')).toBe(false);
  });

  it('проверка отложена до следующего кадра; возврат до неё — проверки не будет', async () => {
    document.body.innerHTML = '<p id="p">x</p>';
    const p = document.getElementById('p')!;
    geometry(p, 52, 26);
    const fixer = new HeightFixer();
    fixer.fit(p);
    expect(p.hasAttribute('style')).toBe(false);
    fixer.restore(p);
    await new Promise((r) => setTimeout(r, 20));
    expect(p.hasAttribute('style')).toBe(false);
  });
});
