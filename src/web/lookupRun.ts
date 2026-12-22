// LookupRun (BR1.1 to BR1.10, RD4): looks every distinct item up through the queue and decides
// fresh, stale or not-found for each. One failed item never stops the others.

import { bossKey, checkPlace, PLACES_PATH } from '../shared/places.js';
import type { ItemFacts, LookupOutcome, Place } from '../shared/types.js';
import { lookupItem, PAGE_LOOKUP_TIMEOUT_MS } from './itemLookup.js';
import type { LookupReply, PageFetch } from './itemLookup.js';
import { createLookupQueue, MAX_PAUSE_MS, realClock } from './lookupQueue.js';
import type { Clock } from './lookupQueue.js';
import type { SavedMap } from './savedLookups.js';

/** Wait used when a 429 carries no wait time. */
export const DEFAULT_PAUSE_SECONDS = 5;

/** BR1.10: plain wording for an age, rounded down, singular for 1. */
export function ageText(ageMs: number): string {
  const minutes = Math.floor(Math.max(0, ageMs) / 60_000);
  if (minutes < 1) return 'less than a minute';
  const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return plural(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural(hours, 'hour');
  return plural(Math.floor(hours / 24), 'day');
}

export interface RunOptions {
  ids: number[];
  /** What the saved file held at the start of the run. */
  saved: SavedMap;
  fetchFn: PageFetch;
  clock?: Clock;
  timeoutMs?: number;
  /** Called as each item finishes, with the count done so far. */
  onOutcome?: (outcome: LookupOutcome, done: number, total: number) => void;
}

export interface RunResult {
  /** One outcome per distinct id, in the order of `ids`. */
  outcomes: LookupOutcome[];
  /** Facts of the items that came back fresh. */
  fresh: Map<number, ItemFacts>;
  /** The oldest `savedAt` among the stale items, in milliseconds, when any is stale. */
  oldestStaleSavedAtMs: number | undefined;
  /** The program could not be reached for at least one item. */
  programUnreachable: boolean;
}

function fallback(
  itemId: number,
  saved: SavedMap,
  nowMs: number,
  why: string,
): { outcome: LookupOutcome; savedAtMs?: number } {
  const entry = saved.get(itemId);
  if (entry === undefined) {
    return {
      outcome: {
        itemId,
        freshness: 'not-found',
        ageOfResult: null,
        reason: `${why} and there is no earlier lookup`,
        facts: null,
      },
    };
  }
  const savedAtMs = Date.parse(entry.savedAt);
  const age = ageText(nowMs - savedAtMs);
  return {
    outcome: {
      itemId,
      freshness: 'stale',
      ageOfResult: age,
      reason: `${why}; using the lookup from ${age} ago`,
      facts: entry.facts,
    },
    savedAtMs,
  };
}

export async function runLookups(options: RunOptions): Promise<RunResult> {
  const clock = options.clock ?? realClock;
  const queue = createLookupQueue(clock);
  const total = options.ids.length;
  const byId = new Map<number, LookupOutcome>();
  const fresh = new Map<number, ItemFacts>();
  let oldestStaleSavedAtMs: number | undefined;
  let programUnreachable = false;
  let done = 0;

  async function ask(itemId: number): Promise<LookupReply> {
    const first = await queue.run(() =>
      lookupItem(itemId, options.fetchFn, options.timeoutMs, clock),
    );
    if (first.ok || first.reason !== 'slow-down') return first;
    // BR1.6: wait as told, once; a wait over 60 seconds or a second 429 ends the item.
    const waitMs = (first.retryAfterSeconds ?? DEFAULT_PAUSE_SECONDS) * 1000;
    if (waitMs > MAX_PAUSE_MS) return first;
    queue.pause(waitMs);
    return queue.run(() => lookupItem(itemId, options.fetchFn, options.timeoutMs, clock));
  }

  async function one(itemId: number): Promise<void> {
    const reply = await ask(itemId);
    let outcome: LookupOutcome;
    if (reply.ok) {
      fresh.set(itemId, reply.facts);
      outcome = { itemId, freshness: 'fresh', ageOfResult: null, reason: null, facts: reply.facts };
    } else if (reply.reason === 'not-found') {
      // BR1.4: Wowhead not knowing the item is not-found, even with a saved result.
      outcome = {
        itemId,
        freshness: 'not-found',
        ageOfResult: null,
        reason: reply.message,
        facts: null,
      };
    } else {
      if (reply.reason === 'program-unreachable') programUnreachable = true;
      const result = fallback(itemId, options.saved, clock.now(), 'Wowhead could not be reached');
      outcome = result.outcome;
      if (result.savedAtMs !== undefined) {
        oldestStaleSavedAtMs = Math.min(oldestStaleSavedAtMs ?? result.savedAtMs, result.savedAtMs);
      }
    }
    byId.set(itemId, outcome);
    done += 1;
    options.onOutcome?.(outcome, done, total);
  }

  await Promise.all(options.ids.map((id) => one(id)));
  const outcomes = options.ids.flatMap((id) => {
    const outcome = byId.get(id);
    return outcome === undefined ? [] : [outcome];
  });
  return { outcomes, fresh, oldestStaleSavedAtMs, programUnreachable };
}

// ---- U3 place step (C9, PD6, RD6, Workflow 4) ----

export type PlaceReply =
  | { ok: true; place: Place }
  | { ok: false; reason: 'slow-down'; retryAfterSeconds: number | null }
  | { ok: false; reason: 'not-found' | 'failed' | 'timeout' | 'program-unreachable' };

async function retryAfterFromBody(response: { json(): Promise<unknown> }): Promise<number | null> {
  try {
    const data = await response.json();
    const seconds =
      typeof data === 'object' && data !== null
        ? (data as Record<string, unknown>).retryAfterSeconds
        : undefined;
    return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
  } catch {
    return null;
  }
}

async function askPlace(
  boss: string,
  fetchFn: PageFetch,
  signal: AbortSignal,
): Promise<PlaceReply> {
  try {
    const response = await fetchFn(`${PLACES_PATH}?boss=${encodeURIComponent(boss)}`, { signal });
    if (response.status === 404) return { ok: false, reason: 'not-found' };
    if (response.status === 429) {
      return {
        ok: false,
        reason: 'slow-down',
        retryAfterSeconds: await retryAfterFromBody(response),
      };
    }
    if (!response.ok) return { ok: false, reason: 'failed' };
    // SD6: every answer's shape is checked, and it must be for the boss that was asked.
    const place = checkPlace(await response.json());
    if (place === undefined || bossKey(place.boss) !== bossKey(boss)) {
      return { ok: false, reason: 'failed' };
    }
    return { ok: true, place };
  } catch {
    return { ok: false, reason: signal.aborted ? 'timeout' : 'program-unreachable' };
  }
}

/** One place request with the page's 10-second wait; never throws. */
export function lookupPlace(
  boss: string,
  fetchFn: PageFetch,
  timeoutMs: number = PAGE_LOOKUP_TIMEOUT_MS,
  clock: Clock = realClock,
): Promise<PlaceReply> {
  const controller = new AbortController();
  return new Promise<PlaceReply>((resolve) => {
    const cancel = clock.setTimer(() => {
      controller.abort();
      resolve({ ok: false, reason: 'timeout' });
    }, timeoutMs);
    void askPlace(boss, fetchFn, controller.signal).then((reply) => {
      cancel();
      resolve(reply);
    });
  });
}

export interface PlaceRunOptions {
  bosses: string[];
  fetchFn: PageFetch;
  clock?: Clock;
  timeoutMs?: number;
  /** Called as each boss finishes, with the count done so far. */
  onPlace?: (done: number, total: number) => void;
}

export interface PlaceRunResult {
  /** The places found, in the order of `bosses`. */
  found: Place[];
  /** BR1.16: bosses whose place was not found this time; they stay Unknown and are not saved. */
  notFound: number;
}

/**
 * Workflow 4 (PD6): asks for each boss through the same queue as the items (2 in flight, 200 ms
 * apart, 10-second page wait), with the same 429 rule: wait as told once, then give up on it.
 */
export async function runPlaceLookups(options: PlaceRunOptions): Promise<PlaceRunResult> {
  const clock = options.clock ?? realClock;
  const queue = createLookupQueue(clock);
  const total = options.bosses.length;
  const byBoss = new Map<string, Place>();
  let done = 0;

  async function ask(boss: string): Promise<PlaceReply> {
    const first = await queue.run(() =>
      lookupPlace(boss, options.fetchFn, options.timeoutMs, clock),
    );
    if (first.ok || first.reason !== 'slow-down') return first;
    const waitMs = (first.retryAfterSeconds ?? DEFAULT_PAUSE_SECONDS) * 1000;
    if (waitMs > MAX_PAUSE_MS) return first;
    queue.pause(waitMs);
    return queue.run(() => lookupPlace(boss, options.fetchFn, options.timeoutMs, clock));
  }

  await Promise.all(
    options.bosses.map(async (boss) => {
      const reply = await ask(boss);
      if (reply.ok) byBoss.set(boss, reply.place);
      done += 1;
      options.onPlace?.(done, total);
    }),
  );
  const found = options.bosses.flatMap((boss) => {
    const place = byBoss.get(boss);
    return place === undefined ? [] : [place];
  });
  return { found, notFound: total - found.length };
}
