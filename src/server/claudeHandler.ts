// U7 ClaudeHandler (SD4, NFR3.3, NFR8.4, R4, R5): `GET /api/claude` and `POST /api/claude-route`.
// The router has already run the host check. Here: method, type, size and shape checks, one run
// at a time, and the run stopped when the page goes away. The program writes the fixed instruction
// itself and sends only the checked, re-serialised request on to Claude Code.

import {
  CLAUDE_INSTRUCTION,
  checkClaudeRequest,
  claudeRequestText,
} from '../shared/claude/claudeRequest.js';
import { errorReply, jsonReply } from './http.js';
import type { HttpReply } from './http.js';
import type { RunResult } from './claudeRunner.js';

/** SD4: the most a Claude request body may hold. */
export const MAX_CLAUDE_REQUEST_BYTES = 64 * 1024;
export const NOT_INSTALLED_PROBLEM = 'Claude Code is not installed.';

export interface ClaudeRunInput {
  programPath: string;
  systemPrompt: string;
  requestText: string;
  signal?: AbortSignal;
}

export interface ClaudeHandlerDeps {
  /** SD1: the path of `claude.exe` (or `claude`) on PATH, or null. Asked on every request. */
  locate(): string | null;
  /** SD2 to SD6: runs Claude Code once. */
  run(input: ClaudeRunInput): Promise<RunResult>;
}

/** The parts of a request the Claude routes read. */
export interface ClaudeRequestInfo {
  method: string;
  contentType?: string | undefined;
  body?: string | undefined;
  bodyTooLarge?: boolean | undefined;
  signal?: AbortSignal | undefined;
}

export interface ClaudeHandler {
  availability(req: ClaudeRequestInfo): HttpReply;
  build(req: ClaudeRequestInfo): Promise<HttpReply>;
}

export function createClaudeHandler(deps: ClaudeHandlerDeps): ClaudeHandler {
  /** R5: one Claude run at a time. */
  let running = false;

  function availability(req: ClaudeRequestInfo): HttpReply {
    if (req.method !== 'GET')
      return errorReply(405, 'method-not-allowed', 'Only GET is allowed here');
    let available = false;
    try {
      available = deps.locate() !== null;
    } catch {
      available = false; // a PATH that cannot be read means not available
    }
    return jsonReply(200, { available });
  }

  async function build(req: ClaudeRequestInfo): Promise<HttpReply> {
    if (req.method !== 'POST') {
      return errorReply(405, 'method-not-allowed', 'Only POST is allowed here');
    }
    if (!(req.contentType ?? '').toLowerCase().includes('application/json')) {
      return errorReply(415, 'unsupported-type', 'Only JSON is accepted here');
    }
    if (req.bodyTooLarge === true) {
      return errorReply(413, 'too-large', 'The request is larger than 64 KB');
    }
    let data: unknown;
    try {
      data = JSON.parse(req.body ?? '');
    } catch {
      return errorReply(415, 'unsupported-type', 'The request is not JSON');
    }
    const checked = checkClaudeRequest(data);
    if (!checked.ok) return errorReply(422, 'invalid', checked.problem);
    if (running) return errorReply(409, 'busy', 'A Claude request is already running');

    running = true;
    try {
      const programPath = deps.locate();
      if (programPath === null) return jsonReply(200, { problem: NOT_INSTALLED_PROBLEM });
      const result = await deps.run({
        programPath,
        systemPrompt: CLAUDE_INSTRUCTION,
        requestText: claudeRequestText(checked.request),
        ...(req.signal === undefined ? {} : { signal: req.signal }),
      });
      return result.ok
        ? jsonReply(200, { answerText: result.resultText })
        : jsonReply(200, { problem: result.problem });
    } finally {
      running = false; // freed in every case
    }
  }

  return { availability, build };
}
