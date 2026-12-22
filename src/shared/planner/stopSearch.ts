// Layer 2 (BR2.1, BR2.2): stop keys and the exact search for the fewest stops.
// Exact: no fallback, no size limit. Allowed speed-ups only: forced stops (an item with one
// possible stop is branched first), a lower bound, and "tried and left out" exclusion, which
// lists each covering set once. No dominated-stop pruning.

import type { ItemSource, StopKind } from '../types.js';

export type KeyType = 'D' | 'Z' | 'P';

export interface StopInfo {
  key: string;
  type: KeyType;
  stopKind: StopKind;
  placeName: string;
  zone: string;
  continent: string;
}

export interface SearchItem {
  itemId: number;
  /** Usable sources only. */
  sources: readonly ItemSource[];
}

export interface SearchResult {
  /** Every covering set of the smallest size, each as a sorted key list, sets sorted. */
  sets: string[][];
  /** Info for every key that any source of any item can use. */
  infos: Map<string, StopInfo>;
  branches: number;
  setsFound: number;
}

export const UNKNOWN = 'Unknown';

export function isUnknownPlace(text: string): boolean {
  const t = text.trim().toLowerCase();
  return t === '' || t === 'unknown';
}

/** Zone text as used for equality: trimmed and lowercase. */
export function zoneNorm(zone: string): string {
  return zone.trim().toLowerCase();
}

function isAnchor(source: ItemSource): boolean {
  return source.kind === 'dungeon' || source.kind === 'raid';
}

function shownPlace(text: string): string {
  return isUnknownPlace(text) ? UNKNOWN : text;
}

/** BR2.1: the stop a source would make on its own (anchor, zone stop or unknown-zone stop). */
export function ownStopOf(source: ItemSource): StopInfo {
  if (isAnchor(source)) {
    return {
      key: `D|${source.kind}|${source.placeName}`,
      type: 'D',
      stopKind: source.kind === 'raid' ? 'raid' : 'dungeon',
      placeName: source.placeName,
      zone: shownPlace(source.zone),
      continent: shownPlace(source.continent),
    };
  }
  if (!isUnknownPlace(source.zone)) {
    return {
      key: `Z|${zoneNorm(source.zone)}`,
      type: 'Z',
      stopKind: 'zone',
      placeName: source.zone,
      zone: source.zone,
      continent: shownPlace(source.continent),
    };
  }
  return {
    key: `P|${source.placeName}`,
    type: 'P',
    stopKind: 'zone',
    placeName: source.placeName,
    zone: UNKNOWN,
    continent: shownPlace(source.continent),
  };
}

/** Records the stop info for a source's own stop; the first one seen for a key is kept. */
export function registerStop(infos: Map<string, StopInfo>, source: ItemSource): StopInfo {
  const own = ownStopOf(source);
  const known = infos.get(own.key);
  if (known !== undefined) return known;
  infos.set(own.key, own);
  return own;
}

/** Every anchor key by normalised zone, so a zone-type source can be satisfied by one. */
export function anchorsByZone(infos: ReadonlyMap<string, StopInfo>): Map<string, string[]> {
  const byZone = new Map<string, string[]>();
  for (const info of infos.values()) {
    if (info.type !== 'D' || isUnknownPlace(info.zone)) continue;
    const z = zoneNorm(info.zone);
    const list = byZone.get(z);
    if (list === undefined) byZone.set(z, [info.key]);
    else list.push(info.key);
  }
  for (const list of byZone.values()) list.sort(compareText);
  return byZone;
}

export function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Every stop key that would satisfy a source (BR2.1), sorted. */
export function satisfyingKeys(
  source: ItemSource,
  anchors: ReadonlyMap<string, string[]>,
): string[] {
  const own = ownStopOf(source);
  if (own.type !== 'Z') return [own.key];
  const keys = [own.key, ...(anchors.get(zoneNorm(source.zone)) ?? [])];
  return keys.sort(compareText);
}

/** Builds the key universe for items: infos, and for each item its candidate keys. */
export function buildUniverse(items: readonly SearchItem[]): {
  infos: Map<string, StopInfo>;
  candidates: string[][];
} {
  const infos = new Map<string, StopInfo>();
  for (const item of items) for (const source of item.sources) registerStop(infos, source);
  const anchors = anchorsByZone(infos);
  const candidates = items.map((item) => {
    const keys = new Set<string>();
    for (const source of item.sources) {
      for (const key of satisfyingKeys(source, anchors)) keys.add(key);
    }
    return [...keys].sort(compareText);
  });
  return { infos, candidates };
}

/** The zone a set's anchors or zone stops hold, used by the absorption rule. */
function keyZone(info: StopInfo): string | null {
  return isUnknownPlace(info.zone) ? null : zoneNorm(info.zone);
}

export function searchFewestStops(items: readonly SearchItem[]): SearchResult {
  const { infos, candidates } = buildUniverse(items);
  const n = items.length;
  if (n === 0) return { sets: [[]], infos, branches: 0, setsFound: 1 };

  // covers[key] = indexes of the items that stop key satisfies.
  const covers = new Map<string, number[]>();
  candidates.forEach((keys, i) => {
    for (const key of keys) {
      const list = covers.get(key);
      if (list === undefined) covers.set(key, [i]);
      else list.push(i);
    }
  });
  const sourceCounts = items.map((item) => item.sources.length);

  let branches = 0;
  const covered = new Array<number>(n).fill(0);
  const chosen: string[] = [];
  const excluded = new Set<string>();
  const anchorZones = new Map<string, number>(); // zone -> anchors in the set
  const zoneStops = new Set<string>(); // zones with a zone stop in the set
  let found = new Map<string, string[]>();
  let k = 0;

  function valid(key: string): boolean {
    if (excluded.has(key)) return false;
    const info = infos.get(key);
    if (info === undefined) return false;
    const zone = keyZone(info);
    if (info.type === 'Z') return !anchorZones.has(zoneNorm(info.zone));
    if (info.type === 'D' && zone !== null) return !zoneStops.has(zone);
    return true;
  }

  function add(key: string): void {
    chosen.push(key);
    const info = infos.get(key);
    if (info !== undefined) {
      if (info.type === 'Z') zoneStops.add(zoneNorm(info.zone));
      else if (info.type === 'D' && !isUnknownPlace(info.zone)) {
        const z = zoneNorm(info.zone);
        anchorZones.set(z, (anchorZones.get(z) ?? 0) + 1);
      }
    }
    for (const i of covers.get(key) ?? []) covered[i] = (covered[i] ?? 0) + 1;
  }

  function remove(key: string): void {
    chosen.pop();
    const info = infos.get(key);
    if (info !== undefined) {
      if (info.type === 'Z') zoneStops.delete(zoneNorm(info.zone));
      else if (info.type === 'D' && !isUnknownPlace(info.zone)) {
        const z = zoneNorm(info.zone);
        const left = (anchorZones.get(z) ?? 1) - 1;
        if (left <= 0) anchorZones.delete(z);
        else anchorZones.set(z, left);
      }
    }
    for (const i of covers.get(key) ?? []) covered[i] = (covered[i] ?? 1) - 1;
  }

  function dfs(): void {
    branches += 1;
    const uncovered: number[] = [];
    for (let i = 0; i < n; i += 1) if (covered[i] === 0) uncovered.push(i);
    if (uncovered.length === 0) {
      if (chosen.length === k) {
        const sorted = [...chosen].sort(compareText);
        found.set(sorted.join('\n'), sorted);
      }
      return;
    }
    const remaining = k - chosen.length;
    if (remaining <= 0) return;

    // Pick the uncovered item with the fewest possible stops left (a forced stop has one),
    // then fewest usable sources, then lowest item id.
    let pick = -1;
    let pickKeys: string[] = [];
    const usable = new Set<string>();
    for (const i of uncovered) {
      const keys = (candidates[i] ?? []).filter(valid);
      if (keys.length === 0) return; // this item can no longer be covered
      for (const key of keys) usable.add(key);
      if (
        pick === -1 ||
        keys.length < pickKeys.length ||
        (keys.length === pickKeys.length &&
          ((sourceCounts[i] ?? 0) < (sourceCounts[pick] ?? 0) ||
            ((sourceCounts[i] ?? 0) === (sourceCounts[pick] ?? 0) &&
              (items[i]?.itemId ?? 0) < (items[pick]?.itemId ?? 0))))
      ) {
        pick = i;
        pickKeys = keys;
      }
    }

    // Lower bound: the fewest stops still needed, at least uncovered / most one stop can cover.
    let most = 1;
    for (const key of usable) {
      let count = 0;
      for (const i of covers.get(key) ?? []) if (covered[i] === 0) count += 1;
      if (count > most) most = count;
    }
    if (Math.ceil(uncovered.length / most) > remaining) return;

    const tried: string[] = [];
    for (const key of pickKeys) {
      add(key);
      dfs();
      remove(key);
      // Sets with this key were all listed above, so later branches leave it out.
      excluded.add(key);
      tried.push(key);
    }
    for (const key of tried) excluded.delete(key);
  }

  // Start at the smallest k the lower bound allows; the search is exact from there.
  let most = 1;
  for (const list of covers.values()) if (list.length > most) most = list.length;
  for (k = Math.ceil(n / most); k <= n; k += 1) {
    found = new Map();
    dfs();
    if (found.size > 0) break;
  }
  const sets = [...found.entries()].sort((a, b) => compareText(a[0], b[0])).map((e) => e[1]);
  return { sets, infos, branches, setsFound: sets.length };
}
