// Router (SD2, SD5): host check first, then an allow-list of method and path.

import { LINK_ITEMS_PATH } from '../shared/linkItems.js';
import { MAX_BOSS_NAME_LENGTH, PLACES_PATH } from '../shared/places.js';
import type { ClaudeHandler } from './claudeHandler.js';
import { isAllowedHost } from './hostCheck.js';
import { errorReply, jsonReply, rawJsonReply } from './http.js';
import type { HttpReply } from './http.js';
import type { LinkItemsHandler } from './linkItemsHandler.js';
import { handleLookup } from './lookupHandler.js';
import type { LookupDeps } from './lookupHandler.js';
import { logLookup, logPlace } from './logger.js';
import type { PlaceResolver } from './placeResolver.js';
import type { SavedLookupsStore } from './savedLookupsStore.js';
import { serveStatic } from './staticFiles.js';
import type { TicksStore } from './ticksStore.js';

export interface RequestInfo {
  method: string;
  url: string;
  host: string | undefined;
  /** Content-Type header, when the request has one. */
  contentType?: string | undefined;
  /** The request body as text (only read for PUT and POST). */
  body?: string | undefined;
  /** True when the body was longer than the program accepts. */
  bodyTooLarge?: boolean | undefined;
  /** U7: aborted when the page goes away before the answer is sent. */
  signal?: AbortSignal | undefined;
  /** U2 (SD11a): the Origin header, when the request has one. */
  origin?: string | undefined;
}

export interface RouterDeps extends LookupDeps {
  port: number;
  staticRoot: string;
  /** The saved lookups file (C2). Without it the route answers 404. */
  savedLookups?: SavedLookupsStore | undefined;
  /** The ticks file (C3). Without it the route answers 404. */
  ticks?: TicksStore | undefined;
  /** U7: the Claude routes. Without it both answer 404. */
  claude?: ClaudeHandler | undefined;
  /** U2 (C8): the link import. Without it the route answers 404. */
  linkItems?: LinkItemsHandler | undefined;
  /** U3 (C9): where a boss is. Without it the route answers 404. */
  places?: PlaceResolver | undefined;
}

export { LINK_ITEMS_PATH, PLACES_PATH };
const LOOKUP_PREFIX = '/api/items/';
const SAVED_PATH = '/api/saved-lookups';
const TICKS_PATH = '/api/ticks';
export const CLAUDE_PATH = '/api/claude';
export const CLAUDE_ROUTE_PATH = '/api/claude-route';

/** The words a file route uses in its answers. */
interface FileWords {
  /** For example "saved file" or "ticks file". */
  file: string;
  /** For example "a saved lookups file". */
  shape: string;
}

/** GET and PUT of one whole JSON file (C2, C3): the same answers for both files. */
async function handleFile(
  req: RequestInfo,
  store: SavedLookupsStore | TicksStore,
  words: FileWords,
): Promise<HttpReply> {
  if (req.method === 'GET') {
    const result = await store.read();
    if (result.status === 200) return rawJsonReply(200, result.text);
    return result.status === 422
      ? errorReply(422, 'damaged', `The ${words.file} is damaged or has an unknown version`)
      : errorReply(500, 'error', `The ${words.file} could not be read`);
  }
  if (req.method === 'PUT') {
    if (!(req.contentType ?? '').toLowerCase().includes('application/json')) {
      return errorReply(415, 'unsupported-type', 'Only JSON is accepted here');
    }
    if (req.bodyTooLarge === true) {
      return errorReply(413, 'too-large', `The ${words.file} would be too large`);
    }
    const status = await store.write(req.body ?? '');
    if (status === 204) return { status: 204, headers: { 'Cache-Control': 'no-store' }, body: '' };
    if (status === 413) return errorReply(413, 'too-large', `The ${words.file} would be too large`);
    if (status === 422) return errorReply(422, 'invalid', `The text is not ${words.shape}`);
    return errorReply(500, 'error', `The ${words.file} could not be written`);
  }
  return errorReply(405, 'method-not-allowed', 'Only GET and PUT are allowed here');
}

/** U3 (C9, SD5, OD3): GET /api/places?boss=<name>, one console line per request. */
async function handlePlaces(
  req: RequestInfo,
  url: URL,
  places: PlaceResolver,
  deps: RouterDeps,
): Promise<HttpReply> {
  const raw = url.searchParams.get('boss') ?? '';
  if (req.method !== 'GET') {
    logPlace(raw, 'bad-request', 0, deps.sink);
    return errorReply(405, 'method-not-allowed', 'Only GET is allowed here');
  }
  const boss = raw.replace(/\s+/g, ' ').trim();
  if (boss === '' || boss.length > MAX_BOSS_NAME_LENGTH) {
    logPlace(raw, 'bad-request', 0, deps.sink);
    return errorReply(
      400,
      'bad-request',
      `The boss name must be 1 to ${MAX_BOSS_NAME_LENGTH} characters`,
    );
  }
  const now = deps.now ?? Date.now;
  const started = now();
  const result = await places.resolve(boss);
  const ms = now() - started;
  if (result.ok) {
    logPlace(boss, 'ok', ms, deps.sink);
    return jsonReply(200, result.place);
  }
  const { error } = result;
  logPlace(boss, error.kind, ms, deps.sink);
  switch (error.kind) {
    case 'not-found':
      return errorReply(404, error.kind, error.message);
    case 'rate-limited':
      return jsonReply(
        429,
        {
          kind: error.kind,
          message: error.message,
          ...(error.retryAfterSeconds === null
            ? {}
            : { retryAfterSeconds: error.retryAfterSeconds }),
        },
        error.retryAfterSeconds === null ? {} : { 'Retry-After': String(error.retryAfterSeconds) },
      );
    case 'timeout':
      return errorReply(504, error.kind, error.message);
    default:
      return errorReply(502, error.kind, error.message);
  }
}

async function guarded(work: () => Promise<HttpReply>): Promise<HttpReply> {
  try {
    return await work();
  } catch {
    return errorReply(500, 'error', 'The program hit an unexpected error');
  }
}

export async function route(req: RequestInfo, deps: RouterDeps): Promise<HttpReply> {
  if (!isAllowedHost(req.host, deps.port)) {
    logLookup('-', 'refused', 0, 'host is not this PC', deps.sink);
    return errorReply(403, 'forbidden-host', 'This address is not allowed');
  }

  let url: URL;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    return errorReply(400, 'bad-request', 'The address could not be read');
  }
  const { pathname } = url;

  if (pathname.startsWith(LOOKUP_PREFIX)) {
    if (req.method !== 'GET') {
      logLookup('-', 'refused', 0, 'only GET is allowed', deps.sink);
      return errorReply(405, 'method-not-allowed', 'Only GET is allowed here');
    }
    return handleLookup(pathname.slice(LOOKUP_PREFIX.length), deps);
  }
  const saved = deps.savedLookups;
  if (pathname === SAVED_PATH && saved !== undefined) {
    return guarded(() =>
      handleFile(req, saved, { file: 'saved file', shape: 'a saved lookups file' }),
    );
  }
  const ticks = deps.ticks;
  if (pathname === TICKS_PATH && ticks !== undefined) {
    return guarded(() => handleFile(req, ticks, { file: 'ticks file', shape: 'a ticks file' }));
  }
  const claude = deps.claude;
  if (pathname === CLAUDE_PATH && claude !== undefined) {
    return guarded(() => Promise.resolve(claude.availability(req)));
  }
  if (pathname === CLAUDE_ROUTE_PATH && claude !== undefined) {
    return guarded(() => claude.build(req));
  }
  const linkItems = deps.linkItems;
  if (pathname === LINK_ITEMS_PATH && linkItems !== undefined) {
    return guarded(() => linkItems.handle(req, deps.port));
  }
  const places = deps.places;
  if (pathname === PLACES_PATH && places !== undefined) {
    return guarded(() => handlePlaces(req, url, places, deps));
  }
  if (pathname.startsWith('/api/')) {
    return errorReply(404, 'not-found', 'Unknown address');
  }
  if (req.method !== 'GET') {
    return errorReply(405, 'method-not-allowed', 'Only GET is allowed here');
  }
  return serveStatic(deps.staticRoot, pathname);
}
