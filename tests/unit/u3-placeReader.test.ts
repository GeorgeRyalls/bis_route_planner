import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildNpcUrl,
  buildSearchUrl,
  buildZoneUrl,
  npcZone,
  parseNpc,
  parseSearch,
  parseZone,
  readZone,
  searchBoss,
} from '../../src/server/placeReader.js';
import type { FetchFn } from '../../src/server/wowheadReader.js';
import { USER_AGENT } from '../../src/server/wowheadReader.js';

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

const signal = new AbortController().signal;

describe('PlaceReader: search (BR1.12)', () => {
  it('takes the one boss whose name matches, not the item that mentions it', () => {
    expect(parseSearch(fixture('search-ramstein.json'), 'ramstein  the GORGER')).toEqual({
      ok: true,
      value: 10439,
    });
  });

  it('finds nothing when two bosses share the name, or none matches', () => {
    expect(parseSearch(fixture('made-up-search-two-bosses.json'), 'Twin Guard')).toMatchObject({
      ok: false,
      error: { kind: 'not-found' },
    });
    expect(parseSearch(fixture('made-up-search-no-match.json'), 'Nobody')).toMatchObject({
      ok: false,
      error: { kind: 'not-found' },
    });
  });

  it('takes a single unmarked match when no result is marked as a boss', () => {
    const body = JSON.stringify({ results: [{ type: 1, id: 77, name: 'Lone Ogre' }] });
    expect(parseSearch(body, 'Lone Ogre')).toEqual({ ok: true, value: 77 });
  });

  it('answers upstream for bad JSON or an answer with no results list', () => {
    expect(parseSearch(fixture('made-up-bad-json.txt'), 'x')).toMatchObject({
      ok: false,
      error: { kind: 'upstream' },
    });
    expect(parseSearch('{"search":"x"}', 'x')).toMatchObject({ error: { kind: 'upstream' } });
  });

  it('encodes the name in the address and sends the program name', async () => {
    expect(buildSearchUrl('A&B ?')).toBe(
      'https://www.wowhead.com/forever/search/suggestions-template?q=A%26B%20%3F',
    );
    const seen: Record<string, string>[] = [];
    const fetchFn: FetchFn = (_url, init) => {
      seen.push(init.headers);
      return fakeFetch(200, fixture('search-ramstein.json'))(_url, init);
    };
    expect(await searchBoss('Ramstein the Gorger', fetchFn, signal)).toEqual({
      ok: true,
      value: 10439,
    });
    expect(seen[0]?.['User-Agent']).toBe(USER_AGENT);
  });
});

describe('PlaceReader: boss and zone (BR1.12, BR1.13, SD6)', () => {
  it('reads the zone number from the boss tooltip', async () => {
    expect(parseNpc(fixture('npc-10439.json'))).toEqual({ ok: true, value: 2017 });
    expect(parseNpc('{"name":"x","map":{}}')).toMatchObject({ error: { kind: 'not-found' } });
    expect(parseNpc('nope')).toMatchObject({ error: { kind: 'upstream' } });
    expect(await npcZone(10439, fakeFetch(200, fixture('npc-10439.json')), signal)).toEqual({
      ok: true,
      value: 2017,
    });
  });

  it('reads a dungeon with its location', () => {
    expect(parseZone(fixture('zone-2017.json'))).toEqual({
      ok: true,
      value: { name: 'Stratholme', type: 'Dungeon', area: 'Eastern Plaguelands' },
    });
  });

  it('reads "Type: Zone" as a dungeon', () => {
    expect(parseZone(fixture('zone-1583.json'))).toEqual({
      ok: true,
      value: { name: 'Blackrock Spire', type: 'Dungeon', area: 'Burning Steppes' },
    });
  });

  it('reads a raid with no location, using the name as the area', () => {
    expect(parseZone(fixture('made-up-zone-no-location.json'))).toEqual({
      ok: true,
      value: { name: "Onyxia's Lair", type: 'Raid', area: "Onyxia's Lair" },
    });
  });

  it('strips tags from a name and cuts it to 100 characters', () => {
    const body = JSON.stringify({
      name: `<b>Deep</b> ${'x'.repeat(200)}`,
      tooltip: 'Type: <i>Raid</i>',
    });
    const result = parseZone(body);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.name.startsWith('Deep x')).toBe(true);
    expect(result.value.name).not.toContain('<');
    expect(result.value.name.length).toBe(100);
  });

  it('answers upstream for a zone with no tooltip, and refuses a bad id', () => {
    expect(parseZone('{"name":"X"}')).toMatchObject({ error: { kind: 'upstream' } });
    expect(() => buildZoneUrl(0)).toThrow(RangeError);
    expect(() => buildNpcUrl(1.5)).toThrow(RangeError);
  });

  it('maps Wowhead 429, 404, 500 and a failed request to typed errors', async () => {
    expect(await readZone(1, fakeFetch(429, '', { 'Retry-After': '7' }), signal)).toEqual({
      ok: false,
      error: { kind: 'rate-limited', message: expect.any(String), retryAfterSeconds: 7 },
    });
    expect(await readZone(1, fakeFetch(429, ''), signal)).toMatchObject({
      error: { kind: 'rate-limited', retryAfterSeconds: null },
    });
    expect(await readZone(1, fakeFetch(404, ''), signal)).toMatchObject({
      error: { kind: 'not-found' },
    });
    expect(await readZone(1, fakeFetch(500, ''), signal)).toMatchObject({
      error: { kind: 'upstream' },
    });
    const failing: FetchFn = () => Promise.reject(new Error('down'));
    expect(await readZone(1, failing, signal)).toMatchObject({ error: { kind: 'upstream' } });
    const stopped = new AbortController();
    stopped.abort();
    expect(await readZone(1, failing, stopped.signal)).toMatchObject({
      error: { kind: 'timeout' },
    });
  });
});
