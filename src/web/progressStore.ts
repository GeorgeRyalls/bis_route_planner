// ProgressStore (C3 page side; PD2, PD3, SD4, SD5): reads the ticks file once when the page
// opens and saves the whole file after each tick, one save at a time, the last state winning.
//
// Ticks state (SD4):
//   pending      the read has not answered yet; a save is held (nothing is sent), and the page
//                sends the merged set once the read ends
//   loaded       the file was read and holds ticks, or a save has gone through
//   none         the file was read and holds no ticks (the first run)
//   damaged      the file is damaged or has another version (422, or a body the page can't use)
//   unavailable  the program can't be reached, answered 500, or the read took over 10 seconds

import type { PageFetch } from './itemLookup.js';
import { realClock } from './lookupQueue.js';
import type { Clock } from './lookupQueue.js';

export const TICKS_URL = '/api/ticks';
/** A read still pending after this long counts as `unavailable` (review note from NFR Design). */
export const TICKS_READ_LIMIT_MS = 10_000;
/** A save with no answer after this long counts as failed. */
export const TICKS_SAVE_LIMIT_MS = 10_000;

export const TICKS_DAMAGED_NOTICE =
  "Your saved ticks couldn't be read, so you're starting with none.";
export const TICKS_SAVE_FAILED =
  "Your ticks couldn't be saved; they'll be kept until you close the page.";

export type TicksState = 'pending' | 'loaded' | 'none' | 'damaged' | 'unavailable';

export interface TicksLoad {
  /** The owned item ids from the file (empty unless the state is `loaded`). */
  owned: number[];
  state: Exclude<TicksState, 'pending'>;
  /**
   * True when the person must be told the saved ticks couldn't be read: a damaged file, another
   * version, or a file that is there but could not be read (500). Not for an unreachable program,
   * which the page's existing line covers.
   */
  couldNotRead: boolean;
}

export interface ProgressStoreOptions {
  clock?: Clock;
  /** Called after each save with whether it went through (SD5). */
  onSaveResult?: (ok: boolean) => void;
}

export interface ProgressStore {
  /** Reads the ticks file. The read starts on the first call; later calls share it. */
  loadTicks(): Promise<TicksLoad>;
  getState(): TicksState;
  /** Saves the whole owned set (queued; never waits on the caller). Held while `pending`. */
  saveTicks(owned: Iterable<number>): void;
  /** Resolves when no save is running or waiting. */
  whenSaved(): Promise<void>;
}

interface OwnedEntry {
  itemId: number;
  tickedAt: string;
}

/** The C3 shape: version 1, `owned` entries with a whole-number id and a string time, no repeats. */
export function parseTicksFile(data: unknown): OwnedEntry[] | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const d = data as Record<string, unknown>;
  if (d.version !== 1 || !Array.isArray(d.owned)) return undefined;
  const seen = new Set<number>();
  const entries: OwnedEntry[] = [];
  for (const entry of d.owned as unknown[]) {
    if (typeof entry !== 'object' || entry === null) return undefined;
    const e = entry as Record<string, unknown>;
    if (typeof e.itemId !== 'number' || !Number.isInteger(e.itemId) || e.itemId < 1) {
      return undefined;
    }
    if (typeof e.tickedAt !== 'string' || seen.has(e.itemId)) return undefined;
    seen.add(e.itemId);
    entries.push({ itemId: e.itemId, tickedAt: e.tickedAt });
  }
  return entries;
}

/** Runs `work` with an abort signal; gives `fallback` when it takes longer than `ms`. */
function withLimit<T>(
  clock: Clock,
  ms: number,
  fallback: T,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  return new Promise<T>((resolve) => {
    const cancel = clock.setTimer(() => {
      controller.abort();
      resolve(fallback); // whatever answers later is ignored
    }, ms);
    void work(controller.signal).then((value) => {
      cancel();
      resolve(value);
    });
  });
}

export function createProgressStore(
  fetchFn: PageFetch,
  options: ProgressStoreOptions = {},
): ProgressStore {
  const clock = options.clock ?? realClock;
  let state: TicksState = 'pending';
  let loading: Promise<TicksLoad> | undefined;
  /** The first tick time of each owned item (SD1). */
  const tickedAt = new Map<number, string>();
  /** The latest owned set not yet sent; at most one save is in flight (PD2). */
  let waiting: number[] | undefined;
  let pumping: Promise<void> | undefined;

  const unavailable = (couldNotRead: boolean): { load: TicksLoad; entries: OwnedEntry[] } => ({
    load: { owned: [], state: 'unavailable', couldNotRead },
    entries: [],
  });
  const damaged = (): { load: TicksLoad; entries: OwnedEntry[] } => ({
    load: { owned: [], state: 'damaged', couldNotRead: true },
    entries: [],
  });

  async function ask(signal: AbortSignal): Promise<{ load: TicksLoad; entries: OwnedEntry[] }> {
    try {
      const response = await fetchFn(TICKS_URL, { signal });
      if (response.status === 200) {
        const entries = parseTicksFile(await response.json());
        if (entries === undefined) return damaged();
        const owned = entries.map((e) => e.itemId);
        return {
          load: { owned, state: owned.length > 0 ? 'loaded' : 'none', couldNotRead: false },
          entries,
        };
      }
      if (response.status === 422) return damaged();
      // 500: the file is there but could not be read. Saves wait for a tick after the notice.
      return unavailable(response.status === 500);
    } catch {
      return unavailable(false);
    }
  }

  function loadTicks(): Promise<TicksLoad> {
    loading ??= withLimit(clock, TICKS_READ_LIMIT_MS, unavailable(false), ask).then(
      ({ load, entries }) => {
        state = load.state;
        // The file's time is the first tick time; it wins over a tick made while reading.
        for (const entry of entries) tickedAt.set(entry.itemId, entry.tickedAt);
        return load;
      },
    );
    return loading;
  }

  async function put(ids: number[]): Promise<boolean> {
    const owned = ids.map((itemId) => ({ itemId, tickedAt: tickedAt.get(itemId) ?? '' }));
    const body = JSON.stringify({ version: 1, owned });
    return withLimit(clock, TICKS_SAVE_LIMIT_MS, false, async (signal) => {
      try {
        const response = await fetchFn(TICKS_URL, {
          signal,
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body,
        });
        return response.status === 204; // SD5: any other answer is a failed save
      } catch {
        return false;
      }
    });
  }

  async function pump(): Promise<void> {
    while (waiting !== undefined) {
      const ids = waiting;
      waiting = undefined;
      const ok = await put(ids);
      // After a good save the file holds exactly what the page has.
      if (ok) state = 'loaded';
      options.onSaveResult?.(ok);
    }
    pumping = undefined;
  }

  function saveTicks(owned: Iterable<number>): void {
    const ids = [...new Set(owned)];
    const now = new Date(clock.now()).toISOString();
    for (const id of [...tickedAt.keys()]) if (!ids.includes(id)) tickedAt.delete(id);
    for (const id of ids) if (!tickedAt.has(id)) tickedAt.set(id, now);
    // SD4 pending: nothing is sent until the read ends; the page then saves the merged set.
    if (state === 'pending') return;
    waiting = ids;
    pumping ??= pump();
  }

  return {
    loadTicks,
    getState: () => state,
    saveTicks,
    whenSaved: () => pumping ?? Promise.resolve(),
  };
}
