// Seeded generators for planner tests. Same seed, same shape: no clock, no Math.random.
import type { GearSlot, ItemSource, LookupOutcome, SourceKind } from '../../src/shared/types.js';
import { fresh, notFound, src } from '../fixtures/planner/items.js';

/** mulberry32: a small seeded generator returning numbers in [0, 1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pick<T>(rand: () => number, list: readonly T[]): T {
  return list[Math.floor(rand() * list.length)] as T;
}

const ZONES = ['Westfall', 'Elwynn', 'The Barrens', 'Durotar', 'Unknown'];
const CONTINENTS = ['Eastern Kingdoms', 'Kalimdor'];

/** A place keeps its zone and continent: derived from its index, so the same name is consistent. */
function placeOf(index: number): { name: string; zone: string; continent: string } {
  const zone = ZONES[index % ZONES.length] as string;
  const continent =
    zone === 'Unknown'
      ? 'Unknown'
      : (CONTINENTS[zone === 'The Barrens' || zone === 'Durotar' ? 1 : 0] as string);
  return { name: `Place ${index}`, zone, continent };
}

export function randomSource(
  rand: () => number,
  places: number,
  kinds: readonly SourceKind[] = ['dungeon', 'dungeon', 'raid', 'quest', 'vendor', 'reputation'],
): ItemSource {
  const place = placeOf(Math.floor(rand() * places));
  const kind = pick(rand, kinds);
  const chance = rand() < 0.3 ? null : Math.floor(rand() * 100);
  return src(kind, place.name, {
    zone: place.zone,
    continent: place.continent,
    dropChance: chance,
    sourceId: `${kind}-${place.name}-${Math.floor(rand() * 1000)}`,
    lockout: rand() < 0.5 ? '1 hour' : null,
    prerequisite: null,
  });
}

/** Items with 1..maxSources usable sources over a pool of places. */
export function randomItems(
  seed: number,
  itemCount: number,
  places: number,
  maxSources: number,
): Array<{ itemId: number; sources: ItemSource[] }> {
  const rand = rng(seed);
  const items: Array<{ itemId: number; sources: ItemSource[] }> = [];
  for (let i = 0; i < itemCount; i += 1) {
    const count = 1 + Math.floor(rand() * maxSources);
    const sources: ItemSource[] = [];
    for (let s = 0; s < count; s += 1) {
      const next = randomSource(rand, places);
      if (!sources.some((x) => x.sourceId === next.sourceId)) sources.push(next);
    }
    items.push({ itemId: 100 + i, sources });
  }
  return items;
}

/** A gear set with a mix of routed, crafted, world, unknown and missing items and a duplicate id. */
export function randomGear(
  seed: number,
  slotCount: number,
): { gearSlots: GearSlot[]; outcomes: LookupOutcome[]; owned: { itemIds: number[] } } {
  const rand = rng(seed);
  const gearSlots: GearSlot[] = [];
  const outcomes: LookupOutcome[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < slotCount; i += 1) {
    const reuse = i > 2 && rand() < 0.1 && gearSlots.length > 0;
    const itemId = reuse ? (gearSlots[0] as GearSlot).itemId : 1000 + i;
    gearSlots.push({ slotKey: `slot-${i}`, slotPosition: `Slot ${i + 1}`, itemId });
    if (seen.has(itemId)) continue;
    seen.add(itemId);
    const roll = rand();
    if (roll < 0.08) outcomes.push(notFound(itemId));
    else if (roll < 0.14) outcomes.push(fresh(itemId, [src('crafted', 'Forge')]));
    else if (roll < 0.2) outcomes.push(fresh(itemId, [src('world', 'Anywhere')]));
    else {
      const sources: ItemSource[] = [];
      const count = 1 + Math.floor(rand() * 3);
      for (let s = 0; s < count; s += 1) {
        const next = randomSource(rand, 8);
        if (!sources.some((x) => x.sourceId === next.sourceId)) sources.push(next);
      }
      outcomes.push(fresh(itemId, sources));
    }
  }
  const ownedIds = [...seen].filter(() => rand() < 0.25);
  return { gearSlots, outcomes, owned: { itemIds: ownedIds } };
}
