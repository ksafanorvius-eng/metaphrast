// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { collectBlocks, wrapRun } from '../../src/content/collector';
import { ID_ATTR, PENDING_CLASS, Renderer } from '../../src/content/renderer';
import { segment } from '../../src/content/segmenter';

let p: HTMLParagraphElement;
let link: HTMLAnchorElement;
const originalHtml = 'Read <a href="/docs">the docs</a> before <b>installing</b>.';
const translated = 'Прочитайте <1>документацию</1> перед <2>установкой</2>.';

function setup(r: Renderer): string {
  const id = r.register(p, segment(p));
  r.markPending(id);
  return id;
}

beforeEach(() => {
  document.body.innerHTML = `<p>${originalHtml}</p>`; // фикстура теста
  p = document.querySelector('p')!;
  link = p.querySelector('a')!;
});

describe('Renderer', () => {
  it('register не меняет вид, markPending включает анимацию', () => {
    const r = new Renderer();
    const id = r.register(p, segment(p));
    expect(p.getAttribute(ID_ATTR)).toBe(id);
    expect(p.classList.contains(PENDING_CLASS)).toBe(false);
    r.markPending(id);
    expect(p.classList.contains(PENDING_CLASS)).toBe(true);
    expect(r.stats()).toEqual({ total: 1, done: 0, pending: 1, failed: 0 });
  });

  it('перевод с метками сохраняет ссылку и жирный', () => {
    const r = new Renderer();
    const id = setup(r);
    r.applyTranslation(id, translated);
    expect(p.innerHTML).toBe('Прочитайте <a href="/docs">документацию</a> перед <b>установкой</b>.');
    expect(p.querySelector('a')).toBe(link);
    expect(p.classList.contains(PENDING_CLASS)).toBe(false);
    expect(r.stats().done).toBe(1);
  });

  it('«Показать оригинал» возвращает те же узлы, повторное включение — перевод из памяти', () => {
    const r = new Renderer();
    const id = setup(r);
    r.applyTranslation(id, translated);
    r.showOriginal();
    expect(p.innerHTML).toBe(originalHtml);
    expect(p.querySelector('a')).toBe(link);
    expect(link.textContent).toBe('the docs');
    expect(r.showingOriginal).toBe(true);
    r.showTranslation();
    expect(p.innerHTML).toBe('Прочитайте <a href="/docs">документацию</a> перед <b>установкой</b>.');
  });

  it('перевод, пришедший во время показа оригинала, сохраняется, но не показывается', () => {
    const r = new Renderer();
    const id = setup(r);
    r.showOriginal();
    r.applyTranslation(id, translated);
    expect(p.innerHTML).toBe(originalHtml);
    r.showTranslation();
    expect(p.textContent).toBe('Прочитайте документацию перед установкой.');
  });

  it('сломанные метки → простой текст и запись в лог', () => {
    const r = new Renderer();
    const id = setup(r);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    r.applyTranslation(id, 'Прочитайте документацию перед <2>установкой</2>.');
    expect(info).toHaveBeenCalledOnce();
    info.mockRestore();
    expect(p.innerHTML).toBe('Прочитайте документацию перед установкой.');
    r.showOriginal();
    expect(p.innerHTML).toBe(originalHtml);
  });

  it('plain = true от service worker — простой текст без проверки', () => {
    const r = new Renderer();
    const id = setup(r);
    r.applyTranslation(id, 'Простой текст', true);
    expect(p.innerHTML).toBe('Простой текст');
  });

  it('HTML из ответа модели вставляется как текст', () => {
    const r = new Renderer();
    const id = setup(r);
    r.applyTranslation(id, 'Прочитайте <1><img src=x onerror="alert(1)"></1> перед <2>установкой</2>.');
    expect(p.querySelector('img')).toBeNull();
    expect(p.querySelector('a')!.textContent).toBe('<img src=x onerror="alert(1)">');
  });

  it('markFailed снимает ожидание, unsentIds отдаёт неудачные', () => {
    const r = new Renderer();
    const id = setup(r);
    r.markFailed(id);
    expect(p.classList.contains(PENDING_CLASS)).toBe(false);
    expect(r.stats()).toEqual({ total: 1, done: 0, pending: 0, failed: 1 });
    expect(r.unsentIds()).toEqual([id]);
    expect(p.innerHTML).toBe(originalHtml);
  });

  it('markQueued после «Стоп»: блок не ждёт перевода, но снова в списке на отправку', () => {
    const r = new Renderer();
    const id = setup(r);
    r.markQueued(id);
    expect(p.classList.contains(PENDING_CLASS)).toBe(false);
    expect(r.stats()).toEqual({ total: 1, done: 0, pending: 0, failed: 0 });
    expect(r.unsentIds()).toEqual([id]);
    r.applyTranslation(id, translated); // поздний ответ, уже пришедший из кэша
    expect(r.unsentIds()).toEqual([]);
  });

  it('повторный перевод того же блока перезаписывает прежний', () => {
    const r = new Renderer();
    const id = setup(r);
    r.applyTranslation(id, 'Черновик <1>а</1> <2>б</2>');
    r.applyTranslation(id, translated);
    expect(p.innerHTML).toBe('Прочитайте <a href="/docs">документацию</a> перед <b>установкой</b>.');
    r.showOriginal();
    expect(p.innerHTML).toBe(originalHtml);
  });

  it('прогон в смешанной ячейке: перевод, оригинал без обёртки, снова перевод', () => {
    const cellHtml = 'Number with <a href="/p">53 bits</a> of precision.<p>Second paragraph.</p>';
    document.body.innerHTML = `<table><tr><td>${cellHtml}</td></tr></table>`;
    const td = document.querySelector('td')!;
    const cellLink = td.querySelector('a')!;
    const [runBlock] = collectBlocks(document.body, { targetLang: 'ru' });
    const wrapper = wrapRun(runBlock!.run!);
    const r = new Renderer();
    const id = r.register(wrapper, segment(wrapper));
    r.markPending(id);
    r.applyTranslation(id, 'Число с точностью <1>53 бита</1>.');
    expect(td.innerHTML).toBe(
      '<span data-lmt-run="" data-lmt-id="1">Число с точностью <a href="/p">53 бита</a>.</span><p>Second paragraph.</p>',
    );

    r.showOriginal();
    expect(td.innerHTML).toBe(cellHtml); // обёртки нет — DOM в точности исходный
    expect(td.querySelector('a')).toBe(cellLink);

    r.showTranslation();
    expect(td.querySelector('span[data-lmt-run]')!.textContent).toBe('Число с точностью 53 бита.');

    r.reset();
    expect(td.innerHTML).toBe(cellHtml);
  });

  it('reset полностью возвращает страницу', () => {
    const r = new Renderer();
    const id = setup(r);
    r.applyTranslation(id, translated);
    r.reset();
    expect(p.innerHTML).toBe(originalHtml);
    expect(p.hasAttribute(ID_ATTR)).toBe(false);
    expect(r.stats().total).toBe(0);
  });
});

describe('Renderer: оригинал у названий кнопок (ROADMAP шаг 8)', () => {
  beforeEach(() => {
    document.body.innerHTML = '<p>Then click <b>Update</b> to save.</p>'; // фикстура теста
    p = document.querySelector('p')!;
  });

  it('по умолчанию выключено; включение и выключение перерисовывают перевод', () => {
    const r = new Renderer();
    const id = setup(r);
    r.applyTranslation(id, 'Затем нажмите <1>Обновить</1>, чтобы сохранить.');
    expect(p.textContent).toBe('Затем нажмите Обновить, чтобы сохранить.');
    r.setLabelHints(true);
    expect(p.textContent).toBe('Затем нажмите Обновить (Update), чтобы сохранить.');
    r.setLabelHints(false);
    expect(p.querySelector('.lmt-hint')).toBeNull();
  });

  it('«оригинал + перевод»: подсказка только в переводе, оригинал не тронут', () => {
    const r = new Renderer();
    r.setLabelHints(true);
    r.setMode('dual');
    const id = setup(r);
    r.applyTranslation(id, 'Затем нажмите <1>Обновить</1>, чтобы сохранить.');
    expect(p.textContent).toBe('Then click Update to save.');
    expect(p.nextElementSibling!.textContent).toBe('Затем нажмите Обновить (Update), чтобы сохранить.');
  });

  it('«Показать оригинал» возвращает разметку в точности', () => {
    const before = p.innerHTML;
    const r = new Renderer();
    r.setLabelHints(true);
    const id = setup(r);
    r.applyTranslation(id, 'Затем нажмите <1>Обновить</1>, чтобы сохранить.');
    r.showOriginal();
    expect(p.innerHTML).toBe(before);
  });
});
