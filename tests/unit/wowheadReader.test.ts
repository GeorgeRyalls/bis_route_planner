import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildItemUrl,
  parseItemAnswer,
  readItem,
  USER_AGENT,
  WOWHEAD_BASE,
} from '../../src/server/wowheadReader.js';
import type { FetchFn } from '../../src/server/wowheadReader.js';

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/wowhead/${name}`, import.meta.url), 'utf8');
}

function fakeFetch(status: number, body: string, headers: Record<string, string> = {}): FetchFn {
  return () =>
    Promise.resolve({
      status,
      headers: { get: (name: string) => headers[name] ?? null },
      text: () => Promise.resolve(body),
    });
}

describe('WowheadReader', () => {
  it('turns a good saved answer into item facts with a source and drop chance', async () => {
    const result = await readItem(18723, fakeFetch(200, fixture('item-18723-drop.json')));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.facts).toMatchObject({
      itemId: 18723,
      name: 'Animated Chain Necklace',
      slot: 'Neck',
      quality: 'rare',
      detailsText: '',
    });
    expect(result.facts.iconUrl).toBe(
      'https://wow.zamimg.com/images/wow/icons/large/inv_jewelry_necklace_01.jpg',
    );
    expect(result.facts.sources).toHaveLength(1);
    expect(result.facts.sources[0]).toMatchObject({
      placeName: 'Ramstein the Gorger',
      dropChance: 11.13,
    });
  });

  it('gives an item with no drop line an empty source list', async () => {
    const result = await readItem(16058, fakeFetch(200, fixture('item-16058-no-source.json')));
    expect(result.ok && result.facts.sources).toEqual([]);
    expect(result.ok && result.facts.slot).toBe('Finger');
  });

  it('reports not-found for a 404', async () => {
    const result = await readItem(99999999, fakeFetch(404, fixture('item-not-found.json')));
    expect(result).toMatchObject({ ok: false, error: { kind: 'not-found' } });
  });

  it('reports slow-down with the Retry-After seconds for a 429', async () => {
    const result = await readItem(1, fakeFetch(429, '', { 'Retry-After': '30' }));
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'slow-down', retryAfterSeconds: 30 },
    });
    const noHeader = await readItem(1, fakeFetch(429, ''));
    expect(noHeader).toMatchObject({ ok: false, error: { retryAfterSeconds: null } });
  });

  it('reports an answer it does not understand as unreadable', async () => {
    expect(await readItem(1, fakeFetch(200, fixture('item-malformed.json')))).toMatchObject({
      ok: false,
      error: { kind: 'unreadable' },
    });
    expect(await readItem(1, fakeFetch(200, 'not json at all'))).toMatchObject({
      ok: false,
      error: { kind: 'unreadable' },
    });
    expect(parseItemAnswer(1, 'null')).toBeNull();
  });

  it('reports unreachable for a network failure or a server error', async () => {
    const failing: FetchFn = () => Promise.reject(new Error('boom'));
    expect(await readItem(1, failing)).toMatchObject({ ok: false, error: { kind: 'unreachable' } });
    expect(await readItem(1, fakeFetch(500, ''))).toMatchObject({
      ok: false,
      error: { kind: 'unreachable' },
    });
  });

  it('stops waiting and reports timeout when Wowhead never answers', async () => {
    const never: FetchFn = () => new Promise(() => undefined);
    const started = Date.now();
    const result = await readItem(1, never, 50);
    expect(result).toMatchObject({ ok: false, error: { kind: 'timeout' } });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('builds the address from the integer id only and sends a plain user agent', async () => {
    expect(buildItemUrl(272413)).toBe(`${WOWHEAD_BASE}272413`);
    expect(() => buildItemUrl(0)).toThrow(RangeError);
    expect(() => buildItemUrl(1.5)).toThrow(RangeError);
    let seenUrl = '';
    let seenAgent = '';
    const spy: FetchFn = (url, init) => {
      seenUrl = url;
      seenAgent = init.headers['User-Agent'] ?? '';
      return fakeFetch(404, '')(url, init);
    };
    await readItem(5, spy);
    expect(seenUrl).toBe(`${WOWHEAD_BASE}5`);
    expect(seenAgent).toBe(USER_AGENT);
  });
});
