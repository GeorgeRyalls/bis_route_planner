// U2 PageFetcher (SD8, SD9, SD13; L3; NFR3.2, NFR3.3, NFR3.5): fetches the linked page once, GET
// only, with three plain headers. Every address, the first and each redirect, is checked before
// connecting; a name is looked up through a `lookup` hook that checks every answer and hands the
// checked list to the connection, so the socket only opens to a checked address. One 10-second
// timer covers the whole read. It returns the page text or one C8 error code, never throws.
//
// The resolver and the connect function are inputs (SD13), so tests pass fakes; by default they
// use `node:dns`, `node:http` and `node:https`.

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import type { LinkFetchError } from '../shared/linkItems.js';
import { checkLinkAddress, isRefusedAddress } from './addressGuard.js';

/** L3: the most page bytes read. */
export const MAX_PAGE_BYTES = 3 * 1024 * 1024;
/** L3: one limit for the whole read, redirects included. */
export const PAGE_TIMEOUT_MS = 10_000;
/** L3: the most redirects followed. */
export const MAX_REDIRECTS = 3;

/** SD9: the only headers sent. No cookie, no referrer. */
export const PAGE_REQUEST_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  Accept: 'text/html',
  'Accept-Encoding': 'identity',
  'User-Agent': 'PreBiS-Route-Planner',
});

export interface ResolvedAddress {
  address: string;
  family: number;
}

/** Looks a host name up, giving every address it has. */
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

/** The answer of one connection: status, headers (lower-case names) and the body as it comes. */
export interface PageResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Uint8Array>;
  /** Closes the connection. */
  destroy(): void;
}

export interface ConnectInit {
  headers: Readonly<Record<string, string>>;
  /** The checked lookup the connection must use for a host name (SD8 step 4). */
  lookup: LookupFunction;
  signal: AbortSignal;
}

/** Opens one GET to `url` and resolves when the answer's headers arrive. */
export type ConnectFn = (url: URL, init: ConnectInit) => Promise<PageResponse>;

export interface PageFetcherDeps {
  resolve: Resolver;
  connect: ConnectFn;
  /** For tests: a shorter overall limit. */
  timeoutMs: number;
}

export type PageFetchResult =
  { ok: true; html: string; finalUrl: string } | { ok: false; code: LinkFetchError };

const defaultResolve: Resolver = (hostname) => dnsLookup(hostname, { all: true });

/** The real connection: `node:http` or `node:https` with the checked lookup and no shared agent. */
export const defaultConnect: ConnectFn = (url, init) =>
  new Promise<PageResponse>((resolveResponse, rejectResponse) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, {
      method: 'GET',
      headers: { ...init.headers },
      lookup: init.lookup,
      signal: init.signal,
      agent: false,
    });
    req.once('response', (res) => {
      // Errors while reading come through the body's iterator; a later one is not left unheard.
      res.on('error', () => undefined);
      resolveResponse({
        status: res.statusCode ?? 0,
        headers: res.headers,
        body: res,
        destroy: () => {
          res.destroy();
          req.destroy();
        },
      });
    });
    // `on`, not `once`: an abort after the first error must not become an unheard error.
    req.on('error', rejectResponse);
    req.end();
  });

class RefusedAddressError extends Error {
  readonly code = 'EREFUSEDADDRESS';
}

/**
 * SD8 step 4: a `lookup` hook that asks the resolver, refuses the whole name if any address is
 * refused, and hands back the checked list (or its first entry when `all` was not asked for).
 */
export function checkedLookup(resolve: Resolver): LookupFunction {
  return (hostname, options, callback) => {
    resolve(hostname).then(
      (answers) => {
        const wanted =
          options.family === 4 || options.family === 6
            ? answers.filter((a) => a.family === options.family)
            : answers;
        if (answers.length === 0 || answers.some((a) => isRefusedAddress(a.address))) {
          callback(new RefusedAddressError(`${hostname} has a refused address`), '', 0);
          return;
        }
        const first = wanted[0];
        if (first === undefined) {
          callback(new RefusedAddressError(`${hostname} has no address`), '', 0);
          return;
        }
        if (options.all === true)
          callback(
            null,
            wanted.map((a) => ({ ...a })),
          );
        else callback(null, first.address, first.family);
      },
      (error: unknown) =>
        callback(error instanceof Error ? error : new Error('lookup failed'), '', 0),
    );
  };
}

class FetchStop extends Error {
  constructor(readonly code: LinkFetchError) {
    super(code);
  }
}

function header(headers: IncomingHttpHeaders, name: string): string {
  const value = headers[name];
  return (Array.isArray(value) ? value.join(',') : (value ?? '')).trim();
}

/** Waits for `work`, or stops with `unreachable` when `signal` aborts first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new FetchStop('unreachable'));
  return new Promise<T>((resolveWork, rejectWork) => {
    const onAbort = (): void => rejectWork(new FetchStop('unreachable'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolveWork(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        rejectWork(error);
      },
    );
  });
}

/** SD9: reads the body, counting the bytes as they arrive; past 3 MB it stops with `too-big`. */
async function readBody(response: PageResponse, signal: AbortSignal): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const iterator = response.body[Symbol.asyncIterator]();
  for (;;) {
    const next = await untilAborted(iterator.next(), signal);
    if (next.done === true) break;
    const chunk = next.value;
    size += chunk.byteLength;
    if (size > MAX_PAGE_BYTES) throw new FetchStop('too-big');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Fetches `link` within L3's limits. `signal` is the request's own signal: when the page goes
 * away, the read stops too.
 */
export async function fetchPage(
  link: string,
  deps: Partial<PageFetcherDeps> = {},
  signal?: AbortSignal,
): Promise<PageFetchResult> {
  const resolve = deps.resolve ?? defaultResolve;
  const connect = deps.connect ?? defaultConnect;
  const first = checkLinkAddress(link);
  if (!first.ok) return { ok: false, code: first.code };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? PAGE_TIMEOUT_MS);
  const onOuterAbort = (): void => controller.abort();
  if (signal?.aborted === true) controller.abort();
  signal?.addEventListener('abort', onOuterAbort, { once: true });
  const lookup = checkedLookup(resolve);
  let response: PageResponse | undefined;

  try {
    let url = first.url;
    for (let redirects = 0; ; redirects += 1) {
      response = await untilAborted(
        connect(url, { headers: PAGE_REQUEST_HEADERS, lookup, signal: controller.signal }),
        controller.signal,
      );
      const location = header(response.headers, 'location');
      if (REDIRECTS.has(response.status) && location !== '') {
        response.destroy();
        response = undefined;
        if (redirects >= MAX_REDIRECTS) return { ok: false, code: 'unreachable' };
        let nextText: string;
        try {
          nextText = new URL(location, url).href;
        } catch {
          return { ok: false, code: 'unreachable' };
        }
        // SD8: every redirect is checked again; any failure there counts as unreachable.
        const next = checkLinkAddress(nextText);
        if (!next.ok) return { ok: false, code: 'unreachable' };
        url = next.url;
        continue;
      }
      if (response.status !== 200) return { ok: false, code: 'unreachable' };
      if (!/^text\/html(?:\s*;|$)/i.test(header(response.headers, 'content-type'))) {
        return { ok: false, code: 'not-a-web-page' };
      }
      const encoding = header(response.headers, 'content-encoding').toLowerCase();
      if (encoding !== '' && encoding !== 'identity') return { ok: false, code: 'not-a-web-page' };
      const declared = Number(header(response.headers, 'content-length'));
      if (Number.isFinite(declared) && declared > MAX_PAGE_BYTES) {
        return { ok: false, code: 'too-big' };
      }
      const html = await readBody(response, controller.signal);
      return { ok: true, html, finalUrl: url.href };
    }
  } catch (error) {
    // A refused name, a network error, the timer or the page going away: all unreachable.
    return { ok: false, code: error instanceof FetchStop ? error.code : 'unreachable' };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
    response?.destroy();
    controller.abort(); // closes anything still open
  }
}
