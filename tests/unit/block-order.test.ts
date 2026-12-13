// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { BlockOrder } from '../../src/content/block-order';

function paragraphs(count: number): HTMLElement[] {
  document.body.replaceChildren();
  return Array.from({ length: count }, (_, i) => {
    const p = document.createElement('p');
    p.textContent = `Абзац ${i}`;
    document.body.append(p);
    return p;
  });
}

describe('BlockOrder', () => {
  let order: BlockOrder;
  beforeEach(() => (order = new BlockOrder()));

  it('блоки по порядку документа, даже если добавлены вразнобой', () => {
    const els = paragraphs(5);
    for (const i of [2, 0, 4, 1, 3]) order.add(`b${i}`, els[i]!);
    expect(order.all()).toEqual(['b0', 'b1', 'b2', 'b3', 'b4']);
  });

  it('before: ближайшие блоки перед данным, ближайший — последний', () => {
    const els = paragraphs(5);
    els.forEach((el, i) => order.add(`b${i}`, el));
    expect(order.before('b3', 2)).toEqual(['b1', 'b2']);
    expect(order.before('b1', 5)).toEqual(['b0']);
    expect(order.before('b0', 2)).toEqual([]);
    expect(order.before('нет', 2)).toEqual([]);
  });

  it('блок, найденный позже внутри ленты, встаёт на своё место', () => {
    const els = paragraphs(3);
    els.forEach((el, i) => order.add(`b${i}`, el));
    const inserted = document.createElement('p');
    els[1]!.after(inserted);
    order.add('new', inserted);
    expect(order.all()).toEqual(['b0', 'b1', 'new', 'b2']);
    expect(order.before('b2', 1)).toEqual(['new']);
  });

  it('remove, clear и повторное добавление', () => {
    const els = paragraphs(3);
    els.forEach((el, i) => order.add(`b${i}`, el));
    order.add('b1', els[1]!);
    expect(order.size).toBe(3);
    order.remove('b1');
    expect(order.before('b2', 2)).toEqual(['b0']);
    order.clear();
    expect(order.all()).toEqual([]);
  });
});
