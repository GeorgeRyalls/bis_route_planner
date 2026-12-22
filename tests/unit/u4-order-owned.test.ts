import { describe, expect, it } from 'vitest';
import { countChanges, orderStops, type OrderNode } from '../../src/shared/planner/order.js';
import { checkRoute, planRoute } from '../../src/shared/routePlanner.js';
import type { LookupOutcome, OwnedSet, Route } from '../../src/shared/types.js';
import {
  EK,
  KAL,
  dungeonA,
  dungeonB,
  fresh,
  raidC,
  slotsFor,
  src,
} from '../fixtures/planner/items.js';
import { randomGear } from '../helpers/plannerGen.js';

const none: OwnedSet = { itemIds: [] };

function run(outcomes: LookupOutcome[], owned: OwnedSet = none): Route {
  return planRoute({
    gearSlots: slotsFor(outcomes.map((o) => o.itemId)),
    outcomes,
    owned,
  });
}

const placeNames = (route: Route): string[] => route.stops.map((s) => s.placeName);
const stepFor = (route: Route, itemId: number) => route.steps.find((s) => s.itemId === itemId);

describe('order (BR3.1)', () => {
  it('keeps each continent and each zone together, in a fixed order', () => {
    const route = run([fresh(1, [dungeonA()]), fresh(2, [dungeonB()]), fresh(3, [raidC()])]);
    // Eastern Kingdoms has two steps so it goes first; zones inside by name.
    expect(placeNames(route)).toEqual(['Molten Core', 'Deadmines', 'Wailing Caverns']);
    expect(route.stops.map((s) => s.order)).toEqual([1, 2, 3]);
  });

  it('puts Unknown zones and continents last at each layer', () => {
    const route = run([
      fresh(1, [dungeonA()]),
      fresh(2, [src('quest', 'Wanderer', { continent: EK })]),
      fresh(3, [src('dungeon', 'Nowhere')]),
    ]);
    expect(placeNames(route)).toEqual(['Deadmines', 'Wanderer', 'Nowhere']);
  });

  it('orders ties by step count, then name, then lowest item id', () => {
    const route = run([
      fresh(4, [src('dungeon', 'Gamma')]),
      fresh(5, [src('dungeon', 'Beta')]),
      fresh(6, [src('dungeon', 'Alpha')]),
      fresh(7, [src('dungeon', 'Beta')]),
      fresh(9, [src('dungeon', 'X')]),
      fresh(8, [src('raid', 'X')]),
    ]);
    expect(route.stops.map((s) => `${s.stopKind}:${s.placeName}`)).toEqual([
      'dungeon:Beta',
      'dungeon:Alpha',
      'dungeon:Gamma',
      'raid:X',
      'dungeon:X',
    ]);
  });

  it('does not count an Unknown zone or continent as a change', () => {
    const node = (zone: string, continent: string): OrderNode => ({
      key: zone + continent,
      placeName: zone,
      zone,
      continent,
      stepCount: 1,
      minItemId: 1,
    });
    const ordered = [node('Westfall', EK), node('Unknown', 'Unknown'), node('Westfall', EK)];
    expect(countChanges(ordered)).toEqual({ continent: 0, zone: 0 });
    expect(countChanges([node('A', EK), node('B', KAL)])).toEqual({ continent: 1, zone: 1 });
    expect(orderStops([])).toEqual([]);
  });
});

describe('prerequisites and warnings (BR3.2, BR3.3)', () => {
  const quest = (name: string, prerequisite: string | null) => src('quest', name, { prerequisite });

  it('moves a prerequisite stop before the stop that needs it', () => {
    const route = run([
      fresh(1, [quest('Alpha', 'zeta')]),
      fresh(2, [src('dungeon', 'Zeta', { lockout: 'x' })]),
    ]);
    expect(placeNames(route)).toEqual(['Zeta', 'Alpha']);
    expect(stepFor(route, 1)?.warnings).toEqual([]);
  });

  it('follows a chain of prerequisites', () => {
    const route = run([
      fresh(1, [quest('Alpha', 'Beta')]),
      fresh(2, [quest('Beta', 'Gamma')]),
      fresh(3, [src('dungeon', 'Gamma', { lockout: 'x' })]),
    ]);
    expect(placeNames(route)).toEqual(['Gamma', 'Beta', 'Alpha']);
  });

  it('warns and keeps the order on a prerequisite loop', () => {
    const route = run([fresh(1, [quest('Alpha', 'Beta')]), fresh(2, [quest('Beta', 'Alpha')])]);
    expect(placeNames(route)).toEqual(['Alpha', 'Beta']);
    expect(stepFor(route, 1)?.warnings).toContain('Prerequisite could not be placed');
    expect(stepFor(route, 2)?.warnings).toContain('Prerequisite could not be placed');
  });

  it('warns when the prerequisite text matches no stop', () => {
    const route = run([fresh(1, [quest('Alpha', 'Nowhere Keep')])]);
    expect(stepFor(route, 1)?.warnings).toEqual(['Prerequisite could not be placed']);
    expect(route.stops).toHaveLength(1);
  });

  it('warns about missing lockout and missing prerequisite, and joins stop lockouts', () => {
    const route = run([
      fresh(1, [dungeonA({ lockout: 'Weekly' })]),
      fresh(2, [dungeonA({ lockout: '1 hour' })]),
      fresh(3, [dungeonA({ lockout: 'Weekly' })]),
      fresh(4, [src('dungeon', 'Bare')]),
      fresh(5, [src('quest', 'Plain')]),
      fresh(6, [src('vendor', 'Shop')]),
    ]);
    expect(route.stops.find((s) => s.placeName === 'Deadmines')?.lockout).toBe('Weekly; 1 hour');
    expect(stepFor(route, 4)?.warnings).toEqual(['Lockout not known']);
    expect(stepFor(route, 5)?.warnings).toEqual(['Prerequisite not known']);
    expect(stepFor(route, 6)?.warnings).toEqual([]);
    expect(stepFor(route, 1)?.warnings).toEqual([]);
  });
});

describe('owned items (BR4.1)', () => {
  it('skips an owned item in the search and shows it as owned in a done stop after the rest', () => {
    const route = run([fresh(1, [dungeonA()]), fresh(2, [dungeonB()])], { itemIds: [2] });
    expect(placeNames(route)).toEqual(['Deadmines', 'Wailing Caverns']);
    expect(route.stops.map((s) => s.isDone)).toEqual([false, true]);
    expect(stepFor(route, 2)?.isOwned).toBe(true);
    expect(route.counts).toMatchObject({ owned: 1, routable: 2 });
  });

  it('keeps an owned item in a chosen stop that satisfies one of its sources', () => {
    const route = run([fresh(1, [dungeonA()]), fresh(2, [dungeonB(), dungeonA()])], {
      itemIds: [2],
    });
    expect(route.stops).toHaveLength(1);
    expect(stepFor(route, 2)).toMatchObject({ isOwned: true, stopId: stepFor(route, 1)?.stopId });
    expect(route.stops[0]?.isDone).toBe(false);
  });

  it('puts done stops after the others even when they have more steps', () => {
    const route = run([fresh(1, [dungeonA()]), fresh(2, [dungeonB()]), fresh(3, [dungeonB()])], {
      itemIds: [2, 3],
    });
    expect(placeNames(route)).toEqual(['Deadmines', 'Wailing Caverns']);
  });

  it('marks every stop done when everything is owned', () => {
    const route = run([fresh(1, [dungeonA()]), fresh(2, [dungeonB()])], { itemIds: [1, 2] });
    expect(route.stops.every((s) => s.isDone)).toBe(true);
    expect(route.counts.owned).toBe(route.counts.routable);
  });
});

describe('the route (BR1.1, BR5.1)', () => {
  it('gives an empty route with zero counts for no gear', () => {
    const route = planRoute({ gearSlots: [], outcomes: [], owned: none });
    expect(route.stops).toEqual([]);
    expect(route.counts).toEqual({
      imported: 0,
      inStops: 0,
      notFound: 0,
      craftedAuction: 0,
      noUsableSource: 0,
      owned: 0,
      routable: 0,
    });
  });

  it('gives the same route and ids for the same input, and another id for another input', () => {
    const outcomes = [fresh(1, [dungeonA()]), fresh(2, [dungeonB()])];
    const a = run(outcomes);
    const b = run(outcomes);
    expect(a).toEqual(b);
    expect(a.routeId).toMatch(/^route-[0-9a-f]{8}$/);
    expect(run(outcomes, { itemIds: [1] }).routeId).not.toBe(a.routeId);
    expect(a.steps[0]?.stepId).toBe('step-1');
  });

  it('keeps stop ids apart for a zone stop and an unknown-zone stop with the same name', () => {
    const route = run([
      fresh(1, [src('quest', 'Westfall', { zone: 'Westfall', continent: EK })]),
      fresh(2, [src('quest', 'Westfall')]),
    ]);
    expect(route.stops).toHaveLength(2);
    expect(new Set(route.stops.map((s) => s.stopId)).size).toBe(2);
  });

  it('keeps the counts adding up and every slot once on 200 seeded random inputs', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const gear = randomGear(seed, 3 + (seed % 12));
      const route = planRoute(gear);
      const c = route.counts;
      expect(c.inStops + c.craftedAuction + c.noUsableSource + c.notFound, `seed ${seed}`).toBe(
        c.imported,
      );
      expect(planRoute(gear), `seed ${seed}`).toEqual(route);
      const check = checkRoute({ candidate: route, gearSlots: gear.gearSlots });
      expect(check.problems, `seed ${seed}`).toEqual([]);
      expect(check.ok).toBe(true);
    }
  });
});
