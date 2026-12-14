/** Текст с чтениями для карточки слова и панели «Слова» (ROADMAP шаг 7). */
import type { RubySpan } from '@lm-translate/core';

/** Текст с чтениями: <ruby>食<rt>た</rt></ruby>べる — только элементами DOM. */
export function appendRuby(parent: HTMLElement, text: string, spans: readonly RubySpan[]): void {
  let pos = 0;
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    if (span.start < pos || span.end > text.length) continue;
    if (span.start > pos) parent.append(text.slice(pos, span.start));
    const ruby = document.createElement('ruby');
    ruby.append(text.slice(span.start, span.end));
    const rt = document.createElement('rt');
    rt.textContent = span.reading;
    ruby.append(rt);
    parent.append(ruby);
    pos = span.end;
  }
  if (pos < text.length) parent.append(text.slice(pos));
}
