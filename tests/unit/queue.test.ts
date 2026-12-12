import { describe, expect, it, vi } from 'vitest';
import { TaskQueue } from '../../src/background/queue';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const flush = async () => {
  for (let i = 0; i < 5; i++) await tick();
};

describe('TaskQueue', () => {
  it('выполняет задачи по очереди при параллельности 1', async () => {
    const queue = new TaskQueue<string>(1);
    const log: string[] = [];
    const first = deferred();
    queue.push('tab', 'b1', 'high', async () => {
      log.push('start 1');
      await first.promise;
      log.push('end 1');
    });
    queue.push('tab', 'b2', 'high', async () => {
      log.push('start 2');
    });
    await tick();
    expect(log).toEqual(['start 1']);
    first.resolve();
    await flush();
    expect(log).toEqual(['start 1', 'end 1', 'start 2']);
  });

  it('high раньше low, внутри приоритета — по порядку', async () => {
    const queue = new TaskQueue<string>(1);
    const log: string[] = [];
    const gate = deferred();
    queue.push('tab', 'busy', 'high', () => gate.promise);
    for (const [key, p] of [['l1', 'low'], ['h1', 'high'], ['l2', 'low'], ['h2', 'high']] as const) {
      queue.push('tab', key, p, async () => void log.push(key));
    }
    gate.resolve();
    await flush();
    expect(log).toEqual(['h1', 'h2', 'l1', 'l2']);
  });

  it('setPriority поднимает и опускает ожидающие задачи', async () => {
    const queue = new TaskQueue<string>(1);
    const log: string[] = [];
    const gate = deferred();
    queue.push('tab', 'busy', 'high', () => gate.promise);
    queue.push('tab', 'h1', 'high', async () => void log.push('h1'));
    queue.push('tab', 'h2', 'high', async () => void log.push('h2'));
    queue.push('tab', 'l1', 'low', async () => void log.push('l1'));
    queue.push('tab', 'l2', 'low', async () => void log.push('l2'));
    queue.setPriority('tab', 'h1', 'low'); // ушла из зоны видимости
    queue.setPriority('tab', 'l2', 'high'); // пришла в зону видимости
    queue.setPriority('other', 'l1', 'high'); // чужая вкладка — не трогает
    gate.resolve();
    await flush();
    expect(log).toEqual(['h2', 'l2', 'l1', 'h1']);
  });

  it('cancelOwner убирает ожидающие задачи и прерывает активную', async () => {
    const queue = new TaskQueue<string>(1);
    let activeSignal: AbortSignal | null = null;
    const ran: string[] = [];
    queue.push('a', 'a1', 'high', (signal) => {
      activeSignal = signal;
      return new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
    });
    queue.push('a', 'a2', 'high', async () => void ran.push('a2'));
    queue.push('b', 'b1', 'high', async () => void ran.push('b1'));
    queue.cancelOwner('a');
    expect(activeSignal!.aborted).toBe(true);
    await flush();
    expect(ran).toEqual(['b1']);
    expect(queue.size).toBe(0);
  });

  it('сообщает о начале и конце работы', async () => {
    const onBusy = vi.fn();
    const queue = new TaskQueue<string>(1, onBusy);
    queue.push('tab', 'b1', 'high', async () => {});
    expect(onBusy).toHaveBeenLastCalledWith(true);
    await flush();
    expect(onBusy).toHaveBeenLastCalledWith(false);
  });

  it('упавшая задача не останавливает очередь', async () => {
    const queue = new TaskQueue<string>(1);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ran: string[] = [];
    queue.push('tab', 'b1', 'high', async () => {
      throw new Error('boom');
    });
    queue.push('tab', 'b2', 'high', async () => void ran.push('next'));
    await flush();
    expect(ran).toEqual(['next']);
    spy.mockRestore();
  });

  it('setConcurrency: больше параллельности — сразу запускаются ждущие задачи', async () => {
    const queue = new TaskQueue<string>(1);
    const started: string[] = [];
    const gates = [deferred(), deferred(), deferred()];
    gates.forEach((gate, i) =>
      queue.push('tab', `b${i}`, 'high', async () => {
        started.push(`b${i}`);
        await gate.promise;
      }),
    );
    await tick();
    expect(started).toEqual(['b0']);

    queue.setConcurrency(3);
    await tick();
    expect(started).toEqual(['b0', 'b1', 'b2']);

    // Уменьшение не прерывает начатое, а только не даёт запускать новые сверх предела.
    queue.setConcurrency(1);
    queue.push('tab', 'b3', 'high', async () => void started.push('b3'));
    gates[0]!.resolve();
    gates[1]!.resolve();
    await flush();
    expect(started).not.toContain('b3');
    gates[2]!.resolve();
    await flush();
    expect(started).toContain('b3');
  });
});
