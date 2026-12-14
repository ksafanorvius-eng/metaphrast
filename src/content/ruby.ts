/**
 * Фуригана и пиньинь на странице (ROADMAP шаг 7, часть В).
 *
 * Абзацы с иероглифами отправляются в service worker (там словари), в ответ — где какое чтение.
 * Чтения ставятся элементами <ruby class="lmt-ruby">…<rt>…</rt></ruby> (createElement и textContent).
 * Исходный текстовый узел запоминается и при выключении возвращается на место — тот же самый узел,
 * поэтому страница становится точно такой, как была.
 *
 * Порядок как у перевода: сначала абзацы на экране и на экран ниже, остальные — по прокрутке,
 * новые на странице (ленты, SPA) — по мере появления.
 */
import { normalizeLangCode, type RubySpan } from '@lm-translate/core';
import { blockOf, scriptLang } from './learn-mode';
import { DomWatcher, isNearViewport, NEAR_ROOT_MARGIN } from './observers';
import type { RubyStatus } from '../shared/types';

const LOG = '[lm-translate]';

export const RUBY_CLASS = 'lmt-ruby';

/** Где чтения не ставятся: подписи и чтения страницы, код, поля ввода, вставки расширения. */
const SKIP = new Set([
  'ruby', 'rt', 'rp', 'script', 'style', 'noscript', 'template', 'textarea', 'input', 'select', 'option', 'code', 'pre', 'kbd',
  'samp', 'svg', 'math', 'iframe', 'canvas', 'title', 'head',
]);
const HAN = /\p{Script=Han}/u;
/** Сколько абзацев в одном запросе к service worker. */
const BATCH = 40;

function skippedEl(el: Element): boolean {
  if (SKIP.has(el.localName) || el.localName.startsWith('lmt-') || el.classList.contains('lmt-translation')) return true;
  const editable = el.getAttribute('contenteditable');
  return editable !== null && editable !== 'false';
}

function inSkipped(node: Node, stop: Element | null): boolean {
  for (let el = node.parentElement; el && el !== stop; el = el.parentElement) if (skippedEl(el)) return true;
  return false;
}

/** Текстовые узлы элемента по порядку, без пропускаемых поддеревьев. */
function textNodes(root: Element): Text[] {
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.nodeType === Node.ELEMENT_NODE && skippedEl(n as Element) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeType === Node.TEXT_NODE) nodes.push(n as Text);
  return nodes;
}

/** Абзацы (ближайший нестрочный предок) с иероглифами внутри root. */
export function blocksWithHan(root: Element): Element[] {
  const blocks = new Set<Element>();
  if (inSkipped(root, null) || skippedEl(root)) return [];
  for (const node of textNodes(root)) {
    if (!HAN.test(node.data)) continue;
    const block = blockOf(node);
    if (block) blocks.add(block);
  }
  // Каждый текстовый узел относится к одному абзацу (blockOf), поэтому вложенные блоки не повторяются.
  return [...blocks];
}

/** Текст абзаца и его узлы (для раскладки отрезков по узлам). */
export interface BlockText {
  text: string;
  pieces: { node: Text; start: number; data: string }[];
}

export function blockText(block: Element): BlockText {
  const pieces: BlockText['pieces'] = [];
  let text = '';
  for (const node of textNodes(block)) {
    // Узел из вложенного блока — его абзац обрабатывается сам.
    if (blockOf(node) !== block) continue;
    pieces.push({ node, start: text.length, data: node.data });
    text += node.data;
  }
  return { text, pieces };
}

/** Заменённый узел: исходный и то, что стоит вместо него. */
interface Applied {
  original: Text;
  parts: Node[];
}

/**
 * Ставит чтения в узлы абзаца. Отрезок, который пересекает границу узлов (иероглифы разделены тегом),
 * пропускается; узел, который сайт успел поменять, — тоже.
 */
export function applySpans(block: BlockText, spans: readonly RubySpan[]): Applied[] {
  const byPiece = new Map<number, RubySpan[]>();
  for (const span of spans) {
    const index = block.pieces.findIndex((p) => p.start <= span.start && span.end <= p.start + p.data.length);
    if (index < 0) continue;
    let list = byPiece.get(index);
    if (!list) byPiece.set(index, (list = []));
    list.push(span);
  }
  const applied: Applied[] = [];
  for (const [index, list] of byPiece) {
    const piece = block.pieces[index]!;
    if (!piece.node.isConnected || piece.node.data !== piece.data) continue;
    const parts: Node[] = [];
    let pos = 0;
    for (const span of list.sort((a, b) => a.start - b.start)) {
      const from = span.start - piece.start;
      const to = span.end - piece.start;
      if (from < pos) continue;
      if (from > pos) parts.push(document.createTextNode(piece.data.slice(pos, from)));
      const ruby = document.createElement('ruby');
      ruby.className = RUBY_CLASS;
      ruby.append(piece.data.slice(from, to));
      const rt = document.createElement('rt');
      rt.textContent = span.reading;
      ruby.append(rt);
      parts.push(ruby);
      pos = to;
    }
    if (pos < piece.data.length) parts.push(document.createTextNode(piece.data.slice(pos)));
    piece.node.replaceWith(...parts);
    applied.push({ original: piece.node, parts });
  }
  return applied;
}

/** Возвращает исходные узлы; части, которые сайт уже убрал, пропускаются. */
export function undoSpans(applied: readonly Applied[]): void {
  for (const { original, parts } of [...applied].reverse()) {
    const first = parts.find((p) => p.isConnected);
    if (!first) continue;
    first.parentNode!.insertBefore(original, first);
    for (const part of parts) if (part.isConnected) (part as ChildNode).remove();
  }
}


export interface RubyHost {
  /** Чтения для абзацев (service worker); бросает, если словаря нет или расширение недоступно. */
  request(lang: 'ja' | 'zh', locale: string, texts: string[]): Promise<RubySpan[][]>;
  /** Изменения DOM, которые не должен видеть наблюдатель перевода. */
  quiet<T>(fn: () => T): T;
  pageLang(): string;
}

export class RubyMode {
  private on = false;
  private applied: Applied[] = [];
  /** Абзацы, уже взятые (в очереди, в работе или с чтениями). */
  private taken = new WeakSet<Element>();
  private waiting: Element[] = [];
  private flushing = false;
  private done = 0;
  private total = 0;
  private error: string | null = null;
  private generation = 0;
  private viewport: IntersectionObserver | null = null;
  private readonly dom: DomWatcher;
  private readonly host: RubyHost;

  constructor(host: RubyHost) {
    this.host = host;
    this.dom = new DomWatcher(document.body, (records) => this.onMutations(records));
  }

  get enabled(): boolean {
    return this.on;
  }

  status(): RubyStatus {
    return { on: this.on, done: this.done, total: this.total, error: this.error };
  }

  /** Размер подписи, % от текста (настройка rubyScale). */
  setScale(percent: number): void {
    document.documentElement.style.setProperty('--lmt-rt-scale', String(percent / 100));
  }

  enable(): void {
    if (this.on) return;
    this.on = true;
    this.error = null;
    this.generation++;
    this.viewport = new IntersectionObserver((entries) => this.onVisible(entries), { rootMargin: NEAR_ROOT_MARGIN });
    this.dom.start();
    this.take(blocksWithHan(document.body));
  }

  /** Убирает все чтения: страница — как до включения. */
  disable(): void {
    if (!this.on) return;
    this.on = false;
    this.generation++;
    this.viewport?.disconnect();
    this.viewport = null;
    this.dom.stop();
    const applied = this.applied;
    this.applied = [];
    this.host.quiet(() => undoSpans(applied));
    this.taken = new WeakSet();
    this.waiting = [];
    this.done = 0;
    this.total = 0;
  }

  /** Новые абзацы: на экране — сразу в работу, остальные ждут прокрутки. */
  private take(blocks: Element[]): void {
    for (const block of blocks) {
      if (this.taken.has(block)) continue;
      this.taken.add(block);
      this.total++;
      if (isNearViewport(block)) this.waiting.push(block);
      else this.viewport?.observe(block);
    }
    void this.flush();
  }

  private onVisible(entries: IntersectionObserverEntry[]): void {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      this.viewport?.unobserve(entry.target);
      this.waiting.push(entry.target);
    }
    void this.flush();
  }

  private onMutations(records: MutationRecord[]): void {
    if (!this.on) return;
    const roots = new Set<Element>();
    for (const record of records) {
      for (const node of record.addedNodes) {
        const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
        if (el?.isConnected && !el.closest(`ruby.${RUBY_CLASS}`)) roots.add(el);
      }
    }
    for (const root of roots) this.take(blocksWithHan(root));
  }

  /** Отправляет ожидающие абзацы пачками и ставит чтения по ответам. */
  private async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    const generation = this.generation;
    try {
      while (this.waiting.length > 0 && this.generation === generation) {
        const blocks = this.waiting.splice(0, BATCH).filter((b) => b.isConnected);
        const pageLang = this.host.pageLang();
        // Японский и китайский абзацы — в разные запросы (разные словари).
        const groups = new Map<string, { block: Element; text: BlockText }[]>();
        for (const block of blocks) {
          const text = blockText(block);
          const declared = block.closest('[lang]')?.getAttribute('lang');
          // 'ja', 'zh' или 'zh-TW': кана — японский, иероглифы без каны — по языку абзаца или страницы.
          const lang = scriptLang(text.text, declared ? normalizeLangCode(declared) : pageLang);
          if (!lang) continue;
          let group = groups.get(lang);
          if (!group) groups.set(lang, (group = []));
          group.push({ block, text });
        }
        for (const [lang, group] of groups) {
          let spans: RubySpan[][];
          try {
            spans = await this.host.request(lang === 'ja' ? 'ja' : 'zh', lang === 'zh-TW' ? 'zh-Hant' : 'zh', group.map((g) => g.text.text));
          } catch (err) {
            this.error = err instanceof Error ? err.message : String(err);
            console.warn(LOG, 'Чтения:', this.error);
            continue;
          }
          if (this.generation !== generation) return;
          // Свои изменения не видны ни наблюдателю перевода, ни своему.
          this.host.quiet(() =>
            this.dom.quiet(() =>
              group.forEach((g, i) => {
                this.applied.push(...applySpans(g.text, spans[i] ?? []));
                this.done++;
              }),
            ),
          );
        }
      }
    } finally {
      this.flushing = false;
    }
  }
}
