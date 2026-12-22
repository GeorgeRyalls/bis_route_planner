import { describe, expect, it } from 'vitest';
import {
  CLAUDE_INSTRUCTION,
  buildClaudeRequest,
  checkClaudeRequest,
  claudeRequestText,
} from '../../src/shared/claude/claudeRequest.js';
import { planRoute } from '../../src/shared/routePlanner.js';
import type { ItemFacts } from '../../src/shared/types.js';
import { gearSlots, outcomes, snapshot } from '../fixtures/claude/answers.js';
import { dungeonA, fresh, slotsFor, src } from '../fixtures/planner/items.js';

const request = () => snapshot().request;
const copy = (): Record<string, unknown> =>
  JSON.parse(JSON.stringify(request())) as Record<string, unknown>;

describe('U7 request build (R3, NFR3.1)', () => {
  it('carries the routable slots, each item once with its usable sources, and the plain stops', () => {
    const r = request();
    expect(r.version).toBe(1);
    expect(r.slots.map((s) => s.slotPosition)).toEqual([
      'Slot 1',
      'Slot 2',
      'Slot 3',
      'Slot 4',
      'Slot 5',
    ]);
    expect(r.slots[1]).toEqual({ slotPosition: 'Slot 2', itemId: 6, name: 'Item 6', slot: 'Head' });
    expect(r.items.map((i) => i.itemId).sort()).toEqual([1, 3, 4, 6]);
    expect(r.items.find((i) => i.itemId === 6)?.sources).toEqual([
      { placeName: 'Deadmines', kind: 'dungeon', lockout: '1 hour' },
      { placeName: 'Molten Core', kind: 'raid', lockout: 'Weekly' },
    ]);
    const plain = planRoute({ gearSlots, outcomes, owned: { itemIds: [] } });
    expect(r.plainStops).toEqual(plain.stops.map((s) => s.placeName));
  });

  it('sends nothing private: no name, race, class, profession, ticks, side-list items or paths', () => {
    const text = claudeRequestText(snapshot([1, 3]).request);
    for (const word of ['race', 'class', 'Profession', 'character', 'owned', 'tick', 'isOwned']) {
      expect(text.toLowerCase()).not.toContain(word.toLowerCase());
    }
    expect(text).not.toContain('Forge'); // item 5 is in a side list
    expect(text).not.toMatch(/[A-Za-z]:\\|\/home\/|\/Users\//);
    expect(text).not.toContain('zone');
    expect(CLAUDE_INSTRUCTION).toContain('JSON only');
  });

  it('keeps only usable sources, cuts long text and caps sources at 50', () => {
    const many = Array.from({ length: 60 }, (_, i) => src('dungeon', `Place ${i}`));
    const item: ItemFacts = {
      ...(fresh(9, []).facts as ItemFacts),
      name: 'N'.repeat(250),
      sources: [src('world', 'Anywhere'), ...many],
    };
    const route = planRoute({
      gearSlots: slotsFor([9]),
      outcomes: [{ ...fresh(9, []), facts: item }],
      owned: { itemIds: [] },
    });
    const r = buildClaudeRequest({ route, gearSlots: slotsFor([9]), facts: new Map([[9, item]]) });
    expect(r.items[0]?.sources).toHaveLength(50);
    expect(r.items[0]?.sources.some((s) => s.placeName === 'Anywhere')).toBe(false);
    expect(r.slots[0]?.name).toHaveLength(200);
    expect(checkClaudeRequest(r).ok).toBe(true);
  });
});

describe('U7 request check (SD4)', () => {
  it('accepts a built request and re-serialises it to the same text', () => {
    const result = checkClaudeRequest(JSON.parse(JSON.stringify(request())));
    expect(result.ok).toBe(true);
    if (result.ok) expect(claudeRequestText(result.request)).toBe(claudeRequestText(request()));
  });

  it.each<[string, (r: Record<string, unknown>) => void, RegExp]>([
    ['an unknown top field', (r) => (r.note = 'hi'), /exactly version/],
    ['another version', (r) => (r.version = 2), /version must be 1/],
    [
      'a slot with an extra field',
      (r) => ((r.slots as Array<Record<string, unknown>>)[0]!.x = 1),
      /Slot 1/,
    ],
    [
      'a bad item id',
      (r) => ((r.slots as Array<Record<string, unknown>>)[0]!.itemId = 1.5),
      /itemId/,
    ],
    [
      'text over 200 characters',
      (r) => ((r.plainStops as string[])[0] = 'x'.repeat(201)),
      /at most 200/,
    ],
    [
      'more than 100 slots',
      (r) =>
        (r.slots = Array.from({ length: 101 }, (_, i) => ({
          slotPosition: `S${i}`,
          itemId: 1,
          name: 'n',
          slot: 's',
        }))),
      /more than 100/,
    ],
    [
      'more than 50 sources',
      (r) =>
        ((r.items as Array<Record<string, unknown>>)[0]!.sources = Array.from(
          { length: 51 },
          () => ({
            placeName: 'P',
            kind: 'dungeon',
            lockout: null,
          }),
        )),
      /more than 50 sources/,
    ],
    [
      'a source kind the route cannot use',
      (r) =>
        ((r.items as Array<Record<string, unknown>>)[0]!.sources = [
          { placeName: 'P', kind: 'crafted', lockout: null },
        ]),
      /unknown kind/,
    ],
  ])('refuses %s', (_name, damage, message) => {
    const bad = copy();
    damage(bad);
    const result = checkClaudeRequest(bad);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem).toMatch(message);
  });

  it('refuses non-objects and a throwing getter without throwing', () => {
    expect(checkClaudeRequest(null).ok).toBe(false);
    expect(checkClaudeRequest([]).ok).toBe(false);
    const trap = {
      version: 1,
      slots: [],
      items: [],
      get plainStops(): string[] {
        throw new Error('boom');
      },
    };
    expect(checkClaudeRequest(trap)).toEqual({
      ok: false,
      problem: 'The request could not be read.',
    });
    // A full ItemSource (with zone and drop chance) is not the request's source shape.
    expect(
      checkClaudeRequest({ ...copy(), items: [{ itemId: 1, sources: [dungeonA()] }] }).ok,
    ).toBe(false);
  });
});
