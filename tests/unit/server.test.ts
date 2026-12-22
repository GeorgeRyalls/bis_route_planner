import { createServer, request } from 'node:http';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer } from '../../src/server/app.js';
import { isAllowedHost } from '../../src/server/hostCheck.js';
import { handleLookup } from '../../src/server/lookupHandler.js';
import { resolveStaticPath } from '../../src/server/staticFiles.js';
import type { ItemFacts } from '../../src/shared/types.js';
import type { ReadResult } from '../../src/server/wowheadReader.js';

const siteRoot = fileURLToPath(new URL('../fixtures/site', import.meta.url));

const facts: ItemFacts = {
  itemId: 18723,
  name: 'Animated Chain Necklace',
  iconUrl: '',
  slot: 'Neck',
  quality: 'rare',
  detailsText: '',
  sources: [],
};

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

async function start(read: (id: number) => Promise<ReadResult>, lines: string[] = []) {
  const port = await freePort();
  const app = await startServer(
    { PREBIS_PORT: String(port) },
    { read, staticRoot: siteRoot, sink: (line) => lines.push(line) },
  );
  running.push(app.server);
  return app;
}

function get(
  port: number,
  path: string,
  options: { host?: string; method?: string } = {},
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: options.method ?? 'GET',
        headers: { Host: options.host ?? `127.0.0.1:${port}` },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk: Buffer) => (body += chunk.toString()));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const okRead = (): Promise<ReadResult> => Promise.resolve({ ok: true, facts });

describe('host check', () => {
  it('allows 127.0.0.1 and localhost with the right port and refuses the rest', () => {
    expect(isAllowedHost('127.0.0.1:8472', 8472)).toBe(true);
    expect(isAllowedHost('LocalHost:8472', 8472)).toBe(true);
    expect(isAllowedHost('evil.example:8472', 8472)).toBe(false);
    expect(isAllowedHost('127.0.0.1:9', 8472)).toBe(false);
    expect(isAllowedHost(undefined, 8472)).toBe(false);
  });
});

describe('lookup handler', () => {
  it('refuses a bad id with 400', async () => {
    const lines: string[] = [];
    for (const bad of ['0', 'abc', '01', '12345678901', '', '1.5', '-4']) {
      const reply = await handleLookup(bad, { read: okRead, sink: (l) => lines.push(l) });
      expect(reply.status).toBe(400);
    }
    expect(lines[0]).toContain('refused');
  });

  it('maps each reader outcome to its status and logs one line', async () => {
    const lines: string[] = [];
    const cases: [ReadResult, number][] = [
      [{ ok: false, error: { kind: 'not-found', message: 'x' } }, 404],
      [{ ok: false, error: { kind: 'slow-down', message: 'x', retryAfterSeconds: 7 } }, 429],
      [{ ok: false, error: { kind: 'unreachable', message: 'x' } }, 502],
      [{ ok: false, error: { kind: 'unreadable', message: 'x' } }, 502],
      [{ ok: false, error: { kind: 'timeout', message: 'x' } }, 504],
    ];
    for (const [result, status] of cases) {
      const reply = await handleLookup('5', {
        read: () => Promise.resolve(result),
        sink: (l) => lines.push(l),
      });
      expect(reply.status).toBe(status);
      if (status === 429) expect(reply.headers['Retry-After']).toBe('7');
    }
    expect(lines).toHaveLength(5);
    expect(lines[1]).toMatch(/^lookup 5 slow-down \d+ms/);
  });

  it('answers 500 when the reader throws, and the log line has the item id only', async () => {
    const lines: string[] = [];
    const reply = await handleLookup('9', {
      read: () => Promise.reject(new Error('secret detail')),
      sink: (l) => lines.push(l),
    });
    expect(reply.status).toBe(500);
    expect(lines.join('\n')).not.toContain('secret detail');
    expect(lines[0]).toMatch(/^lookup 9 error \d+ms/);
  });
});

describe('static file paths', () => {
  it('refuses paths that leave the folder, including Windows-style ones', () => {
    for (const bad of [
      '/../secret',
      '/%2e%2e/secret',
      '/..\\secret',
      '/C:/Windows/win.ini',
      '/%zz',
    ]) {
      expect(resolveStaticPath(siteRoot, bad)).toBeNull();
    }
    expect(resolveStaticPath(siteRoot, '/')).toMatch(/index\.html$/);
  });
});

describe('server', () => {
  it('serves the page with security headers', async () => {
    const app = await start(okRead);
    const res = await get(app.port, '/');
    expect(res.status).toBe(200);
    expect(res.body).toContain('fixture page');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(String(res.headers['content-security-policy'])).toContain("default-src 'self'");
  });

  it('answers a lookup with JSON and logs it', async () => {
    const lines: string[] = [];
    const app = await start(okRead, lines);
    const res = await get(app.port, '/api/items/18723');
    expect(res.status).toBe(200);
    expect(String(res.headers['content-type'])).toContain('application/json');
    expect(JSON.parse(res.body)).toMatchObject({ name: 'Animated Chain Necklace' });
    expect(lines).toEqual([expect.stringMatching(/^lookup 18723 ok \d+ms$/)]);
  });

  it('refuses a wrong host with 403, a bad id with 400, a wrong method with 405', async () => {
    const app = await start(okRead);
    expect((await get(app.port, '/api/items/1', { host: 'evil.example' })).status).toBe(403);
    expect((await get(app.port, '/api/items/abc')).status).toBe(400);
    expect((await get(app.port, '/api/items/1', { method: 'POST' })).status).toBe(405);
    expect((await get(app.port, '/', { method: 'DELETE' })).status).toBe(405);
  });

  it('answers 404 for unknown addresses, escapes and unserved file types', async () => {
    const app = await start(okRead);
    expect((await get(app.port, '/nope.html')).status).toBe(404);
    expect((await get(app.port, '/api/other')).status).toBe(404);
    expect((await get(app.port, '/%2e%2e/package.json')).status).toBe(404);
    expect((await get(app.port, '/notes.txt')).status).toBe(404);
  });

  it('stays up and answers 500 when the reader fails unexpectedly', async () => {
    const app = await start(() => Promise.reject(new Error('boom')));
    expect((await get(app.port, '/api/items/3')).status).toBe(500);
    expect((await get(app.port, '/')).status).toBe(200);
  });

  it('gives one plain line when the port is taken or invalid', async () => {
    const app = await start(okRead);
    const deps = { read: okRead, staticRoot: siteRoot };
    await expect(startServer({ PREBIS_PORT: String(app.port) }, deps)).rejects.toThrow(
      /already in use.*PREBIS_PORT/,
    );
    await expect(startServer({ PREBIS_PORT: 'nope' }, deps)).rejects.toThrow(/PREBIS_PORT/);
  });
});
