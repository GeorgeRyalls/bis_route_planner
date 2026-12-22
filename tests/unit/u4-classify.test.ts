import { describe, expect, it } from 'vitest';
import { classify } from '../../src/shared/planner/classify.js';
import type { LookupOutcome } from '../../src/shared/types.js';
import { dungeonA, fresh, notFound, slot, slotsFor, src } from '../fixtures/planner/items.js';

describe('classify (BR1.1 to BR1.3)', () => {
  it('routes an item that has a usable source', () => {
    const c = classify(slotsFor([1]), [fresh(1, [dungeonA()])]);
    expect(c.routed).toHaveLength(1);
    expect(c.routed[0]).toMatchObject({ itemId: 1, slotPositions: ['Slot 1'] });
    expect(c.listed).toEqual([]);
  });

  it('keeps only usable sources for the search', () => {
    const c = classify(slotsFor([1]), [fresh(1, [src('crafted', 'Forge'), dungeonA()])]);
    expect(c.routed[0]?.sources.map((s) => s.kind)).toEqual(['dungeon']);
  });

  it('lists a crafted-only item with the crafted reason', () => {
    const c = classify(slotsFor([1]), [fresh(1, [src('crafted', 'Forge')])]);
    expect(c.listed[0]).toMatchObject({
      listName: 'crafted-auction',
      reason: 'Crafted or from the Auction House',
    });
  });

  it('lists an auction-only item as crafted-auction', () => {
    const c = classify(slotsFor([1]), [fresh(1, [src('auction', 'AH')])]);
    expect(c.listed[0]?.listName).toBe('crafted-auction');
  });

  it('gives a world drop the World drop reason', () => {
    const c = classify(slotsFor([1]), [fresh(1, [src('world', 'Anywhere')])]);
    expect(c.listed[0]).toMatchObject({ listName: 'no-usable-source', reason: 'World drop' });
  });

  it('gives an other source its own reason', () => {
    const c = classify(slotsFor([1]), [fresh(1, [src('other', 'Odd')])]);
    expect(c.listed[0]).toMatchObject({
      listName: 'no-usable-source',
      reason: 'A source the route cannot use',
    });
  });

  it('gives an item with no sources the no-source reason', () => {
    const c = classify(slotsFor([1]), [fresh(1, [])]);
    expect(c.listed[0]).toMatchObject({
      listName: 'no-usable-source',
      reason: 'Wowhead lists no source',
    });
  });

  it('puts a not-found outcome in the not-found list with its reason', () => {
    const c = classify(slotsFor([1]), [notFound(1, 'Gone')]);
    expect(c.listed[0]).toMatchObject({ listName: 'not-found', reason: 'Gone' });
  });

  it('uses "No lookup result" for a missing outcome', () => {
    const c = classify(slotsFor([1]), []);
    expect(c.listed[0]).toMatchObject({ listName: 'not-found', reason: 'No lookup result' });
  });

  it('treats a fresh outcome with null facts as not found', () => {
    const broken: LookupOutcome = { ...fresh(1, []), facts: null };
    const c = classify(slotsFor([1]), [broken]);
    expect(c.listed[0]).toMatchObject({ listName: 'not-found', reason: 'No lookup result' });
  });

  it('uses the first outcome when an id has several, and ignores extra ids', () => {
    const c = classify(slotsFor([1]), [
      fresh(1, [dungeonA()]),
      notFound(1),
      fresh(99, [dungeonA()]),
    ]);
    expect(c.routed.map((r) => r.itemId)).toEqual([1]);
    expect(c.listed).toEqual([]);
  });

  it('shares one entry between two slots with the same item id', () => {
    const c = classify([slot(0, 7), slot(1, 8), slot(2, 7)], [fresh(7, [dungeonA()]), notFound(8)]);
    expect(c.routed[0]?.slotPositions).toEqual(['Slot 1', 'Slot 3']);
    expect(c.listed[0]?.itemId).toBe(8);
  });

  it('puts every slot in exactly one place on a mix', () => {
    const slots = slotsFor([1, 2, 3, 4, 5, 2]);
    const c = classify(slots, [
      fresh(1, [dungeonA()]),
      fresh(2, [src('crafted', 'x')]),
      fresh(3, [src('world', 'y')]),
      notFound(4),
    ]);
    const total =
      c.routed.reduce((n, r) => n + r.slotPositions.length, 0) +
      c.listed.reduce((n, l) => n + l.slotPositions.length, 0);
    expect(total).toBe(slots.length);
  });
});
