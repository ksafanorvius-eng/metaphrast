/** Модель из ответа GET /v1/models. */
export interface ModelInfo {
  id: string;
}

/** Блок текста в пачке. */
export interface BatchItem {
  id: string;
  text: string;
}
