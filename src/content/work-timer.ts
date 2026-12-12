/**
 * Время перевода страницы. Идёт, пока в работе есть пачки страницы: паузы, когда переводить
 * нечего (ждём, пока ленивая страница подгрузит новые блоки), не считаются. Перевод выделенного
 * сюда не входит. Время берётся из меток, поэтому троттлинг таймеров фоновой вкладки на него не влияет.
 */
export class WorkTimer {
  private busyMs = 0;
  private since: number | null = null;
  private started = false;
  /** Последний запуск прерван кнопкой «Стоп». */
  stopped = false;

  /** Новый перевод страницы: отсчёт с нуля. */
  reset(now: number): void {
    this.busyMs = 0;
    this.since = now;
    this.started = true;
    this.stopped = false;
  }

  /** Работа началась или закончилась. До первого reset ничего не считает. */
  update(busy: boolean, now: number): void {
    if (!this.started) return;
    if (busy && this.since === null) {
      this.since = now;
      this.stopped = false;
    } else if (!busy && this.since !== null) {
      this.busyMs += now - this.since;
      this.since = null;
    }
  }

  /** «Стоп»: время замирает; следующее «Перевести» продолжит отсчёт (update), а не начнёт заново. */
  stop(now: number): void {
    if (this.since === null) return; // уже всё перевели — итог остаётся «Готово»
    this.update(false, now);
    this.stopped = true;
  }

  /** Миллисекунды работы; null — страницу ещё не переводили. */
  elapsed(now: number): number | null {
    if (!this.started) return null;
    return this.busyMs + (this.since === null ? 0 : now - this.since);
  }
}
