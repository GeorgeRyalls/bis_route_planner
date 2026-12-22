// The Claude routes through the router, with a fake runner. No test runs the real Claude Code.
import { describe, expect, it } from 'vitest';
import { createClaudeHandler, NOT_INSTALLED_PROBLEM } from '../../src/server/claudeHandler.js';
import type { ClaudeHandlerDeps, ClaudeRunInput } from '../../src/server/claudeHandler.js';
import type { RunResult } from '../../src/server/claudeRunner.js';
import { route } from '../../src/server/router.js';
import type { RequestInfo, RouterDeps } from '../../src/server/router.js';
import { CLAUDE_INSTRUCTION, claudeRequestText } from '../../src/shared/claude/claudeRequest.js';
import { snapshot } from '../fixtures/claude/answers.js';

const PORT = 8472;
const HOST = `127.0.0.1:${PORT}`;
const goodBody = JSON.stringify(snapshot().request);

function depsWith(claude: Partial<ClaudeHandlerDeps> = {}): {
  deps: RouterDeps;
  runs: ClaudeRunInput[];
} {
  const runs: ClaudeRunInput[] = [];
  const handler = createClaudeHandler({
    locate: () => 'C:\\Users\\me\\.local\\bin\\claude.exe',
    run: (input) => {
      runs.push(input);
      return Promise.resolve({ ok: true, resultText: '{"stops":[]}' });
    },
    ...claude,
  });
  return {
    deps: {
      port: PORT,
      staticRoot: '.',
      read: () => Promise.reject(new Error('no lookups here')),
      claude: handler,
    },
    runs,
  };
}

const post = (over: Partial<RequestInfo> = {}): RequestInfo => ({
  method: 'POST',
  url: '/api/claude-route',
  host: HOST,
  contentType: 'application/json',
  body: goodBody,
  ...over,
});

const bodyOf = (reply: { body: string | Uint8Array }): unknown => JSON.parse(String(reply.body));

describe('U7 Claude routes: refusals (SD4, NFR8.4)', () => {
  it('answers 405, 415, 413 and 422', async () => {
    const { deps, runs } = depsWith();
    expect((await route(post({ method: 'GET' }), deps)).status).toBe(405);
    expect((await route(post({ method: 'PUT' }), deps)).status).toBe(405);
    expect((await route({ method: 'POST', url: '/api/claude', host: HOST }, deps)).status).toBe(
      405,
    );
    expect((await route(post({ contentType: 'text/plain' }), deps)).status).toBe(415);
    expect((await route(post({ body: 'not json' }), deps)).status).toBe(415);
    expect((await route(post({ bodyTooLarge: true }), deps)).status).toBe(413);
    const bad = await route(post({ body: JSON.stringify({ version: 1, slots: [] }) }), deps);
    expect(bad.status).toBe(422);
    expect(bodyOf(bad)).toMatchObject({ kind: 'invalid' });
    expect(runs).toHaveLength(0);
  });

  it('answers 409 while one request runs, and frees the slot after, even when the run fails', async () => {
    let release: (r: RunResult) => void = () => undefined;
    let calls = 0;
    const { deps } = depsWith({
      run: () => {
        calls += 1;
        if (calls === 2) return Promise.reject(new Error('runner broke'));
        if (calls > 2) return Promise.resolve({ ok: true, resultText: 'again' });
        return new Promise<RunResult>((r) => (release = r));
      },
    });
    const first = route(post(), deps);
    await new Promise((r) => setImmediate(r));
    expect((await route(post(), deps)).status).toBe(409);
    release({ ok: true, resultText: 'done' });
    expect(bodyOf(await first)).toEqual({ answerText: 'done' });
    expect((await route(post(), deps)).status).toBe(500); // the run threw: one plain error
    expect(bodyOf(await route(post(), deps))).toEqual({ answerText: 'again' });
  });

  it('refuses another host with 403 on both routes', async () => {
    const { deps, runs } = depsWith();
    expect((await route(post({ host: 'evil.example' }), deps)).status).toBe(403);
    const avail = await route({ method: 'GET', url: '/api/claude', host: 'evil.example' }, deps);
    expect(avail.status).toBe(403);
    expect(runs).toHaveLength(0);
  });
});

describe('U7 Claude routes: answers', () => {
  it('runs Claude Code with the fixed instruction and the checked, re-serialised request', async () => {
    const { deps, runs } = depsWith();
    const reply = await route(post(), deps);
    expect(reply.status).toBe(200);
    expect(bodyOf(reply)).toEqual({ answerText: '{"stops":[]}' });
    expect(runs[0]?.systemPrompt).toBe(CLAUDE_INSTRUCTION);
    expect(runs[0]?.requestText).toBe(claudeRequestText(snapshot().request));
    expect(runs[0]?.programPath).toMatch(/claude\.exe$/);
  });

  it('passes the close signal to the runner, and gives a problem as 200 { problem }', async () => {
    const controller = new AbortController();
    const { deps, runs } = depsWith({
      run: (input) => {
        runs.push(input);
        return new Promise<RunResult>((resolve) =>
          input.signal?.addEventListener('abort', () =>
            resolve({ ok: false, problem: 'Cancelled.' }),
          ),
        );
      },
    });
    const pending = route(post({ signal: controller.signal }), deps);
    await new Promise((r) => setImmediate(r));
    controller.abort();
    const reply = await pending;
    expect(reply.status).toBe(200);
    expect(bodyOf(reply)).toEqual({ problem: 'Cancelled.' });
    expect(runs[0]?.signal?.aborted).toBe(true);
  });

  it('says Claude Code is not installed when the locator finds nothing', async () => {
    const { deps, runs } = depsWith({ locate: () => null });
    const reply = await route(post(), deps);
    expect(bodyOf(reply)).toEqual({ problem: NOT_INSTALLED_PROBLEM });
    expect(runs).toHaveLength(0);
  });

  it('answers availability true and false, and 404 without the Claude routes', async () => {
    const get = { method: 'GET', url: '/api/claude', host: HOST };
    expect(bodyOf(await route(get, depsWith().deps))).toEqual({ available: true });
    expect(bodyOf(await route(get, depsWith({ locate: () => null }).deps))).toEqual({
      available: false,
    });
    const throwing = depsWith({
      locate: () => {
        throw new Error('bad PATH');
      },
    });
    expect(bodyOf(await route(get, throwing.deps))).toEqual({ available: false });
    const { deps } = depsWith();
    expect((await route(get, { ...deps, claude: undefined })).status).toBe(404);
  });
});
