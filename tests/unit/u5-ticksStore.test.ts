import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startServer } from '../../src/server/app.js';
import type { StoreFs } from '../../src/server/jsonFileStore.js';
import {
  EMPTY_TICKS_TEXT,
  MAX_TICKS_BYTES,
  TICKS_PATH,
  createTicksStore,
} from '../../src/server/ticksStore.js';

let root = '';
beforeEach(() => {
  // Every test writes only inside its own temporary folder, never the project's data folder.
  root = mkdtempSync(join(tmpdir(), 'prebis-u5-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const ticksText = (ids: number[]): string =>
  JSON.stringify({
    version: 1,
    owned: ids.map((itemId) => ({ itemId, tickedAt: '2026-12-17T10:00:00.000Z' })),
  });
const dataFile = (): string => join(root, TICKS_PATH);
const putFile = (text: string): void => {
  mkdirSync(join(root, 'data'), { recursive: true });
  writeFileSync(dataFile(), text);
};

describe('ticks store (SD1, SD3, SD6)', () => {
  it('answers an empty file on the first run, when there is no file', async () => {
    const store = createTicksStore(root);
    expect(await store.read()).toEqual({ status: 200, text: EMPTY_TICKS_TEXT });
    expect(existsSync(dataFile())).toBe(false);
  });

  it('saves a good file and reads it back, leaving no temporary file', async () => {
    const store = createTicksStore(root);
    expect(await store.write(ticksText([18723, 16058]))).toBe(204);
    expect(readFileSync(dataFile(), 'utf8')).toBe(ticksText([18723, 16058]));
    expect(await store.read()).toEqual({ status: 200, text: ticksText([18723, 16058]) });
    expect(existsSync(`${dataFile()}.tmp`)).toBe(false);
  });

  it('keeps only the known fields in the file (SD1)', async () => {
    const store = createTicksStore(root);
    const extra = JSON.stringify({
      version: 1,
      owned: [{ itemId: 5, tickedAt: '2026-12-17T10:00:00.000Z', note: 'x' }],
      name: 'someone',
    });
    expect(await store.write(extra)).toBe(204);
    expect(readFileSync(dataFile(), 'utf8')).toBe(ticksText([5]));
  });

  it('answers 422 for a damaged file and for another version', async () => {
    const store = createTicksStore(root);
    putFile('{ not json');
    expect(await store.read()).toEqual({ status: 422 });
    putFile(JSON.stringify({ version: 2, owned: [] }));
    expect(await store.read()).toEqual({ status: 422 });
    putFile(JSON.stringify({ version: 1, owned: [{ itemId: 'x', tickedAt: 'now' }] }));
    expect(await store.read()).toEqual({ status: 422 });
  });

  it('answers 500 when the file is there but cannot be read', async () => {
    const locked: StoreFs = {
      readFile: async () => {
        throw Object.assign(new Error('locked'), { code: 'EBUSY' });
      },
      writeFile: async () => undefined,
      rename: async () => undefined,
      mkdir: async () => undefined,
    };
    expect(await createTicksStore(root, locked).read()).toEqual({ status: 500 });
  });

  it('refuses a body with the wrong shape and leaves the file as it was', async () => {
    const store = createTicksStore(root);
    await store.write(ticksText([1]));
    const bad = [
      'not json',
      '[1,2]',
      JSON.stringify({ version: 1 }),
      JSON.stringify({ version: 3, owned: [] }),
      JSON.stringify({ version: 1, owned: [{ itemId: 1.5, tickedAt: 'a' }] }),
      JSON.stringify({ version: 1, owned: [{ itemId: 0, tickedAt: 'a' }] }),
      JSON.stringify({ version: 1, owned: [{ itemId: 2 }] }),
      JSON.stringify({ version: 1, owned: [{ itemId: 2, tickedAt: 7 }] }),
      JSON.stringify({ version: 1, owned: [null] }),
    ];
    for (const text of bad) expect(await store.write(text)).toBe(422);
    expect(readFileSync(dataFile(), 'utf8')).toBe(ticksText([1]));
  });

  it('refuses a repeated itemId', async () => {
    const store = createTicksStore(root);
    expect(await store.write(ticksText([4, 9, 4]))).toBe(422);
    expect(existsSync(dataFile())).toBe(false);
  });

  it('refuses a body over 1 MB', async () => {
    const store = createTicksStore(root);
    const big = JSON.stringify({ version: 1, owned: [], pad: 'x'.repeat(MAX_TICKS_BYTES) });
    expect(await store.write(big)).toBe(413);
    expect(existsSync(dataFile())).toBe(false);
  });

  it('keeps the old file and answers 500 when the rename fails after the temporary file is written', async () => {
    const real = createTicksStore(root);
    await real.write(ticksText([1, 2]));
    const failingRename: StoreFs = {
      readFile: async (path) => readFileSync(path, 'utf8'),
      writeFile: async (path, text) => writeFileSync(path, text),
      rename: async () => {
        throw new Error('locked');
      },
      mkdir: async () => undefined,
    };
    const store = createTicksStore(root, failingRename);
    expect(await store.write(ticksText([3]))).toBe(500);
    expect(readFileSync(dataFile(), 'utf8')).toBe(ticksText([1, 2]));
    expect(await real.read()).toEqual({ status: 200, text: ticksText([1, 2]) });
  });
});

describe('ticks route (C3)', () => {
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
        read: () => Promise.reject(new Error('no Wowhead in tests')),
        staticRoot: root,
        sink: () => undefined,
        ...(withStore ? { ticks: createTicksStore(root) } : {}),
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
        { host: '127.0.0.1', port, path: '/api/ticks', method, headers },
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

  it('answers GET with the empty file, PUT with 204, then GET with the saved ticks', async () => {
    const app = await start();
    expect(await send(app.port, 'GET')).toEqual({ status: 200, text: EMPTY_TICKS_TEXT });
    expect((await send(app.port, 'PUT', ticksText([7, 8]))).status).toBe(204);
    expect(await send(app.port, 'GET')).toEqual({ status: 200, text: ticksText([7, 8]) });
  });

  it('answers 422 for a damaged file, a repeated id and a wrong shape, leaving the file', async () => {
    const app = await start();
    putFile('garbage');
    expect((await send(app.port, 'GET')).status).toBe(422);
    putFile(ticksText([1]));
    expect((await send(app.port, 'PUT', ticksText([2, 2]))).status).toBe(422);
    expect((await send(app.port, 'PUT', '{"version":1,"owned":"no"}')).status).toBe(422);
    expect(readFileSync(dataFile(), 'utf8')).toBe(ticksText([1]));
  });

  it('refuses a body over 1 MB, a body that is not JSON, and other methods', async () => {
    const app = await start();
    const big = JSON.stringify({ version: 1, owned: [], pad: 'x'.repeat(MAX_TICKS_BYTES + 10) });
    expect((await send(app.port, 'PUT', big)).status).toBe(413);
    expect((await send(app.port, 'PUT', ticksText([1]), { type: 'text/plain' })).status).toBe(415);
    expect((await send(app.port, 'POST', ticksText([1]))).status).toBe(405);
    expect((await send(app.port, 'DELETE')).status).toBe(405);
    expect(existsSync(dataFile())).toBe(false);
  });

  it('refuses a wrong Host before anything else, and answers 404 with no store', async () => {
    const app = await start();
    expect((await send(app.port, 'PUT', ticksText([1]), { host: 'evil.example' })).status).toBe(
      403,
    );
    expect(existsSync(dataFile())).toBe(false);
    const bare = await start(false);
    expect((await send(bare.port, 'GET')).status).toBe(404);
  });

  it('answers 500 when the file cannot be written', async () => {
    const app = await start();
    // A plain file where the data folder should be makes the write fail.
    writeFileSync(join(root, 'data'), 'not a folder');
    expect((await send(app.port, 'PUT', ticksText([1]))).status).toBe(500);
  });
});
