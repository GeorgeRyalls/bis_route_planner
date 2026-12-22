// U3 item sources in the route (FR3.9, AC3.1.7, BR1.17 to BR1.20): 17 items read by the item
// reader from saved Wowhead answers give the stops and lists of the plan's table. No live request.
//
// Nine feeds are real answers saved on 2026-12-22 (eight items and one token box). Eight more
// items are made from one of those answers with a made-up id (900001 and up) and the table's item
// name, so each kind in the table has as many items as the person's list. Item 18723 is read from the tooltip after a
// refused feed, as the fallback does.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FetchFn } from '../../src/server/config.js';
import { createItemReader } from '../../src/server/wowheadReader.js';
import { createZoneMemo } from '../../src/server/zoneMemo.js';
import { bossesWithoutPlace } from '../../src/shared/places.js';
import { planRoute } from '../../src/shared/routePlanner.js';
import type { GearSlot, ItemFacts, LookupOutcome, Route } from '../../src/shared/types.js';

const feedUrl = (id: number): string => `https://www.wowhead.com/forever/item=${id}&xml`;
const tooltipUrl = (id: number): string => `https://nether.wowhead.com/forever/tooltip/item/${id}`;
const zoneUrl = (id: number): string => `https://nether.wowhead.com/forever/tooltip/zone/${id}`;

function fixture(name: string): string {
  return readFileSync(new URL(`../fixtures/wowhead/${name}`, import.meta.url), 'utf8');
}

const REAL = [250599, 22403, 272411, 19325, 12543, 13965, 226975, 2801];

/** Made-up items: id, the saved answer it is made from, and its name from the table. */
const MADE: [number, number, string][] = [
  [900001, 250599, 'Dawn Armor'],
  [900002, 250599, 'Ironfeather Leggings'],
  [900003, 272411, 'Libram of Law'],
  [900004, 12543, 'Eye of Orgrimmar'],
  [900005, 226975, 'Soulforge Breastplate'],
  [900006, 226975, 'Soulforge Legplates'],
  [900007, 226975, 'Soulforge Boots'],
  [900008, 22403, 'Another Willey Drop'],
];

const ALL_IDS = [...REAL, ...MADE.map(([id]) => id), 18723];

function madeFeed(id: number, from: number, name: string): string {
  const body = fixture(`feed-${from}.xml`);
  const oldName = /<name><!\[CDATA\[([^\]]*)\]\]><\/name>/.exec(body)?.[1] ?? '';
  return body
    .replace(`<item id="${from}">`, `<item id="${id}">`)
    .replace(`"id":${from},`, `"id":${id},`)
    .replace(`<name><![CDATA[${oldName}]]></name>`, `<name><![CDATA[${name}]]></name>`);
}

function savedAnswers(): Map<string, string> {
  const answers = new Map<string, string>();
  for (const id of [...REAL, 227344]) answers.set(feedUrl(id), fixture(`feed-${id}.xml`));
  for (const [id, from, name] of MADE) answers.set(feedUrl(id), madeFeed(id, from, name));
  answers.set(tooltipUrl(18723), fixture('item-18723-drop.json'));
  for (const zone of [33, 36, 1583, 1584, 2017]) {
    answers.set(zoneUrl(zone), fixture(`zone-${zone}.json`));
  }
  return answers;
}

async function readAll(): Promise<{ facts: Map<number, ItemFacts>; calls: string[] }> {
  const answers = savedAnswers();
  const calls: string[] = [];
  const fetchFn: FetchFn = (url) => {
    calls.push(url);
    const body = answers.get(url);
    return Promise.resolve({
      status: body === undefined ? 403 : 200,
      headers: { get: () => null },
      text: () => Promise.resolve(body ?? ''),
    });
  };
  const reader = createItemReader({ fetchFn, zoneMemo: createZoneMemo({ fetchFn }) });
  const facts = new Map<number, ItemFacts>();
  for (const id of ALL_IDS) {
    const result = await reader.read(id);
    if (!result.ok) throw new Error(`item ${id}: ${result.error.kind}`);
    facts.set(id, result.facts);
  }
  return { facts, calls };
}

function routeOf(facts: Map<number, ItemFacts>): Route {
  const gearSlots: GearSlot[] = ALL_IDS.map((itemId, i) => ({
    slotKey: `slot-${i}`,
    slotPosition: `Slot ${i + 1}`,
    itemId,
  }));
  const outcomes: LookupOutcome[] = [...facts.values()].map((f) => ({
    itemId: f.itemId,
    freshness: 'fresh',
    ageOfResult: null,
    reason: null,
    facts: f,
  }));
  return planRoute({ gearSlots, outcomes, owned: { itemIds: [] } });
}

/** The stop each routed item is placed at, as "<placeName> | <zone>". */
function stopOfItem(route: Route): Map<number, string> {
  const stops = new Map(route.stops.map((s) => [s.stopId, `${s.placeName} | ${s.zone}`] as const));
  return new Map(route.steps.map((step) => [step.itemId, stops.get(step.stopId) ?? '?'] as const));
}

describe('item sources in the route (the plan table)', () => {
  it('puts the crafted items in "Crafted and Auction House" and the world drop in "No usable source"', async () => {
    const route = routeOf((await readAll()).facts);
    const lists = route.lists.map((l) => [l.itemId, l.listName, l.reason]);
    expect(lists).toEqual(
      expect.arrayContaining([
        [250599, 'crafted-auction', 'Crafted or from the Auction House'],
        [900001, 'crafted-auction', 'Crafted or from the Auction House'],
        [900002, 'crafted-auction', 'Crafted or from the Auction House'],
        [2801, 'no-usable-source', 'World drop'],
      ]),
    );
    expect(route.lists).toHaveLength(4);
  });

  it('gives vendors, quests and token sets their stops', async () => {
    const at = stopOfItem(routeOf((await readAll()).facts));
    expect(at.get(272411)).toBe('Stranglethorn Vale | Stranglethorn Vale');
    expect(at.get(900003)).toBe('Stranglethorn Vale | Stranglethorn Vale');
    expect(at.get(19325)).toBe('Alterac Mountains | Alterac Mountains');
    expect(at.get(12543)).toBe('Blackrock Depths | Blackrock Depths');
    expect(at.get(900004)).toBe('Blackrock Depths | Blackrock Depths');
    expect(at.get(13965)).toBe('Blackrock Spire | Blackrock Spire');
    for (const id of [226975, 900005, 900006, 900007]) {
      expect(at.get(id)).toBe('Radiant Gloves and Belt Set | Unknown');
    }
    expect(at.get(22403)).toBe('Cannon Master Willey | Stratholme');
    expect(at.get(900008)).toBe('Cannon Master Willey | Stratholme');
    expect(at.get(18723)).toBe('Ramstein the Gorger | Unknown');
  });

  it('shows every item exactly once, in a stop or a list', async () => {
    const route = routeOf((await readAll()).facts);
    const seen = [...route.steps.map((s) => s.itemId), ...route.lists.map((l) => l.itemId)];
    expect(seen.sort((a, b) => a - b)).toEqual([...ALL_IDS].sort((a, b) => a - b));
  });

  it('asks /api/places only for the tooltip drop, never for a drop whose zone came from the feed', async () => {
    const { facts, calls } = await readAll();
    expect(bossesWithoutPlace(facts.values(), new Map())).toEqual(['Ramstein the Gorger']);
    expect(ALL_IDS).toHaveLength(17);
    // Each zone and the box were asked once for all 17 items.
    for (const url of [zoneUrl(33), zoneUrl(1584), zoneUrl(2017), feedUrl(227344)]) {
      expect(calls.filter((u) => u === url)).toHaveLength(1);
    }
  });
});
