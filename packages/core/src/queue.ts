/**
 * Очередь пачек: приоритеты (видимые — high), ограничение параллельности,
 * смена приоритета ещё не начатых задач и отмена по владельцу (в расширении — порт вкладки).
 */
export type Task = (signal: AbortSignal) => Promise<void>;
export type Priority = 'high' | 'low';

interface Entry<O> {
  owner: O;
  key: string;
  task: Task;
  priority: Priority;
  /** Порядок внутри приоритета: меньше — раньше. */
  seq: number;
  controller: AbortController;
}

export class TaskQueue<O> {
  private readonly pending: Entry<O>[] = [];
  private readonly active = new Set<Entry<O>>();
  private seq = 0;

  private concurrency: number;
  /** Вызывается, когда очередь начинает и заканчивает работу (для keep-alive service worker). */
  private readonly onBusyChange: ((busy: boolean) => void) | undefined;

  constructor(concurrency = 1, onBusyChange?: (busy: boolean) => void) {
    this.concurrency = concurrency;
    this.onBusyChange = onBusyChange;
  }

  get size(): number {
    return this.pending.length + this.active.size;
  }

  /** Меняет число одновременно выполняемых задач; уже начатые не прерываются. */
  setConcurrency(value: number): void {
    const next = Math.max(1, Math.floor(value));
    if (next === this.concurrency) return;
    this.concurrency = next;
    this.pump();
  }

  push(owner: O, key: string, priority: Priority, task: Task): void {
    this.pending.push({ owner, key, task, priority, seq: this.seq++, controller: new AbortController() });
    this.pump();
  }

  /**
   * Меняет приоритет ещё не начатой задачи. Поднятая задача встаёт в конец high-очереди,
   * опущенная — в конец low: так первыми идут пачки, которые стали видны последними из ожидающих.
   */
  setPriority(owner: O, key: string, priority: Priority): void {
    const entry = this.pending.find((e) => e.owner === owner && e.key === key);
    if (!entry || entry.priority === priority) return;
    entry.priority = priority;
    entry.seq = this.seq++;
  }

  /** Убирает задачи владельца из очереди и прерывает его активные запросы. Возвращает число отменённых задач. */
  cancelOwner(owner: O): number {
    let cancelled = 0;
    for (let i = this.pending.length - 1; i >= 0; i--) {
      if (this.pending[i]!.owner === owner) {
        this.pending.splice(i, 1);
        cancelled++;
      }
    }
    for (const entry of this.active) {
      if (entry.owner === owner && !entry.controller.signal.aborted) {
        entry.controller.abort();
        cancelled++;
      }
    }
    if (this.size === 0) this.onBusyChange?.(false);
    return cancelled;
  }

  /** Следующая задача: сначала high, внутри приоритета — по порядку. */
  private takeNext(): Entry<O> | undefined {
    let best = -1;
    for (let i = 0; i < this.pending.length; i++) {
      const e = this.pending[i]!;
      const b = best >= 0 ? this.pending[best]! : null;
      if (!b || (e.priority === 'high' && b.priority === 'low') || (e.priority === b.priority && e.seq < b.seq)) best = i;
    }
    return best >= 0 ? this.pending.splice(best, 1)[0] : undefined;
  }

  private pump(): void {
    while (this.active.size < this.concurrency && this.pending.length > 0) {
      const entry = this.takeNext()!;
      if (this.active.size === 0) this.onBusyChange?.(true);
      this.active.add(entry);
      void this.run(entry);
    }
  }

  private async run(entry: Entry<O>): Promise<void> {
    try {
      await entry.task(entry.controller.signal);
    } catch (err) {
      console.error('[lm-translate] Задача очереди упала:', err);
    } finally {
      this.active.delete(entry);
      if (this.size === 0) this.onBusyChange?.(false);
      this.pump();
    }
  }
}
