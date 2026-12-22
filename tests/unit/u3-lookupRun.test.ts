import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseItemAnswer } from '../../src/server/wowheadReader.js';
import type { ItemFacts, LookupOutcome } from '../../src/shared/types.js';
import { lookupItem } from '../../src/web/itemLookup.js';
import type { PageFetch } from '../../src/web/itemLookup.js';
import { ageText, runLookups } from '../../src/web/lookupRun.js';
import { parseSavedFile, readSaved, writeSaved } from '../../src/web/savedLookups.js';
import type { SavedMap } from '../../src/web/savedLookups.js';
import { FakeClock } from '../helpers/fakeClock.js';

// The saved Wowhead answer is parsed by the program's own reader, as it would be live.
const fixture = readFileSync(
  join(process.cwd(), 'tests/fixtures/wowhead/item-18723-drop.json'),
  'utf8',
);
const factsFor = (id: number): ItemFacts => {
  const facts = parseItemAnswer(id, fixture);
  if (facts === null) throw new Error('fixture could not be read');
  return facts;
};

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const idOf = (url: string): number => Number(url.split('/').pop());

type Reply = { ok: boolean; status: number; json(): Promise<unknown> };
const reply = (status: number, body: unknown = {}): Reply => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});
const good = (id: number): Reply => reply(200, factsFor(id));

function savedWith(ids: number[], hoursAgo = 3): SavedMap {
  const map: SavedMap = new Map();
  for (const id of ids) {
    map.set(id, {
      itemId: id,
      savedAt: new Date(NOW - hoursAgo * HOUR).toISOString(),
      facts: { ...factsFor(id), name: `Saved ${id}` },
    });
  }
  return map;
}

/** Answers after `ms` of fake time. */
const after = (clock: FakeClock, ms: number, value: Reply): Promise<Reply> =>
  new Promise((resolve) => {
    clock.setTimer(() => resolve(value), ms);
  });

describe('lookup run', () => {
  it('marks good answers fresh and reports progress for each finished item', async () => {
    const clock = new FakeClock(NOW);
    const seen: string[] = [];
    const fetchFn: PageFetch = (url) => Promise.resolve(good(idOf(url)));
    const result = await clock.until(
      runLookups({
        ids: [1, 2, 3],
        saved: new Map(),
        fetchFn,
        clock,
        onOutcome: (o, done, total) => seen.push(`${o.itemId}:${o.freshness}:${done}/${total}`),
      }),
    );
    expect(result.outcomes.map((o) => o.freshness)).toEqual(['fresh', 'fresh', 'fresh']);
    expect(result.fresh.size).toBe(3);
    expect(seen).toEqual(['1:fresh:1/3', '2:fresh:2/3', '3:fresh:3/3']);
    expect(result.oldestStaleSavedAtMs).toBeUndefined();
  });

  it('gives not-found for a 404 even when a saved result exists (BR1.4)', async () => {
    const clock = new FakeClock(NOW);
    const result = await clock.until(
      runLookups({
        ids: [5],
        saved: savedWith([5]),
        fetchFn: () => Promise.resolve(reply(404)),
        clock,
      }),
    );
    expect(result.outcomes[0]).toMatchObject({ freshness: 'not-found', facts: null });
  });

  it('uses the saved result, marked stale with its age, on 502 and 504 (BR1.3)', async () => {
    for (const status of [502, 504]) {
      const clock = new FakeClock(NOW);
      const result = await clock.until(
        runLookups({
          ids: [5],
          saved: savedWith([5], 3),
          fetchFn: () => Promise.resolve(reply(status)),
          clock,
        }),
      );
      expect(result.outcomes[0]).toMatchObject({
        freshness: 'stale',
        ageOfResult: '3 hours',
        facts: { name: 'Saved 5' },
      });
      expect(result.oldestStaleSavedAtMs).toBe(NOW - 3 * HOUR);
    }
  });

  it('gives not-found with a reason when nothing was saved (BR1.3)', async () => {
    const clock = new FakeClock(NOW);
    const result = await clock.until(
      runLookups({
        ids: [5],
        saved: new Map(),
        fetchFn: () => Promise.resolve(reply(502)),
        clock,
      }),
    );
    expect(result.outcomes[0]).toMatchObject({ freshness: 'not-found', facts: null });
    expect(result.outcomes[0]?.reason).toContain('no earlier lookup');
  });

  it('stops waiting after 10 seconds, uses the saved result, and ignores a late answer', async () => {
    const clock = new FakeClock(NOW);
    const fetchFn: PageFetch = (url) => after(clock, 15_000, good(idOf(url))); // ignores the abort
    const start = clock.now();
    const result = await clock.until(
      runLookups({ ids: [7], saved: savedWith([7], 1), fetchFn, clock }),
    );
    expect(clock.now() - start).toBe(10_000);
    expect(result.outcomes[0]).toMatchObject({ freshness: 'stale', ageOfResult: '1 hour' });
    await clock.advance(10_000); // the late answer arrives now
    expect(result.fresh.size).toBe(0);
    expect(result.outcomes[0]?.freshness).toBe('stale');
  });

  it('lets one failed item go by without stopping the others', async () => {
    const clock = new FakeClock(NOW);
    const fetchFn: PageFetch = (url) =>
      idOf(url) === 2
        ? Promise.reject(new TypeError('fetch failed'))
        : Promise.resolve(good(idOf(url)));
    const result = await clock.until(
      runLookups({ ids: [1, 2, 3], saved: new Map(), fetchFn, clock }),
    );
    expect(result.outcomes.map((o) => o.freshness)).toEqual(['fresh', 'not-found', 'fresh']);
    expect(result.programUnreachable).toBe(true);
  });

  it('waits as told after a 429, then asks again (BR1.6)', async () => {
    const clock = new FakeClock(NOW);
    const starts: number[] = [];
    let calls = 0;
    const fetchFn: PageFetch = (url) => {
      starts.push(clock.now() - NOW);
      calls += 1;
      return Promise.resolve(calls === 1 ? reply(429, { retryAfterSeconds: 6 }) : good(idOf(url)));
    };
    const result = await clock.until(runLookups({ ids: [9], saved: new Map(), fetchFn, clock }));
    expect(result.outcomes[0]?.freshness).toBe('fresh');
    expect(starts).toHaveLength(2);
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(6000);
  });

  it('ends the item on a second 429 for it', async () => {
    const clock = new FakeClock(NOW);
    let calls = 0;
    const fetchFn: PageFetch = () => {
      calls += 1;
      return Promise.resolve(reply(429, { retryAfterSeconds: 1 }));
    };
    const result = await clock.until(
      runLookups({ ids: [9], saved: savedWith([9]), fetchFn, clock }),
    );
    expect(calls).toBe(2);
    expect(result.outcomes[0]?.freshness).toBe('stale');
  });

  it('does not wait when the 429 asks for more than 60 seconds, and a 429 with no wait uses 5', async () => {
    const clock = new FakeClock(NOW);
    let calls = 0;
    const long = await clock.until(
      runLookups({
        ids: [9],
        saved: new Map(),
        fetchFn: () => {
          calls += 1;
          return Promise.resolve(reply(429, { retryAfterSeconds: 90 }));
        },
        clock,
      }),
    );
    expect(calls).toBe(1);
    expect(long.outcomes[0]?.freshness).toBe('not-found');

    const starts: number[] = [];
    let n = 0;
    const clock2 = new FakeClock(NOW);
    await clock2.until(
      runLookups({
        ids: [9],
        saved: new Map(),
        fetchFn: (url) => {
          starts.push(clock2.now());
          n += 1;
          return Promise.resolve(n === 1 ? reply(429, 'not an object') : good(idOf(url)));
        },
        clock: clock2,
      }),
    );
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(5000);
  });

  it('runs 17 items of 3 seconds each in under 28 seconds, 2 at a time, 200 ms apart', async () => {
    const clock = new FakeClock(NOW);
    let inFlight = 0;
    let peak = 0;
    const starts: number[] = [];
    const fetchFn: PageFetch = async (url) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      starts.push(clock.now());
      const answer = await after(clock, 3000, good(idOf(url)));
      inFlight -= 1;
      return answer;
    };
    const ids = Array.from({ length: 17 }, (_, i) => i + 1);
    const start = clock.now();
    const result = await clock.until(runLookups({ ids, saved: new Map(), fetchFn, clock }));
    expect(clock.now() - start).toBeLessThanOrEqual(28_000);
    expect(peak).toBe(2);
    for (let i = 1; i < starts.length; i += 1) {
      expect((starts[i] ?? 0) - (starts[i - 1] ?? 0)).toBeGreaterThanOrEqual(200);
    }
    expect(result.outcomes).toHaveLength(17);
  });

  it('words the age plainly, rounded down, singular for 1 (BR1.10)', () => {
    const minute = 60_000;
    expect(ageText(0)).toBe('less than a minute');
    expect(ageText(-5)).toBe('less than a minute');
    expect(ageText(59_999)).toBe('less than a minute');
    expect(ageText(minute)).toBe('1 minute');
    expect(ageText(59 * minute + 59_000)).toBe('59 minutes');
    expect(ageText(HOUR)).toBe('1 hour');
    expect(ageText(23 * HOUR + 59 * minute)).toBe('23 hours');
    expect(ageText(24 * HOUR)).toBe('1 day');
    expect(ageText(75 * HOUR)).toBe('3 days');
  });
});

describe('item lookup answers', () => {
  it('reads a 429 wait from the body, and treats a bad body as no wait', async () => {
    const clock = new FakeClock(NOW);
    const withWait = await lookupItem(
      1,
      () => Promise.resolve(reply(429, { retryAfterSeconds: 4 })),
      1000,
      clock,
    );
    expect(withWait).toMatchObject({ reason: 'slow-down', retryAfterSeconds: 4 });
    const noWait = await lookupItem(
      1,
      () => Promise.resolve({ ok: false, status: 429, json: () => Promise.reject(new Error('x')) }),
      1000,
      clock,
    );
    expect(noWait).toMatchObject({ reason: 'slow-down', retryAfterSeconds: null });
  });
});

describe('saved lookups on the page side', () => {
  const fileBody = (lookups: unknown[], version = 1) => ({ version, lookups });
  const entry = (id: number, savedAt = '2026-12-01T10:00:00.000Z') => ({
    itemId: id,
    savedAt,
    facts: factsFor(id),
  });

  it('reads a good file and says nothing on an empty first-run list (BR1.9)', async () => {
    const empty = await readSaved(() => Promise.resolve(reply(200, fileBody([]))));
    expect(empty.saved.size).toBe(0);
    expect(empty.notice).toBeUndefined();
    const full = await readSaved(() => Promise.resolve(reply(200, fileBody([entry(1), entry(2)]))));
    expect([...full.saved.keys()]).toEqual([1, 2]);
    expect(full.notice).toBeUndefined();
  });

  it('gives one notice and starts empty on 422, another status, a bad file or no program', async () => {
    const bad: (() => Promise<Reply>)[] = [
      () => Promise.resolve(reply(422)),
      () => Promise.resolve(reply(500)),
      () => Promise.resolve(reply(200, fileBody([], 2))),
      () => Promise.resolve(reply(200, 'text')),
      () => Promise.reject(new TypeError('fetch failed')),
    ];
    for (const fetchFn of bad) {
      const result = await readSaved(fetchFn);
      expect(result.saved.size).toBe(0);
      expect(result.notice).toContain('could not be read');
    }
  });

  it('drops an entry whose time or facts cannot be read, keeping the rest', () => {
    const map = parseSavedFile(
      fileBody([
        entry(1),
        entry(2, 'not a time'),
        { itemId: 3, savedAt: '2026-12-01T10:00:00.000Z', facts: { nope: true } },
        { itemId: 0, savedAt: '2026-12-01T10:00:00.000Z', facts: factsFor(0) },
        'junk',
        { ...entry(4), savedAt: 12 },
      ]),
    );
    expect([...(map?.keys() ?? [])]).toEqual([1]);
    expect(parseSavedFile(null)).toBeUndefined();
  });

  it('writes the whole file once through PUT and reports no notice on 204', async () => {
    const sent: { method?: string; body?: string }[] = [];
    const fetchFn: PageFetch = (_url, init) => {
      sent.push({ method: init.method, body: init.body });
      return Promise.resolve(reply(204));
    };
    const result = await writeSaved(fetchFn, savedWith([1, 2]));
    expect(result.notice).toBeUndefined();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe('PUT');
    expect(parseSavedFile(JSON.parse(sent[0]?.body ?? ''))?.size).toBe(2);
  });

  it('gives one notice when the write fails with 500 or the program is gone', async () => {
    for (const fetchFn of [
      () => Promise.resolve(reply(500)),
      () => Promise.reject(new TypeError('fetch failed')),
    ] as PageFetch[]) {
      const result = await writeSaved(fetchFn, savedWith([1]));
      expect(result.notice).toContain('could not be saved');
    }
  });

  it('finishes a run outcome list in the order of the ids', async () => {
    const clock = new FakeClock(NOW);
    const slowFirst: PageFetch = (url) =>
      idOf(url) === 1 ? after(clock, 2000, good(1)) : Promise.resolve(good(idOf(url)));
    const outcomes: LookupOutcome[] = [];
    const result = await clock.until(
      runLookups({
        ids: [1, 2],
        saved: new Map(),
        fetchFn: slowFirst,
        clock,
        onOutcome: (o) => outcomes.push(o),
      }),
    );
    expect(outcomes.map((o) => o.itemId)).toEqual([2, 1]); // as answers arrive
    expect(result.outcomes.map((o) => o.itemId)).toEqual([1, 2]); // in id order
  });
});
