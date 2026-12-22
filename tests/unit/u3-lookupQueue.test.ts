import { describe, expect, it } from 'vitest';
import { createLookupQueue, realClock } from '../../src/web/lookupQueue.js';
import { FakeClock } from '../helpers/fakeClock.js';

/** A task that takes `ms` of fake time and records when it started. */
function timedTask(clock: FakeClock, starts: number[], ms: number, value = 0) {
  return () => {
    starts.push(clock.now());
    return new Promise<number>((resolve) => {
      clock.setTimer(() => resolve(value), ms);
    });
  };
}

describe('lookup queue', () => {
  it('starts the first task at once', async () => {
    const clock = new FakeClock(1000);
    const queue = createLookupQueue(clock);
    const starts: number[] = [];
    const done = queue.run(timedTask(clock, starts, 50, 7));
    await clock.advance(0);
    expect(starts).toEqual([1000]);
    expect(await clock.until(done)).toBe(7);
  });

  it('never has more than 2 in flight', async () => {
    const clock = new FakeClock();
    const queue = createLookupQueue(clock);
    let inFlight = 0;
    let peak = 0;
    const task = () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      return new Promise<void>((resolve) => {
        clock.setTimer(() => {
          inFlight -= 1;
          resolve();
        }, 3000);
      });
    };
    await clock.until(Promise.all(Array.from({ length: 7 }, () => queue.run(task))));
    expect(peak).toBe(2);
  });

  it('starts at least 200 ms apart', async () => {
    const clock = new FakeClock();
    const queue = createLookupQueue(clock);
    const starts: number[] = [];
    await clock.until(
      Promise.all(Array.from({ length: 6 }, () => queue.run(timedTask(clock, starts, 1)))),
    );
    for (let i = 1; i < starts.length; i += 1) {
      expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeGreaterThanOrEqual(200);
    }
    expect(starts).toHaveLength(6);
  });

  it('holds back every start during a pause and then carries on', async () => {
    const clock = new FakeClock();
    const queue = createLookupQueue(clock);
    const starts: number[] = [];
    const first = queue.run(timedTask(clock, starts, 10));
    await clock.advance(20);
    queue.pause(5000);
    const second = queue.run(timedTask(clock, starts, 10));
    await clock.advance(4000);
    expect(starts).toEqual([0]);
    await clock.until(Promise.all([first, second]));
    expect(starts[1]).toBe(5020);
  });

  it('keeps the longer pause when two are asked for', async () => {
    const clock = new FakeClock();
    const queue = createLookupQueue(clock);
    const starts: number[] = [];
    queue.pause(8000);
    queue.pause(1000);
    await clock.until(queue.run(timedTask(clock, starts, 1)));
    expect(starts).toEqual([8000]);
  });

  it('passes a failing task to its caller and keeps going', async () => {
    const clock = new FakeClock();
    const queue = createLookupQueue(clock);
    const bad = queue.run(() => Promise.reject(new Error('boom')));
    const thrown = queue.run(() => {
      throw new Error('thrown at once');
    });
    const good = queue.run(() => Promise.resolve('fine'));
    const settled = clock.until(Promise.allSettled([bad, thrown, good]));
    const results = await settled;
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'fulfilled']);
  });

  it('17 tasks of 3 seconds each end within 28 seconds (BR1.11)', async () => {
    const clock = new FakeClock();
    const queue = createLookupQueue(clock);
    const starts: number[] = [];
    await clock.until(
      Promise.all(Array.from({ length: 17 }, () => queue.run(timedTask(clock, starts, 3000)))),
    );
    expect(clock.now()).toBeLessThanOrEqual(28_000);
    expect(starts).toHaveLength(17);
  });

  it('the real clock reports the time and can cancel a timer', async () => {
    expect(realClock.now()).toBeGreaterThan(0);
    let fired = false;
    const cancel = realClock.setTimer(() => {
      fired = true;
    }, 5);
    cancel();
    realClock.setTimer(() => undefined, 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fired).toBe(false);
  });
});
