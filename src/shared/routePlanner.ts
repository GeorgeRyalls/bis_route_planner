// RoutePlanner (contract C4): turns gear slots, lookup outcomes and owned items into a Route.
// Pure code: same input, same route and ids. No clock, no randomness, no network, nothing saved.
// The work is split under ./planner/ (classify, stopSearch, assign, order, owned, checkRoute).

import { nodesFor, rankSets, type Assignment } from './planner/assign.js';
import { classify, type RoutedItem } from './planner/classify.js';
import {
  LOCKOUT_UNKNOWN,
  PREREQ_UNKNOWN,
  PREREQ_UNPLACED,
  applyPrerequisites,
  orderStops,
  type PrereqNeed,
} from './planner/order.js';
import { placeOwnedItems } from './planner/owned.js';
import {
  compareText,
  searchFewestStops,
  type SearchItem,
  type StopInfo,
} from './planner/stopSearch.js';
import type {
  GearSlot,
  ItemSource,
  ListEntry,
  LookupOutcome,
  OwnedSet,
  Route,
  RouteStep,
  Stop,
} from './types.js';

export { checkRoute } from './planner/checkRoute.js';
export type { CheckResult } from './planner/checkRoute.js';

export interface PlanInput {
  gearSlots: readonly GearSlot[];
  outcomes: readonly LookupOutcome[];
  owned: OwnedSet;
}

/** 32-bit FNV-1a hash as 8 hex digits (BR5.1). */
function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function makeRouteId(input: PlanInput): string {
  const slots = input.gearSlots.map((s) => `${s.slotKey}=${s.itemId}`).sort(compareText);
  const owned = [...new Set(input.owned.itemIds)].sort((a, b) => a - b);
  const outcomes = input.outcomes
    .map((o) => {
      const ids = (o.facts?.sources ?? []).map((s) => s.sourceId).sort(compareText);
      return `${o.itemId}:${o.freshness}:${ids.join(',')}`;
    })
    .sort(compareText);
  return `route-${fnv1a(`${slots.join(';')}|${owned.join(',')}|${outcomes.join(';')}`)}`;
}

function describeSource(source: ItemSource): string {
  switch (source.kind) {
    case 'quest':
      return `Quest: ${source.placeName}`;
    case 'vendor':
      return `Sold by ${source.placeName}`;
    case 'reputation':
      return `Reputation reward: ${source.placeName}`;
    default:
      return `Dropped by ${source.placeName}`;
  }
}

function present(text: string | null): string | null {
  return text !== null && text.trim() !== '' ? text : null;
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

interface Placed {
  item: RoutedItem;
  source: ItemSource;
  key: string;
  owned: boolean;
}

function stepWarnings(source: ItemSource, unplaced: boolean): string[] {
  const warnings: string[] = [];
  if ((source.kind === 'dungeon' || source.kind === 'raid') && present(source.lockout) === null) {
    warnings.push(LOCKOUT_UNKNOWN);
  }
  if (
    (source.kind === 'quest' || source.kind === 'reputation') &&
    present(source.prerequisite) === null
  ) {
    warnings.push(PREREQ_UNKNOWN);
  }
  if (unplaced) warnings.push(PREREQ_UNPLACED);
  return warnings;
}

export function planRoute(input: PlanInput): Route {
  const { routed, listed } = classify(input.gearSlots, input.outcomes);
  const ownedIds = new Set(input.owned.itemIds);
  const plannedItems = routed.filter((r) => !ownedIds.has(r.itemId));
  const ownedItems = routed.filter((r) => ownedIds.has(r.itemId));
  const byId = new Map(routed.map((r) => [r.itemId, r] as const));
  const asSearch = (r: RoutedItem): SearchItem => ({ itemId: r.itemId, sources: r.sources });

  // BR2.2 to BR2.4: fewest stops over the items not owned, then the ranked set.
  const searchItems = plannedItems.map(asSearch);
  const search = searchFewestStops(searchItems);
  const ranked = rankSets(searchItems, search.sets, search.infos);
  const infos = new Map<string, StopInfo>(search.infos);

  const placed: Placed[] = ranked.assignments.map((a: Assignment) => ({
    item: byId.get(a.itemId) as RoutedItem,
    source: a.source,
    key: a.key,
    owned: false,
  }));

  // BR3.1 and BR3.2: order the planned stops, then move prerequisite stops.
  const needs = new Map<string, PrereqNeed[]>();
  for (const p of placed) {
    const text = present(p.source.prerequisite);
    if (text === null) continue;
    const list = needs.get(p.key) ?? [];
    list.push({ itemId: p.item.itemId, text });
    needs.set(p.key, list);
  }
  const names = new Map(ranked.nodes.map((n) => [n.key, n.placeName] as const));
  const prereq = applyPrerequisites(
    ranked.nodes.map((n) => n.key),
    names,
    needs,
  );
  const plannedOrder = prereq.order;

  // BR4.1: owned items go into a planned stop that fits, else into done stops after the others.
  const ownedPlacements = placeOwnedItems(ownedItems.map(asSearch), ranked.set, infos);
  const doneAssignments: Assignment[] = [];
  for (const o of ownedPlacements) {
    placed.push({
      item: byId.get(o.itemId) as RoutedItem,
      source: o.source,
      key: o.key,
      owned: true,
    });
    if (o.inDoneStop) doneAssignments.push({ itemId: o.itemId, source: o.source, key: o.key });
  }
  const doneOrder = orderStops(nodesFor(doneAssignments, infos)).map((n) => n.key);
  const keyOrder = [...plannedOrder.filter((k) => placed.some((p) => p.key === k)), ...doneOrder];

  // Build stops and steps. A stop keeps the number given by its place in keyOrder.
  const stopIds = new Map<string, string>();
  const usedIds = new Set<string>();
  const stops: Stop[] = [];
  const steps: RouteStep[] = [];
  keyOrder.forEach((key, index) => {
    const info = infos.get(key) as StopInfo;
    let id = `stop-${info.type.toLowerCase()}-${info.stopKind}-${slug(info.placeName)}`;
    for (let n = 2; usedIds.has(id); n += 1) {
      id = `stop-${info.type.toLowerCase()}-${info.stopKind}-${slug(info.placeName)}-${n}`;
    }
    usedIds.add(id);
    stopIds.set(key, id);

    const inStop = placed
      .filter((p) => p.key === key)
      .sort((a, b) => a.item.itemId - b.item.itemId);
    const lockouts: string[] = [];
    for (const p of inStop) {
      const lockout = present(p.source.lockout);
      if (lockout !== null && !lockouts.includes(lockout)) lockouts.push(lockout);
      steps.push({
        stepId: `step-${p.item.itemId}`,
        stopId: id,
        itemId: p.item.itemId,
        slotPositions: [...p.item.slotPositions],
        sourceDescription: describeSource(p.source),
        dropChance: p.source.dropChance,
        warnings: stepWarnings(p.source, !p.owned && prereq.unplaced.has(p.item.itemId)),
        prerequisite: present(p.source.prerequisite),
        isOwned: p.owned,
      });
    }
    stops.push({
      stopId: id,
      order: index + 1,
      stopKind: info.stopKind,
      placeName: info.placeName,
      zone: info.zone,
      continent: info.continent,
      lockout: lockouts.length > 0 ? lockouts.join('; ') : null,
      isDone: inStop.length > 0 && inStop.every((p) => p.owned),
    });
  });

  const lists: ListEntry[] = listed.map((l) => ({
    entryId: `entry-${l.listName}-${l.itemId}`,
    listName: l.listName,
    itemId: l.itemId,
    slotPositions: [...l.slotPositions],
    reason: l.reason,
  }));

  const slotsIn = (rows: ReadonlyArray<{ slotPositions: string[] }>): number =>
    rows.reduce((n, r) => n + r.slotPositions.length, 0);
  const inStops = slotsIn(steps);
  return {
    routeId: makeRouteId(input),
    stops,
    steps,
    lists,
    counts: {
      imported: input.gearSlots.length,
      inStops,
      notFound: slotsIn(lists.filter((l) => l.listName === 'not-found')),
      craftedAuction: slotsIn(lists.filter((l) => l.listName === 'crafted-auction')),
      noUsableSource: slotsIn(lists.filter((l) => l.listName === 'no-usable-source')),
      owned: slotsIn(steps.filter((s) => s.isOwned)),
      routable: inStops,
    },
  };
}
