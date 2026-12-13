/**
 * Перевод текста в поле ввода (ROADMAP шаг 4): какое поле в фокусе, что в нём переводить
 * (выделение или всё поле), разбиение на строки и замена переводом так, чтобы Ctrl+Z вернул оригинал.
 * Ответ модели вставляется как текст: execCommand('insertText') или значение поля — без разметки.
 */

/** Типы input, текст которых имеет смысл переводить. */
const TEXT_INPUT_TYPES = new Set(['text', 'search', '']);

export type EditableField =
  | { kind: 'text'; el: HTMLInputElement | HTMLTextAreaElement }
  /** contenteditable: el — корень редактируемой области. */
  | { kind: 'rich'; el: HTMLElement };

/** Элемент в фокусе, включая поля внутри открытых shadowRoot. */
export function deepActiveElement(doc: Document): Element | null {
  let el: Element | null = doc.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/** Поле, текст которого можно перевести; null — не поле, пароль, число, только для чтения. */
export function editableField(el: Element | null): EditableField | null {
  if (!el) return null;
  if (el instanceof HTMLTextAreaElement) return el.readOnly || el.disabled ? null : { kind: 'text', el };
  if (el instanceof HTMLInputElement) {
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    if (!TEXT_INPUT_TYPES.has(type) || el.readOnly || el.disabled) return null;
    return { kind: 'text', el };
  }
  if (el instanceof HTMLElement && el.isContentEditable) {
    let root: HTMLElement = el;
    while (root.parentElement?.isContentEditable) root = root.parentElement;
    return { kind: 'rich', el: root };
  }
  return null;
}

/** Что переводится: выделенная часть или всё поле; snapshot — всё содержимое поля на момент начала. */
export interface FieldText {
  text: string;
  /** Переводится выделение, а не всё поле. */
  selection: boolean;
  /** Для textarea и input: границы заменяемого текста. */
  start: number;
  end: number;
  /** Для contenteditable: заменяемый диапазон (null — всё поле). */
  range: Range | null;
  snapshot: string;
}

function fieldContent(field: EditableField): string {
  return field.kind === 'text' ? field.el.value : (field.el.innerText ?? field.el.textContent ?? '');
}

export function readField(field: EditableField): FieldText {
  const snapshot = fieldContent(field);
  if (field.kind === 'text') {
    const start = field.el.selectionStart ?? 0;
    const end = field.el.selectionEnd ?? 0;
    if (end > start && snapshot.slice(start, end).trim()) {
      return { text: snapshot.slice(start, end), selection: true, start, end, range: null, snapshot };
    }
    return { text: snapshot, selection: false, start: 0, end: snapshot.length, range: null, snapshot };
  }
  const selection = field.el.ownerDocument.getSelection();
  if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
    const range = selection.getRangeAt(0);
    if (field.el.contains(range.commonAncestorContainer) && selection.toString().trim()) {
      return { text: selection.toString(), selection: true, start: 0, end: 0, range: range.cloneRange(), snapshot };
    }
  }
  return { text: snapshot, selection: false, start: 0, end: 0, range: null, snapshot };
}

/** Поле не изменилось с начала перевода. */
export function isUnchanged(field: EditableField, read: FieldText): boolean {
  return field.el.isConnected && fieldContent(field) === read.snapshot;
}

/** Строки текста (переносы \r\n и \r приводятся к \n). Пустые строки остаются на своих местах. */
export function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n');
}

/** Собирает текст обратно: переведённые строки по номерам, остальные — как были. */
export function joinLines(lines: readonly string[], translated: ReadonlyMap<number, string>): string {
  return lines.map((line, i) => translated.get(i) ?? line).join('\n');
}

/**
 * Заменяет текст поля переводом. Через execCommand('insertText'): замена попадает в историю правки
 * (Ctrl+Z возвращает оригинал), сайт получает beforeinput/input, как при вводе с клавиатуры.
 * Если команда не сработала — значение ставится напрямую с событием input (Ctrl+Z тогда может не работать).
 * Возвращает true, если замена прошла через историю правки.
 */
export function replaceFieldText(field: EditableField, read: FieldText, text: string): boolean {
  const doc = field.el.ownerDocument;
  field.el.focus();
  if (field.kind === 'text') {
    field.el.setSelectionRange(read.start, read.end);
    if (execInsert(doc, text)) return true;
    const value = field.el.value;
    setNativeValue(field.el, value.slice(0, read.start) + text + value.slice(read.end));
    field.el.setSelectionRange(read.start + text.length, read.start + text.length);
    field.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
    return false;
  }
  const selection = doc.getSelection();
  const range = read.range ?? doc.createRange();
  if (!read.range) range.selectNodeContents(field.el);
  selection?.removeAllRanges();
  selection?.addRange(range);
  // В contenteditable перенос строки — отдельная команда: insertText('\n') в большинстве редакторов не виден.
  const lines = splitLines(text);
  let ok = true;
  lines.forEach((line, i) => {
    // Первая команда заменяет выделение, следующие вставляют после курсора.
    if (i > 0) ok = exec(doc, 'insertLineBreak') && ok;
    if (line) ok = execInsert(doc, line) && ok;
  });
  if (ok) return true;
  field.el.textContent = text;
  field.el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: text }));
  return false;
}

function exec(doc: Document, command: string, value?: string): boolean {
  try {
    return typeof doc.execCommand === 'function' && doc.execCommand(command, false, value);
  } catch {
    return false;
  }
}

function execInsert(doc: Document, text: string): boolean {
  return exec(doc, 'insertText', text);
}

/** Значение поля через сеттер прототипа: React и подобные отслеживают присваивание value у элемента. */
function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}
