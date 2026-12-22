// Layer 1 (BR1.1 to BR1.3): sort every gear slot into a routed item or one of the three lists.
// Pure code: no clock, no randomness, no outside imports.

import type { GearSlot, ItemFacts, ItemSource, ListName, LookupOutcome } from '../types.js';

const USABLE_KINDS: ReadonlySet<string> = new Set([
  'dungeon',
  'raid',
  'quest',
  'vendor',
  'reputation',
]);

export const NO_RESULT_REASON = 'No lookup result';
export const CRAFTED_AUCTION_REASON = 'Crafted or from the Auction House';
export const WORLD_REASON = 'World drop';
export const OTHER_REASON = 'A source the route cannot use';
export const NONE_REASON = 'Wowhead lists no source';

/** An item that goes into the stop search. */
export interface RoutedItem {
  itemId: number;
  slotPositions: string[];
  facts: ItemFacts;
  /** Usable sources only, in the order Wowhead gave them. */
  sources: ItemSource[];
}

/** An item that goes to one of the three side lists. */
export interface ListedItem {
  listName: ListName;
  itemId: number;
  slotPositions: string[];
  reason: string;
}

export interface Classification {
  routed: RoutedItem[];
  listed: ListedItem[];
}

export function isUsableSource(source: ItemSource): boolean {
  return USABLE_KINDS.has(source.kind);
}

/** BR1.2: outcomes matched by item id; the first one for an id wins, extras are ignored. */
export function indexOutcomes(outcomes: readonly LookupOutcome[]): Map<number, LookupOutcome> {
  const byId = new Map<number, LookupOutcome>();
  for (const outcome of outcomes) {
    if (!byId.has(outcome.itemId)) byId.set(outcome.itemId, outcome);
  }
  return byId;
}

function noUsableReason(sources: readonly ItemSource[]): string {
  if (sources.some((s) => s.kind === 'world')) return WORLD_REASON;
  if (sources.some((s) => s.kind === 'other')) return OTHER_REASON;
  return NONE_REASON;
}

/** Slots with the same item id share one entry; first-seen order of ids is kept. */
function groupSlots(gearSlots: readonly GearSlot[]): Map<number, string[]> {
  const groups = new Map<number, string[]>();
  for (const slot of gearSlots) {
    const positions = groups.get(slot.itemId);
    if (positions === undefined) groups.set(slot.itemId, [slot.slotPosition]);
    else positions.push(slot.slotPosition);
  }
  return groups;
}

export function classify(
  gearSlots: readonly GearSlot[],
  outcomes: readonly LookupOutcome[],
): Classification {
  const byId = indexOutcomes(outcomes);
  const routed: RoutedItem[] = [];
  const listed: ListedItem[] = [];

  for (const [itemId, slotPositions] of groupSlots(gearSlots)) {
    const outcome = byId.get(itemId);
    const facts = outcome?.facts ?? null;
    if (outcome === undefined || facts === null || outcome.freshness === 'not-found') {
      listed.push({
        listName: 'not-found',
        itemId,
        slotPositions,
        reason: outcome?.reason || NO_RESULT_REASON,
      });
      continue;
    }
    const usable = facts.sources.filter(isUsableSource);
    if (usable.length > 0) {
      routed.push({ itemId, slotPositions, facts, sources: usable });
    } else if (facts.sources.some((s) => s.kind === 'crafted' || s.kind === 'auction')) {
      listed.push({
        listName: 'crafted-auction',
        itemId,
        slotPositions,
        reason: CRAFTED_AUCTION_REASON,
      });
    } else {
      listed.push({
        listName: 'no-usable-source',
        itemId,
        slotPositions,
        reason: noUsableReason(facts.sources),
      });
    }
  }
  return { routed, listed };
}
