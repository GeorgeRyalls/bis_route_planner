// Layer 4 (BR6.1, SD3): checkRoute reads a candidate with type checks only and never throws.

import type {
  GearSlot,
  ListEntry,
  ListName,
  Route,
  RouteCounts,
  RouteStep,
  Stop,
  StopKind,
} from '../types.js';

export interface CheckResult {
  ok: boolean;
  route: Route | null;
  problems: string[];
}

/** Most stops, steps and list entries checkRoute will read (SD3). */
export const CHECK_LIMIT = 1000;
const MAX_PROBLEMS = 30;

const STOP_KINDS: ReadonlySet<string> = new Set(['dungeon', 'raid', 'zone']);
const LIST_NAMES: ReadonlySet<string> = new Set([
  'crafted-auction',
  'no-usable-source',
  'not-found',
]);

type Bag = Record<string, unknown>;

function isBag(value: unknown): value is Bag {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value);
}

function isCount(value: unknown): value is number {
  return isInt(value) && value >= 0;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

class Problems {
  readonly list: string[] = [];
  add(text: string): void {
    if (this.list.length < MAX_PROBLEMS) this.list.push(text);
    else if (this.list.length === MAX_PROBLEMS) this.list.push('There are more problems.');
  }
  get any(): boolean {
    return this.list.length > 0;
  }
}

function readStops(raw: unknown[], problems: Problems): Stop[] {
  const out: Stop[] = [];
  raw.forEach((value, i) => {
    const label = `Stop ${i + 1}`;
    if (!isBag(value)) return problems.add(`${label} is not an object.`);
    const { stopId, order, stopKind, placeName, zone, continent, lockout, isDone, placeFrom } =
      value;
    if (typeof stopId !== 'string') return problems.add(`${label} has no text stopId.`);
    if (!isInt(order)) return problems.add(`${label} has no whole-number order.`);
    if (typeof stopKind !== 'string' || !STOP_KINDS.has(stopKind)) {
      return problems.add(`${label} has an unknown stopKind.`);
    }
    if (
      typeof placeName !== 'string' ||
      typeof zone !== 'string' ||
      typeof continent !== 'string'
    ) {
      return problems.add(`${label} needs text placeName, zone and continent.`);
    }
    if (lockout !== undefined && lockout !== null && typeof lockout !== 'string') {
      return problems.add(`${label} has a lockout that is not text.`);
    }
    if (typeof isDone !== 'boolean') return problems.add(`${label} has no true or false isDone.`);
    // U7 (R11): absent on plain stops, `claude` on Claude's; any other value is a problem.
    if (placeFrom !== undefined && placeFrom !== 'claude') {
      return problems.add(`${label} has an unknown placeFrom.`);
    }
    out.push({
      stopId,
      order,
      stopKind: stopKind as StopKind,
      placeName,
      zone,
      continent,
      lockout: lockout ?? null,
      isDone,
      ...(placeFrom === 'claude' ? { placeFrom: 'claude' as const } : {}),
    });
  });
  return out;
}

function readSteps(raw: unknown[], problems: Problems): RouteStep[] {
  const out: RouteStep[] = [];
  raw.forEach((value, i) => {
    const label = `Step ${i + 1}`;
    if (!isBag(value)) return problems.add(`${label} is not an object.`);
    const { stepId, stopId, itemId, slotPositions, sourceDescription, dropChance } = value;
    const { warnings, prerequisite, isOwned } = value;
    if (typeof stepId !== 'string' || typeof stopId !== 'string') {
      return problems.add(`${label} needs text stepId and stopId.`);
    }
    if (!isInt(itemId)) return problems.add(`${label} has no whole-number itemId.`);
    if (!isStringList(slotPositions) || slotPositions.length === 0) {
      return problems.add(`${label} needs a list of slot positions.`);
    }
    if (typeof sourceDescription !== 'string') {
      return problems.add(`${label} has no text sourceDescription.`);
    }
    if (dropChance !== undefined && dropChance !== null && typeof dropChance !== 'number') {
      return problems.add(`${label} has a dropChance that is not a number.`);
    }
    if (!isStringList(warnings)) return problems.add(`${label} needs a list of warnings.`);
    if (prerequisite !== undefined && prerequisite !== null && typeof prerequisite !== 'string') {
      return problems.add(`${label} has a prerequisite that is not text.`);
    }
    if (typeof isOwned !== 'boolean') return problems.add(`${label} has no true or false isOwned.`);
    out.push({
      stepId,
      stopId,
      itemId,
      slotPositions: [...slotPositions],
      sourceDescription,
      dropChance: dropChance ?? null,
      warnings: [...warnings],
      prerequisite: prerequisite ?? null,
      isOwned,
    });
  });
  return out;
}

function readLists(raw: unknown[], problems: Problems): ListEntry[] {
  const out: ListEntry[] = [];
  raw.forEach((value, i) => {
    const label = `List entry ${i + 1}`;
    if (!isBag(value)) return problems.add(`${label} is not an object.`);
    const { entryId, listName, itemId, slotPositions, reason } = value;
    if (typeof entryId !== 'string') return problems.add(`${label} has no text entryId.`);
    if (typeof listName !== 'string' || !LIST_NAMES.has(listName)) {
      return problems.add(`${label} is in a list that is not one of the three.`);
    }
    if (!isInt(itemId)) return problems.add(`${label} has no whole-number itemId.`);
    if (!isStringList(slotPositions) || slotPositions.length === 0) {
      return problems.add(`${label} needs a list of slot positions.`);
    }
    if (typeof reason !== 'string') return problems.add(`${label} has no text reason.`);
    out.push({
      entryId,
      listName: listName as ListName,
      itemId,
      slotPositions: [...slotPositions],
      reason,
    });
  });
  return out;
}

function readCounts(value: unknown, problems: Problems): RouteCounts | null {
  if (!isBag(value)) {
    problems.add('The counts are missing.');
    return null;
  }
  const names = [
    'imported',
    'inStops',
    'notFound',
    'craftedAuction',
    'noUsableSource',
    'owned',
    'routable',
  ];
  for (const name of names) {
    if (!isCount(value[name])) {
      problems.add(`The count ${name} is not a whole number from 0 up.`);
      return null;
    }
  }
  return {
    imported: value.imported as number,
    inStops: value.inStops as number,
    notFound: value.notFound as number,
    craftedAuction: value.craftedAuction as number,
    noUsableSource: value.noUsableSource as number,
    owned: value.owned as number,
    routable: value.routable as number,
  };
}

function repeated(ids: readonly string[]): string | undefined {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) return id;
    seen.add(id);
  }
  return undefined;
}

function checkStructure(
  stops: Stop[],
  steps: RouteStep[],
  lists: ListEntry[],
  problems: Problems,
): void {
  const orders = stops.map((s) => s.order).sort((a, b) => a - b);
  if (orders.some((o, i) => o !== i + 1))
    problems.add('The stop orders do not run 1 to n with no gaps.');
  for (const [what, ids] of [
    ['stopId', stops.map((s) => s.stopId)],
    ['stepId', steps.map((s) => s.stepId)],
    ['entryId', lists.map((l) => l.entryId)],
  ] as const) {
    const dup = repeated(ids);
    if (dup !== undefined) problems.add(`The ${what} "${dup}" is used more than once.`);
  }
  const stopIds = new Set(stops.map((s) => s.stopId));
  for (const step of steps) {
    if (!stopIds.has(step.stopId))
      problems.add(`Step ${step.stepId} names a stop that does not exist.`);
  }
}

function checkCoverage(
  steps: RouteStep[],
  lists: ListEntry[],
  counts: RouteCounts,
  gearSlots: readonly GearSlot[],
  problems: Problems,
): void {
  const slotsIn = (rows: ReadonlyArray<{ slotPositions: string[] }>): number =>
    rows.reduce((n, r) => n + r.slotPositions.length, 0);
  const inList = (name: ListName): number => slotsIn(lists.filter((l) => l.listName === name));
  const inStops = slotsIn(steps);
  const ownedSlots = slotsIn(steps.filter((s) => s.isOwned));

  if (counts.imported !== gearSlots.length)
    problems.add('The imported count is not the number of gear slots.');
  if (
    counts.inStops + counts.craftedAuction + counts.noUsableSource + counts.notFound !==
    counts.imported
  ) {
    problems.add('The counts do not add up to the imported count.');
  }
  const mismatch =
    counts.inStops !== inStops ||
    counts.routable !== inStops ||
    counts.owned !== ownedSlots ||
    counts.craftedAuction !== inList('crafted-auction') ||
    counts.noUsableSource !== inList('no-usable-source') ||
    counts.notFound !== inList('not-found');
  if (mismatch) problems.add('The counts do not match the steps and lists.');

  const seen = new Map<string, number>();
  for (const row of [...steps, ...lists]) {
    for (const p of row.slotPositions) seen.set(p, (seen.get(p) ?? 0) + 1);
  }
  for (const [position, times] of seen) {
    if (times > 1) problems.add(`The slot ${position} appears ${times} times.`);
  }
  for (const slot of gearSlots) {
    if (!seen.has(slot.slotPosition)) problems.add(`The slot ${slot.slotPosition} is missing.`);
  }
  const known = new Set(gearSlots.map((s) => s.slotPosition));
  for (const position of seen.keys()) {
    if (!known.has(position)) problems.add(`The slot ${position} is not one of the gear slots.`);
  }
}

/** BR6.1: ok only for a well-formed Route that covers every gear slot exactly once. */
export function checkRoute(input: {
  candidate: unknown;
  gearSlots: readonly GearSlot[];
}): CheckResult {
  const problems = new Problems();
  try {
    const { candidate, gearSlots } = input;
    if (!isBag(candidate)) {
      problems.add('The route is not an object.');
      return { ok: false, route: null, problems: problems.list };
    }
    const { routeId, stops: rawStops, steps: rawSteps, lists: rawLists } = candidate;
    if (typeof routeId !== 'string') problems.add('The route has no text routeId.');
    for (const [name, value] of [
      ['stops', rawStops],
      ['steps', rawSteps],
      ['lists', rawLists],
    ] as const) {
      if (!Array.isArray(value)) problems.add(`The route has no ${name} list.`);
      else if (value.length > CHECK_LIMIT) {
        problems.add(`The route is too large: more than ${CHECK_LIMIT} ${name}.`);
      }
    }
    const counts = readCounts(candidate.counts, problems);
    if (problems.any) return { ok: false, route: null, problems: problems.list };

    const stops = readStops(rawStops as unknown[], problems);
    const steps = readSteps(rawSteps as unknown[], problems);
    const lists = readLists(rawLists as unknown[], problems);
    if (problems.any || counts === null) return { ok: false, route: null, problems: problems.list };

    checkStructure(stops, steps, lists, problems);
    checkCoverage(steps, lists, counts, gearSlots, problems);
    if (problems.any) return { ok: false, route: null, problems: problems.list };
    return {
      ok: true,
      route: { routeId: routeId as string, stops, steps, lists, counts },
      problems: [],
    };
  } catch {
    return { ok: false, route: null, problems: ['The route could not be read.'] };
  }
}
