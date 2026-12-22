// A fake clock for tests: time only moves when the test says so, so nothing really waits.

import type { Clock } from '../../src/web/lookupQueue.js';

interface Timer {
  at: number;
  fn: () => void;
  cancelled: boolean;
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export class FakeClock implements Clock {
  private time: number;
  private timers: Timer[] = [];

  constructor(start = 0) {
    this.time = start;
  }

  now(): number {
    return this.time;
  }

  setTimer(fn: () => void, ms: number): () => void {
    const timer: Timer = { at: this.time + Math.max(0, ms), fn, cancelled: false };
    this.timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  }

  /** Moves time forward by `ms`, running every timer that falls due on the way. */
  async advance(ms: number): Promise<void> {
    const target = this.time + ms;
    await flush();
    for (;;) {
      const due = this.timers
        .filter((t) => !t.cancelled && t.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      this.timers = this.timers.filter((t) => t !== due);
      this.time = Math.max(this.time, due.at);
      due.fn();
      await flush();
    }
    this.time = target;
    await flush();
  }

  /** Moves time from timer to timer until `promise` settles (or `limitMs` has passed). */
  async until<T>(promise: Promise<T>, limitMs = 10 * 60_000): Promise<T> {
    let settled = false;
    void promise.then(
      () => (settled = true),
      () => (settled = true),
    );
    const end = this.time + limitMs;
    await flush();
    while (!settled && this.time < end) {
      const next = this.timers.filter((t) => !t.cancelled).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      await this.advance(Math.max(0, next.at - this.time));
    }
    return promise;
  }

  pendingTimers(): number {
    return this.timers.filter((t) => !t.cancelled).length;
  }
}
