import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer } from '../../src/server/app.js';
import { handleLookup } from '../../src/server/lookupHandler.js';
import {
  EMPTY_SAVED_TEXT,
  MAX_SAVED_BYTES,
  SAVED_LOOKUPS_PATH,
  createSavedLookupsStore,
} from '../../src/server/savedLookupsStore.js';
import type { StoreFs } from '../../src/server/savedLookupsStore.js';
import type { ItemFacts } from '../../src/shared/types.js';

let root = '';
beforeEach(() => {
  // Every test writes only inside its own temporary folder, never the project's data folder.
  root = mkdtempSync(join(tmpdir(), 'prebis-u3-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const facts = (id: number): ItemFacts => ({
  itemId: id,
  name: `Thing ${id}`,
  iconUrl: '',
  slot: 'Neck',
  quality: 'epic',
  detailsText: '',
  sources: [],
});
const fileText = (count: number): string =>
  JSON.stringify({
    version: 1,
    lookups: Array.from({ length: count }, (_, i) => ({
      itemId: i + 1,
      savedAt: '2026-12-01T10:00:00.000Z',
      facts: facts(i + 1),
    })),
  });
const dataFile = (): string => join(root, SAVED_LOOKUPS_PATH);
const putFile = (text: string): void => {
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(dataFile(), text);
};

describe('saved lookups store', () => {
  it('answers an empty list on the first run, when there is no file (RD1)', async () => {
    const store = createSavedLookupsStore(root);
    expect(await store.read()).toEqual({ status: 200, text: EMPTY_SAVED_TEXT });
  });

  it('writes the file and reads the same text back', async () => {
    const store = createSavedLookupsStore(root);
    expect(await store.write(fileText(3))).toBe(204);
    expect(readFileSync(dataFile(), 'utf8')).toBe(fileText(3));
    expect(await store.read()).toEqual({ status: 200, text: fileText(3) });
    expect(existsSync(`${dataFile()}.tmp`)).toBe(false);
  });

  it('answers 422 for a damaged file and for another version', async () => {
    const store = createSavedLookupsStore(root);
    putFile('{ not json');
    expect(await store.read()).toEqual({ status: 422 });
    putFile(JSON.stringify({ version: 2, lookups: [] }));
    expect(await store.read()).toEqual({ status: 422 });
    putFile(JSON.stringify({ version: 1, lookups: 'no' }));
    expect(await store.read()).toEqual({ status: 422 });
  });

  it('refuses a write that is not JSON with version 1 and keeps the old file', async () => {
    const store = createSavedLookupsStore(root);
    await store.write(fileText(1));
    expect(await store.write('nonsense')).toBe(422);
    expect(await store.write(JSON.stringify({ version: 3, lookups: [] }))).toBe(422);
    expect(await store.write('[1,2]')).toBe(422);
    expect(readFileSync(dataFile(), 'utf8')).toBe(fileText(1));
  });

  it('refuses a write over 1 MB', async () => {
    const store = createSavedLookupsStore(root);
    const big = JSON.stringify({ version: 1, lookups: [], pad: 'x'.repeat(MAX_SAVED_BYTES) });
    expect(await store.write(big)).toBe(413);
    expect(existsSync(dataFile())).toBe(false);
  });

  it('keeps the old file when the write fails part-way (RD5)', async () => {
    const good = createSavedLookupsStore(root);
    await good.write(fileText(2));
    const failing: StoreFs = {
      readFile: async (path) => readFileSync(path, 'utf8'),
      writeFile: async (path, text) => {
        writeFileSync(path, text.slice(0, 10)); // half-written temporary file
        throw new Error('disk full');
      },
      rename: async () => undefined,
      mkdir: async () => undefined,
    };
    const store = createSavedLookupsStore(root, failing);
    expect(await store.write(fileText(5))).toBe(500);
    expect(await good.read()).toEqual({ status: 200, text: fileText(2) });
    // A left-over temporary file is overwritten by the next good write.
    expect(await good.write(fileText(4))).toBe(204);
    expect(readFileSync(dataFile(), 'utf8')).toBe(fileText(4));
  });

  it('answers 500 when the rename fails, and when the file cannot be read at all', async () => {
    const real = createSavedLookupsStore(root);
    await real.write(fileText(1));
    const brokenRename: StoreFs = {
      readFile: async () => {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      },
      writeFile: async () => undefined,
      rename: async () => {
        throw new Error('locked');
      },
      mkdir: async () => undefined,
    };
    const store = createSavedLookupsStore(root, brokenRename);
    expect(await store.write(fileText(2))).toBe(500);
    expect(await store.read()).toEqual({ status: 500 });
    expect(readFileSync(dataFile(), 'utf8')).toBe(fileText(1));
  });

  it('runs writes one at a time, the last one winning', async () => {
    const store = createSavedLookupsStore(root);
    const results = await Promise.all([
      store.write(fileText(1)),
      store.write(fileText(2)),
      store.write(fileText(3)),
    ]);
    expect(results).toEqual([204, 204, 204]);
    expect(readFileSync(dataFile(), 'utf8')).toBe(fileText(3));
  });

  it('keeps a 500-item file under 1 MB (SC2)', async () => {
    const store = createSavedLookupsStore(root);
    const text = fileText(500);
    expect(Buffer.byteLength(text)).toBeLessThan(MAX_SAVED_BYTES);
    expect(await store.write(text)).toBe(204);
  });
});

describe('saved lookups route', () => {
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

  async function start(withStore = true) {
    const port = await freePort();
    const app = await startServer(
      { PREBIS_PORT: String(port) },
      {
        read: () => Promise.resolve({ ok: true, facts: facts(1) }),
        staticRoot: root,
        sink: () => undefined,
        ...(withStore ? { savedLookups: createSavedLookupsStore(root) } : {}),
      },
    );
    running.push(app.server);
    return app;
  }

  function send(
    port: number,
    method: string,
    body?: string,
    options: { host?: string; type?: string } = {},
  ): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { Host: options.host ?? `127.0.0.1:${port}` };
      if (body !== undefined) headers['Content-Type'] = options.type ?? 'application/json';
      const req = request(
        { host: '127.0.0.1', port, path: '/api/saved-lookups', method, headers },
        (res) => {
          let text = '';
          res.on('data', (chunk: Buffer) => (text += chunk.toString()));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  }

  it('answers GET with the empty file, PUT with 204, then GET with the saved text', async () => {
    const app = await start();
    expect(await send(app.port, 'GET')).toEqual({ status: 200, text: EMPTY_SAVED_TEXT });
    expect((await send(app.port, 'PUT', fileText(2))).status).toBe(204);
    expect(await send(app.port, 'GET')).toEqual({ status: 200, text: fileText(2) });
  });

  it('answers 422 for a damaged file and for a PUT that is not a saved file', async () => {
    const app = await start();
    putFile('garbage');
    expect((await send(app.port, 'GET')).status).toBe(422);
    expect((await send(app.port, 'PUT', 'garbage')).status).toBe(422);
    expect((await send(app.port, 'PUT', '{"version":9,"lookups":[]}')).status).toBe(422);
  });

  it('refuses a body over 1 MB, a body that is not JSON, and other methods', async () => {
    const app = await start();
    const big = JSON.stringify({ version: 1, lookups: [], pad: 'x'.repeat(MAX_SAVED_BYTES + 10) });
    expect((await send(app.port, 'PUT', big)).status).toBe(413);
    expect((await send(app.port, 'PUT', fileText(1), { type: 'text/plain' })).status).toBe(415);
    expect((await send(app.port, 'POST', fileText(1))).status).toBe(405);
    expect((await send(app.port, 'DELETE')).status).toBe(405);
  });

  it('refuses a wrong Host, and answers 404 when no store is set up', async () => {
    const app = await start();
    expect((await send(app.port, 'GET', undefined, { host: 'evil.example' })).status).toBe(403);
    expect((await send(app.port, 'PUT', fileText(1), { host: 'evil.example' })).status).toBe(403);
    expect(existsSync(dataFile())).toBe(false);
    const bare = await start(false);
    expect((await send(bare.port, 'GET')).status).toBe(404);
  });

  it('answers 500 when the folder cannot be written', async () => {
    const app = await start();
    // A plain file where the data folder should be makes the write fail.
    writeFileSync(join(root, 'data'), 'not a folder');
    expect((await send(app.port, 'PUT', fileText(1))).status).toBe(500);
  });
});

describe('lookup handler 429 wait time (C1, BR1.6)', () => {
  it('passes the wait time in the header and in the body', async () => {
    const reply = await handleLookup('5', {
      read: () =>
        Promise.resolve({
          ok: false,
          error: { kind: 'slow-down', message: 'slow', retryAfterSeconds: 12 },
        }),
      sink: () => undefined,
    });
    expect(reply.status).toBe(429);
    expect(reply.headers['Retry-After']).toBe('12');
    expect(JSON.parse(String(reply.body))).toMatchObject({ retryAfterSeconds: 12 });
  });

  it('leaves the wait time out when Wowhead gave none', async () => {
    const reply = await handleLookup('5', {
      read: () =>
        Promise.resolve({
          ok: false,
          error: { kind: 'slow-down', message: 'slow', retryAfterSeconds: null },
        }),
      sink: () => undefined,
    });
    expect(reply.headers['Retry-After']).toBeUndefined();
    expect(JSON.parse(String(reply.body))).not.toHaveProperty('retryAfterSeconds');
  });
});
