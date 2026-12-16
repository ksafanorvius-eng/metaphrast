/** Модель из ответа GET /v1/models. */
export interface ModelInfo {
  id: string;
  /** Владелец из /v1/models: "llamacpp" у llama-server, "library" у Ollama. */
  ownedBy?: string;
  /** Контекст на один запрос, если сервер его сообщает (llama-server: meta.n_ctx — контекст слота). */
  contextLength?: number;
}

/** Блок текста в пачке. */
export interface BatchItem {
  id: string;
  text: string;
}
