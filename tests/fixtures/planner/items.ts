// Small hand-made samples for the planner tests (no Wowhead calls).
import type {
  GearSlot,
  ItemSource,
  LookupOutcome,
  SourceKind,
} from '../../../src/shared/types.js';

export function slot(index: number, itemId: number): GearSlot {
  return { slotKey: `slot-${index}`, slotPosition: `Slot ${index + 1}`, itemId };
}

export function slotsFor(itemIds: number[]): GearSlot[] {
  return itemIds.map((id, i) => slot(i, id));
}

export interface SourceOptions {
  zone?: string;
  continent?: string;
  dropChance?: number | null;
  lockout?: string | null;
  prerequisite?: string | null;
  sourceId?: string;
}

export function src(kind: SourceKind, placeName: string, o: SourceOptions = {}): ItemSource {
  return {
    sourceId: o.sourceId ?? `${kind}-${placeName}`,
    kind,
    placeName,
    zone: o.zone ?? 'Unknown',
    continent: o.continent ?? 'Unknown',
    dropChance: o.dropChance ?? null,
    lockout: o.lockout ?? null,
    prerequisite: o.prerequisite ?? null,
  };
}

export function fresh(itemId: number, sources: ItemSource[]): LookupOutcome {
  return {
    itemId,
    freshness: 'fresh',
    ageOfResult: null,
    reason: null,
    facts: {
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

export function notFound(itemId: number, reason: string | null = 'Wowhead has no such item'): LookupOutcome {
  return { itemId, freshness: 'not-found', ageOfResult: null, reason, facts: null };
}

/** Shared sample: Eastern Kingdoms and Kalimdor places with zones and continents. */
export const EK = 'Eastern Kingdoms';
export const KAL = 'Kalimdor';

export const dungeonA = (o: SourceOptions = {}): ItemSource =>
  src('dungeon', 'Deadmines', { zone: 'Westfall', continent: EK, lockout: '1 hour', ...o });
export const dungeonB = (o: SourceOptions = {}): ItemSource =>
  src('dungeon', 'Wailing Caverns', { zone: 'The Barrens', continent: KAL, lockout: '1 hour', ...o });
export const raidC = (o: SourceOptions = {}): ItemSource =>
  src('raid', 'Molten Core', { zone: 'Searing Gorge', continent: EK, lockout: 'Weekly', ...o });
export const questWestfall = (o: SourceOptions = {}): ItemSource =>
  src('quest', 'Defias Brotherhood', { zone: 'Westfall', continent: EK, prerequisite: 'Deadmines', ...o });
export const vendorBarrens = (o: SourceOptions = {}): ItemSource =>
  src('vendor', 'Gazrog', { zone: 'The Barrens', continent: KAL, ...o });
