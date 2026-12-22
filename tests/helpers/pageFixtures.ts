// Shared helpers for the page tests: the page's elements, and a saved-file fake that sits in
// front of a test's own fetch fake. Nothing here touches a real file or Wowhead.

import type { PageFetch } from '../../src/web/itemLookup.js';

export const SAVED_URL = '/api/saved-lookups';

/** Adds the elements the page needs to `doc`'s body (the same ids as web/index.html). */
export function addBanner(doc: Document): void {
  const banner = doc.createElement('div');
  banner.id = 'stale-banner';
  banner.hidden = true;
  const text = doc.createElement('span');
  text.id = 'stale-text';
  const retry = doc.createElement('button');
  retry.id = 'retry-button';
  retry.textContent = 'Retry';
  banner.append(text, retry);
  doc.body.appendChild(banner);
  const notice = doc.createElement('p');
  notice.id = 'file-notice';
  doc.body.appendChild(notice);
  // U5: the damaged-ticks notice with Dismiss, the carry-over note and the failed-save line.
  const ticksNotice = doc.createElement('div');
  ticksNotice.id = 'ticks-notice';
  const ticksText = doc.createElement('span');
  ticksText.id = 'ticks-notice-text';
  const dismiss = doc.createElement('button');
  dismiss.id = 'ticks-dismiss';
  dismiss.textContent = 'Dismiss';
  ticksNotice.append(ticksText, dismiss);
  doc.body.appendChild(ticksNotice);
  for (const id of ['ticks-note', 'ticks-save-line']) {
    const line = doc.createElement('p');
    line.id = id;
    doc.body.appendChild(line);
  }
}

export const TICKS_URL = '/api/ticks';

export interface FakeTicks {
  /** What a GET answers: a status and a body. Defaults to 200 with an empty good file. */
  getStatus: number;
  text: string;
  /** When set, the GET waits for this before answering. */
  getGate?: Promise<void>;
  /** The status a PUT answers; defaults to 204. */
  putStatus: number;
  /** Every PUT body received. */
  puts: string[];
  gets: number;
}

export function newFakeTicks(): FakeTicks {
  return { getStatus: 200, text: '{"version":1,"owned":[]}', putStatus: 204, puts: [], gets: 0 };
}

/** Answers the ticks address from `ticks`; every other address goes to `inner`. */
export function withTicks(inner: PageFetch, ticks: FakeTicks = newFakeTicks()): PageFetch {
  return async (url, init) => {
    if (url !== TICKS_URL) return inner(url, init);
    if (init.method === 'PUT') {
      ticks.puts.push(init.body ?? '');
      return {
        ok: ticks.putStatus < 300,
        status: ticks.putStatus,
        json: () => Promise.resolve({}),
      };
    }
    ticks.gets += 1;
    if (ticks.getGate !== undefined) await ticks.getGate;
    return {
      ok: ticks.getStatus < 300,
      status: ticks.getStatus,
      json: () => Promise.resolve(JSON.parse(ticks.text) as unknown),
    };
  };
}

export interface FakeFile {
  /** What a GET answers; defaults to an empty good file. */
  text: string;
  /** The status a PUT answers; defaults to 204. */
  putStatus: number;
  /** Every PUT body received. */
  puts: string[];
  /** How many GETs were answered. */
  gets: number;
}

export function newFakeFile(): FakeFile {
  return { text: '{"version":1,"lookups":[]}', putStatus: 204, puts: [], gets: 0 };
}

/**
 * Answers the saved-file address from `file` and (U5) the ticks address from `ticks`; every other
 * address goes to `inner`.
 */
export function withSavedFile(
  inner: PageFetch,
  file: FakeFile = newFakeFile(),
  ticks: FakeTicks = newFakeTicks(),
): PageFetch {
  const withT = withTicks(inner, ticks);
  return (url, init) => {
    if (url !== SAVED_URL) return withT(url, init);
    if (init.method === 'PUT') {
      file.puts.push(init.body ?? '');
      return Promise.resolve({
        ok: file.putStatus < 300,
        status: file.putStatus,
        json: () => Promise.resolve({}),
      });
    }
    file.gets += 1;
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(JSON.parse(file.text) as unknown),
    });
  };
}
