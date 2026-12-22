// Layer 3 (BR3.1, BR3.2, BR3.3): put stops in one fixed order, then move prerequisite stops.
// Names, zones and prerequisite text are only compared (lowercase, plain equality); nothing is
// evaluated or built into markup (SD2).

import { compareText, isUnknownPlace, zoneNorm } from './stopSearch.js';

export interface OrderNode {
  key: string;
  placeName: string;
  zone: string;
  continent: string;
  /** Assigned steps in the stop. */
  stepCount: number;
  /** Lowest item id among the stop's steps. */
  minItemId: number;
}

export const PREREQ_UNPLACED = 'Prerequisite could not be placed';
export const LOCKOUT_UNKNOWN = 'Lockout not known';
export const PREREQ_UNKNOWN = 'Prerequisite not known';

function compareName(a: string, b: string): number {
  const c = compareText(a.toLowerCase(), b.toLowerCase());
  return c !== 0 ? c : compareText(a, b);
}

interface Group<T> {
  name: string;
  stepCount: number;
  minItemId: number;
  members: T[];
}

/** More steps first, then smaller name, then lowest item id (BR3.1). */
function compareGroups<T>(a: Group<T>, b: Group<T>): number {
  if (a.stepCount !== b.stepCount) return b.stepCount - a.stepCount;
  const byName = compareName(a.name, b.name);
  if (byName !== 0) return byName;
  return a.minItemId - b.minItemId;
}

function compareStops(a: OrderNode, b: OrderNode): number {
  if (a.stepCount !== b.stepCount) return b.stepCount - a.stepCount;
  const byName = compareName(a.placeName, b.placeName);
  if (byName !== 0) return byName;
  if (a.minItemId !== b.minItemId) return a.minItemId - b.minItemId;
  return compareText(a.key, b.key);
}

function groupBy<T extends OrderNode>(
  nodes: readonly T[],
  keyOf: (node: T) => string,
  nameOf: (node: T) => string,
): Group<T>[] {
  const byKey = new Map<string, Group<T>>();
  for (const node of nodes) {
    const key = keyOf(node);
    const group = byKey.get(key);
    if (group === undefined) {
      byKey.set(key, {
        name: nameOf(node),
        stepCount: node.stepCount,
        minItemId: node.minItemId,
        members: [node],
      });
    } else {
      group.stepCount += node.stepCount;
      group.minItemId = Math.min(group.minItemId, node.minItemId);
      group.members.push(node);
    }
  }
  return [...byKey.values()].sort(compareGroups);
}

function orderInContinent<T extends OrderNode>(nodes: readonly T[]): T[] {
  const known = nodes.filter((n) => !isUnknownPlace(n.zone));
  const unknown = nodes.filter((n) => isUnknownPlace(n.zone));
  const out: T[] = [];
  for (const group of groupBy(
    known,
    (n) => zoneNorm(n.zone),
    (n) => n.zone,
  )) {
    out.push(...[...group.members].sort(compareStops));
  }
  out.push(...[...unknown].sort(compareStops));
  return out;
}

/** BR3.1: continent groups, then zone groups, Unknown last at each layer. */
export function orderStops<T extends OrderNode>(nodes: readonly T[]): T[] {
  const known = nodes.filter((n) => !isUnknownPlace(n.continent));
  const unknown = nodes.filter((n) => isUnknownPlace(n.continent));
  const out: T[] = [];
  for (const group of groupBy(
    known,
    (n) => zoneNorm(n.continent),
    (n) => n.continent,
  )) {
    out.push(...orderInContinent(group.members));
  }
  out.push(...[...unknown].sort(compareStops));
  return out;
}

/** A change is two neighbours that both have a known zone (or continent) and differ. */
export function countChanges(ordered: readonly OrderNode[]): { continent: number; zone: number } {
  let continent = 0;
  let zone = 0;
  for (let i = 1; i < ordered.length; i += 1) {
    const a = ordered[i - 1];
    const b = ordered[i];
    if (a === undefined || b === undefined) continue;
    if (
      !isUnknownPlace(a.continent) &&
      !isUnknownPlace(b.continent) &&
      zoneNorm(a.continent) !== zoneNorm(b.continent)
    ) {
      continent += 1;
    }
    if (
      !isUnknownPlace(a.zone) &&
      !isUnknownPlace(b.zone) &&
      zoneNorm(a.zone) !== zoneNorm(b.zone)
    ) {
      zone += 1;
    }
  }
  return { continent, zone };
}

export interface PrereqNeed {
  /** Which step has the prerequisite (its item id). */
  itemId: number;
  text: string;
}

export interface PrereqResult {
  order: string[];
  /** Item ids of steps whose prerequisite could not be placed. */
  unplaced: Set<number>;
}

/** Stop keys that sit in a loop of needs (strongly connected, more than one stop). */
function loopMembers(keys: readonly string[], edges: ReadonlyMap<string, string[]>): Set<string> {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const inLoop = new Set<string>();

  function visit(v: string): void {
    index.set(v, counter);
    low.set(v, counter);
    counter += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!index.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, index.get(w) ?? 0));
      }
    }
    if (low.get(v) === index.get(v)) {
      const component: string[] = [];
      for (;;) {
        const w = stack.pop();
        if (w === undefined) break;
        onStack.delete(w);
        component.push(w);
        if (w === v) break;
      }
      if (component.length > 1) for (const w of component) inLoop.add(w);
    }
  }
  for (const key of keys) if (!index.has(key)) visit(key);
  return inLoop;
}

/**
 * BR3.2: move a prerequisite stop to just before the stop that needs it. Text is matched to a
 * stop's place name, ignoring case. A loop, or text that matches no stop, leaves the order and
 * flags the step.
 */
export function applyPrerequisites(
  order: readonly string[],
  placeNames: ReadonlyMap<string, string>,
  needs: ReadonlyMap<string, PrereqNeed[]>,
): PrereqResult {
  const unplaced = new Set<number>();
  const byName = new Map<string, string>();
  for (const key of order) {
    const name = (placeNames.get(key) ?? '').trim().toLowerCase();
    if (!byName.has(name)) byName.set(name, key);
  }
  const edges = new Map<string, string[]>();
  const edgeSteps: Array<{ from: string; to: string; itemId: number }> = [];
  for (const key of order) {
    for (const need of needs.get(key) ?? []) {
      const target = byName.get(need.text.trim().toLowerCase());
      if (target === undefined) {
        unplaced.add(need.itemId);
        continue;
      }
      if (target === key) continue; // already in the stop that needs it
      edgeSteps.push({ from: key, to: target, itemId: need.itemId });
      const list = edges.get(key);
      if (list === undefined) edges.set(key, [target]);
      else if (!list.includes(target)) list.push(target);
    }
  }
  const inLoop = loopMembers(order, edges);
  const live = new Map<string, string[]>();
  for (const edge of edgeSteps) {
    if (inLoop.has(edge.from) && inLoop.has(edge.to) && reaches(edges, edge.to, edge.from)) {
      unplaced.add(edge.itemId);
      continue;
    }
    const list = live.get(edge.from);
    if (list === undefined) live.set(edge.from, [edge.to]);
    else if (!list.includes(edge.to)) list.push(edge.to);
  }

  const result = [...order];
  let guard = order.length * order.length * 4 + 16;
  let i = 0;
  while (i < result.length && guard > 0) {
    guard -= 1;
    const key = result[i] as string;
    let later = -1;
    for (const need of live.get(key) ?? []) {
      const at = result.indexOf(need);
      if (at > i && (later === -1 || at < later)) later = at;
    }
    if (later === -1) {
      i += 1;
      continue;
    }
    const [moved] = result.splice(later, 1);
    result.splice(i, 0, moved as string);
  }
  return { order: result, unplaced };
}

function reaches(edges: ReadonlyMap<string, string[]>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const todo = [from];
  while (todo.length > 0) {
    const v = todo.pop() as string;
    if (v === to) return true;
    if (seen.has(v)) continue;
    seen.add(v);
    todo.push(...(edges.get(v) ?? []));
  }
  return false;
}
