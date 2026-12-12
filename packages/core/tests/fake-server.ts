/**
 * Ответ OpenAI-совместимого сервера для профиля general (режим json, без стриминга):
 * «перевод» — `[RU] текст`. Текст с пометкой LOSE теряет метки — так проверяется запасной вариант.
 */
export function fakeChatAnswer(body: string): unknown {
  const request = JSON.parse(body) as { messages: { role: string; content: string }[] };
  const user = request.messages.find((m) => m.role === 'user')!.content;
  const { items } = JSON.parse(user) as { items: { id: number; text: string }[] };
  const translated = items.map(({ id, text }) => ({
    id,
    text: `[RU] ${text.includes('LOSE') ? text.replace(/<\/?\d+>/g, '') : text}`,
  }));
  return { choices: [{ message: { role: 'assistant', content: JSON.stringify({ items: translated }) } }] };
}
