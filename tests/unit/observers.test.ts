// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectBlocks, isExcluded } from '../../src/content/collector';
import { DomWatcher, analyzeMutations } from '../../src/content/observers';
import { ID_ATTR } from '../../src/content/renderer';

/** Блок — элемент с data-lmt-id (в content.ts дополнительно сверяется с Renderer). */
const blockOf = (el: Element) => el.closest(`[${ID_ATTR}]`);

/** Записи MutationObserver после изменений fn. */
async function recordsOf(fn: () => void): Promise<MutationRecord[]> {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((r) => records.push(...r));
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  fn();
  await Promise.resolve();
  records.push(...observer.takeRecords());
  observer.disconnect();
  return records;
}

beforeEach(() => {
  document.body.innerHTML = `
    <div id="feed"><article><p ${ID_ATTR}="1" id="old">Old post</p></article></div>
    <pre id="code"></pre>`;
});

describe('analyzeMutations', () => {
  it('новый элемент ленты — корень для поиска блоков', async () => {
    const records = await recordsOf(() => {
      const post = document.createElement('article');
      post.innerHTML = '<p>New post</p>'; // фикстура теста
      document.querySelector('#feed')!.append(post);
    });
    const { roots, changed } = analyzeMutations(records, blockOf, isExcluded);
    expect(changed.size).toBe(0);
    expect(roots.map((r) => r.outerHTML)).toEqual(['<article><p>New post</p></article>']);
  });

  it('изменение внутри взятого блока — блок изменён', async () => {
    const old = document.querySelector('#old')!;
    const records = await recordsOf(() => (old.textContent = 'Edited post'));
    const { roots, changed } = analyzeMutations(records, blockOf, isExcluded);
    expect([...changed]).toEqual([old]);
    expect(roots).toEqual([]);
  });

  it('вложенные и удалённые элементы не дают лишних корней; код пропускается', async () => {
    const records = await recordsOf(() => {
      const outer = document.createElement('section');
      const inner = document.createElement('p');
      inner.textContent = 'Inner';
      document.body.append(outer);
      outer.append(inner); // добавлен внутрь уже добавленного
      const gone = document.createElement('p');
      document.body.append(gone);
      gone.remove();
      const span = document.createElement('span');
      span.textContent = 'code';
      document.querySelector('#code')!.append(span);
    });
    const { roots } = analyzeMutations(records, blockOf, isExcluded);
    expect(roots.map((r) => r.localName)).toEqual(['section']);
  });

  it('текст добавлен в существующий элемент — корень этот элемент', async () => {
    const records = await recordsOf(() => document.querySelector('#feed')!.append(document.createTextNode('Loose text')));
    const { roots } = analyzeMutations(records, blockOf, isExcluded);
    expect(roots.map((r) => r.id)).toEqual(['feed']);
  });
});

describe('collectBlocks с includeRoot', () => {
  it('корень сам может быть блоком', () => {
    const p = document.createElement('p');
    p.textContent = 'Fresh paragraph';
    document.body.append(p);
    expect(collectBlocks(p, { targetLang: 'ru' })).toEqual([]);
    expect(collectBlocks(p, { targetLang: 'ru', includeRoot: true }).map((b) => b.el)).toEqual([p]);
  });

  it('уже взятый корень не берётся повторно', () => {
    const old = document.querySelector<HTMLElement>('#old')!;
    expect(collectBlocks(old, { targetLang: 'ru', includeRoot: true })).toEqual([]);
  });
});

describe('DomWatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('отдаёт изменения пачкой через 300 мс, свои изменения (quiet) отбрасывает', async () => {
    const onChange = vi.fn();
    const watcher = new DomWatcher(document.body, onChange);
    watcher.start();

    const sitePost = document.createElement('p');
    sitePost.textContent = 'From site';
    document.body.append(sitePost); // запись сайта ещё не доставлена…
    watcher.quiet(() => document.querySelector('#old')!.replaceChildren('Перевод')); // …и не должна потеряться
    await Promise.resolve();

    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(onChange).toHaveBeenCalledTimes(1);
    const records = onChange.mock.calls[0]![0] as MutationRecord[];
    expect(records.flatMap((r) => [...r.addedNodes])).toEqual([sitePost]);
    watcher.stop();
  });

  it('после stop изменения не приходят', async () => {
    const onChange = vi.fn();
    const watcher = new DomWatcher(document.body, onChange);
    watcher.start();
    watcher.stop();
    document.body.append(document.createElement('p'));
    await Promise.resolve();
    vi.advanceTimersByTime(1000);
    expect(onChange).not.toHaveBeenCalled();
  });
});
