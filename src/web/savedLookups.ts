// SavedLookups (C2 client side, BR1.2, BR1.9, RD1 to RD3): the page reads the saved file once
// when a run starts and writes the whole file once when it ends. Failures never stop the run.

import { bossKey, checkPlace } from '../shared/places.js';
import type { ItemFacts, Place } from '../shared/types.js';
import { looksLikeFacts, PAGE_LOOKUP_TIMEOUT_MS } from './itemLookup.js';
import type { PageFetch } from './itemLookup.js';
import { realClock } from './lookupQueue.js';
import type { Clock } from './lookupQueue.js';

export const SAVED_LOOKUPS_URL = '/api/saved-lookups';

export interface SavedLookup {
  itemId: number;
  /** ISO 8601 UTC time of the good lookup. */
  savedAt: string;
  facts: ItemFacts;
}

export type SavedMap = Map<number, SavedLookup>;

export const READ_NOTICE =
  'The saved lookups could not be read, so the app is starting with none. They will be replaced when this run is saved.';
export const WRITE_NOTICE =
  'The lookups from this run could not be saved. They are kept until you close the page.';

function validEntry(entry: unknown): SavedLookup | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const e = entry as Record<string, unknown>;
  if (typeof e.itemId !== 'number' || !Number.isInteger(e.itemId) || e.itemId < 1) {
    return undefined;
  }
  // BR1.9: an entry whose time cannot be read counts as absent.
  if (typeof e.savedAt !== 'string' || Number.isNaN(Date.parse(e.savedAt))) return undefined;
  if (!looksLikeFacts(e.facts, e.itemId)) return undefined;
  return { itemId: e.itemId, savedAt: e.savedAt, facts: e.facts };
}

/** Turns the file's JSON into a map; undefined when the file is not a version 1 file. */
export function parseSavedFile(data: unknown): SavedMap | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const d = data as Record<string, unknown>;
  if (d.version !== 1 || !Array.isArray(d.lookups)) return undefined;
  if (d.places !== undefined && !Array.isArray(d.places)) return undefined;
  const map: SavedMap = new Map();
  for (const entry of d.lookups) {
    const valid = validEntry(entry);
    if (valid !== undefined) map.set(valid.itemId, valid);
  }
  return map;
}

/** U3 (C2): one saved place, kept by its boss key. */
export interface SavedPlace extends Place {
  /** ISO 8601 UTC time the place was found. */
  savedAt: string;
}

export type PlaceMap = Map<string, SavedPlace>;

/** C2: at most 500 places are kept, the oldest dropped first. */
export const MAX_SAVED_PLACES = 500;

function validPlace(entry: unknown): SavedPlace | undefined {
  if (typeof entry !== 'object' || entry === null) return undefined;
  const savedAt = (entry as Record<string, unknown>).savedAt;
  if (typeof savedAt !== 'string' || Number.isNaN(Date.parse(savedAt))) return undefined;
  const place = checkPlace(entry);
  return place === undefined ? undefined : { ...place, savedAt };
}

/**
 * U3 (C2, RD8): the saved places of a file. A file with no `places` has none; one place in the
 * wrong shape is dropped alone.
 */
export function parseSavedPlaces(data: unknown): PlaceMap {
  const map: PlaceMap = new Map();
  if (typeof data !== 'object' || data === null) return map;
  const list = (data as Record<string, unknown>).places;
  if (!Array.isArray(list)) return map;
  for (const entry of list) {
    const valid = validPlace(entry);
    if (valid !== undefined) map.set(bossKey(valid.boss), valid);
  }
  return keepNewest(map);
}

/** C2: the newest 500 places, oldest first. */
function keepNewest(places: PlaceMap): PlaceMap {
  if (places.size <= MAX_SAVED_PLACES) return places;
  const sorted = [...places].sort(([, a], [, b]) => Date.parse(a.savedAt) - Date.parse(b.savedAt));
  return new Map(sorted.slice(sorted.length - MAX_SAVED_PLACES));
}

/** Newer wins between two entries of the same key. */
function newer<T extends { savedAt: string }>(memory: T, file: T | undefined): boolean {
  return file === undefined || Date.parse(memory.savedAt) >= Date.parse(file.savedAt);
}

async function callWithLimit(
  fetchFn: PageFetch,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  clock: Clock,
): Promise<{ ok: boolean; status: number; json(): Promise<unknown> }> {
  const controller = new AbortController();
  const cancel = clock.setTimer(() => controller.abort(), PAGE_LOOKUP_TIMEOUT_MS);
  try {
    return await fetchFn(SAVED_LOOKUPS_URL, { ...init, signal: controller.signal });
  } finally {
    cancel();
  }
}

/** Reads the saved file. Any trouble gives an empty map and one notice (BR1.9). */
export async function readSaved(
  fetchFn: PageFetch,
  clock: Clock = realClock,
): Promise<{ saved: SavedMap; places: PlaceMap; notice?: string }> {
  try {
    const response = await callWithLimit(fetchFn, {}, clock);
    if (response.status === 200) {
      const data = await response.json();
      const saved = parseSavedFile(data);
      if (saved !== undefined) return { saved, places: parseSavedPlaces(data) };
    }
  } catch {
    // falls through to the notice below
  }
  return { saved: new Map(), places: new Map(), notice: READ_NOTICE };
}

/** U3 (C2): the text of an emptied saved file, as Forget writes it. */
export const EMPTY_SAVED_FILE = '{"version":1,"lookups":[],"places":[]}';

/**
 * U2 Forget (L14, SD16): replaces the saved file with an empty one through C2's PUT, with the
 * same time limit. True when the program answered 204.
 */
export async function clearSaved(fetchFn: PageFetch, clock: Clock = realClock): Promise<boolean> {
  try {
    const response = await callWithLimit(
      fetchFn,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: EMPTY_SAVED_FILE,
      },
      clock,
    );
    return response.status === 204;
  } catch {
    return false;
  }
}

/** Writes the whole file once. Returns a notice when it could not be saved (BR1.2). */
export async function writeSaved(
  fetchFn: PageFetch,
  saved: SavedMap,
  clock: Clock = realClock,
  places: PlaceMap = new Map(),
): Promise<{ notice?: string }> {
  const text = JSON.stringify({
    version: 1,
    lookups: [...saved.values()],
    places: [...keepNewest(places).values()],
  });
  try {
    const response = await callWithLimit(
      fetchFn,
      { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: text },
      clock,
    );
    if (response.status === 204) return {};
  } catch {
    // falls through to the notice below
  }
  return { notice: WRITE_NOTICE };
}

/**
 * U3 SavedStore (RD7, RD8, NFR10.10): the one owner of the saved file on the page. It holds both
 * lists in memory: what the last read found, plus what this page added since. Every save sends
 * both lists as they stand, and saves run one after another, so a places save never loses the
 * items and an items save never loses the places. What could not be saved stays in memory for
 * the page's life and is merged into the next read (BR1.2).
 */
export interface SavedStore {
  /** Reads the file and merges in what this page holds that is newer. */
  load(): Promise<{ notice?: string }>;
  lookups(): SavedMap;
  places(): PlaceMap;
  addLookups(entries: Iterable<SavedLookup>): void;
  addPlaces(entries: Iterable<SavedPlace>): void;
  /** Writes both lists as they stand when the save runs; a notice when it failed. */
  save(): Promise<{ notice?: string }>;
  /** Forget (L14): empties both lists now, then writes the empty file. True when written. */
  forget(): Promise<boolean>;
}

export function createSavedStore(fetchFn: PageFetch, clock: Clock = realClock): SavedStore {
  let lookups: SavedMap = new Map();
  let places: PlaceMap = new Map();
  /** Added by this page and not yet written. */
  let pendingLookups: SavedMap = new Map();
  let pendingPlaces: PlaceMap = new Map();
  let chain: Promise<unknown> = Promise.resolve();

  function queued<T>(work: () => Promise<T>): Promise<T> {
    const next = chain.then(work, work);
    chain = next.catch(() => undefined);
    return next;
  }

  /** Drops from `pending` what was sent, unless it changed since. */
  function settle<K, V>(pending: Map<K, V>, sent: Map<K, V>): void {
    for (const [key, value] of sent) if (pending.get(key) === value) pending.delete(key);
  }

  return {
    async load() {
      const read = await readSaved(fetchFn, clock);
      lookups = read.saved;
      places = read.places;
      for (const [id, entry] of pendingLookups) {
        if (newer(entry, lookups.get(id))) lookups.set(id, entry);
      }
      for (const [key, entry] of pendingPlaces) {
        if (newer(entry, places.get(key))) places.set(key, entry);
      }
      places = keepNewest(places);
      return read.notice === undefined ? {} : { notice: read.notice };
    },
    lookups: () => lookups,
    places: () => places,
    addLookups(entries) {
      for (const entry of entries) {
        lookups.set(entry.itemId, entry);
        pendingLookups.set(entry.itemId, entry);
      }
    },
    addPlaces(entries) {
      for (const entry of entries) {
        const key = bossKey(entry.boss);
        places.set(key, entry);
        pendingPlaces.set(key, entry);
      }
      places = keepNewest(places);
    },
    save() {
      return queued(async () => {
        const sentLookups = new Map(lookups);
        const sentPlaces = new Map(places);
        const result = await writeSaved(fetchFn, sentLookups, clock, sentPlaces);
        if (result.notice === undefined) {
          settle(pendingLookups, sentLookups);
          settle(pendingPlaces, sentPlaces);
        }
        return result;
      });
    },
    forget() {
      const before = { lookups, places, pendingLookups, pendingPlaces };
      lookups = new Map();
      places = new Map();
      pendingLookups = new Map();
      pendingPlaces = new Map();
      return queued(async () => {
        const forgotten = await clearSaved(fetchFn, clock);
        if (!forgotten) {
          // RD8: a failed write leaves memory as it was, with anything added since on top.
          lookups = new Map([...before.lookups, ...lookups]);
          places = keepNewest(new Map([...before.places, ...places]));
          pendingLookups = new Map([...before.pendingLookups, ...pendingLookups]);
          pendingPlaces = new Map([...before.pendingPlaces, ...pendingPlaces]);
        }
        return forgotten;
      });
    },
  };
}
