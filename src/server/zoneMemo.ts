// ZoneMemo (BR1.14, BR1.19, PD8, SC3, SC4): zones read from Wowhead, kept by zone number and
// shared by the item reader and the place resolver. The same memo rules serve the box memo in
// wowheadReader.ts: at most 500 entries with the oldest dropped, an ask in progress is shared,
// failures are removed as soon as they end, and a reader waiting on another's ask keeps its own
// time limit (when that other ask timed out, it asks again under its own signal).

import { readZone } from './placeReader.js';
import type { Step, ZoneInfo } from './placeReader.js';
import type { FetchFn } from './config.js';

/** SC3, SC4: entries kept in each memo. */
export const MAX_MEMO_ENTRIES = 500;

/** Keeps a map at `max` entries by dropping the oldest. */
export function trimOldest<K, V>(map: Map<K, V>, max: number): void {
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done === true) return;
    map.delete(oldest.value);
  }
}

export interface SharedMemo<K, R> {
  get(key: K, signal: AbortSignal): Promise<R>;
  size(): number;
}

export interface SharedMemoOptions<K, R> {
  ask: (key: K, signal: AbortSignal) => Promise<R>;
  /** True for a result worth keeping. */
  keep: (result: R) => boolean;
  /** True for a result that ended because its own time limit ended. */
  timedOut: (result: R) => boolean;
  maxEntries?: number;
}

export function createSharedMemo<K, R>(options: SharedMemoOptions<K, R>): SharedMemo<K, R> {
  const max = options.maxEntries ?? MAX_MEMO_ENTRIES;
  const kept = new Map<K, Promise<R>>();

  function ask(key: K, signal: AbortSignal): Promise<R> {
    const asking: Promise<R> = options.ask(key, signal).then((result) => {
      if (!options.keep(result) && kept.get(key) === asking) kept.delete(key);
      return result;
    });
    kept.set(key, asking);
    trimOldest(kept, max);
    return asking;
  }

  return {
    get(key, signal) {
      const shared = kept.get(key);
      if (shared === undefined) return ask(key, signal);
      // Another reader is asking under its own limit. If that limit ends first, this one asks
      // again under its own rather than taking the other's time-out (PD7, PD8).
      return shared.then((result) =>
        options.timedOut(result) && !signal.aborted ? ask(key, signal) : result,
      );
    },
    size: () => kept.size,
  };
}

export type ZoneMemo = SharedMemo<number, Step<ZoneInfo>>;

export interface ZoneMemoDeps {
  fetchFn: FetchFn;
  maxEntries?: number;
}

/** BR1.14, BR1.19: one zone memo for the whole program. */
export function createZoneMemo(deps: ZoneMemoDeps): ZoneMemo {
  return createSharedMemo<number, Step<ZoneInfo>>({
    ask: (zoneId, signal) => readZone(zoneId, deps.fetchFn, signal),
    keep: (step) => step.ok,
    timedOut: (step) => !step.ok && step.error.kind === 'timeout',
    ...(deps.maxEntries === undefined ? {} : { maxEntries: deps.maxEntries }),
  });
}
