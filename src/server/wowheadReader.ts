// WowheadReader (C1, C5): the ONLY place that knows Wowhead's item addresses and answers.
//
// Since 2026-12-22 (BR1.17 to BR1.20, PD8, RD9, SC4) an item is read from the WoW Forever item
// feed (itemFeed.ts), its token box is followed one step, and up to 5 of the zones it names are
// read through the shared zone memo, all under one 8-second signal. The tooltip below is asked
// only when the feed cannot be used, and is read as before.
//
// Tooltip format found by a real request on 2026-12-17 (check FR9.1, partly answered):
//   GET https://nether.wowhead.com/forever/tooltip/item/{id}
//   200 {"name": string, "quality": number, "icon": string, "tooltip": "<html>", "spells": []}
//   404 {"error": "ID is out of range"}
// The tooltip HTML holds the slot name (first cell of the slot table) and, for dropped items,
//   "Dropped by: <NPC>" and "Drop Chance: <n>%". It carries no dungeon, raid or zone, so its
// sources have placeName = the NPC, zone and continent "Unknown", kind "dungeon" (BR1.12 then
// finds the place).

import { USER_AGENT, WOWHEAD_TIMEOUT_MS } from './config.js';
import type { FetchFn } from './config.js';
import {
  ICON_BASE,
  QUALITY_NAMES,
  buildFeedUrl,
  codeSource,
  isWowheadId,
  parseFeed,
} from './itemFeed.js';
import type { FeedAnswer, FeedSource } from './itemFeed.js';
import type { ZoneInfo } from './placeReader.js';
import type { SetTimer } from './placeResolver.js';
import { createSharedMemo } from './zoneMemo.js';
import type { ZoneMemo } from './zoneMemo.js';
import type { ItemFacts, ItemSource, SourceKind } from '../shared/types.js';

// Step 2 (2026-12-22): both now live in config.ts; still exported from here for older callers.
export { USER_AGENT };
export type { FetchFn };

export const WOWHEAD_BASE = 'https://nether.wowhead.com/forever/tooltip/item/';
/** BR1.19, SC4: distinct zones read per item; the rest stay Unknown. */
export const MAX_ZONES_PER_ITEM = 5;
/** BR1.20, SC4: distinct boxes read per item; the rest are named but not followed. */
export const MAX_BOXES_PER_ITEM = 5;
/** SC4: boxes kept in the box memo. */
export const MAX_BOX_ENTRIES = 500;

export type ReadError =
  | { kind: 'not-found'; message: string }
  | { kind: 'slow-down'; message: string; retryAfterSeconds: number | null }
  | { kind: 'unreachable'; message: string }
  | { kind: 'unreadable'; message: string }
  | { kind: 'timeout'; message: string };

/**
 * `via` and `placesUnknown` (OD4) say which answer was used and how many sources that the route
 * could use were left with zone Unknown; they are for the console line only.
 */
export type ReadResult =
  | { ok: true; facts: ItemFacts; via?: 'feed' | 'tooltip'; placesUnknown?: number }
  | { ok: false; error: ReadError };

export function buildItemUrl(itemId: number): string {
  if (!Number.isInteger(itemId) || itemId < 1) {
    throw new RangeError('item id must be a whole number of 1 or more');
  }
  return `${WOWHEAD_BASE}${itemId}`;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

const TIMEOUT_ERROR: ReadError = { kind: 'timeout', message: 'stopped waiting for Wowhead' };
const NOT_FOUND_ERROR: ReadError = {
  kind: 'not-found',
  message: 'Wowhead does not know this item',
};

function unreadable(): ReadResult {
  return {
    ok: false,
    error: {
      kind: 'unreadable',
      message: 'Wowhead answered in a shape the reader does not understand',
    },
  };
}

function retryAfter(header: string | null): number | null {
  const raw = header === null || header.trim() === '' ? Number.NaN : Number(header);
  return Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/** Turns Wowhead's tooltip answer text into ItemFacts, or null when it is not understood. */
export function parseItemAnswer(itemId: number, body: string): ItemFacts | null {
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const { name, quality, icon, tooltip } = data as Record<string, unknown>;
  if (
    typeof name !== 'string' ||
    name === '' ||
    typeof quality !== 'number' ||
    typeof icon !== 'string' ||
    typeof tooltip !== 'string'
  ) {
    return null;
  }
  const slotMatch = /<table width="100%"><tr><td>([^<]*)<\/td>/.exec(tooltip);
  const slot =
    slotMatch?.[1] !== undefined && slotMatch[1] !== '' ? decodeEntities(slotMatch[1]) : 'Unknown';

  const sources: ItemSource[] = [];
  const dropper = /whtt-droppedby">Dropped by: ([^<]+)</.exec(tooltip)?.[1];
  if (dropper !== undefined) {
    const chance = /Drop Chance: ([0-9]+(?:\.[0-9]+)?)%/.exec(tooltip)?.[1];
    sources.push({
      sourceId: `drop-${itemId}-0`,
      kind: 'dungeon',
      placeName: decodeEntities(dropper.trim()),
      zone: 'Unknown',
      continent: 'Unknown',
      dropChance: chance === undefined ? null : Number(chance),
      lockout: null,
      prerequisite: null,
    });
  }
  return {
    itemId,
    name,
    iconUrl: /^[A-Za-z0-9_]+$/.test(icon) ? `${ICON_BASE}${icon.toLowerCase()}.jpg` : '',
    slot,
    quality: QUALITY_NAMES[quality] ?? 'common',
    detailsText: '',
    sources,
  };
}

/** One tooltip request under the caller's signal. Never throws. */
async function askTooltip(
  itemId: number,
  fetchFn: FetchFn,
  signal: AbortSignal,
): Promise<ReadResult> {
  try {
    const response = await fetchFn(buildItemUrl(itemId), {
      signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    if (response.status === 404) return { ok: false, error: NOT_FOUND_ERROR };
    if (response.status === 429) {
      return {
        ok: false,
        error: {
          kind: 'slow-down',
          message: 'Wowhead asked to slow down',
          retryAfterSeconds: retryAfter(response.headers.get('Retry-After')),
        },
      };
    }
    if (response.status < 200 || response.status > 299) {
      return {
        ok: false,
        error: { kind: 'unreachable', message: `Wowhead answered with status ${response.status}` },
      };
    }
    const facts = parseItemAnswer(itemId, await response.text());
    return facts === null ? unreadable() : { ok: true, facts };
  } catch {
    return signal.aborted
      ? { ok: false, error: TIMEOUT_ERROR }
      : { ok: false, error: { kind: 'unreachable', message: 'Wowhead could not be reached' } };
  }
}

/** `work`, or `onAbort` as soon as the signal ends, whichever comes first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal, onAbort: T): Promise<T> {
  if (signal.aborted) return Promise.resolve(onAbort);
  return new Promise<T>((resolve) => {
    const stop = (): void => resolve(onAbort);
    signal.addEventListener('abort', stop, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      () => {
        signal.removeEventListener('abort', stop);
        resolve(onAbort);
      },
    );
  });
}

/**
 * Reads one item from the tooltip only, with its own time limit. Only tests call it: the program
 * uses `createItemReader`, and both read the tooltip through `askTooltip`. Never throws for Wowhead problems.
 */
export async function readItem(
  itemId: number,
  fetchFn: FetchFn,
  timeoutMs: number = WOWHEAD_TIMEOUT_MS,
): Promise<ReadResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await untilAborted(askTooltip(itemId, fetchFn, controller.signal), controller.signal, {
      ok: false,
      error: TIMEOUT_ERROR,
    });
  } finally {
    clearTimeout(timer);
  }
}

type FeedStep =
  { kind: 'feed'; feed: FeedAnswer } | { kind: 'error'; error: ReadError } | { kind: 'fallback' };

/** BR1.17: one feed request; anything that is not a usable feed asks for the tooltip. */
async function askFeed(itemId: number, fetchFn: FetchFn, signal: AbortSignal): Promise<FeedStep> {
  try {
    const response = await fetchFn(buildFeedUrl(itemId), {
      signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/xml' },
    });
    if (response.status === 429) {
      return {
        kind: 'error',
        error: {
          kind: 'slow-down',
          message: 'Wowhead asked to slow down',
          retryAfterSeconds: retryAfter(response.headers.get('Retry-After')),
        },
      };
    }
    if (response.status !== 200) return { kind: 'fallback' };
    const read = parseFeed(itemId, await response.text());
    if (read.ok) return { kind: 'feed', feed: read.feed };
    return read.reason === 'not-found'
      ? { kind: 'error', error: NOT_FOUND_ERROR }
      : { kind: 'fallback' };
  } catch {
    return signal.aborted ? { kind: 'error', error: TIMEOUT_ERROR } : { kind: 'fallback' };
  }
}

type BoxStep = { ok: true; feed: FeedAnswer } | { ok: false; timedOut: boolean };

/** BR1.20: a box's own feed; any failure is a failure, and it is not kept. */
async function askBox(boxId: number, fetchFn: FetchFn, signal: AbortSignal): Promise<BoxStep> {
  try {
    const response = await fetchFn(buildFeedUrl(boxId), {
      signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/xml' },
    });
    if (response.status !== 200) return { ok: false, timedOut: false };
    const read = parseFeed(boxId, await response.text());
    return read.ok ? { ok: true, feed: read.feed } : { ok: false, timedOut: false };
  } catch {
    return { ok: false, timedOut: signal.aborted };
  }
}

/** A raw source that is not a box. */
type Pending = FeedSource & { kind: Exclude<FeedSource['kind'], 'box'> };

function isPending(s: FeedSource): s is Pending {
  return s.kind !== 'box';
}

function named(kind: Pending['kind'], name: string | null): Pending {
  return { kind, name, zoneId: null, boxId: null, fromZone: false, dropChance: null };
}

/** Kinds the route can use, so a zone Unknown on them is worth saying in the console line. */
const PLACED_KINDS: ReadonlySet<SourceKind> = new Set(['dungeon', 'raid', 'quest', 'vendor']);

export function countPlacesUnknown(sources: readonly ItemSource[]): number {
  return sources.filter((s) => PLACED_KINDS.has(s.kind) && s.zone === 'Unknown').length;
}

/** BR1.18, BR1.19: a raw source and its zone (if read) as an item source. */
function finalSource(
  itemId: number,
  pending: Pending,
  zone: ZoneInfo | undefined,
  n: number,
): ItemSource {
  let kind: SourceKind;
  switch (pending.kind) {
    case 'drop':
      // BR1.18: a zone-only drop in a zone with no Location of its own is a world drop.
      kind =
        pending.fromZone && zone !== undefined && zone.area === zone.name
          ? 'world'
          : zone?.type === 'Raid'
            ? 'raid'
            : 'dungeon';
      break;
    default:
      kind = pending.kind;
  }
  let placeName = pending.name ?? zone?.name ?? null;
  // BR1.19: a source that has no name without its zone becomes other.
  if (placeName === null) {
    kind = 'other';
    placeName = 'Unknown';
  }
  return {
    sourceId: `${kind}-${itemId}-${n}`,
    kind,
    placeName,
    zone: zone?.name ?? 'Unknown',
    continent: zone?.area ?? 'Unknown',
    dropChance: kind === 'dungeon' || kind === 'raid' ? pending.dropChance : null,
    lockout: null,
    prerequisite: null,
  };
}

export interface ItemReaderDeps {
  fetchFn: FetchFn;
  /** PD8: the zone memo shared with the place resolver. */
  zoneMemo: ZoneMemo;
  timeoutMs?: number;
  setTimer?: SetTimer;
  maxBoxEntries?: number;
}

export interface ItemReader {
  read(itemId: number): Promise<ReadResult>;
  /** For tests: how many boxes are kept. */
  boxMemoSize(): number;
}

const realSetTimer: SetTimer = (fn, ms) => {
  const handle = setTimeout(fn, ms);
  return () => clearTimeout(handle);
};

/** BR1.17 to BR1.20, PD8, RD9, SC4: the program's item reader. */
export function createItemReader(deps: ItemReaderDeps): ItemReader {
  const setTimer = deps.setTimer ?? realSetTimer;
  const timeoutMs = deps.timeoutMs ?? WOWHEAD_TIMEOUT_MS;
  const boxes = createSharedMemo<number, BoxStep>({
    ask: (boxId, signal) => askBox(boxId, deps.fetchFn, signal),
    keep: (step) => step.ok,
    timedOut: (step) => !step.ok && step.timedOut,
    maxEntries: deps.maxBoxEntries ?? MAX_BOX_ENTRIES,
  });

  /** BR1.20: a box followed one step. Its own boxes are not followed. */
  async function boxSources(box: FeedSource, signal: AbortSignal): Promise<Pending[]> {
    const step =
      box.boxId === null
        ? undefined
        : await untilAborted(boxes.get(box.boxId, signal), signal, undefined);
    if (step === undefined || !step.ok) return [named('other', box.name ?? 'Unknown')];
    const boxName = box.name ?? step.feed.facts.name;
    const inner = step.feed.sources
      .filter(isPending)
      .map((s): Pending =>
        (s.kind === 'quest' || s.kind === 'vendor') && s.name === null
          ? { ...s, name: boxName }
          : s,
      );
    if (inner.length > 0) return inner;
    const codes = step.feed.codes;
    const kind = codes.includes(4) ? 'quest' : codes.includes(5) ? 'vendor' : 'other';
    return [named(kind, boxName)];
  }

  /** BR1.18 to BR1.20: the feed's sources with their boxes and up to 5 zones read. */
  async function sourcesOf(feed: FeedAnswer, signal: AbortSignal): Promise<ItemSource[]> {
    const pending: Pending[] = [];
    const followed = new Set<number>();
    for (const s of feed.sources) {
      if (isPending(s)) {
        pending.push(s);
        continue;
      }
      if (s.boxId !== null && followed.size < MAX_BOXES_PER_ITEM) followed.add(s.boxId);
      const follow = s.boxId !== null && followed.has(s.boxId);
      pending.push(
        ...(follow ? await boxSources(s, signal) : [named('other', s.name ?? 'Unknown')]),
      );
    }
    if (pending.length === 0) {
      const stand = codeSource(feed.codes);
      if (stand !== undefined && isPending(stand)) pending.push(stand);
    }
    const zoneIds = [...new Set(pending.flatMap((p) => (p.zoneId === null ? [] : [p.zoneId])))];
    const zones = new Map<number, ZoneInfo>();
    for (const zoneId of zoneIds.slice(0, MAX_ZONES_PER_ITEM)) {
      if (signal.aborted) break;
      const step = await untilAborted(deps.zoneMemo.get(zoneId, signal), signal, undefined);
      if (step?.ok === true) zones.set(zoneId, step.value);
    }
    return pending.map((p, n) =>
      finalSource(feed.facts.itemId, p, p.zoneId === null ? undefined : zones.get(p.zoneId), n),
    );
  }

  return {
    async read(itemId) {
      if (!isWowheadId(itemId)) return { ok: false, error: NOT_FOUND_ERROR };
      const controller = new AbortController();
      const { signal } = controller;
      const cancel = setTimer(() => controller.abort(), timeoutMs);
      try {
        const first = await untilAborted(askFeed(itemId, deps.fetchFn, signal), signal, {
          kind: 'error',
          error: TIMEOUT_ERROR,
        });
        if (first.kind === 'error') return { ok: false, error: first.error };
        if (first.kind === 'fallback') {
          const tip = await untilAborted(askTooltip(itemId, deps.fetchFn, signal), signal, {
            ok: false,
            error: TIMEOUT_ERROR,
          });
          if (!tip.ok) return tip;
          return {
            ok: true,
            facts: tip.facts,
            via: 'tooltip',
            placesUnknown: countPlacesUnknown(tip.facts.sources),
          };
        }
        // PD8: from here an abort leaves places Unknown and the item is still answered.
        const sources = await sourcesOf(first.feed, signal);
        return {
          ok: true,
          facts: { ...first.feed.facts, sources },
          via: 'feed',
          placesUnknown: countPlacesUnknown(sources),
        };
      } finally {
        cancel();
      }
    },
    boxMemoSize: () => boxes.size(),
  };
}
