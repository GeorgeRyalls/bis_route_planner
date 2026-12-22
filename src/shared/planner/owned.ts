// Layer 3 (BR4.1): owned items stay in their stop and are skipped by the search and the order.

import type { ItemSource } from '../types.js';
import { assignOwned, ownedDoneSource } from './assign.js';
import { registerStop, type SearchItem, type StopInfo } from './stopSearch.js';

export interface OwnedPlacement {
  itemId: number;
  source: ItemSource;
  key: string;
  /** True when no planned stop fits and the item sits in a done stop of its own source. */
  inDoneStop: boolean;
}

/**
 * Places each owned routed item in a planned stop that satisfies one of its sources (BR2.4),
 * or else in a done stop made from its best source. Done stops are added to `infos`.
 */
export function placeOwnedItems(
  owned: readonly SearchItem[],
  plannedSet: readonly string[],
  infos: Map<string, StopInfo>,
): OwnedPlacement[] {
  const placements: OwnedPlacement[] = [];
  for (const item of owned) {
    const fit = assignOwned(item, plannedSet, infos);
    if (fit !== undefined) {
      placements.push({ itemId: item.itemId, source: fit.source, key: fit.key, inDoneStop: false });
      continue;
    }
    const source = ownedDoneSource(item);
    const stop = registerStop(infos, source);
    placements.push({ itemId: item.itemId, source, key: stop.key, inDoneStop: true });
  }
  return placements;
}
