// U7 ClaudeRoute (R8 to R10, R13, R15, PD4): checks Claude's envelope against the snapshot taken
// at "Send to Claude", builds the full route from it, and runs checkRoute (U4) as the final check.
// Single passes over at most 100 stops with lookup maps by slot position and place name.

import { checkRoute } from '../planner/checkRoute.js';
import type {
  ClaudeEnvelope,
  ClaudeRequest,
  ClaudeRequestSource,
  GearSlot,
  Route,
  RouteStep,
  Stop,
  StopKind,
} from '../types.js';

/** At most this many problems are given back for the page to show (R12). */
export const MAX_SHOWN_PROBLEMS = 5;

/** R15: what Claude's answer is checked and built against. */
export interface ClaudeSnapshot {
  /** The request that was shown and sent. */
  request: ClaudeRequest;
  /** The plain route on the page at Send: its steps, side lists and counts. */
  plainRoute: Route;
  gearSlots: readonly GearSlot[];
}

export type ClaudeBuild = { ok: true; route: Route } | { ok: false; problems: string[] };

/** R8: place names match ignoring case and spaces at either end. */
export function placeKey(text: string): string {
  return text.trim().toLowerCase();
}

function stopKindOf(source: ClaudeRequestSource): StopKind {
  if (source.kind === 'raid') return 'raid';
  return source.kind === 'dungeon' ? 'dungeon' : 'zone';
}

function present(text: string | null): string | null {
  return text !== null && text.trim() !== '' ? text : null;
}

function slotsIn(rows: ReadonlyArray<{ slotPositions: string[] }>): number {
  return rows.reduce((n, r) => n + r.slotPositions.length, 0);
}

/**
 * R13: marks steps owned from the current ticks, sets each stop's `isDone` (every step there
 * owned) and `counts.owned`. Nothing is re-planned; the order and stops stay as they are.
 */
export function applyOwned(route: Route, owned: Iterable<number>): Route {
  const ids = new Set(owned);
  const steps = route.steps.map((s) => ({ ...s, isOwned: ids.has(s.itemId) }));
  const stops = route.stops.map((stop) => {
    const inStop = steps.filter((s) => s.stopId === stop.stopId);
    return { ...stop, isDone: inStop.length > 0 && inStop.every((s) => s.isOwned) };
  });
  return {
    ...route,
    stops,
    steps,
    counts: { ...route.counts, owned: slotsIn(steps.filter((s) => s.isOwned)) },
  };
}

/** R9: every routable slot position in exactly one stop; one step's positions together. */
function placeSlots(
  envelope: ClaudeEnvelope,
  steps: readonly RouteStep[],
  problems: string[],
): Map<string, number> {
  const stepOfPosition = new Map<string, RouteStep>();
  for (const step of steps) for (const p of step.slotPositions) stepOfPosition.set(p, step);

  const stopOfPosition = new Map<string, number>();
  envelope.stops.forEach((stop, i) => {
    for (const position of stop.slotPositions) {
      if (!stepOfPosition.has(position)) {
        problems.push(`The slot "${position}" is not one of the route's slots.`);
      } else if (stopOfPosition.has(position)) {
        problems.push(`The slot "${position}" is in more than one stop.`);
      } else {
        stopOfPosition.set(position, i);
      }
    }
  });

  // Each step gets the stop its first placed position is in.
  const stopOfStep = new Map<string, number>();
  for (const step of steps) {
    const at = new Set<number>();
    for (const p of step.slotPositions) {
      const i = stopOfPosition.get(p);
      if (i === undefined) problems.push(`The slot "${p}" is in no stop.`);
      else at.add(i);
    }
    if (at.size > 1) {
      problems.push(
        `The slots ${step.slotPositions.map((p) => `"${p}"`).join(' and ')} hold one item and must be at the same stop.`,
      );
    }
    const first = [...at][0];
    if (first !== undefined) stopOfStep.set(step.stepId, first);
  }
  return stopOfStep;
}

/**
 * R8: each stop's place is one of the sources of every item placed there, and each place is used
 * once. Gives, per stop, the matching source of its first item in the snapshot's step order.
 */
function matchPlaces(
  envelope: ClaudeEnvelope,
  steps: readonly RouteStep[],
  stopOfStep: ReadonlyMap<string, number>,
  sourcesOf: ReadonlyMap<number, readonly ClaudeRequestSource[]>,
  names: ReadonlyMap<number, string>,
  problems: string[],
): Map<number, ClaudeRequestSource> {
  const known = new Set<string>();
  for (const sources of sourcesOf.values())
    for (const s of sources) known.add(placeKey(s.placeName));

  const used = new Set<string>();
  const unknownStops = new Set<number>();
  envelope.stops.forEach((stop, i) => {
    const key = placeKey(stop.placeName);
    if (!known.has(key)) {
      problems.push(`"${stop.placeName}" is not a place listed for any item.`);
      unknownStops.add(i);
    } else if (used.has(key)) {
      problems.push(`The place "${stop.placeName}" is used for more than one stop.`);
    }
    used.add(key);
  });

  const sourceOfStop = new Map<number, ClaudeRequestSource>();
  for (const step of steps) {
    const i = stopOfStep.get(step.stepId);
    if (i === undefined || unknownStops.has(i)) continue;
    const stop = envelope.stops[i];
    if (stop === undefined) continue;
    const key = placeKey(stop.placeName);
    const source = (sourcesOf.get(step.itemId) ?? []).find((s) => placeKey(s.placeName) === key);
    if (source === undefined) {
      const name = names.get(step.itemId) ?? `Item ${step.itemId}`;
      problems.push(`${name} cannot be got at "${stop.placeName}".`);
    } else if (!sourceOfStop.has(i)) {
      sourceOfStop.set(i, source);
    }
  }
  return sourceOfStop;
}

/**
 * R10: builds the full route from the envelope and the snapshot, with owned marks from the
 * current ticks, then runs checkRoute. Gives the route, or at most five problems.
 */
export function buildClaudeRoute(input: {
  envelope: ClaudeEnvelope;
  snapshot: ClaudeSnapshot;
  owned: Iterable<number>;
}): ClaudeBuild {
  const { envelope, snapshot } = input;
  const plain = snapshot.plainRoute;
  const problems: string[] = [];
  const fail = (): ClaudeBuild => ({ ok: false, problems: problems.slice(0, MAX_SHOWN_PROBLEMS) });

  const sourcesOf = new Map(snapshot.request.items.map((i) => [i.itemId, i.sources] as const));
  const names = new Map(snapshot.request.slots.map((s) => [s.itemId, s.name] as const));

  const stopOfStep = placeSlots(envelope, plain.steps, problems);
  const sourceOfStop = matchPlaces(envelope, plain.steps, stopOfStep, sourcesOf, names, problems);
  if (problems.length > 0) return fail();

  const stops: Stop[] = [];
  const steps: RouteStep[] = [];
  envelope.stops.forEach((proposed, i) => {
    const source = sourceOfStop.get(i);
    if (source === undefined) return; // every stop holds at least one step (checked above)
    const stopId = `claude-${stops.length + 1}`;
    stops.push({
      stopId,
      order: stops.length + 1,
      stopKind: stopKindOf(source),
      placeName: source.placeName,
      zone: proposed.zone.trim(),
      continent: proposed.continent.trim(),
      lockout: present(source.lockout),
      isDone: false,
      placeFrom: 'claude',
    });
    for (const step of plain.steps) {
      if (stopOfStep.get(step.stepId) !== i) continue;
      steps.push({
        ...step,
        stopId,
        slotPositions: [...step.slotPositions],
        warnings: [...step.warnings],
      });
    }
  });

  const candidate = applyOwned(
    {
      routeId: `claude-${plain.routeId}`,
      stops,
      steps,
      lists: plain.lists.map((l) => ({ ...l, slotPositions: [...l.slotPositions] })),
      counts: { ...plain.counts },
    },
    input.owned,
  );
  const checked = checkRoute({ candidate, gearSlots: snapshot.gearSlots });
  if (!checked.ok || checked.route === null) {
    problems.push(...checked.problems);
    return fail();
  }
  return { ok: true, route: checked.route };
}
