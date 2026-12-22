// U7 ClaudeClient (PD2, PD3): asks the local program whether Claude Code is available (2-second
// limit; no answer counts as not available) and sends a Claude request with a 120-second limit
// and Cancel. Never throws.

import type { ClaudeRequest } from '../shared/types.js';
import type { PageFetch } from './itemLookup.js';
import { realClock } from './lookupQueue.js';
import type { Clock } from './lookupQueue.js';

export const CLAUDE_URL = '/api/claude';
export const CLAUDE_ROUTE_URL = '/api/claude-route';
export const CLAUDE_AVAILABLE_LIMIT_MS = 2000;
export const CLAUDE_REQUEST_LIMIT_MS = 120_000;

export type ClaudeReply =
  | { kind: 'answer'; answerText: string }
  | { kind: 'problem'; problem: string }
  | { kind: 'timeout' }
  | { kind: 'cancelled' }
  | { kind: 'unreachable' }
  | { kind: 'failed'; status: number };

export interface ClaudeCall {
  result: Promise<ClaudeReply>;
  /** Stops waiting and closes the request, so the program stops Claude Code (R6). */
  cancel(): void;
}

/** PD2: true only for a clear `{ available: true }` within 2 seconds. */
export function askClaudeAvailable(fetchFn: PageFetch, clock: Clock = realClock): Promise<boolean> {
  const controller = new AbortController();
  return new Promise<boolean>((resolve) => {
    const stopTimer = clock.setTimer(() => {
      controller.abort();
      resolve(false);
    }, CLAUDE_AVAILABLE_LIMIT_MS);
    const done = (value: boolean): void => {
      stopTimer();
      resolve(value);
    };
    fetchFn(CLAUDE_URL, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return done(false);
        const data = await response.json();
        done(
          typeof data === 'object' &&
            data !== null &&
            (data as Record<string, unknown>).available === true,
        );
      })
      .catch(() => done(false));
  });
}

function readReply(data: unknown, status: number): ClaudeReply {
  if (typeof data === 'object' && data !== null) {
    const d = data as Record<string, unknown>;
    if (typeof d.answerText === 'string') return { kind: 'answer', answerText: d.answerText };
    if (typeof d.problem === 'string') return { kind: 'problem', problem: d.problem };
  }
  return { kind: 'failed', status };
}

/** PD3: sends the request; the page stops waiting at 120 seconds or on Cancel. */
export function sendClaudeRequest(
  fetchFn: PageFetch,
  request: ClaudeRequest,
  clock: Clock = realClock,
): ClaudeCall {
  const controller = new AbortController();
  let settle: (reply: ClaudeReply) => void = () => undefined;
  let settled = false;
  const result = new Promise<ClaudeReply>((resolve) => {
    settle = (reply) => {
      if (settled) return;
      settled = true;
      stopTimer();
      resolve(reply);
    };
  });
  const stopTimer = clock.setTimer(() => {
    controller.abort();
    settle({ kind: 'timeout' });
  }, CLAUDE_REQUEST_LIMIT_MS);

  fetchFn(CLAUDE_ROUTE_URL, {
    signal: controller.signal,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  })
    .then(async (response) => {
      if (!response.ok) return settle({ kind: 'failed', status: response.status });
      try {
        settle(readReply(await response.json(), response.status));
      } catch {
        settle({ kind: 'failed', status: response.status });
      }
    })
    .catch(() =>
      settle(controller.signal.aborted ? { kind: 'cancelled' } : { kind: 'unreachable' }),
    );

  return {
    result,
    cancel: () => {
      controller.abort();
      settle({ kind: 'cancelled' });
    },
  };
}
