// U2 LinkItemsHandler (SD11, C8; L4): `POST /api/link-items`. The router has already run the
// host check. Here: method, Origin, type, size and shape checks, one page read at a time, then the
// page fetch and the item scan. Answers are C8; errors use the app's `{kind, message}` shape and
// carry no page text. The log line names the host only, never the full address.

import type { LinkFetchError } from '../shared/linkItems.js';
import { errorReply, jsonReply } from './http.js';
import type { HttpReply } from './http.js';
import { scanItemLinks } from './itemLinkScanner.js';
import type { LineSink } from './logger.js';
import type { PageFetchResult } from './pageFetcher.js';

/** SD11: the most a link request body may hold. */
export const MAX_LINK_REQUEST_BYTES = 4 * 1024;

/** L10 wording, so the page and the log say the same thing. */
export const LINK_ERROR_MESSAGES: Readonly<Record<LinkFetchError | 'no-items', string>> = {
  'not-a-link': 'That is not a web address',
  unreachable: "Couldn't reach that page",
  'too-big': 'That page is too big to read',
  'not-a-web-page': "That isn't a web page",
  'no-items': 'No Wowhead item links found on that page',
};

const FETCH_ERROR_STATUS: Readonly<Record<LinkFetchError, number>> = {
  'not-a-link': 400,
  unreachable: 502,
  'too-big': 502,
  'not-a-web-page': 502,
};

export interface LinkItemsDeps {
  /** Fetches the page (PageFetcher); `signal` aborts when the page goes away. */
  fetchPage(link: string, signal?: AbortSignal): Promise<PageFetchResult>;
  now?: () => number;
  sink?: LineSink;
}

/** The parts of a request the link route reads. */
export interface LinkRequestInfo {
  method: string;
  contentType?: string | undefined;
  body?: string | undefined;
  bodyTooLarge?: boolean | undefined;
  origin?: string | undefined;
  signal?: AbortSignal | undefined;
}

export interface LinkItemsHandler {
  handle(req: LinkRequestInfo, port: number): Promise<HttpReply>;
}

/** SD11: an Origin that is present must be this app's own address. */
export function isAllowedOrigin(origin: string | undefined, port: number): boolean {
  if (origin === undefined) return true;
  const value = origin.trim().toLowerCase();
  return value === `http://localhost:${port}` || value === `http://127.0.0.1:${port}`;
}

/** The host of the link only, made safe for one log line. */
export function hostForLog(link: string): string {
  try {
    const host = new URL(link).hostname;
    return host === '' ? '-' : host.replace(/[^0-9A-Za-z.:[\]-]/g, '?').slice(0, 100);
  } catch {
    return '-';
  }
}

export function createLinkItemsHandler(deps: LinkItemsDeps): LinkItemsHandler {
  const now = deps.now ?? Date.now;
  const sink = deps.sink ?? ((line: string) => console.log(line));
  /** SD11: one page read at a time. */
  let reading = false;

  async function handle(req: LinkRequestInfo, port: number): Promise<HttpReply> {
    if (req.method !== 'POST') {
      return errorReply(405, 'method-not-allowed', 'Only POST is allowed here');
    }
    if (!isAllowedOrigin(req.origin, port)) {
      sink('link - refused 0ms request from another website');
      return errorReply(403, 'forbidden-origin', 'Requests from other websites are not allowed');
    }
    if (!(req.contentType ?? '').toLowerCase().includes('application/json')) {
      return errorReply(415, 'bad-request', 'Only JSON is accepted here');
    }
    if (req.bodyTooLarge === true) {
      return errorReply(413, 'bad-request', 'The request is larger than 4 KB');
    }
    let data: unknown;
    try {
      data = JSON.parse(req.body ?? '');
    } catch {
      return errorReply(400, 'bad-request', 'The request is not JSON');
    }
    const url =
      typeof data === 'object' && data !== null && !Array.isArray(data)
        ? (data as Record<string, unknown>).url
        : undefined;
    if (typeof url !== 'string') {
      return errorReply(400, 'bad-request', 'The request must be {"url": "<address>"}');
    }
    if (reading) {
      return errorReply(429, 'busy', 'Already reading a page, try again in a moment');
    }

    reading = true;
    const started = now();
    const host = hostForLog(url);
    try {
      const result = await deps.fetchPage(url, req.signal);
      const ms = Math.max(0, Math.round(now() - started));
      if (!result.ok) {
        sink(`link ${host} ${result.code} ${ms}ms`);
        return errorReply(
          FETCH_ERROR_STATUS[result.code],
          result.code,
          LINK_ERROR_MESSAGES[result.code],
        );
      }
      const { items, bisRule, bisFound, leftOut } = scanItemLinks(result.html, result.finalUrl);
      if (items.length === 0) {
        sink(`link ${host} no-items ${ms}ms`);
        return errorReply(422, 'no-items', LINK_ERROR_MESSAGES['no-items']);
      }
      sink(`link ${host} ok ${ms}ms ${items.length} items`);
      // C8: `group`, `list` and `bis` on each entry, `bisRule` and `bisFound` (second and third
      // changes).
      return jsonReply(200, { items, bisRule, bisFound, leftOut });
    } finally {
      reading = false; // freed in every case
    }
  }

  return { handle };
}
