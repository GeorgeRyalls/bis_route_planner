// SavedLookupsStore (C2, SD2, SD3, RD1, RD5, SC2): keeps the bytes of the one saved file.
// It checks only that the text is valid JSON with version 1; the page owns the meaning.
// The write-then-rename and the size check live in the shared JsonFileStore helper.

import { join } from 'node:path';
import { createJsonFileStore } from './jsonFileStore.js';
import type { JsonFileStore, StoreFs } from './jsonFileStore.js';

export type { StoreFs, StoreRead, StoreWrite } from './jsonFileStore.js';

/** SD3: the only place the saved file can be. Nothing from the page picks a path. */
export const SAVED_LOOKUPS_PATH = 'data/saved-lookups.json';
/** SC2: the file stays under 1 MB. */
export const MAX_SAVED_BYTES = 1_000_000;

export const EMPTY_SAVED_TEXT = '{"version":1,"lookups":[]}';

export type SavedLookupsStore = JsonFileStore;

/** U3 (C2): `places` is optional; an older file without it has none, but a non-list is refused. */
function hasVersionOne(text: string): boolean {
  try {
    const data: unknown = JSON.parse(text);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return false;
    const file = data as Record<string, unknown>;
    return (
      file.version === 1 &&
      Array.isArray(file.lookups) &&
      (file.places === undefined || Array.isArray(file.places))
    );
  } catch {
    return false;
  }
}

/** `root` is the project folder; the file sits at `root/data/saved-lookups.json`. */
export function createSavedLookupsStore(root: string, fs?: StoreFs): SavedLookupsStore {
  return createJsonFileStore({
    file: join(root, SAVED_LOOKUPS_PATH),
    emptyText: EMPTY_SAVED_TEXT,
    maxBytes: MAX_SAVED_BYTES,
    // The bytes are kept exactly as sent.
    accept: (text) => (hasVersionOne(text) ? text : undefined),
    ...(fs === undefined ? {} : { fs }),
  });
}
