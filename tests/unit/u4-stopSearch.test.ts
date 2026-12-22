import { describe, expect, it } from 'vitest';
import { assignItems, rankSets } from '../../src/shared/planner/assign.js';
import {
  buildUniverse,
  isUnknownPlace,
  searchFewestStops,
  zoneNorm,
  type SearchItem,
  type StopInfo,
} from '../../src/shared/planner/stopSearch.js';
import type { ItemSource } from '../../src/shared/types.js';
import { EK, KAL, dungeonA, questWestfall, src } from '../fixtures/planner/items.js';
import { randomItems } from '../helpers/plannerGen.js';

function item(itemId: number, ...sources: ItemSource[]): SearchItem {
  return { itemId, sources };
}

function solve(items: SearchItem[]) {
  const result = searchFewestStops(items);
  const ranked = rankSets(items, result.sets, result.infos);
  return { result, ranked };
}

const d = (name: string, zone: string, continent: string, chance: number | null = null) =>
  src('dungeon', name, { zone, continent, dropChance: chance });

describe('stop search (BR2.1, BR2.2)', () => {
  it('gives one stop for three items in one dungeon', () => {
    const { result } = solve([item(1, dungeonA()), item(2, dungeonA()), item(3, dungeonA())]);
    expect(result.sets).toEqual([['D|dungeon|Deadmines']]);
  });

  it('sends an item with two sources to the stop that keeps the count lowest', () => {
    const items = [
      item(1, dungeonA()),
      item(2, d('Wailing Caverns', 'The Barrens', KAL), dungeonA()),
    ];
    const { result, ranked } = solve(items);
    expect(result.sets).toEqual([['D|dungeon|Deadmines']]);
    expect(ranked.assignments.find((a) => a.itemId === 2)?.source.placeName).toBe('Deadmines');
  });

  it('lets a quest item join a dungeon stop in the same zone', () => {
    const { result, ranked } = solve([item(1, dungeonA()), item(2, questWestfall())]);
    expect(result.sets).toEqual([['D|dungeon|Deadmines']]);
    expect(ranked.assignments.map((a) => a.key)).toEqual([
      'D|dungeon|Deadmines',
      'D|dungeon|Deadmines',
    ]);
  });

  it('makes a zone stop for a zone item when no dungeon is there, shared by two items', () => {
    const { result } = solve([
      item(1, questWestfall({ sourceId: 'q1' })),
      item(2, src('vendor', 'Smith', { zone: 'Westfall', continent: EK })),
    ]);
    expect(result.sets).toEqual([['Z|westfall']]);
  });

  it('gives an unknown-zone item its own stop, and shares it with the same place', () => {
    const { result } = solve([
      item(1, src('quest', 'Old Man')),
      item(2, src('quest', 'Old Man')),
      item(3, src('vendor', 'Shopkeep')),
    ]);
    expect(result.sets).toEqual([['P|Old Man', 'P|Shopkeep']]);
  });

  it('never holds a zone stop and an anchor of the same zone', () => {
    const items = [
      item(1, dungeonA()),
      item(2, questWestfall()),
      item(3, src('vendor', 'Smith', { zone: 'Westfall', continent: EK })),
    ];
    const { result } = solve(items);
    for (const set of result.sets) {
      expect(
        set.some((k) => k.startsWith('Z|westfall')) && set.some((k) => k.startsWith('D|')),
      ).toBe(false);
    }
    expect(result.sets).toEqual([['D|dungeon|Deadmines']]);
  });

  it('keeps stop keys apart for a zone stop and an unknown-zone stop with one name', () => {
    const { result } = solve([
      item(1, src('quest', 'Westfall', { zone: 'Westfall', continent: EK })),
      item(2, src('quest', 'Westfall')),
    ]);
    expect(result.sets).toEqual([['P|Westfall', 'Z|westfall']]);
  });

  it('answers an empty set for no items', () => {
    expect(searchFewestStops([]).sets).toEqual([[]]);
  });

  it('collects every smallest set', () => {
    const a = d('Alpha', 'Westfall', EK);
    const b = d('Beta', 'Westfall', EK);
    const { result } = solve([item(1, a, b)]);
    expect(result.sets).toEqual([['D|dungeon|Alpha'], ['D|dungeon|Beta']]);
    expect(result.setsFound).toBe(2);
  });

  it('forces a single-source item first and keeps branches small', () => {
    const items = [item(1, dungeonA()), item(2, d('Wailing Caverns', 'The Barrens', KAL))];
    const { result } = solve(items);
    expect(result.sets).toEqual([['D|dungeon|Deadmines', 'D|dungeon|Wailing Caverns']]);
    expect(result.branches).toBeLessThan(10);
  });
});

describe('ranking and assignment (BR2.3, BR2.4)', () => {
  it('ranks by fewest continent changes first, ahead of drop chance', () => {
    const items = [
      item(1, d('Deadmines', 'Westfall', EK, 5), d('Wailing Caverns', 'The Barrens', KAL, 90)),
      item(2, d('Molten Core', 'Searing Gorge', EK)),
    ];
    const { ranked } = solve(items);
    expect(ranked.set).toEqual(['D|dungeon|Deadmines', 'D|dungeon|Molten Core']);
  });

  it('ranks by fewest zone changes when continent changes tie', () => {
    const items = [
      item(1, d('Deadmines', 'Westfall', EK, 90), d('Gnomeregan', 'Searing Gorge', EK, 5)),
      item(2, d('Molten Core', 'Searing Gorge', EK)),
      item(3, d('Blackrock Depths', 'Searing Gorge', EK)),
    ];
    const { ranked } = solve(items);
    expect(ranked.set).toContain('D|dungeon|Gnomeregan');
  });

  it('ranks by larger total drop chance when travel ties', () => {
    const items = [item(1, d('Alpha', 'Westfall', EK, 10), d('Beta', 'Westfall', EK, 40))];
    const { ranked } = solve(items);
    expect(ranked.set).toEqual(['D|dungeon|Beta']);
  });

  it('ranks by smaller sorted stop keys when everything else ties', () => {
    const items = [item(1, d('Beta', 'Westfall', EK, 10), d('Alpha', 'Westfall', EK, 10))];
    const { ranked } = solve(items);
    expect(ranked.set).toEqual(['D|dungeon|Alpha']);
  });

  it('always prefers a smaller set to a larger one, even with more travel', () => {
    const items = [
      item(1, d('Deadmines', 'Westfall', EK), d('Wailing Caverns', 'The Barrens', KAL)),
      item(2, d('Wailing Caverns', 'The Barrens', KAL)),
      item(3, d('Wailing Caverns', 'The Barrens', KAL), d('Molten Core', 'Searing Gorge', EK)),
    ];
    const { ranked } = solve(items);
    expect(ranked.set).toEqual(['D|dungeon|Wailing Caverns']);
  });

  it('puts an item with equal chances in the source whose zone is shared by most stops', () => {
    const items = [
      item(1, d('Molten Core', 'Searing Gorge', EK)),
      item(2, d('Blackrock Depths', 'Searing Gorge', EK)),
      item(3, d('Molten Core', 'Searing Gorge', EK), d('Deadmines', 'Westfall', EK)),
      item(4, d('Deadmines', 'Westfall', EK)),
    ];
    const { ranked } = solve(items);
    expect(ranked.assignments.find((a) => a.itemId === 3)?.key).toBe('D|dungeon|Molten Core');
  });

  it('breaks a final source tie by lowest sourceId', () => {
    const one = src('dungeon', 'Alpha', { zone: 'Westfall', continent: EK, sourceId: 'b' });
    const two = src('dungeon', 'Alpha', { zone: 'Westfall', continent: EK, sourceId: 'a' });
    const items = [item(1, one, two)];
    const { result } = solve(items);
    expect(assignItems(items, result.sets[0] as string[], result.infos)[0]?.source.sourceId).toBe(
      'a',
    );
  });
});

// Reference: a plain search over every subset, with no pruning at all.
function bruteForce(items: SearchItem[]): string[][] {
  const { infos } = buildUniverse(items);
  const keys = [...infos.keys()].sort();
  const covers = (set: Set<string>, it: SearchItem): boolean =>
    it.sources.some((s) => {
      const isAnchor = s.kind === 'dungeon' || s.kind === 'raid';
      if (isAnchor) return set.has(`D|${s.kind}|${s.placeName}`);
      if (isUnknownPlace(s.zone)) return set.has(`P|${s.placeName}`);
      if (set.has(`Z|${zoneNorm(s.zone)}`)) return true;
      return [...set].some((k) => {
        const info = infos.get(k) as StopInfo;
        return (
          info.type === 'D' &&
          !isUnknownPlace(info.zone) &&
          zoneNorm(info.zone) === zoneNorm(s.zone)
        );
      });
    });
  const absorbed = (set: Set<string>): boolean =>
    [...set].some((k) => {
      const info = infos.get(k) as StopInfo;
      if (info.type !== 'Z') return false;
      return [...set].some((o) => {
        const oi = infos.get(o) as StopInfo;
        return (
          oi.type === 'D' && !isUnknownPlace(oi.zone) && zoneNorm(oi.zone) === zoneNorm(info.zone)
        );
      });
    });
  for (let size = 0; size <= keys.length; size += 1) {
    const found: string[][] = [];
    const walk = (start: number, chosen: string[]): void => {
      if (chosen.length === size) {
        const set = new Set(chosen);
        if (!absorbed(set) && items.every((it) => covers(set, it))) found.push([...chosen]);
        return;
      }
      for (let i = start; i < keys.length; i += 1) walk(i + 1, [...chosen, keys[i] as string]);
    };
    walk(0, []);
    if (found.length > 0) return found;
  }
  return [];
}

describe('safety: the search against an unpruned search', () => {
  it('finds identical sets and identical assignments on 200 seeded small shapes', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const items = randomItems(seed, 2 + (seed % 5), 7, 3);
      const result = searchFewestStops(items);
      const expected = bruteForce(items).map((s) => [...s].sort());
      expected.sort((a, b) => a.join('\n').localeCompare(b.join('\n')));
      const actual = [...result.sets].sort((a, b) => a.join('\n').localeCompare(b.join('\n')));
      expect(actual, `seed ${seed}`).toEqual(expected);
      const a = rankSets(items, actual, result.infos);
      const b = rankSets(items, expected, result.infos);
      expect(a.set, `seed ${seed}`).toEqual(b.set);
      expect(a.assignments, `seed ${seed}`).toEqual(b.assignments);
    }
  });
});
