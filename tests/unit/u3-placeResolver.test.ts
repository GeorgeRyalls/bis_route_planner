import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createPlaceResolver } from '../../src/server/placeResolver.js';
import type { SetTimer } from '../../src/server/placeResolver.js';
import type { FetchFn } from '../../src/server/wowheadReader.js';

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/wowhead/${name}`, import.meta.url), 'utf8');
}

type Answer = { status: number; body: string; headers?: Record<string, string> };

/** Answers by address: the saved Ramstein answers, and anything else as given. */
function routedFetch(
  calls: string[],
  extra: (url: string) => Answer | Promise<Answer> | undefined = () => undefined,
): FetchFn {
  return async (url) => {
    calls.push(url);
    const answer: Answer =
      (await extra(url)) ??
      (url.includes('search')
        ? { status: 200, body: fixture('search-ramstein.json') }
        : url.endsWith('/npc/10439')
          ? { status: 200, body: fixture('npc-10439.json') }
          : url.endsWith('/zone/2017')
            ? { status: 200, body: fixture('zone-2017.json') }
            : { status: 404, body: '' });
    return {
      status: answer.status,
      headers: { get: (name: string) => answer.headers?.[name] ?? null },
      text: () => Promise.resolve(answer.body),
    };
  };
}

/** A timer the test fires by hand. */
function manualTimers(): { setTimer: SetTimer; fireAll: () => void; pending: () => number } {
  const timers = new Set<() => void>();
  return {
    setTimer: (fn) => {
      timers.add(fn);
      return () => timers.delete(fn);
    },
    fireAll: () => {
      const now = [...timers];
      timers.clear();
      now.forEach((fn) => fn());
    },
    pending: () => timers.size,
  };
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

describe('PlaceResolver (PD7, SD5, SC3, BR1.14)', () => {
  it('finds Ramstein in Stratholme with three requests, and asks once for the same boss', async () => {
    const calls: string[] = [];
    const resolver = createPlaceResolver({ fetchFn: routedFetch(calls) });
    const [first, second] = await Promise.all([
      resolver.resolve('Ramstein the Gorger'),
      resolver.resolve('ramstein  the gorger'),
    ]);
    const place = {
      boss: 'Ramstein the Gorger',
      name: 'Stratholme',
      type: 'Dungeon',
      area: 'Eastern Plaguelands',
    };
    expect(first).toEqual({ ok: true, place });
    expect(second).toEqual({ ok: true, place });
    expect(calls).toHaveLength(3);
    expect(await resolver.resolve('Ramstein the Gorger')).toEqual({ ok: true, place });
    expect(calls).toHaveLength(3);
  });

  it('stops after 8 seconds with a timeout', async () => {
    const timers = manualTimers();
    const resolver = createPlaceResolver({
      fetchFn: routedFetch([], () => new Promise<Answer>(() => undefined)),
      setTimer: timers.setTimer,
    });
    const asking = resolver.resolve('Slow Boss');
    await flush();
    expect(timers.pending()).toBe(1);
    timers.fireAll();
    expect(await asking).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });

  it("lets a boss waiting on another's zone request keep its own 8 seconds", async () => {
    // Two bosses in the same zone, each under its own timer the test fires by hand.
    const timers: (() => void)[] = [];
    const setTimer: SetTimer = (fn) => {
      timers.push(fn);
      return () => undefined;
    };
    let zoneCalls = 0;
    const fetchFn: FetchFn = (url, init) => {
      const answer = (status: number, body: string) =>
        Promise.resolve({
          status,
          headers: { get: () => null },
          text: () => Promise.resolve(body),
        });
      const q = /q=(\w+)/.exec(url);
      if (q !== null) {
        const id = q[1] === 'First' ? 101 : 102;
        return answer(200, JSON.stringify({ results: [{ type: 1, id, name: q[1], boss: true }] }));
      }
      if (url.includes('/npc/')) return answer(200, '{"map":{"zone":2017}}');
      zoneCalls += 1;
      if (zoneCalls === 1) {
        // The first zone request hangs until its own resolution gives up.
        return new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return answer(200, fixture('zone-2017.json'));
    };
    const resolver = createPlaceResolver({ fetchFn, setTimer });
    const first = resolver.resolve('First');
    await flush();
    const second = resolver.resolve('Second');
    await flush();
    expect(zoneCalls).toBe(1); // the second waits on the first's zone request
    timers[0]?.(); // only the first boss's 8 seconds end
    expect(await first).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(await second).toMatchObject({ ok: true, place: { boss: 'Second', name: 'Stratholme' } });
    expect(zoneCalls).toBe(2);
  });

  it('does not keep a failure, so the next request asks again', async () => {
    const calls: string[] = [];
    let fail = true;
    const resolver = createPlaceResolver({
      fetchFn: routedFetch(calls, (url) =>
        fail && url.includes('search') ? { status: 500, body: '' } : undefined,
      ),
    });
    expect(await resolver.resolve('Ramstein the Gorger')).toMatchObject({
      error: { kind: 'upstream' },
    });
    expect(resolver.memoSizes().bosses).toBe(0);
    fail = false;
    expect(await resolver.resolve('Ramstein the Gorger')).toMatchObject({ ok: true });
    expect(calls).toHaveLength(4);
  });

  it('runs at most 2 at once, queues 20 more, and answers rate-limited past that', async () => {
    const releases: (() => void)[] = [];
    let running = 0;
    let most = 0;
    const resolver = createPlaceResolver({
      fetchFn: routedFetch([], (url) =>
        url.includes('search')
          ? new Promise<Answer>((done) => {
              running += 1;
              most = Math.max(most, running);
              releases.push(() => {
                running -= 1;
                done({ status: 200, body: '{"results":[]}' });
              });
            })
          : undefined,
      ),
    });
    const asks = Array.from({ length: 22 }, (_, i) => resolver.resolve(`Boss ${i}`));
    const extra = await resolver.resolve('Boss 22');
    expect(extra).toEqual({
      ok: false,
      error: { kind: 'rate-limited', message: expect.any(String), retryAfterSeconds: 1 },
    });
    await flush();
    expect(releases).toHaveLength(2);
    while (releases.length > 0) {
      releases.shift()?.();
      await flush();
    }
    const results = await Promise.all(asks);
    expect(results.every((r) => !r.ok && r.error.kind === 'not-found')).toBe(true);
    expect(most).toBe(2);
  });

  it('passes on a Wowhead 429 with its wait', async () => {
    const resolver = createPlaceResolver({
      fetchFn: routedFetch([], () => ({ status: 429, body: '', headers: { 'Retry-After': '30' } })),
    });
    expect(await resolver.resolve('Any Boss')).toEqual({
      ok: false,
      error: { kind: 'rate-limited', message: expect.any(String), retryAfterSeconds: 30 },
    });
  });

  it('keeps at most the memo size, dropping the oldest, and reuses a known zone', async () => {
    const calls: string[] = [];
    const resolver = createPlaceResolver({
      fetchFn: routedFetch(calls, (url) => {
        const q = /q=Boss%20(\d+)/.exec(url);
        if (q === null) return undefined;
        const n = Number(q[1]);
        return {
          status: 200,
          body: JSON.stringify({
            results: [{ type: 1, id: 10439, name: `Boss ${n}`, boss: true }],
          }),
        };
      }),
      maxMemoEntries: 3,
    });
    for (let i = 0; i < 5; i += 1) {
      expect(await resolver.resolve(`Boss ${i}`)).toMatchObject({
        ok: true,
        place: { boss: `Boss ${i}`, name: 'Stratholme' },
      });
    }
    expect(resolver.memoSizes()).toEqual({ bosses: 3, zones: 1 });
    // One zone request for all five bosses.
    expect(calls.filter((u) => u.includes('/zone/'))).toHaveLength(1);
    const before = calls.length;
    await resolver.resolve('Boss 0');
    expect(calls.length).toBe(before + 2);
  });
});
