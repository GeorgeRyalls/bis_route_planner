// U2 link import, Layer 1: the shared C8 shapes, the id check and the gear set from a link (L9).
import { describe, expect, it } from 'vitest';
import {
  checkBisRule,
  checkGroup,
  checkLinkAnswer,
  gearSetFromLinkItems,
  isItemId,
  MAX_ITEM_ID,
} from '../../src/shared/linkItems.js';

describe('U2 link shapes: isItemId (L5, SD12)', () => {
  it('accepts whole numbers from 1 to 9,999,999', () => {
    expect(isItemId(1)).toBe(true);
    expect(isItemId(18723)).toBe(true);
    expect(isItemId(MAX_ITEM_ID)).toBe(true);
  });

  it('refuses 0, negatives, too large, fractions and non-numbers', () => {
    for (const bad of [0, -1, MAX_ITEM_ID + 1, 1.5, NaN, Infinity, '18723', null, undefined]) {
      expect(isItemId(bad)).toBe(false);
    }
  });
});

describe('U2 link shapes: gearSetFromLinkItems (L9)', () => {
  it('builds a link gear set in list order with slot keys and "Item n" positions', () => {
    const gear = gearSetFromLinkItems([
      { itemId: 12640, name: 'Lionheart Helm' },
      { itemId: 18723, name: 'Animated Chain Necklace' },
      { itemId: 12640, name: 'Lionheart Helm' },
    ]);
    expect(gear).toEqual({
      source: 'link',
      skippedEntries: 0,
      slots: [
        { slotKey: 'slot-0', slotPosition: 'Item 1', itemId: 12640 },
        { slotKey: 'slot-1', slotPosition: 'Item 2', itemId: 18723 },
        { slotKey: 'slot-2', slotPosition: 'Item 3', itemId: 12640 },
      ],
    });
    expect(gear.character).toBeUndefined();
  });

  it('gives an empty gear set for an empty list', () => {
    expect(gearSetFromLinkItems([])).toEqual({ source: 'link', slots: [], skippedEntries: 0 });
  });

  it('checks each id again and counts a bad one as skipped, keeping keys in a row', () => {
    const gear = gearSetFromLinkItems([
      { itemId: 0, name: 'zero' },
      { itemId: 5, name: 'five' },
      { itemId: 10_000_000, name: 'too big' },
      { itemId: 6, name: 'six' },
    ]);
    expect(gear.skippedEntries).toBe(2);
    expect(gear.slots.map((s) => [s.slotKey, s.slotPosition, s.itemId])).toEqual([
      ['slot-0', 'Item 1', 5],
      ['slot-1', 'Item 2', 6],
    ]);
  });
});

describe('U2 link shapes: the page re-check of the C8 answer (SD15, NFR8.8)', () => {
  it('keeps good items with their group, list, bis, bisRule and bisFound', () => {
    expect(
      checkLinkAnswer({
        items: [
          { itemId: 1, name: 'One', group: 'Phase 1', list: 'Phase 1', bis: true },
          { itemId: 2, name: 'Two', group: 'Head', list: 'Phase 1', bis: false },
        ],
        bisRule: 'name-column',
        bisFound: true,
        leftOut: 4,
      }),
    ).toEqual({
      items: [
        { itemId: 1, name: 'One', group: 'Phase 1', list: 'Phase 1', bis: true },
        { itemId: 2, name: 'Two', group: 'Head', list: 'Phase 1', bis: false },
      ],
      bisRule: 'name-column',
      bisFound: true,
      leftOut: 4,
    });
  });

  it('keeps each of the four bisRule values and turns anything else into none (SD19)', () => {
    for (const rule of ['name-column', 'best-rows', 'label', 'none'] as const) {
      expect(checkBisRule(rule)).toBe(rule);
    }
    for (const bad of ['Label', 'best', '', 3, null, undefined, {}]) {
      expect(checkBisRule(bad)).toBe('none');
    }
  });

  it('turns a bad list into "Top of the page" and keeps an id once per list (L6, L15)', () => {
    const checked = checkLinkAnswer({
      items: [
        { itemId: 1, name: 'A', list: 'Tier 1', bis: true },
        { itemId: 1, name: 'A', list: 'Pre-raid', bis: false },
        { itemId: 1, name: 'A again', list: 'Tier 1', bis: false },
        { itemId: 2, name: 'B', list: 7, bis: true },
        { itemId: 3, name: 'C', list: 'L'.repeat(101), bis: true },
        { itemId: 4, name: 'D', list: 'L'.repeat(100), bis: false },
      ],
      bisRule: 'label',
    });
    expect(checked?.items.map((i) => [i.itemId, i.list, i.bis])).toEqual([
      [1, 'Tier 1', true],
      [1, 'Pre-raid', false],
      [2, 'Top of the page', true],
      [3, 'Top of the page', true],
      [4, 'L'.repeat(100), false],
    ]);
    expect(checked?.bisRule).toBe('label');
    expect(checked?.bisFound).toBe(true);
  });

  it('marks nothing best and bisFound false when bisRule is missing, bad or none', () => {
    for (const bisRule of [undefined, 'nonsense', 'none']) {
      const checked = checkLinkAnswer({
        items: [{ itemId: 1, name: 'A', list: 'L', bis: true }],
        bisRule,
        bisFound: true,
      });
      expect(checked?.bisRule, String(bisRule)).toBe('none');
      expect(checked?.bisFound).toBe(false);
      expect(checked?.items[0]?.bis).toBe(false);
    }
  });

  it('turns a bad group into "Top of the page", and a bad bis or bisFound into false', () => {
    const checked = checkLinkAnswer({
      items: [
        { itemId: 1, name: 'A', group: 5, bis: 'yes' },
        { itemId: 2, name: 'B', group: 'G'.repeat(101), bis: 1 },
        { itemId: 3, name: 'C', group: '   ', bis: null },
        { itemId: 4, name: 'D' },
      ],
      bisRule: 'best-rows',
      bisFound: 'true',
    });
    expect(checked?.items.map((i) => [i.group, i.bis])).toEqual(
      Array(4).fill(['Top of the page', false]),
    );
    expect(checked?.bisFound).toBe(true); // follows bisRule, not the odd bisFound
    expect(checked?.leftOut).toBe(0);
  });

  it('accepts a group of exactly 100 characters and trims spaces', () => {
    expect(checkGroup('G'.repeat(100))).toBe('G'.repeat(100));
    expect(checkGroup('  Head  ')).toBe('Head');
  });

  it('drops bad or repeated ids and gives undefined when nothing is left', () => {
    expect(
      checkLinkAnswer({ items: [{ itemId: 7, name: '' }, { itemId: 7 }, { itemId: 0 }, null] })
        ?.items,
    ).toEqual([
      { itemId: 7, name: 'Item 7', group: 'Top of the page', list: 'Top of the page', bis: false },
    ]);
    for (const bad of [null, 'x', {}, { items: 'x' }, { items: [{ itemId: -1 }] }]) {
      expect(checkLinkAnswer(bad)).toBeUndefined();
    }
  });
});
