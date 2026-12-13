/**
 * Показ ответа помощника (ROADMAP шаг 6). Ответ модели — недоверенный текст: никакого innerHTML.
 * Из разметки понимаются абзацы (пустая строка), списки («- », «* », «• », «1. »), заголовки «# » и **жирный**;
 * всё остальное, включая HTML-теги в ответе, показывается как текст.
 */

const BULLET = /^\s*[-*•]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;
const HEADING = /^\s*#{1,6}\s+/;

/** Текст с **жирным**: части через textContent, жирное — элементом <strong>. */
export function appendInline(parent: HTMLElement, text: string): void {
  const doc = parent.ownerDocument;
  const parts = text.split(/\*\*(.+?)\*\*/g);
  parts.forEach((part, i) => {
    if (!part) return;
    if (i % 2 === 1) {
      const strong = doc.createElement('strong');
      strong.textContent = part;
      parent.append(strong);
    } else {
      parent.append(doc.createTextNode(part));
    }
  });
}

/** Заменяет содержимое контейнера разобранным ответом. */
export function renderAnswer(container: HTMLElement, text: string): void {
  const doc = container.ownerDocument;
  const out: HTMLElement[] = [];
  let paragraph: string[] = [];
  let list: HTMLElement | null = null;

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    const p = doc.createElement('p');
    paragraph.forEach((line, i) => {
      if (i > 0) p.append(doc.createElement('br'));
      appendInline(p, line);
    });
    out.push(p);
    paragraph = [];
  };

  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    const kind = BULLET.test(line) ? 'ul' : NUMBERED.test(line) ? 'ol' : null;
    if (kind) {
      flushParagraph();
      if (!list || list.localName !== kind) {
        list = doc.createElement(kind);
        out.push(list);
      }
      const li = doc.createElement('li');
      appendInline(li, line.replace(kind === 'ul' ? BULLET : NUMBERED, ''));
      list.append(li);
      continue;
    }
    list = null;
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    if (HEADING.test(line)) {
      flushParagraph();
      const p = doc.createElement('p');
      const strong = doc.createElement('strong');
      strong.textContent = line.replace(HEADING, '').replace(/\*\*/g, '');
      p.append(strong);
      out.push(p);
      continue;
    }
    paragraph.push(line.trim());
  }
  flushParagraph();
  container.replaceChildren(...out);
}
