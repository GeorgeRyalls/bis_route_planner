// PlaceResolver (PD7, SD5, SC3, OD3, BR1.14): finds where a boss is with up to three Wowhead
// requests in a row (search, boss, zone) under one 8-second limit counted from when the
// resolution starts. At most 2 resolutions run at once and up to 20 more wait; beyond that the
// answer is `rate-limited` with a 1-second wait. A memo by boss name holds in-progress and found
// places (so a second request for the same boss waits for the first), and found zones are kept by
// zone number; failures are removed as soon as they end. Both memos hold at most 500 entries.
// Since 2026-12-22 (PD8) the zone memo lives in zoneMemo.ts and is shared with the item reader.

import { bossKey } from '../shared/places.js';
import type { Place } from '../shared/types.js';
import { npcZone, searchBoss } from './placeReader.js';
import type { PlaceError } from './placeReader.js';
import type { FetchFn } from './config.js';
import { MAX_MEMO_ENTRIES, createZoneMemo, trimOldest } from './zoneMemo.js';
import type { ZoneMemo } from './zoneMemo.js';

export { MAX_MEMO_ENTRIES };

/** PD7: the three requests together get 8 seconds. */
export const PLACE_TIMEOUT_MS = 8000;
/** SD5: resolutions running at once, and how many more may wait. */
export const MAX_RESOLVING = 2;
export const MAX_WAITING = 20;
/** SD5: the wait given when too many requests are waiting. */
export const BUSY_RETRY_AFTER_SECONDS = 1;

export type PlaceResult = { ok: true; place: Place } | { ok: false; error: PlaceError };

/** Runs `fn` after `ms`; the returned function cancels it. Tests pass a fake one. */
export type SetTimer = (fn: () => void, ms: number) => () => void;

const realSetTimer: SetTimer = (fn, ms) => {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
};

export interface PlaceResolverDeps {
  fetchFn: FetchFn;
  setTimer?: SetTimer;
  timeoutMs?: number;
  maxResolving?: number;
  maxWaiting?: number;
  maxMemoEntries?: number;
  /** PD8: the zone memo shared with the item reader; one is made when none is given. */
  zoneMemo?: ZoneMemo;
}

export interface PlaceResolver {
  resolve(boss: string): Promise<PlaceResult>;
  /** For tests and the log: how many bosses and zones are kept. */
  memoSizes(): { bosses: number; zones: number };
}

export function createPlaceResolver(deps: PlaceResolverDeps): PlaceResolver {
  const setTimer = deps.setTimer ?? realSetTimer;
  const timeoutMs = deps.timeoutMs ?? PLACE_TIMEOUT_MS;
  const maxResolving = deps.maxResolving ?? MAX_RESOLVING;
  const maxWaiting = deps.maxWaiting ?? MAX_WAITING;
  const maxMemo = deps.maxMemoEntries ?? MAX_MEMO_ENTRIES;
  const bosses = new Map<string, Promise<PlaceResult>>();
  const zones = deps.zoneMemo ?? createZoneMemo({ fetchFn: deps.fetchFn, maxEntries: maxMemo });
  const waiting: (() => void)[] = [];
  let resolving = 0;

  function release(): void {
    resolving -= 1;
    const next = waiting.shift();
    if (next !== undefined) {
      resolving += 1;
      next();
    }
  }

  /** The three requests in a row under one 8-second limit (PD7). */
  async function work(boss: string): Promise<PlaceResult> {
    const controller = new AbortController();
    let timedOut = false;
    let cancel: () => void = () => undefined;
    const timeout = new Promise<PlaceResult>((resolve) => {
      cancel = setTimer(() => {
        timedOut = true;
        controller.abort();
        resolve({ ok: false, error: { kind: 'timeout', message: 'stopped waiting for Wowhead' } });
      }, timeoutMs);
    });
    const steps = (async (): Promise<PlaceResult> => {
      const npc = await searchBoss(boss, deps.fetchFn, controller.signal);
      if (!npc.ok) return npc;
      const zoneId = await npcZone(npc.value, deps.fetchFn, controller.signal);
      if (!zoneId.ok) return zoneId;
      // BR1.14: a zone from the memo, or asked once and kept when found.
      const zone = await zones.get(zoneId.value, controller.signal);
      if (!zone.ok) return zone;
      return { ok: true, place: { boss, ...zone.value } };
    })();
    try {
      const result = await Promise.race([steps, timeout]);
      return timedOut
        ? { ok: false, error: { kind: 'timeout', message: 'stopped waiting for Wowhead' } }
        : result;
    } finally {
      cancel();
    }
  }

  function start(boss: string): Promise<PlaceResult> {
    if (resolving >= maxResolving && waiting.length >= maxWaiting) {
      return Promise.resolve({
        ok: false,
        error: {
          kind: 'rate-limited',
          message: 'Too many place requests are waiting',
          retryAfterSeconds: BUSY_RETRY_AFTER_SECONDS,
        },
      });
    }
    return new Promise<PlaceResult>((resolve) => {
      const run = (): void => {
        // The 8 seconds start here, not while waiting for a free place.
        work(boss)
          .then(resolve, () =>
            resolve({ ok: false, error: { kind: 'upstream', message: 'the lookup failed' } }),
          )
          .finally(release);
      };
      if (resolving < maxResolving) {
        resolving += 1;
        run();
      } else {
        waiting.push(run);
      }
    });
  }

  return {
    resolve(boss) {
      const name = boss.replace(/\s+/g, ' ').trim();
      const key = bossKey(name);
      const kept = bosses.get(key);
      if (kept !== undefined) return kept;
      const asking = start(name).then((result) => {
        // NFR10.8: failures and not-found are not kept, so the next build asks again.
        if (!result.ok && bosses.get(key) === asking) bosses.delete(key);
        return result;
      });
      bosses.set(key, asking);
      trimOldest(bosses, maxMemo);
      return asking;
    },
    memoSizes: () => ({ bosses: bosses.size, zones: zones.size() }),
  };
}
