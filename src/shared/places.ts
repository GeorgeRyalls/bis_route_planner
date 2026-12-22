// U3 places (C9, BR1.12 to BR1.16, SD6): the plain-text helper for place text, the shape check
// used on every C9 answer and saved place, and putting known places into drop sources when the
// route is built. Shared by the local program and the page.

import type { ItemFacts, LookupOutcome, Place } from './types.js';

/** SD5, C9: a boss name sent to `/api/places` is 1 to 100 characters. */
export const MAX_BOSS_NAME_LENGTH = 100;
/** BR1.13, SD6: place name and area are at most 100 characters, the type at most 30. */
export const MAX_PLACE_TEXT_LENGTH = 100;
export const MAX_PLACE_TYPE_LENGTH = 30;
/** C9 request path. */
export const PLACES_PATH = '/api/places';

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

/**
 * SD6: tags removed, the common entities decoded once, spaces tidied, cut to `max` characters.
 * A `<br>` counts as a space so "Dungeon<br>Territory" does not run together.
 */
export function placeText(raw: string, max: number = MAX_PLACE_TEXT_LENGTH): string {
  return raw
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|#39|#x27|apos|nbsp);/gi, (e) => ENTITIES[e.toLowerCase()] ?? e)
    .replace(/[<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** BR1.12, BR1.14: the key a boss name is compared and kept by (spaces tidied, case ignored). */
export function bossKey(name: string): string {
  return name.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** BR1.15: `raid` when the type is Raid, else `dungeon`. */
export function placeKind(type: string): 'raid' | 'dungeon' {
  return type.trim().toLowerCase() === 'raid' ? 'raid' : 'dungeon';
}

/**
 * SD6: a place as the page may use it, or undefined. Every text field must be a non-empty string
 * within its limit once made plain; the type becomes "Raid" or "Dungeon".
 */
export function checkPlace(data: unknown): Place | undefined {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
  const d = data as Record<string, unknown>;
  const fields = [d.boss, d.name, d.type, d.area];
  if (!fields.every((f) => typeof f === 'string')) return undefined;
  const [boss, name, type, area] = fields as string[];
  if (
    (boss as string).length > MAX_BOSS_NAME_LENGTH ||
    (name as string).length > MAX_PLACE_TEXT_LENGTH ||
    (type as string).length > MAX_PLACE_TYPE_LENGTH ||
    (area as string).length > MAX_PLACE_TEXT_LENGTH
  ) {
    return undefined;
  }
  const place: Place = {
    boss: placeText(boss as string, MAX_BOSS_NAME_LENGTH),
    name: placeText(name as string),
    type: placeKind(type as string) === 'raid' ? 'Raid' : 'Dungeon',
    area: placeText(area as string),
  };
  if (place.boss === '' || place.name === '') return undefined;
  if (place.area === '') place.area = place.name;
  return place;
}

/** A drop source still waiting for its place: built by the reader with zone "Unknown". */
function waitsForPlace(source: { kind: string; zone: string }): boolean {
  return source.kind === 'dungeon' && source.zone === 'Unknown';
}

/** Workflow 4 step 1: the distinct boss names of drop sources that have no place yet. */
export function bossesWithoutPlace(
  facts: Iterable<ItemFacts>,
  known: ReadonlyMap<string, Place>,
): string[] {
  const names = new Map<string, string>();
  for (const item of facts) {
    for (const source of item.sources) {
      if (!waitsForPlace(source)) continue;
      const key = bossKey(source.placeName);
      if (key === '' || key.length > MAX_BOSS_NAME_LENGTH || known.has(key) || names.has(key)) {
        continue;
      }
      names.set(key, source.placeName.replace(/\s+/g, ' ').trim());
    }
  }
  return [...names.values()];
}

/**
 * BR1.15: copies of the outcomes with each known place put into its drop sources (zone = name,
 * kind raid or dungeon, continent = area). Item facts themselves are never changed.
 */
export function applyPlaces(
  outcomes: readonly LookupOutcome[],
  places: ReadonlyMap<string, Place>,
): LookupOutcome[] {
  if (places.size === 0) return [...outcomes];
  return outcomes.map((outcome) => {
    const facts = outcome.facts;
    if (facts === null) return outcome;
    let changed = false;
    const sources = facts.sources.map((source) => {
      const place = waitsForPlace(source) ? places.get(bossKey(source.placeName)) : undefined;
      if (place === undefined) return source;
      changed = true;
      return { ...source, zone: place.name, kind: placeKind(place.type), continent: place.area };
    });
    return changed ? { ...outcome, facts: { ...facts, sources } } : outcome;
  });
}
