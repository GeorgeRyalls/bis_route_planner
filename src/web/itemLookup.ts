// ItemLookup (C1 client side): asks the local program for one item, never throws.
// The page waits at most 10 seconds for one answer (BR1.5); an answer that comes later is ignored.

import type { ItemFacts } from '../shared/types.js';
import { realClock } from './lookupQueue.js';
import type { Clock } from './lookupQueue.js';

export const PAGE_LOOKUP_TIMEOUT_MS = 10000;

export interface PageRequestInit {
  signal: AbortSignal;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

export type PageFetch = (
  url: string,
  init: PageRequestInit,
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

export type LookupReply =
  | { ok: true; facts: ItemFacts }
  | { ok: false; reason: 'not-found'; message: string }
  | { ok: false; reason: 'slow-down'; message: string; retryAfterSeconds: number | null }
  | { ok: false; reason: 'failed' | 'timeout' | 'program-unreachable'; message: string };

export function looksLikeFacts(data: unknown, itemId: number): data is ItemFacts {
  if (typeof data !== 'object' || data === null) return false;
  const d = data as Record<string, unknown>;
  return (
    d.itemId === itemId &&
    typeof d.name === 'string' &&
    typeof d.slot === 'string' &&
    typeof d.quality === 'string' &&
    Array.isArray(d.sources)
  );
}

async function waitFromBody(response: { json(): Promise<unknown> }): Promise<number | null> {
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

async function ask(itemId: number, fetchFn: PageFetch, signal: AbortSignal): Promise<LookupReply> {
  try {
    const response = await fetchFn(`/api/items/${itemId}`, { signal });
    if (response.status === 404) {
      return { ok: false, reason: 'not-found', message: 'Wowhead does not know this item' };
    }
    if (response.status === 429) {
      return {
        ok: false,
        reason: 'slow-down',
        message: 'Wowhead asked to slow down',
        retryAfterSeconds: await waitFromBody(response),
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        reason: 'failed',
        message: `The program answered with status ${response.status}`,
      };
    }
    const data = await response.json();
    if (!looksLikeFacts(data, itemId)) {
      return { ok: false, reason: 'failed', message: 'The answer was not understood' };
    }
    return { ok: true, facts: data };
  } catch {
    if (signal.aborted) {
      return { ok: false, reason: 'timeout', message: 'Stopped waiting for the program' };
    }
    return {
      ok: false,
      reason: 'program-unreachable',
      message: 'The program cannot be reached. Start it again with "npm start".',
    };
  }
}

export function lookupItem(
  itemId: number,
  fetchFn: PageFetch,
  timeoutMs: number = PAGE_LOOKUP_TIMEOUT_MS,
  clock: Clock = realClock,
): Promise<LookupReply> {
  const controller = new AbortController();
  return new Promise<LookupReply>((resolve) => {
    const cancel = clock.setTimer(() => {
      controller.abort();
      // RD4: the page gives up now; whatever the program says later is ignored.
      resolve({ ok: false, reason: 'timeout', message: 'Stopped waiting for the program' });
    }, timeoutMs);
    void ask(itemId, fetchFn, controller.signal).then((reply) => {
      cancel();
      resolve(reply);
    });
  });
}
