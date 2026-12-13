/**
 * Стили перевода (ROADMAP шаг 3): от модели не зависят, меняют промпт и temperature.
 * - normal — как до шага 3: промпт и параметры профиля без изменений;
 * - literary — художественный текст: свободнее, сохраняя голос автора;
 * - precise — документация: близко к тексту, без пересказа.
 * Описания подставляются в `{target_style}` шаблона Style из README Hy-MT3 (в китайских промптах —
 * китайское описание, как README требует для названий языков) и в системный промпт JSON-профилей.
 */
import type { GenerationParams } from './profiles';

export type StyleId = 'normal' | 'literary' | 'precise';

export interface TranslationStyle {
  id: StyleId;
  /** Название для интерфейса. */
  title: string;
  /** Описание для английских промптов; пустое у normal. */
  en: string;
  /** Описание для китайских промптов Hy-MT3. */
  zh: string;
  /** Что меняется в параметрах генерации профиля. */
  params: Partial<GenerationParams>;
}

export const STYLES: Readonly<Record<StyleId, TranslationStyle>> = {
  normal: { id: 'normal', title: 'Обычный', en: '', zh: '', params: {} },
  literary: {
    id: 'literary',
    title: 'Художественный',
    en: "literary translation: natural, expressive prose that keeps the author's voice, tone and the manner of dialogue",
    zh: '文学翻译：自然、富有表现力的文学语言，保留作者的语气、风格和对话方式',
    params: {},
  },
  precise: {
    id: 'precise',
    title: 'Точный',
    en: 'technical documentation: precise and faithful to the source, consistent terminology, no paraphrasing or additions',
    zh: '技术文档：准确忠实于原文，术语前后一致，不意译，不增删',
    params: { temperature: 0.1 },
  },
};

export const STYLE_IDS: readonly StyleId[] = ['normal', 'literary', 'precise'];

export function isStyleId(value: unknown): value is StyleId {
  return typeof value === 'string' && Object.hasOwn(STYLES, value);
}

/** Стиль, который меняет перевод (не normal); иначе null. */
export function activeStyle(id: StyleId | undefined): TranslationStyle | null {
  return id && id !== 'normal' && isStyleId(id) ? STYLES[id] : null;
}
