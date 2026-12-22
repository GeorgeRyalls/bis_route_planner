// The POST body, the per-route size limit and the abort on close, through a real local server.
// The runner is a fake; no test runs the real Claude Code.
import { createServer, request } from 'node:http';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer } from '../../src/server/app.js';
import { createClaudeHandler, MAX_CLAUDE_REQUEST_BYTES } from '../../src/server/claudeHandler.js';
import type { ClaudeHandlerDeps } from '../../src/server/claudeHandler.js';
import type { TicksStore } from '../../src/server/ticksStore.js';
import { snapshot } from '../fixtures/claude/answers.js';

const siteRoot = fileURLToPath(new URL('../fixtures/site', import.meta.url));

let running: Server[] = [];
afterEach(async () => {
  await Promise.all(running.map((s) => new Promise<void>((done) => s.close(() => done()))));
  running = [];
});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

async function start(run: ClaudeHandlerDeps['run'], ticks?: TicksStore) {
  const port = await freePort();
  const app = await startServer(
    { PREBIS_PORT: String(port) },
    {
      read: () => Promise.reject(new Error('no lookups')),
      staticRoot: siteRoot,
      sink: () => undefined,
      ticks,
      claude: createClaudeHandler({ locate: () => 'claude.exe', run }),
    },
  );
  running.push(app.server);
  return app;
}

function send(
  port: number,
  method: string,
  path: string,
  body: string,
): { done: Promise<{ status: number; body: string }>; abort: () => void } {
  let abort: () => void = () => undefined;
  const done = new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          Host: `127.0.0.1:${port}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk: Buffer) => (text += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text }));
      },
    );
    req.on('error', reject);
    abort = () => req.destroy();
    req.end(body);
  });
  return { done, abort };
}

const okRun: ClaudeHandlerDeps['run'] = () => Promise.resolve({ ok: true, resultText: 'answer' });

describe('U7 app: POST body and size limit (SD4)', () => {
  it('passes a POST body of exactly 64 KB and answers 413 above it', async () => {
    const app = await start(okRun);
    const json = JSON.stringify(snapshot().request);
    const exact = json + ' '.repeat(MAX_CLAUDE_REQUEST_BYTES - Buffer.byteLength(json));
    expect(Buffer.byteLength(exact)).toBe(64 * 1024);
    const ok = await send(app.port, 'POST', '/api/claude-route', exact).done;
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ answerText: 'answer' });
    const over = await send(app.port, 'POST', '/api/claude-route', exact + ' ').done;
    expect(over.status).toBe(413);
  });

  it('keeps the earlier PUT limit: a 100 KB ticks file is not refused as too large', async () => {
    const written: string[] = [];
    const ticks: TicksStore = {
      read: () => Promise.resolve({ status: 200, text: '{"version":1,"owned":[]}' }),
      write: (text) => {
        written.push(text);
        return Promise.resolve(204);
      },
    };
    const app = await start(okRun, ticks);
    const owned = Array.from({ length: 2500 }, (_, i) => ({
      itemId: i + 1,
      tickedAt: '2026-12-17T00:00:00.000Z',
    }));
    const body = JSON.stringify({ version: 1, owned });
    expect(Buffer.byteLength(body)).toBeGreaterThan(100 * 1024);
    const res = await send(app.port, 'PUT', '/api/ticks', body).done;
    expect(res.status).toBe(204);
    expect(written[0]).toBe(body);
  });
});

describe('U7 app: closing the request (SD6)', () => {
  it('aborts the runner when the page closes the request before the answer', async () => {
    let seen: AbortSignal | undefined;
    let started: () => void = () => undefined;
    const isRunning = new Promise<void>((r) => (started = r));
    const aborted = new Promise<void>((resolveAbort) => {
      void start((input) => {
        seen = input.signal;
        started();
        return new Promise((resolve) =>
          input.signal?.addEventListener('abort', () => {
            resolveAbort();
            resolve({ ok: false, problem: 'Cancelled.' });
          }),
        );
      }).then((app) => {
        const call = send(
          app.port,
          'POST',
          '/api/claude-route',
          JSON.stringify(snapshot().request),
        );
        call.done.catch(() => undefined); // the request is destroyed on purpose
        void isRunning.then(() => call.abort());
      });
    });
    await aborted;
    expect(seen?.aborted).toBe(true);
  });
});
