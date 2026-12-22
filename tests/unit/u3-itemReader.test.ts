// U3 item reader (BR1.17 to BR1.20, PD8, RD9, SC4, OD4): the feed, the tooltip fallback, the box
// and zone steps and the time limit, all with saved Wowhead answers. No live request is made.

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { FetchFn } from '../../src/server/config.js';
import { handleLookup } from '../../src/server/lookupHandler.js';
import type { SetTimer } from '../../src/server/placeResolver.js';
import {
  MAX_BOXES_PER_ITEM,
  MAX_ZONES_PER_ITEM,
  createItemReader,
} from '../../src/server/wowheadReader.js';
import type { ReadResult } from '../../src/server/wowheadReader.js';
import { createZoneMemo } from '../../src/server/zoneMemo.js';
import type { ItemFacts } from '../../src/shared/types.js';

const feedUrl = (id: number): string => `https://www.wowhead.com/forever/item=${id}&xml`;
const tooltipUrl = (id: number): string => `https://nether.wowhead.com/forever/tooltip/item/${id}`;
const zoneUrl = (id: number): string => `https://nether.wowhead.com/forever/tooltip/zone/${id}`;

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/wowhead/${name}`, import.meta.url), 'utf8');
}

type Answer =
  { status: number; body?: string; headers?: Record<string, string> } | 'throw' | 'hang';

/** Every saved feed and zone answer, by its address. */
function savedRoutes(): Record<string, Answer> {
  const routes: Record<string, Answer> = {};
  for (const id of [250599, 22403, 272411, 19325, 12543, 13965, 226975, 227344, 2801]) {
    routes[feedUrl(id)] = { status: 200, body: fixture(`feed-${id}.xml`) };
  }
  for (const id of [33, 36, 1583, 1584, 2017]) {
    routes[zoneUrl(id)] = { status: 200, body: fixture(`zone-${id}.json`) };
  }
  return routes;
}

/** A fake fetch that answers from `routes` and records every address asked. */
function router(routes: Record<string, Answer>): { fetchFn: FetchFn; calls: string[] } {
  const calls: string[] = [];
  const fetchFn: FetchFn = (url, init) => {
    calls.push(url);
    const answer = routes[url] ?? { status: 404, body: '' };
    if (answer === 'throw') return Promise.reject(new Error('no connection'));
    if (answer === 'hang') {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    return Promise.resolve({
      status: answer.status,
      headers: { get: (name: string) => answer.headers?.[name] ?? null },
      text: () => Promise.resolve(answer.body ?? ''),
    });
  };
  return { fetchFn, calls };
}

/** A timer the test fires by hand. */
function manualTimer(): { setTimer: SetTimer; fire: () => void } {
  let pending: (() => void) | undefined;
  return {
    setTimer: (fn) => {
      pending = fn;
      return () => {
        pending = undefined;
      };
    },
    fire: () => pending?.(),
  };
}

function setup(routes: Record<string, Answer> = savedRoutes(), setTimer?: SetTimer) {
  const { fetchFn, calls } = router(routes);
  const zoneMemo = createZoneMemo({ fetchFn });
  const reader = createItemReader({ fetchFn, zoneMemo, ...(setTimer ? { setTimer } : {}) });
  return { reader, zoneMemo, calls };
}

function facts(result: ReadResult): ItemFacts {
  if (!result.ok) throw new Error(`expected facts, got ${result.error.kind}`);
  return result.facts;
}

/** A small feed for the cases no saved answer shows. */
function feedWith(id: number, json: string): string {
  return (
    `<wowhead><item id="${id}"><name><![CDATA[Item ${id}]]></name><quality id="3">Rare</quality>` +
    `<icon displayId="1">inv_misc_test</icon><inventorySlot id="1">Head</inventorySlot>` +
    `<htmlTooltip><![CDATA[x]]></htmlTooltip><json><![CDATA[${json}]]></json></item></wowhead>`
  );
}

function zoneBody(name: string, type: string, location?: string): string {
  const where = location === undefined ? '' : `<br>Location: ${location}`;
  return JSON.stringify({
    name,
    tooltip: `<table><tr><td>Type: ${type}${where}</td></tr></table>`,
  });
}

describe('item reader: each kind from the feed', () => {
  it('gives a crafted item its profession and asks no zone', async () => {
    const { reader, calls } = setup();
    const result = await reader.read(250599);
    expect(result).toMatchObject({ ok: true, via: 'feed', placesUnknown: 0 });
    expect(facts(result).sources).toEqual([
      {
        sourceId: 'crafted-250599-0',
        kind: 'crafted',
        placeName: 'Blacksmithing',
        zone: 'Unknown',
        continent: 'Unknown',
        dropChance: null,
        lockout: null,
        prerequisite: null,
      },
    ]);
    expect(calls).toEqual([feedUrl(250599)]);
  });

  it('gives a creature drop its dungeon, area and drop chance', async () => {
    const { reader, calls } = setup();
    expect(facts(await reader.read(22403)).sources).toEqual([
      {
        sourceId: 'dungeon-22403-0',
        kind: 'dungeon',
        placeName: 'Cannon Master Willey',
        zone: 'Stratholme',
        continent: 'Eastern Plaguelands',
        dropChance: 17.42,
        lockout: null,
        prerequisite: null,
      },
    ]);
    expect(calls).toEqual([feedUrl(22403), zoneUrl(2017)]);
  });

  it('gives a named vendor and a zone-only vendor their zone', async () => {
    const { reader } = setup();
    expect(facts(await reader.read(272411)).sources).toMatchObject([
      {
        kind: 'vendor',
        placeName: 'Pix Xizzix',
        zone: 'Stranglethorn Vale',
        continent: 'Stranglethorn Vale',
      },
    ]);
    expect(facts(await reader.read(19325)).sources).toMatchObject([
      {
        sourceId: 'vendor-19325-0',
        kind: 'vendor',
        placeName: 'Alterac Mountains',
        zone: 'Alterac Mountains',
      },
    ]);
  });

  it('gives a quest its zone by category or by zone only', async () => {
    const { reader } = setup();
    expect(facts(await reader.read(12543)).sources).toMatchObject([
      {
        kind: 'quest',
        placeName: "The Princess's Surprise",
        zone: 'Blackrock Depths',
        continent: 'Searing Gorge',
      },
    ]);
    expect(facts(await reader.read(13965)).sources).toMatchObject([
      { kind: 'quest', placeName: 'Blackrock Spire', zone: 'Blackrock Spire' },
    ]);
  });

  it('follows a token set one step, keeps the box and asks it once', async () => {
    const { reader, calls } = setup();
    const first = await reader.read(226975);
    expect(first).toMatchObject({ via: 'feed', placesUnknown: 1 });
    expect(facts(first).sources).toMatchObject([
      {
        sourceId: 'quest-226975-0',
        kind: 'quest',
        placeName: 'Radiant Gloves and Belt Set',
        zone: 'Unknown',
      },
    ]);
    await reader.read(226975);
    expect(calls.filter((u) => u === feedUrl(227344))).toHaveLength(1);
    expect(reader.boxMemoSize()).toBe(1);
  });

  it('gives a world drop for code 2 alone and for a zone-only drop in the open world', async () => {
    const routes = savedRoutes();
    routes[feedUrl(7)] = {
      status: 200,
      body: feedWith(7, '"id":7,"source":[2],"sourcemore":[{"z":33}]'),
    };
    const { reader } = setup(routes);
    expect(facts(await reader.read(2801)).sources).toMatchObject([
      { sourceId: 'world-2801-0', kind: 'world', placeName: 'World drop' },
    ]);
    expect(facts(await reader.read(7)).sources).toMatchObject([
      { kind: 'world', placeName: 'Stranglethorn Vale' },
    ]);
  });

  it('gives a drop in a raid the raid kind', async () => {
    const routes = savedRoutes();
    routes[feedUrl(8)] = {
      status: 200,
      body: feedWith(8, '"id":8,"source":[2],"sourcemore":[{"n":"Ragnaros","t":1,"z":2717}]'),
    };
    routes[zoneUrl(2717)] = {
      status: 200,
      body: zoneBody('Molten Core', 'Raid', 'Blackrock Mountain'),
    };
    const { reader } = setup(routes);
    expect(facts(await reader.read(8)).sources).toMatchObject([
      { sourceId: 'raid-8-0', kind: 'raid', placeName: 'Ragnaros', zone: 'Molten Core' },
    ]);
  });
});

describe('item reader: fallback and errors', () => {
  it('asks the tooltip when the feed answers 403 or cannot be read', async () => {
    for (const feed of [
      { status: 403 },
      { status: 200, body: '<wowhead>broken' },
      'throw',
    ] as const) {
      const routes: Record<string, Answer> = {
        [feedUrl(18723)]: feed,
        [tooltipUrl(18723)]: { status: 200, body: fixture('item-18723-drop.json') },
      };
      const { reader, calls } = setup(routes);
      const result = await reader.read(18723);
      expect(result).toMatchObject({ ok: true, via: 'tooltip', placesUnknown: 1 });
      expect(facts(result).sources).toMatchObject([{ kind: 'dungeon', zone: 'Unknown' }]);
      expect(calls).toEqual([feedUrl(18723), tooltipUrl(18723)]);
    }
  });

  it('gives slow-down on a feed 429 without asking the tooltip', async () => {
    const routes: Record<string, Answer> = {
      [feedUrl(5)]: { status: 429, headers: { 'Retry-After': '30' } },
    };
    const { reader, calls } = setup(routes);
    expect(await reader.read(5)).toEqual({
      ok: false,
      error: { kind: 'slow-down', message: 'Wowhead asked to slow down', retryAfterSeconds: 30 },
    });
    expect(calls).toEqual([feedUrl(5)]);
  });

  it('gives not-found for "Item not found!" and today\'s errors when both answers fail', async () => {
    const notFound = '<wowhead><error>Item not found!</error></wowhead>';
    const cases: [Record<string, Answer>, string][] = [
      [{ [feedUrl(5)]: { status: 200, body: notFound } }, 'not-found'],
      [{ [feedUrl(5)]: { status: 500 }, [tooltipUrl(5)]: { status: 404 } }, 'not-found'],
      [{ [feedUrl(5)]: { status: 500 }, [tooltipUrl(5)]: { status: 502 } }, 'unreachable'],
      [{ [feedUrl(5)]: 'throw', [tooltipUrl(5)]: 'throw' }, 'unreachable'],
      [
        { [feedUrl(5)]: { status: 403 }, [tooltipUrl(5)]: { status: 200, body: '{}' } },
        'unreadable',
      ],
      [{ [feedUrl(5)]: { status: 403 }, [tooltipUrl(5)]: { status: 429 } }, 'slow-down'],
    ];
    for (const [routes, kind] of cases) {
      const result = await setup(routes).reader.read(5);
      expect(result).toMatchObject({ ok: false, error: { kind } });
    }
    const { reader, calls } = setup({});
    expect(await reader.read(10_000_000)).toMatchObject({
      ok: false,
      error: { kind: 'not-found' },
    });
    expect(calls).toEqual([]);
  });

  it('still answers the item when a zone fails, and does not keep the failure', async () => {
    const routes = savedRoutes();
    routes[zoneUrl(33)] = { status: 500 };
    routes[zoneUrl(36)] = 'throw';
    const { reader, zoneMemo } = setup(routes);
    const named = await reader.read(272411);
    expect(named).toMatchObject({ ok: true, via: 'feed', placesUnknown: 1 });
    expect(facts(named).sources).toMatchObject([
      { kind: 'vendor', placeName: 'Pix Xizzix', zone: 'Unknown', continent: 'Unknown' },
    ]);
    // A zone-only vendor has no name without its zone, so it becomes other.
    expect(facts(await reader.read(19325)).sources).toMatchObject([
      { sourceId: 'other-19325-0', kind: 'other', placeName: 'Unknown' },
    ]);
    expect(zoneMemo.size()).toBe(0);
  });

  it('still answers the item when its box fails, with a source named after the box', async () => {
    const routes = savedRoutes();
    routes[feedUrl(227344)] = { status: 500 };
    const { reader } = setup(routes);
    expect(facts(await reader.read(226975)).sources).toMatchObject([
      { kind: 'other', placeName: 'Radiant Gloves and Belt Set' },
    ]);
    expect(reader.boxMemoSize()).toBe(0);
  });

  it('uses the box name for a vendor in the box and never follows a box inside a box', async () => {
    const routes: Record<string, Answer> = {
      [feedUrl(10)]: {
        status: 200,
        body: feedWith(
          10,
          '"id":10,"source":[2],"sourcemore":[{"n":"Set A","t":3,"ti":11},{"n":"Set B","t":3,"ti":12}]',
        ),
      },
      [feedUrl(11)]: {
        status: 200,
        body: feedWith(11, '"id":11,"source":[5],"sourcemore":[{"z":36}]'),
      },
      [feedUrl(12)]: {
        status: 200,
        body: feedWith(12, '"id":12,"source":[2],"sourcemore":[{"n":"Inner","t":3,"ti":13}]'),
      },
      [zoneUrl(36)]: { status: 200, body: fixture('zone-36.json') },
    };
    const { reader, calls } = setup(routes);
    expect(facts(await reader.read(10)).sources).toMatchObject([
      { kind: 'vendor', placeName: 'Set A', zone: 'Alterac Mountains' },
      { kind: 'other', placeName: 'Set B' },
    ]);
    expect(calls).not.toContain(feedUrl(13));
  });
});

describe('item reader: zones and the time limit', () => {
  it('asks a repeated zone once, also across items', async () => {
    const routes = savedRoutes();
    const three = '{"n":"A","t":1,"z":2017},{"n":"B","t":1,"z":2017},{"n":"C","t":2,"z":2017}';
    routes[feedUrl(9)] = {
      status: 200,
      body: feedWith(9, `"id":9,"source":[2],"sourcemore":[${three}]`),
    };
    const { reader, calls } = setup(routes);
    expect(facts(await reader.read(9)).sources.map((s) => s.zone)).toEqual([
      'Stratholme',
      'Stratholme',
      'Stratholme',
    ]);
    await reader.read(22403);
    expect(calls.filter((u) => u === zoneUrl(2017))).toHaveLength(1);
  });

  it('reads at most 5 distinct zones; the rest stay Unknown', async () => {
    const routes: Record<string, Answer> = {};
    const entries = Array.from({ length: 7 }, (_, i) => `{"n":"Boss ${i}","t":1,"z":${100 + i}}`);
    routes[feedUrl(6)] = {
      status: 200,
      body: feedWith(6, `"id":6,"source":[2],"sourcemore":[${entries.join(',')}]`),
    };
    for (let i = 0; i < 7; i += 1) {
      routes[zoneUrl(100 + i)] = { status: 200, body: zoneBody(`Zone ${i}`, 'Dungeon', 'Area') };
    }
    const { reader, calls } = setup(routes);
    const result = await reader.read(6);
    expect(facts(result).sources.map((s) => s.zone)).toEqual([
      'Zone 0',
      'Zone 1',
      'Zone 2',
      'Zone 3',
      'Zone 4',
      'Unknown',
      'Unknown',
    ]);
    expect(result).toMatchObject({ placesUnknown: 2 });
    expect(calls.filter((u) => u.includes('/zone/'))).toHaveLength(MAX_ZONES_PER_ITEM);
  });

  it('gives a time-out when the 8 seconds end before the feed is read', async () => {
    const timer = manualTimer();
    const { reader, calls } = setup({ [feedUrl(22403)]: 'hang' }, timer.setTimer);
    const reading = reader.read(22403);
    await vi.waitFor(() => expect(calls).toEqual([feedUrl(22403)]));
    timer.fire();
    expect(await reading).toEqual({
      ok: false,
      error: { kind: 'timeout', message: 'stopped waiting for Wowhead' },
    });
  });

  it('answers the item with places Unknown when the 8 seconds end after the feed', async () => {
    const routes = savedRoutes();
    routes[zoneUrl(2017)] = 'hang';
    const timer = manualTimer();
    const { reader, calls, zoneMemo } = setup(routes, timer.setTimer);
    const reading = reader.read(22403);
    await vi.waitFor(() => expect(calls).toContain(zoneUrl(2017)));
    timer.fire();
    const result = await reading;
    expect(result).toMatchObject({ ok: true, via: 'feed', placesUnknown: 1 });
    expect(facts(result).sources).toMatchObject([
      { kind: 'dungeon', placeName: 'Cannon Master Willey', zone: 'Unknown', dropChance: 17.42 },
    ]);
    await vi.waitFor(() => expect(zoneMemo.size()).toBe(0));
  });

  it('gives a time-out when the 8 seconds end while the tooltip is asked', async () => {
    const timer = manualTimer();
    const routes: Record<string, Answer> = {
      [feedUrl(5)]: { status: 403 },
      [tooltipUrl(5)]: 'hang',
    };
    const { reader, calls } = setup(routes, timer.setTimer);
    const reading = reader.read(5);
    await vi.waitFor(() => expect(calls).toContain(tooltipUrl(5)));
    timer.fire();
    expect(await reading).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  });
});

describe('item reader: the console line (OD4)', () => {
  it('says whether the feed or the tooltip answered and how many places are unknown', async () => {
    const routes = savedRoutes();
    routes[zoneUrl(33)] = { status: 500 };
    routes[feedUrl(18723)] = { status: 403 };
    routes[tooltipUrl(18723)] = { status: 200, body: fixture('item-18723-drop.json') };
    const { reader } = setup(routes);
    const lines: string[] = [];
    const deps = {
      read: (id: number) => reader.read(id),
      now: () => 0,
      sink: (l: string) => lines.push(l),
    };
    await handleLookup('250599', deps);
    await handleLookup('272411', deps);
    await handleLookup('18723', deps);
    expect(lines).toEqual([
      'lookup 250599 ok 0ms feed',
      'lookup 272411 ok 0ms feed, 1 place unknown',
      'lookup 18723 ok 0ms tooltip, 1 place unknown',
    ]);
  });
});

describe('item reader: box limits', () => {
  it('follows at most 5 distinct boxes; the rest are named but not asked', async () => {
    const boxIds = [101, 102, 103, 104, 105, 106, 107];
    const entries = boxIds.map((id) => `{"t":3,"ti":${id},"n":"Box ${id}"}`).join(',');
    const routes: Record<string, Answer> = {
      [feedUrl(100)]: {
        status: 200,
        body: feedWith(100, `"id":100,"source":[4],"sourcemore":[${entries}]`),
      },
    };
    for (const id of boxIds) {
      routes[feedUrl(id)] = { status: 200, body: feedWith(id, `"id":${id},"source":[4]`) };
    }
    const { reader, calls } = setup(routes);
    const { sources } = facts(await reader.read(100));
    expect(MAX_BOXES_PER_ITEM).toBe(5);
    expect(calls).toEqual([100, 101, 102, 103, 104, 105].map(feedUrl));
    expect(sources.map((s) => [s.kind, s.placeName])).toEqual([
      ['quest', 'Box 101'],
      ['quest', 'Box 102'],
      ['quest', 'Box 103'],
      ['quest', 'Box 104'],
      ['quest', 'Box 105'],
      ['other', 'Box 106'],
      ['other', 'Box 107'],
    ]);
  });

  it("lets an item waiting on another item's box request keep its own 8 seconds", async () => {
    const box = `"source":[4],"sourcemore":[{"t":3,"ti":300,"n":"Shared Box"}]`;
    const routes: Record<string, Answer> = {
      [feedUrl(201)]: { status: 200, body: feedWith(201, `"id":201,${box}`) },
      [feedUrl(202)]: { status: 200, body: feedWith(202, `"id":202,${box}`) },
      [feedUrl(300)]: 'hang',
    };
    const timers: (() => void)[] = [];
    const { reader, calls } = setup(routes, (fn) => {
      timers.push(fn);
      return () => undefined;
    });
    const boxCalls = (): number => calls.filter((url) => url === feedUrl(300)).length;

    const first = reader.read(201);
    await vi.waitFor(() => expect(boxCalls()).toBe(1));
    const second = reader.read(202);
    await vi.waitFor(() => expect(calls).toContain(feedUrl(202)));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(boxCalls()).toBe(1);

    routes[feedUrl(300)] = { status: 200, body: feedWith(300, '"id":300,"source":[4]') };
    timers[0]?.();
    expect(facts(await first).sources).toMatchObject([{ kind: 'other', placeName: 'Shared Box' }]);
    expect(facts(await second).sources).toMatchObject([{ kind: 'quest', placeName: 'Shared Box' }]);
    expect(boxCalls()).toBe(2);
  });
});
