/**
 * Иконки интерфейса (ROADMAP шаг 10): простые линии 24×24, нарисованы для Metaphrast (docs/design/mockups.html),
 * готовая библиотека не используется. SVG строится через createElementNS — без innerHTML.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

type Shape = ['path' | 'circle' | 'rect', Record<string, string>];

interface IconDef {
  /** Линейная иконка: без заливки, обводка цветом текста. */
  line: boolean;
  attrs: Record<string, string>;
  shapes: Shape[];
}

const LINE_ATTRS: Record<string, string> = {
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '1.8',
  'stroke-linecap': 'round',
  'stroke-linejoin': 'round',
};

const ICONS = {
  gear: { line: true, attrs: {}, shapes: [['circle', {cx:'12',cy:'12',r:'3'}], ['path', {d:'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z'}]] },
  arrow: { line: true, attrs: {'stroke-width':'2'}, shapes: [['path', {d:'M5 12h14M13 6l6 6-6 6'}]] },
  chevron: { line: true, attrs: {'stroke-width':'2'}, shapes: [['path', {d:'M6 9l6 6 6-6'}]] },
  translate: { line: true, attrs: {}, shapes: [['path', {d:'M4 5h9M8.5 3v2M6 5c.8 3 3 5.5 6 7M11 5c-.8 3.5-3.2 6.5-7 8'}], ['path', {d:'M13 21l4-9 4 9M14.5 18h5'}]] },
  stop: { line: false, attrs: {fill:'currentColor'}, shapes: [['rect', {x:'6',y:'6',width:'12',height:'12',rx:'2'}]] },
  eye: { line: true, attrs: {}, shapes: [['path', {d:'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z'}], ['circle', {cx:'12',cy:'12',r:'3'}]] },
  check: { line: true, attrs: {'stroke-width':'2.2'}, shapes: [['path', {d:'M5 12.5l4.5 4.5L19 7.5'}]] },
  cc: { line: true, attrs: {}, shapes: [['rect', {x:'3',y:'5',width:'18',height:'14',rx:'3'}], ['path', {d:'M10.5 10.2a2.3 2.3 0 1 0 0 3.6M17 10.2a2.3 2.3 0 1 0 0 3.6'}]] },
  book: { line: true, attrs: {}, shapes: [['path', {d:'M12 6.5C10 5 7 4.5 3.5 5v13c3.5-.5 6.5 0 8.5 1.5 2-1.5 5-2 8.5-1.5V5C17 4.5 14 5 12 6.5zM12 6.5v13'}]] },
  chat: { line: true, attrs: {}, shapes: [['path', {d:'M20 15a2 2 0 0 1-2 2H8l-4 4V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z'}], ['path', {d:'M8 9h8M8 12.5h5'}]] },
  plug: { line: true, attrs: {}, shapes: [['path', {d:'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4'}]] },
  globe: { line: true, attrs: {}, shapes: [['circle', {cx:'12',cy:'12',r:'9'}], ['path', {d:'M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z'}]] },
  list: { line: true, attrs: {}, shapes: [['path', {d:'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01'}]] },
  key: { line: true, attrs: {}, shapes: [['rect', {x:'2.5',y:'6',width:'19',height:'12',rx:'2.5'}], ['path', {d:'M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M8 14h8'}]] },
  sliders: { line: true, attrs: {}, shapes: [['path', {d:'M4 7h10M18 7h2M4 17h4M12 17h8'}], ['circle', {cx:'16',cy:'7',r:'2'}], ['circle', {cx:'10',cy:'17',r:'2'}]] },
  send: { line: true, attrs: {'stroke-width':'2'}, shapes: [['path', {d:'M12 19V5M6 11l6-6 6 6'}]] },
  copy: { line: true, attrs: {}, shapes: [['rect', {x:'8.5',y:'8.5',width:'12',height:'12',rx:'2'}], ['path', {d:'M15.5 8.5V5.5a2 2 0 0 0-2-2h-8a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h3'}]] },
  x: { line: true, attrs: {'stroke-width':'2'}, shapes: [['path', {d:'M6 6l12 12M18 6L6 18'}]] },
  download: { line: true, attrs: {'stroke-width':'2'}, shapes: [['path', {d:'M12 4v11M7 10l5 5 5-5M5 20h14'}]] },
  alert: { line: true, attrs: {}, shapes: [['circle', {cx:'12',cy:'12',r:'9'}], ['path', {d:'M12 7.5v5.5M12 16.5h.01'}]] },
} satisfies Record<string, IconDef>;

export type IconName = keyof typeof ICONS;

function svgRoot(doc: Document, viewBox: string): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', viewBox);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  return svg;
}

function shape(doc: Document, [tag, attrs]: Shape): SVGElement {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** Иконка интерфейса; цвет — currentColor, размер задаёт CSS. */
export function icon(name: IconName, doc: Document = document): SVGSVGElement {
  const def: IconDef = ICONS[name];
  const svg = svgRoot(doc, '0 0 24 24');
  for (const [k, v] of Object.entries(def.line ? { ...LINE_ATTRS, ...def.attrs } : def.attrs)) svg.setAttribute(k, v);
  svg.append(...def.shapes.map((s) => shape(doc, s)));
  return svg;
}

/**
 * Знак Metaphrast: меандр («ключ») и строка под ним, как подстрочный перевод (icons/icon.svg).
 * Белый на фоне --logo-bg; строка — цветом --logo-line.
 */
export function logoMark(doc: Document = document): SVGSVGElement {
  const svg = svgRoot(doc, '0 0 24 24');
  svg.append(
    shape(doc, ['path', { d: 'M5 15.5V4.5h14v9h-9V8.5h4.5', fill: 'none', stroke: '#fff', 'stroke-width': '2.6', 'stroke-linecap': 'square' }]),
    shape(doc, ['rect', { x: '3.7', y: '18', width: '16.6', height: '2.6', rx: '1.3', style: 'fill: var(--logo-line)' }]),
  );
  return svg;
}

/** Все имена — для тестов. */
export const ICON_NAMES = Object.keys(ICONS) as IconName[];
