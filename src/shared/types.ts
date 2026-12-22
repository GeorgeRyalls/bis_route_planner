// Shared data shapes (contract C4) and the two input shapes from entities.md.
// No field is added beyond entities.md and contract-summary.md C4, except U7's additive
// `Stop.placeFrom` and the C7 request and envelope shapes.

export interface GearSlot {
  /** Stable key made from the entry's position, for example "slot-0". */
  slotKey: string;
  /** The entry's position in the list, as text, for example "Slot 1". */
  slotPosition: string;
  itemId: number;
}

export interface CharacterInfo {
  race?: string;
  className?: string;
  firstProfession?: string;
}

export interface GearSet {
  /** U2 (C8 addition to C4): where the gear set came from; missing means `json`. */
  source?: 'json' | 'link';
  character?: CharacterInfo;
  slots: GearSlot[];
  /** Entries with no usable id; counted only (BR1.5). */
  skippedEntries: number;
}

export type SourceKind =
  | 'dungeon'
  | 'raid'
  | 'quest'
  | 'vendor'
  | 'reputation'
  | 'crafted'
  | 'auction'
  | 'world'
  | 'other';

export interface ItemSource {
  sourceId: string;
  kind: SourceKind;
  placeName: string;
  zone: string;
  continent: string;
  dropChance: number | null;
  lockout: string | null;
  prerequisite: string | null;
}

export interface ItemFacts {
  itemId: number;
  name: string;
  iconUrl: string;
  slot: string;
  quality: string;
  detailsText: string;
  sources: ItemSource[];
}

export type Freshness = 'fresh' | 'stale' | 'not-found';

export interface LookupOutcome {
  itemId: number;
  freshness: Freshness;
  ageOfResult: string | null;
  reason: string | null;
  facts: ItemFacts | null;
}

export interface OwnedSet {
  itemIds: number[];
}

export type StopKind = 'dungeon' | 'raid' | 'zone';

export interface Stop {
  stopId: string;
  order: number;
  stopKind: StopKind;
  placeName: string;
  zone: string;
  continent: string;
  lockout: string | null;
  isDone: boolean;
  /** U7 (R11): `claude` when zone and continent came from Claude Code; absent on plain stops. */
  placeFrom?: 'claude';
}

export interface RouteStep {
  stepId: string;
  stopId: string;
  itemId: number;
  slotPositions: string[];
  sourceDescription: string;
  dropChance: number | null;
  warnings: string[];
  prerequisite: string | null;
  isOwned: boolean;
}

export type ListName = 'crafted-auction' | 'no-usable-source' | 'not-found';

export interface ListEntry {
  entryId: string;
  listName: ListName;
  itemId: number;
  slotPositions: string[];
  reason: string;
}

export interface RouteCounts {
  imported: number;
  inStops: number;
  notFound: number;
  craftedAuction: number;
  noUsableSource: number;
  owned: number;
  routable: number;
}

export interface Route {
  routeId: string;
  stops: Stop[];
  steps: RouteStep[];
  lists: ListEntry[];
  counts: RouteCounts;
}

/**
 * U3 (contract C9, C2 addition; BR1.13): where a boss is. Plain text: `name` and `area` at most
 * 100 characters, `type` at most 30 ("Dungeon" or "Raid"); `area` is the name when Wowhead gives
 * no location.
 */
export interface Place {
  boss: string;
  name: string;
  type: string;
  area: string;
}

// U7 (contract C7): the request sent to Claude Code and the answer envelope it gives back.

/** One routable gear slot (R3). */
export interface ClaudeRequestSlot {
  slotPosition: string;
  itemId: number;
  name: string;
  slot: string;
}

/** One usable drop source of an item: place, kind and lockout only (R3). */
export interface ClaudeRequestSource {
  placeName: string;
  kind: SourceKind;
  lockout: string | null;
}

export interface ClaudeRequestItem {
  itemId: number;
  sources: ClaudeRequestSource[];
}

export interface ClaudeRequest {
  version: 1;
  slots: ClaudeRequestSlot[];
  items: ClaudeRequestItem[];
  /** The plain route's stop place names, in order. */
  plainStops: string[];
}

/** One stop of Claude's answer: exactly these four fields (R7). */
export interface ClaudeProposedStop {
  placeName: string;
  zone: string;
  continent: string;
  slotPositions: string[];
}

export interface ClaudeEnvelope {
  stops: ClaudeProposedStop[];
}
