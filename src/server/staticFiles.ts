// StaticFiles (SD4, SD7): serves the page files from one fixed folder.

import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { errorReply } from './http.js';
import type { HttpReply } from './http.js';

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export const PAGE_CSP = "default-src 'self'; img-src 'self' https:";

/** Maps a request path to a file inside `root`, or null when it would leave the folder. */
export function resolveStaticPath(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  // Windows-style separators, drive letters and NUL bytes never belong in a page path.
  if (decoded.includes('\\') || decoded.includes('\0') || decoded.includes(':')) return null;
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const base = resolve(root);
  const full = resolve(base, relative);
  if (full !== base && !full.startsWith(base + sep)) return null;
  if (full === base) return null;
  return full;
}

export async function serveStatic(root: string, urlPath: string): Promise<HttpReply> {
  const file = resolveStaticPath(root, urlPath);
  const type = file === null ? undefined : CONTENT_TYPES[extname(file).toLowerCase()];
  if (file === null || type === undefined) {
    return errorReply(404, 'not-found', 'No such page');
  }
  try {
    const body = await readFile(file);
    return {
      status: 200,
      headers: {
        'Content-Type': type,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': PAGE_CSP,
        'Cache-Control': 'no-cache',
      },
      body,
    };
  } catch {
    return errorReply(404, 'not-found', 'No such page');
  }
}
