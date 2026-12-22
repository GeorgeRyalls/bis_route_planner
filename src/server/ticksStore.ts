// TicksStore (C3; SD1, SD3, SD6): keeps `data/ticks.json`, the items you have ticked as owned.
// The file holds `{ version: 1, owned: [{ itemId, tickedAt }] }` and nothing else. A body with
// another shape is refused and never touches the file. Writes go through the shared
// write-then-rename helper, like the saved lookups.

import { join } from 'node:path';
import { createJsonFileStore } from './jsonFileStore.js';
import type { JsonFileStore, StoreFs } from './jsonFileStore.js';

/** SD1: the only place the ticks file can be, beside the saved lookups. */
export const TICKS_PATH = 'data/ticks.json';
/** The same 1 MB cap as the saved lookups (the body reader in app.ts uses the same limit). */
export const MAX_TICKS_BYTES = 1_000_000;
export const EMPTY_TICKS_TEXT = '{"version":1,"owned":[]}';

export interface OwnedEntry {
  itemId: number;
  tickedAt: string;
}

export type TicksStore = JsonFileStore;

/**
 * SD3: version 1, `owned` an array of objects with a whole-number `itemId` and a string
 * `tickedAt`, no repeated `itemId`. Returns the entries, or undefined when the shape is wrong.
 */
export function readTicksShape(data: unknown): OwnedEntry[] | undefined {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
  const d = data as Record<string, unknown>;
  if (d.version !== 1 || !Array.isArray(d.owned)) return undefined;
  const seen = new Set<number>();
  const entries: OwnedEntry[] = [];
  for (const entry of d.owned as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return undefined;
    const e = entry as Record<string, unknown>;
    if (typeof e.itemId !== 'number' || !Number.isInteger(e.itemId) || e.itemId < 1) {
      return undefined;
    }
    if (typeof e.tickedAt !== 'string') return undefined;
    if (seen.has(e.itemId)) return undefined;
    seen.add(e.itemId);
    entries.push({ itemId: e.itemId, tickedAt: e.tickedAt });
  }
  return entries;
}

/** Parses and checks the text; gives the file text holding only the known fields. */
function acceptTicks(text: string): string | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  const owned = readTicksShape(data);
  return owned === undefined ? undefined : JSON.stringify({ version: 1, owned });
}

/** `root` is the project folder; the file sits at `root/data/ticks.json`. */
export function createTicksStore(root: string, fs?: StoreFs): TicksStore {
  return createJsonFileStore({
    file: join(root, TICKS_PATH),
    emptyText: EMPTY_TICKS_TEXT,
    maxBytes: MAX_TICKS_BYTES,
    accept: acceptTicks,
    ...(fs === undefined ? {} : { fs }),
  });
}
