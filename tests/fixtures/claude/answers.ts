// Sample gear, plain route and Claude answers for the U7 tests. Nothing here runs Claude Code.
import { buildClaudeRequest } from '../../../src/shared/claude/claudeRequest.js';
import type { ClaudeSnapshot } from '../../../src/shared/claude/claudeRoute.js';
import { planRoute } from '../../../src/shared/routePlanner.js';
import type { ItemFacts, LookupOutcome } from '../../../src/shared/types.js';
import { dungeonA, dungeonB, fresh, raidC, slotsFor, src } from '../planner/items.js';

/**
 * Gear: Slot 1 item 1 (Deadmines), Slots 2 and 3 item 6 (a ring from Deadmines or Molten Core),
 * Slot 4 item 3 (Wailing Caverns), Slot 5 item 4 (Molten Core), Slot 6 item 5 (crafted).
 */
export const GEAR_IDS = [1, 6, 6, 3, 4, 5];
export const gearSlots = slotsFor(GEAR_IDS);

export const outcomes: LookupOutcome[] = [
  fresh(1, [dungeonA()]),
  fresh(6, [dungeonA(), raidC()]),
  fresh(3, [dungeonB()]),
  fresh(4, [raidC()]),
  fresh(5, [src('crafted', 'Forge')]),
];

export const facts = new Map<number, ItemFacts>(
  outcomes.map((o) => [o.itemId, o.facts as ItemFacts] as const),
);

export function snapshot(owned: number[] = []): ClaudeSnapshot {
  const plainRoute = planRoute({ gearSlots, outcomes, owned: { itemIds: owned } });
  return {
    request: buildClaudeRequest({ route: plainRoute, gearSlots, facts }),
    plainRoute,
    gearSlots,
  };
}

const stop = (placeName: string, slotPositions: string[], zone = 'Z', continent = 'C') => ({
  placeName,
  zone,
  continent,
  slotPositions,
});

/** A good answer: Molten Core first, then the Deadmines with the ring, then Wailing Caverns. */
export const goodEnvelope = {
  stops: [
    stop('Molten Core', ['Slot 5'], 'Searing Gorge', 'Eastern Kingdoms'),
    stop('  deadmines ', ['Slot 1', 'Slot 2', 'Slot 3'], 'Westfall', 'Eastern Kingdoms'),
    stop('Wailing Caverns', ['Slot 4'], '', ''),
  ],
};

export const goodAnswer = JSON.stringify(goodEnvelope);
export const fencedAnswer = '```json\n' + JSON.stringify(goodEnvelope, null, 2) + '\n```';
export const proseAnswer = 'Here is your route:\n' + goodAnswer;

export const wrongPlaceEnvelope = {
  stops: [
    stop('Molten Core', ['Slot 5', 'Slot 4']),
    stop('Deadmines', ['Slot 1', 'Slot 2', 'Slot 3']),
  ],
};

export const splitRingsEnvelope = {
  stops: [
    stop('Molten Core', ['Slot 5', 'Slot 3']),
    stop('Deadmines', ['Slot 1', 'Slot 2']),
    stop('Wailing Caverns', ['Slot 4']),
  ],
};

export const ringsTogetherAtMoltenCore = {
  stops: [
    stop('Molten Core', ['Slot 5', 'Slot 2', 'Slot 3']),
    stop('Deadmines', ['Slot 1']),
    stop('Wailing Caverns', ['Slot 4']),
  ],
};

/** An answer text over 256 KB. */
export const oversizedAnswer = JSON.stringify({ stops: [], pad: 'x'.repeat(300 * 1024) });
