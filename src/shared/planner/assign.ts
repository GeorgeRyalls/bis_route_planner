// Layer 2 (BR2.3, BR2.4): give each item one source in a chosen set, and rank equal sets.

import type { ItemSource } from '../types.js';
import { countChanges, orderStops, type OrderNode } from './order.js';
import {
  anchorsByZone,
  compareText,
  isUnknownPlace,
  ownStopOf,
  zoneNorm,
  type SearchItem,
  type StopInfo,
} from './stopSearch.js';

export interface Assignment {
  itemId: number;
  source: ItemSource;
  key: string;
}

export interface RankedSet {
  set: string[];
  assignments: Assignment[];
  /** The set's stops in BR3.1 order. */
  nodes: OrderNode[];
}

interface Option {
  source: ItemSource;
  key: string;
}

function chance(source: ItemSource): number {
  return source.dropChance ?? -1;
}

/** Every (source, stop) pair of the item that the set satisfies (BR2.1). */
function optionsIn(
  item: SearchItem,
  setKeys: ReadonlySet<string>,
  anchors: ReadonlyMap<string, string[]>,
): Option[] {
  const options: Option[] = [];
  for (const source of item.sources) {
    const own = ownStopOf(source);
    if (own.type === 'Z') {
      const anchor = (anchors.get(zoneNorm(source.zone)) ?? []).find((k) => setKeys.has(k));
      if (anchor !== undefined) options.push({ source, key: anchor });
      else if (setKeys.has(own.key)) options.push({ source, key: own.key });
    } else if (setKeys.has(own.key)) {
      options.push({ source, key: own.key });
    }
  }
  return options;
}

function sharedCount(
  option: Option,
  setKeys: ReadonlySet<string>,
  infos: ReadonlyMap<string, StopInfo>,
  field: 'zone' | 'continent',
): number {
  const own = infos.get(option.key);
  if (own === undefined || isUnknownPlace(own[field])) return 0;
  const want = zoneNorm(own[field]);
  let count = 0;
  for (const key of setKeys) {
    if (key === option.key) continue;
    const other = infos.get(key);
    if (other !== undefined && !isUnknownPlace(other[field]) && zoneNorm(other[field]) === want) {
      count += 1;
    }
  }
  return count;
}

/** BR2.4: best drop chance, then most stops sharing zone, then continent, then lowest sourceId. */
function chooseOption(
  options: readonly Option[],
  setKeys: ReadonlySet<string>,
  infos: ReadonlyMap<string, StopInfo>,
): Option | undefined {
  let best: Option | undefined;
  let bestScore: [number, number, number] = [0, 0, 0];
  for (const option of options) {
    const score: [number, number, number] = [
      chance(option.source),
      sharedCount(option, setKeys, infos, 'zone'),
      sharedCount(option, setKeys, infos, 'continent'),
    ];
    let better = best === undefined;
    if (best !== undefined) {
      for (let i = 0; i < 3; i += 1) {
        if ((score[i] as number) !== (bestScore[i] as number)) {
          better = (score[i] as number) > (bestScore[i] as number);
          break;
        }
        if (i === 2) better = compareText(option.source.sourceId, best.source.sourceId) < 0;
      }
    }
    if (better) {
      best = option;
      bestScore = score;
    }
  }
  return best;
}

/** One assignment per item the set covers, in item order. */
export function assignItems(
  items: readonly SearchItem[],
  set: readonly string[],
  infos: ReadonlyMap<string, StopInfo>,
): Assignment[] {
  const setKeys = new Set(set);
  const anchors = anchorsByZone(infos);
  const out: Assignment[] = [];
  for (const item of items) {
    const chosen = chooseOption(optionsIn(item, setKeys, anchors), setKeys, infos);
    if (chosen !== undefined) out.push({ itemId: item.itemId, ...chosen });
  }
  return out;
}

/** For an owned item: the best option inside the planned set, or undefined when none fits. */
export function assignOwned(
  item: SearchItem,
  set: readonly string[],
  infos: ReadonlyMap<string, StopInfo>,
): Option | undefined {
  const setKeys = new Set(set);
  return chooseOption(optionsIn(item, setKeys, anchorsByZone(infos)), setKeys, infos);
}

/** For an owned item no set stop satisfies: its own stop, best drop chance then lowest sourceId. */
export function ownedDoneSource(item: SearchItem): ItemSource {
  let best = item.sources[0] as ItemSource;
  for (const source of item.sources) {
    if (
      chance(source) > chance(best) ||
      (chance(source) === chance(best) && compareText(source.sourceId, best.sourceId) < 0)
    ) {
      best = source;
    }
  }
  return best;
}

/** Turns assignments into ordering nodes, one per stop key. */
export function nodesFor(
  assignments: readonly Assignment[],
  infos: ReadonlyMap<string, StopInfo>,
): OrderNode[] {
  const byKey = new Map<string, OrderNode>();
  for (const a of assignments) {
    const known = byKey.get(a.key);
    if (known !== undefined) {
      known.stepCount += 1;
      known.minItemId = Math.min(known.minItemId, a.itemId);
      continue;
    }
    const info = infos.get(a.key) as StopInfo;
    byKey.set(a.key, {
      key: a.key,
      placeName: info.placeName,
      zone: info.zone,
      continent: info.continent,
      stepCount: 1,
      minItemId: a.itemId,
    });
  }
  return [...byKey.values()];
}

interface Scored extends RankedSet {
  continentChanges: number;
  zoneChanges: number;
  totalChance: number;
}

function score(
  items: readonly SearchItem[],
  set: string[],
  infos: ReadonlyMap<string, StopInfo>,
): Scored {
  const assignments = assignItems(items, set, infos);
  const nodes = orderStops(nodesFor(assignments, infos));
  const changes = countChanges(nodes);
  let totalChance = 0;
  for (const a of assignments) totalChance += a.source.dropChance ?? 0;
  return {
    set,
    assignments,
    nodes,
    continentChanges: changes.continent,
    zoneChanges: changes.zone,
    totalChance,
  };
}

function compareKeys(a: readonly string[], b: readonly string[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const c = compareText(a[i] as string, b[i] as string);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

/** BR2.3: fewest continent changes, fewest zone changes, larger drop chance, smaller keys. */
export function rankSets(
  items: readonly SearchItem[],
  sets: readonly string[][],
  infos: ReadonlyMap<string, StopInfo>,
): RankedSet {
  let best: Scored | undefined;
  for (const set of sets) {
    const candidate = score(items, set, infos);
    if (best === undefined) {
      best = candidate;
      continue;
    }
    const diff =
      candidate.continentChanges - best.continentChanges ||
      candidate.zoneChanges - best.zoneChanges ||
      best.totalChance - candidate.totalChance ||
      compareKeys(candidate.set, best.set);
    if (diff < 0) best = candidate;
  }
  return best ?? score(items, [], infos);
}
