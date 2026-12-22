// Views (BR4.1, SD4): everything from Wowhead is placed as text, never as markup.
// No innerHTML anywhere: elements are made with createElement and textContent.

import type { RouteCounts } from '../shared/types.js';

export function countsText(counts: RouteCounts): string {
  return `${counts.imported} items imported, ${counts.inStops} in stops, ${counts.notFound} not found or without a usable source.`;
}

export function failureText(failed: number, noSource: number): string {
  const total = failed + noSource;
  if (total === 0) return '';
  return `${total} item${total === 1 ? '' : 's'} could not be placed in the route (${failed} not looked up, ${noSource} without a usable source).`;
}

/** Screen F banner (BR1.8): says how old the oldest saved result is. */
export function staleBannerText(oldestAge: string): string {
  return `Wowhead couldn't be reached. Using the last lookup from ${oldestAge} ago, which may be out of date.`;
}

export function progressText(done: number, total: number): string {
  return `${done} of ${total} looked up`;
}

// The route itself is drawn by routeList.ts (U5), which replaced U1's renderRoute.

export function characterLineText(
  character: { race?: string; className?: string; firstProfession?: string } | undefined,
): string {
  if (character === undefined) return '';
  return [character.race, character.className, character.firstProfession]
    .filter((part): part is string => part !== undefined)
    .join(' - ');
}
