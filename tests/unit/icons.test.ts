// @vitest-environment jsdom
// Иконки интерфейса (ROADMAP шаг 10): строятся элементами SVG, без innerHTML.
import { describe, expect, it } from 'vitest';
import { ICON_NAMES, icon, logoMark } from '../../src/shared/icons';

const SVG_NS = 'http://www.w3.org/2000/svg';

describe('icon', () => {
  it('набор — около 15 иконок, у каждой есть фигуры', () => {
    expect(ICON_NAMES.length).toBeGreaterThanOrEqual(15);
    for (const name of ICON_NAMES) {
      const svg = icon(name);
      expect(svg.namespaceURI, name).toBe(SVG_NS);
      expect(svg.getAttribute('viewBox'), name).toBe('0 0 24 24');
      expect(svg.getAttribute('aria-hidden'), name).toBe('true');
      expect(svg.children.length, name).toBeGreaterThan(0);
      for (const child of svg.children) expect(child.namespaceURI, name).toBe(SVG_NS);
    }
  });

  it('линейная иконка рисуется цветом текста, без заливки', () => {
    const svg = icon('gear');
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(icon('stop').getAttribute('fill')).toBe('currentColor');
  });

  it('каждый вызов — новый элемент', () => {
    expect(icon('x')).not.toBe(icon('x'));
  });
});

describe('logoMark', () => {
  it('меандр и строка под ним', () => {
    const svg = logoMark();
    expect(svg.querySelector('path')?.getAttribute('d')).toBe('M5 15.5V4.5h14v9h-9V8.5h4.5');
    expect(svg.querySelector('rect')).not.toBeNull();
  });
});
