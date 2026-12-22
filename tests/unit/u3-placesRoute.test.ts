import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { PlaceResolver, PlaceResult } from '../../src/server/placeResolver.js';
import { route } from '../../src/server/router.js';
import type { RouterDeps } from '../../src/server/router.js';
import { MAX_SAVED_BYTES, createSavedLookupsStore } from '../../src/server/savedLookupsStore.js';
import type { ItemFacts } from '../../src/shared/types.js';

const PORT = 5177;
const ramstein = {
  boss: 'Ramstein the Gorger',
  name: 'Stratholme',
  type: 'Dungeon',
  area: 'Eastern Plaguelands',
};

function setup(answer: PlaceResult): { deps: RouterDeps; asked: string[]; lines: string[] } {
  const asked: string[] = [];
  const lines: string[] = [];
  const places: PlaceResolver = {
    resolve: (boss) => {
      asked.push(boss);
      return Promise.resolve(answer);
    },
    memoSizes: () => ({ bosses: 0, zones: 0 }),
  };
  const deps: RouterDeps = {
    port: PORT,
    staticRoot: '.',
    read: () => Promise.reject(new Error('not used')),
    sink: (line) => lines.push(line),
    now: () => 0,
    places,
  };
  return { deps, asked, lines };
}

const get = (url: string, deps: RouterDeps, method = 'GET', host = `localhost:${PORT}`) =>
  route({ method, url, host }, deps);

describe('/api/places route (C9, SD5)', () => {
  it('answers 200 with the place and writes one console line', async () => {
    const { deps, asked, lines } = setup({ ok: true, place: ramstein });
    const reply = await get('/api/places?boss=Ramstein%20%20the%20Gorger', deps);
    expect(reply.status).toBe(200);
    expect(JSON.parse(String(reply.body))).toEqual(ramstein);
    expect(asked).toEqual(['Ramstein the Gorger']);
    expect(lines).toEqual(['place "Ramstein the Gorger" ok 0ms']);
  });

  it('answers 400 for a missing, empty or over-long name, without asking Wowhead', async () => {
    const { deps, asked } = setup({ ok: true, place: ramstein });
    for (const url of [
      '/api/places',
      '/api/places?boss=%20',
      `/api/places?boss=${'a'.repeat(101)}`,
    ]) {
      const reply = await get(url, deps);
      expect(reply.status).toBe(400);
      expect(JSON.parse(String(reply.body))).toMatchObject({ kind: 'bad-request' });
    }
    expect(asked).toEqual([]);
  });

  it('answers 405 for another method and 403 for a foreign host', async () => {
    const { deps, asked } = setup({ ok: true, place: ramstein });
    expect((await get('/api/places?boss=x', deps, 'POST')).status).toBe(405);
    expect((await get('/api/places?boss=x', deps, 'GET', 'evil.example')).status).toBe(403);
    expect(asked).toEqual([]);
  });

  it('maps each C9 error to its status, with Retry-After on 429', async () => {
    const cases: [PlaceResult, number][] = [
      [{ ok: false, error: { kind: 'not-found', message: 'm' } }, 404],
      [{ ok: false, error: { kind: 'upstream', message: 'm' } }, 502],
      [{ ok: false, error: { kind: 'timeout', message: 'm' } }, 504],
      [{ ok: false, error: { kind: 'rate-limited', message: 'm', retryAfterSeconds: null } }, 429],
    ];
    for (const [answer, status] of cases) {
      const reply = await get('/api/places?boss=x', setup(answer).deps);
      expect(reply.status).toBe(status);
      expect(reply.headers['Retry-After']).toBeUndefined();
    }
    const limited = await get(
      '/api/places?boss=x',
      setup({ ok: false, error: { kind: 'rate-limited', message: 'm', retryAfterSeconds: 1 } })
        .deps,
    );
    expect(limited.status).toBe(429);
    expect(limited.headers['Retry-After']).toBe('1');
    expect(JSON.parse(String(limited.body))).toMatchObject({
      kind: 'rate-limited',
      retryAfterSeconds: 1,
    });
  });

  it('answers 404 when no resolver is wired', async () => {
    const { deps } = setup({ ok: true, place: ramstein });
    delete deps.places;
    expect((await get('/api/places?boss=x', deps)).status).toBe(404);
  });
});

describe('saved file with places (C2, SC2)', () => {
  let root = '';
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'prebis-u3-places-'));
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
    detailsText: 'Dropped by: Some Long Boss Name Here',
    sources: [
      {
        sourceId: `npc-${id}`,
        kind: 'dungeon',
        placeName: 'Some Long Boss Name Here',
        zone: 'Unknown',
        continent: 'Unknown',
        dropChance: 0.12,
        lockout: null,
        prerequisite: null,
      },
    ],
  });

  it('keeps 500 items and 500 places under 1 MB', async () => {
    const savedAt = '2026-12-21T10:00:00.000Z';
    const text = JSON.stringify({
      version: 1,
      lookups: Array.from({ length: 500 }, (_, i) => ({
        itemId: i + 1,
        savedAt,
        facts: facts(i + 1),
      })),
      places: Array.from({ length: 500 }, (_, i) => ({
        boss: `${'B'.repeat(90)} ${i}`,
        name: 'N'.repeat(100),
        type: 'Dungeon',
        area: 'A'.repeat(100),
        savedAt,
      })),
    });
    expect(Buffer.byteLength(text)).toBeLessThan(MAX_SAVED_BYTES);
    expect(await createSavedLookupsStore(root).write(text)).toBe(204);
  });

  it('accepts an older file with no places, and refuses places that are not a list', async () => {
    const store = createSavedLookupsStore(root);
    expect(await store.write('{"version":1,"lookups":[]}')).toBe(204);
    expect(await store.write('{"version":1,"lookups":[],"places":[]}')).toBe(204);
    expect(await store.write('{"version":1,"lookups":[],"places":{}}')).toBe(422);
  });
});
