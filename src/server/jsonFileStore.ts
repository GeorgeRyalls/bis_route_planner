// JsonFileStore (U3 RD1, RD5, SC2; U5 SD6): one JSON file on this PC, read whole and written
// whole. A write goes to a temporary file that is then renamed over the old one, one write at a
// time, so a failed write never leaves a half-written file in place. Shared by the saved-lookups
// store (C2) and the ticks store (C3); each store says what a good file looks like.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export type StoreRead = { status: 200; text: string } | { status: 422 | 500 };
export type StoreWrite = 204 | 413 | 422 | 500;

export interface StoreFs {
  readFile(path: string): Promise<string>;
  writeFile(path: string, text: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

export interface JsonFileStore {
  read(): Promise<StoreRead>;
  write(text: string): Promise<StoreWrite>;
}

export const realFs: StoreFs = {
  readFile: (path) => readFile(path, 'utf8'),
  writeFile: (path, text) => writeFile(path, text, 'utf8'),
  rename: (from, to) => rename(from, to),
  mkdir: async (path) => {
    await mkdir(path, { recursive: true });
  },
};

export interface JsonFileStoreOptions {
  /** Full path of the file. Nothing from the page picks it. */
  file: string;
  /** What a read answers when there is no file yet (the normal first run). */
  emptyText: string;
  /** A write longer than this many bytes is refused with 413. */
  maxBytes: number;
  /**
   * Checks the text. Returns the text to keep (or send back) when it is a good file, or
   * undefined when it is not (422).
   */
  accept(text: string): string | undefined;
  fs?: StoreFs;
}

export function createJsonFileStore(options: JsonFileStoreOptions): JsonFileStore {
  const fs = options.fs ?? realFs;
  const { file } = options;
  const temp = `${file}.tmp`;
  let writing: Promise<unknown> = Promise.resolve();

  async function read(): Promise<StoreRead> {
    let text: string;
    try {
      text = await fs.readFile(file);
    } catch (error) {
      // No file yet is the normal first run.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { status: 200, text: options.emptyText };
      }
      return { status: 500 };
    }
    const accepted = options.accept(text);
    return accepted === undefined ? { status: 422 } : { status: 200, text: accepted };
  }

  async function writeOnce(text: string): Promise<StoreWrite> {
    if (Buffer.byteLength(text, 'utf8') > options.maxBytes) return 413;
    const accepted = options.accept(text);
    if (accepted === undefined) return 422; // a refused body never touches the file
    try {
      await fs.mkdir(dirname(file));
      await fs.writeFile(temp, accepted); // a left-over temp file is simply overwritten
      await fs.rename(temp, file);
      return 204;
    } catch {
      return 500;
    }
  }

  return {
    read,
    write(text) {
      // Writes never overlap; each waits for the one before it.
      const next = writing.then(
        () => writeOnce(text),
        () => writeOnce(text),
      );
      writing = next;
      return next;
    },
  };
}
