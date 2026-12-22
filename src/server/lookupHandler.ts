// LookupHandler (SD3, SD5, C1): validates the id, asks the reader, maps the outcome to an answer
// and writes one console line per lookup.

import { errorReply, jsonReply } from './http.js';
import type { HttpReply } from './http.js';
import { logLookup } from './logger.js';
import type { LineSink, LookupResult } from './logger.js';
import type { ReadResult } from './wowheadReader.js';

export const ID_PATTERN = /^[1-9][0-9]{0,9}$/;

export interface LookupDeps {
  read: (itemId: number) => Promise<ReadResult>;
  now?: () => number;
  sink?: LineSink;
}

/**
 * OD4: what the console line says about a good answer: which Wowhead answer was used and how many
 * sources were left with zone Unknown, for example "feed" or "tooltip, 1 place unknown".
 */
export function answerNote(result: ReadResult): string | undefined {
  if (!result.ok || result.via === undefined) return undefined;
  const unknown = result.placesUnknown ?? 0;
  if (unknown === 0) return result.via;
  return `${result.via}, ${unknown} ${unknown === 1 ? 'place' : 'places'} unknown`;
}

export async function handleLookup(idText: string, deps: LookupDeps): Promise<HttpReply> {
  const now = deps.now ?? Date.now;
  const log = (id: number | string, result: LookupResult, ms: number, reason?: string): void =>
    logLookup(id, result, ms, reason, deps.sink);

  if (!ID_PATTERN.test(idText)) {
    const reason = 'item id is not a whole number of 1 or more';
    log(idText, 'refused', 0, reason);
    return errorReply(400, 'bad-id', reason);
  }
  const itemId = Number(idText);
  const started = now();
  try {
    const result = await deps.read(itemId);
    const ms = now() - started;
    if (result.ok) {
      log(itemId, 'ok', ms, answerNote(result));
      return jsonReply(200, result.facts);
    }
    const { error } = result;
    switch (error.kind) {
      case 'not-found':
        log(itemId, 'not-found', ms);
        return errorReply(404, error.kind, error.message);
      case 'slow-down': {
        log(itemId, 'slow-down', ms, 'Wowhead asked to slow down');
        // BR1.6: the wait time goes in the header and in the body so the page can wait as told.
        const extra: Record<string, string> =
          error.retryAfterSeconds === null
            ? {}
            : { 'Retry-After': String(error.retryAfterSeconds) };
        return jsonReply(
          429,
          {
            kind: error.kind,
            message: error.message,
            ...(error.retryAfterSeconds === null
              ? {}
              : { retryAfterSeconds: error.retryAfterSeconds }),
          },
          extra,
        );
      }
      case 'timeout':
        log(itemId, 'timeout', ms, error.message);
        return errorReply(504, error.kind, error.message);
      default:
        log(itemId, 'unreachable', ms, error.message);
        return errorReply(502, error.kind, error.message);
    }
  } catch {
    log(itemId, 'error', now() - started, 'unexpected error in the program');
    return errorReply(500, 'error', 'The program hit an unexpected error');
  }
}
