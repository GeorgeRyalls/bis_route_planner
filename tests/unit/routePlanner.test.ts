import { describe, expect, it } from 'vitest';
import { planRoute } from '../../src/shared/routePlanner.js';
import type { GearSlot, ItemSource, LookupOutcome } from '../../src/shared/types.js';

function slot(index: number, itemId: number): GearSlot {
  return { slotKey: `slot-${index}`, slotPosition: `Slot ${index + 1}`, itemId };
}

function source(
  placeName: string,
  dropChance: number | null,
  extra: Partial<ItemSource> = {},
): ItemSource {
  return {
    sourceId: `src-${placeName}`,
    kind: 'dungeon',
    placeName,
    zone: 'Zone A',
    continent: 'Continent',
    dropChance,
    lockout: null,
    prerequisite: null,
    ...extra,
  };
}

function outcome(itemId: number, sources: ItemSource[] | null): LookupOutcome {
  return {
    itemId,
    freshness: sources === null ? 'not-found' : 'fresh',
    ageOfResult: null,
    reason: null,
    facts:
      sources === null
        ? null
        : {
            itemId,
            name: `Item ${itemId}`,
            iconUrl: '',
            slot: 'Head',
            quality: 'rare',
            detailsText: '',
            sources,
          },
  };
}

const noOwned = { itemIds: [] };

// U1's basic cases, kept where U4 does not change them; U4 behaviour is in tests/unit/u4-*.test.ts.
describe('RoutePlanner (U1 cases under the U4 planner)', () => {
  it('builds one stop and one step for a single item', () => {
    const route = planRoute({
      gearSlots: [slot(0, 1)],
      outcomes: [outcome(1, [source('Boss One', 10)])],
      owned: noOwned,
    });
    expect(route.stops).toHaveLength(1);
    expect(route.stops[0]).toMatchObject({ order: 1, placeName: 'Boss One', isDone: false });
    expect(route.steps[0]).toMatchObject({
      itemId: 1,
      sourceDescription: 'Dropped by Boss One',
      dropChance: 10,
      slotPositions: ['Slot 1'],
    });
    expect(route.counts).toMatchObject({ imported: 1, inStops: 1, notFound: 0, routable: 1 });
  });

  it('shares one stop when two items come from the same place', () => {
    const route = planRoute({
      gearSlots: [slot(0, 1), slot(1, 2)],
      outcomes: [outcome(1, [source('Boss One', 10)]), outcome(2, [source('Boss One', 20)])],
      owned: noOwned,
    });
    expect(route.stops).toHaveLength(1);
    expect(new Set(route.steps.map((s) => s.stopId)).size).toBe(1);
  });

  it('gives the same route for the same input and orders stops by step count', () => {
    const input = {
      gearSlots: [slot(0, 1), slot(1, 2), slot(2, 3)],
      outcomes: [
        outcome(1, [source('Second', 1, { zone: 'Z2' })]),
        outcome(2, [source('First', 1)]),
        outcome(3, [source('Second', 1, { zone: 'Z2' })]),
      ],
      owned: noOwned,
    };
    const a = planRoute(input);
    const b = planRoute(input);
    expect(a).toEqual(b);
    expect(a.stops.map((s) => s.placeName)).toEqual(['Second', 'First']);
    expect(a.stops.map((s) => s.order)).toEqual([1, 2]);
  });

  it('sorts failed, crafted and missing items into the lists and the counts add up', () => {
    const route = planRoute({
      gearSlots: [slot(0, 1), slot(1, 2), slot(2, 3), slot(3, 4)],
      outcomes: [
        outcome(1, [source('Boss', 1)]),
        outcome(2, null),
        outcome(3, [source('Shop', 1, { kind: 'auction' })]),
      ],
      owned: noOwned,
    });
    expect(route.counts).toMatchObject({
      inStops: 1,
      notFound: 2,
      craftedAuction: 1,
      noUsableSource: 0,
    });
    const c = route.counts;
    expect(c.inStops + c.craftedAuction + c.noUsableSource + c.notFound).toBe(c.imported);
  });

  it('lists both slot positions in one step for a duplicate id', () => {
    const route = planRoute({
      gearSlots: [slot(0, 7), slot(1, 8), slot(2, 7)],
      outcomes: [outcome(7, [source('Ring Boss', 3)]), outcome(8, null)],
      owned: noOwned,
    });
    expect(route.steps).toHaveLength(1);
    expect(route.steps[0]?.slotPositions).toEqual(['Slot 1', 'Slot 3']);
    expect(route.counts).toMatchObject({ imported: 3, inStops: 2, notFound: 1 });
  });

  it('maps source kinds to stop kinds and wording, and shows an owned item as owned', () => {
    const route = planRoute({
      gearSlots: [slot(0, 1), slot(1, 2), slot(2, 3)],
      outcomes: [
        outcome(1, [source('Raid Boss', 1, { kind: 'raid' })]),
        outcome(2, [source('Old Man', 1, { kind: 'quest', zone: 'Z9' })]),
        outcome(3, [source('Shopkeep', null, { kind: 'vendor', zone: 'Z8' })]),
      ],
      owned: { itemIds: [2] },
    });
    const byItem = (id: number) => route.steps.find((s) => s.itemId === id);
    const kindOf = (id: number) =>
      route.stops.find((s) => s.stopId === byItem(id)?.stopId)?.stopKind;
    expect(kindOf(1)).toBe('raid');
    expect(kindOf(2)).toBe('zone');
    expect(kindOf(3)).toBe('zone');
    expect(byItem(1)?.sourceDescription).toBe('Dropped by Raid Boss');
    expect(byItem(2)?.sourceDescription).toBe('Quest: Old Man');
    expect(byItem(3)?.sourceDescription).toBe('Sold by Shopkeep');
    expect(byItem(2)?.isOwned).toBe(true);
    expect(route.counts).toMatchObject({ owned: 1, routable: 3 });
  });

  it('describes a reputation source', () => {
    const route = planRoute({
      gearSlots: [slot(0, 1)],
      outcomes: [outcome(1, [source('Faction', 1, { kind: 'reputation' })])],
      owned: noOwned,
    });
    expect(route.steps[0]?.sourceDescription).toBe('Reputation reward: Faction');
  });
});
