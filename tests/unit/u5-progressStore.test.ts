import { describe, expect, it } from 'vitest';
import type { PageFetch } from '../../src/web/itemLookup.js';
import {
  TICKS_READ_LIMIT_MS,
  TICKS_URL,
  createProgressStore,
} from '../../src/web/progressStore.js';
import { FakeClock } from '../helpers/fakeClock.js';

const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const reply = (status: number, body: unknown = {}) =>
  Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  });
const file = (entries: Array<[number, string]>) => ({
  version: 1,
  owned: entries.map(([itemId, tickedAt]) => ({ itemId, tickedAt })),
});

interface Put {
  owned: Array<{ itemId: number; tickedAt: string }>;
}

/** A fetch fake for /api/ticks: `get` answers the read, `putStatus` each save. */
function fakeTicks(get: () => ReturnType<typeof reply> | Promise<never>) {
  const puts: Put[] = [];
  let putStatus = 204;
  let gate: Promise<void> | undefined;
  const fetchFn: PageFetch = async (url, init) => {
    expect(url).toBe(TICKS_URL);
    if (init.method === 'PUT') {
      puts.push(JSON.parse(init.body ?? '') as Put);
      if (gate !== undefined) await gate;
      return reply(putStatus);
    }
    return get();
  };
  return {
    fetchFn,
    puts,
    setPutStatus: (s: number) => (putStatus = s),
    hold: () => {
      let release: () => void = () => undefined;
      gate = new Promise<void>((r) => (release = r));
      return () => {
        gate = undefined;
        release();
      };
    },
  };
}

describe('ProgressStore: reading the ticks (SD4, PD3)', () => {
  it('gives the saved ids and "loaded" for a file with ticks', async () => {
    const t = fakeTicks(() =>
      reply(
        200,
        file([
          [5, 'a'],
          [9, 'b'],
        ]),
      ),
    );
    const store = createProgressStore(t.fetchFn, { clock: new FakeClock(NOW) });
    expect(store.getState()).toBe('pending');
    expect(await store.loadTicks()).toEqual({
      owned: [5, 9],
      state: 'loaded',
      couldNotRead: false,
    });
    expect(store.getState()).toBe('loaded');
  });

  it('gives "none" with no notice for the empty first-run file', async () => {
    const store = createProgressStore(fakeTicks(() => reply(200, file([]))).fetchFn);
    expect(await store.loadTicks()).toEqual({ owned: [], state: 'none', couldNotRead: false });
  });

  it('gives "damaged" with the notice for a 422 and for a body it cannot use', async () => {
    const a = createProgressStore(fakeTicks(() => reply(422)).fetchFn);
    expect(await a.loadTicks()).toEqual({ owned: [], state: 'damaged', couldNotRead: true });
    const b = createProgressStore(
      fakeTicks(() =>
        reply(200, {
          version: 1,
          owned: [
            { itemId: 3, tickedAt: 'x' },
            { itemId: 3, tickedAt: 'y' },
          ],
        }),
      ).fetchFn,
    );
    expect((await b.loadTicks()).state).toBe('damaged');
    const c = createProgressStore(fakeTicks(() => reply(200, { version: 2, owned: [] })).fetchFn);
    expect((await c.loadTicks()).state).toBe('damaged');
  });

  it('gives "unavailable" with the notice for a 500, and without it when unreachable', async () => {
    const a = createProgressStore(fakeTicks(() => reply(500)).fetchFn);
    expect(await a.loadTicks()).toEqual({ owned: [], state: 'unavailable', couldNotRead: true });
    const b = createProgressStore(fakeTicks(() => Promise.reject(new TypeError('down'))).fetchFn);
    expect(await b.loadTicks()).toEqual({ owned: [], state: 'unavailable', couldNotRead: false });
  });

  it('turns a read still pending after 10 seconds into "unavailable" and ignores the late answer', async () => {
    const clock = new FakeClock(NOW);
    let answer: (v: Awaited<ReturnType<typeof reply>>) => void = () => undefined;
    const t = fakeTicks(() => new Promise((r) => (answer = r)));
    const store = createProgressStore(t.fetchFn, { clock });
    const load = store.loadTicks();
    await clock.advance(TICKS_READ_LIMIT_MS - 1);
    expect(store.getState()).toBe('pending');
    await clock.advance(1);
    expect(await load).toMatchObject({ state: 'unavailable' });
    answer(await reply(200, file([[1, 'a']])));
    await clock.advance(0);
    expect(store.getState()).toBe('unavailable');
  });

  it('reads once however often it is asked', async () => {
    let gets = 0;
    const store = createProgressStore(
      fakeTicks(() => {
        gets += 1;
        return reply(200, file([]));
      }).fetchFn,
    );
    await Promise.all([store.loadTicks(), store.loadTicks()]);
    await store.loadTicks();
    expect(gets).toBe(1);
  });
});

describe('ProgressStore: saving (PD2, SD1, SD5)', () => {
  it('sends nothing while the read is pending', async () => {
    const clock = new FakeClock(NOW);
    const t = fakeTicks(() => new Promise(() => undefined));
    const store = createProgressStore(t.fetchFn, { clock });
    void store.loadTicks();
    store.saveTicks([1, 2]);
    await store.whenSaved();
    expect(t.puts).toHaveLength(0);
  });

  it('sends three ticks made during one slow save as exactly two PUTs, the second holding all', async () => {
    const t = fakeTicks(() => reply(200, file([])));
    const store = createProgressStore(t.fetchFn, { clock: new FakeClock(NOW) });
    await store.loadTicks();
    const release = t.hold();
    store.saveTicks([1]);
    store.saveTicks([1, 2]);
    store.saveTicks([1, 2, 3]);
    store.saveTicks([1, 2, 3, 4]);
    await Promise.resolve();
    expect(t.puts).toHaveLength(1);
    release();
    await store.whenSaved();
    expect(t.puts).toHaveLength(2);
    expect(t.puts[1]?.owned.map((e) => e.itemId)).toEqual([1, 2, 3, 4]);
  });

  it('keeps the first tickedAt of each item, from the file and from the first tick', async () => {
    const clock = new FakeClock(NOW);
    const t = fakeTicks(() => reply(200, file([[7, '2026-01-01T00:00:00.000Z']])));
    const store = createProgressStore(t.fetchFn, { clock });
    await store.loadTicks();
    store.saveTicks([7, 8]);
    await store.whenSaved();
    await clock.advance(60_000);
    store.saveTicks([7, 8, 9]);
    await store.whenSaved();
    expect(t.puts[1]?.owned).toEqual([
      { itemId: 7, tickedAt: '2026-01-01T00:00:00.000Z' },
      { itemId: 8, tickedAt: new Date(NOW).toISOString() },
      { itemId: 9, tickedAt: new Date(NOW + 60_000).toISOString() },
    ]);
  });

  it('reports a failed save (500 and unreachable), then a good one', async () => {
    const results: boolean[] = [];
    let down = false;
    const t = fakeTicks(() => reply(200, file([])));
    const fetchFn: PageFetch = (url, init) =>
      down && init.method === 'PUT' ? Promise.reject(new TypeError('down')) : t.fetchFn(url, init);
    const store = createProgressStore(fetchFn, { onSaveResult: (ok) => results.push(ok) });
    await store.loadTicks();
    t.setPutStatus(500);
    store.saveTicks([1]);
    await store.whenSaved();
    down = true;
    store.saveTicks([1, 2]);
    await store.whenSaved();
    down = false;
    t.setPutStatus(204);
    store.saveTicks([1, 2, 3]);
    await store.whenSaved();
    expect(results).toEqual([false, false, true]);
  });

  it('turns "none" and "damaged" into "loaded" after the first good save, not after a failed one', async () => {
    const a = fakeTicks(() => reply(200, file([])));
    const none = createProgressStore(a.fetchFn);
    await none.loadTicks();
    none.saveTicks([4]);
    await none.whenSaved();
    expect(none.getState()).toBe('loaded');

    const b = fakeTicks(() => reply(422));
    const damaged = createProgressStore(b.fetchFn);
    await damaged.loadTicks();
    b.setPutStatus(500);
    damaged.saveTicks([4]);
    await damaged.whenSaved();
    expect(damaged.getState()).toBe('damaged');
    b.setPutStatus(204);
    damaged.saveTicks([4]);
    await damaged.whenSaved();
    expect(damaged.getState()).toBe('loaded');
  });

  it('counts a save with no answer for 10 seconds as failed', async () => {
    const clock = new FakeClock(NOW);
    const results: boolean[] = [];
    const t = fakeTicks(() => reply(200, file([])));
    const store = createProgressStore(t.fetchFn, { clock, onSaveResult: (ok) => results.push(ok) });
    await store.loadTicks();
    t.hold(); // never released
    store.saveTicks([1]);
    await clock.until(store.whenSaved());
    expect(results).toEqual([false]);
  });
});
