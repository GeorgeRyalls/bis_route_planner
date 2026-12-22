import { describe, expect, it } from 'vitest';
import { checkRoute, planRoute } from '../../src/shared/routePlanner.js';
import type { GearSlot, Route } from '../../src/shared/types.js';
import { dungeonA, dungeonB, fresh, notFound, slotsFor } from '../fixtures/planner/items.js';

const gearSlots: GearSlot[] = slotsFor([1, 2, 3]);
const good = (): Route =>
  planRoute({
    gearSlots,
    outcomes: [fresh(1, [dungeonA()]), fresh(2, [dungeonB()]), notFound(3)],
    owned: { itemIds: [] },
  });
// A deep copy that tests may damage.
const copy = (): Record<string, unknown> =>
  JSON.parse(JSON.stringify(good())) as Record<string, unknown>;
const run = (candidate: unknown) => checkRoute({ candidate, gearSlots });

describe('checkRoute (BR6.1, SD3)', () => {
  it('accepts a good route and returns it', () => {
    const result = run(good());
    expect(result).toEqual({ ok: true, route: good(), problems: [] });
  });

  it.each([
    ['null', null],
    ['a string', 'route'],
    ['a number', 42],
    ['an array', []],
  ])('rejects %s with a plain problem and a null route', (_name, value) => {
    const result = run(value);
    expect(result.ok).toBe(false);
    expect(result.route).toBeNull();
    expect(result.problems.length).toBeGreaterThan(0);
  });

  it('rejects wrong field types', () => {
    const bad = copy();
    bad.routeId = 5;
    bad.stops = 'none';
    bad.counts = { imported: 'three' };
    const result = run(bad);
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toMatch(/routeId/);
    expect(result.problems.join(' ')).toMatch(/stops/);
  });

  it('rejects wrong field types inside a stop, a step and a list entry', () => {
    const a = copy();
    ((a.stops as Array<Record<string, unknown>>)[0] as Record<string, unknown>).order = 'one';
    expect(run(a).ok).toBe(false);
    const b = copy();
    ((b.steps as Array<Record<string, unknown>>)[0] as Record<string, unknown>).slotPositions = [];
    expect(run(b).ok).toBe(false);
    const c = copy();
    ((c.lists as Array<Record<string, unknown>>)[0] as Record<string, unknown>).listName = 'other';
    expect(run(c).problems.join(' ')).toMatch(/not one of the three/);
  });

  it('does not throw on a cyclic object or a throwing getter', () => {
    const cyclic: Record<string, unknown> = copy();
    cyclic.self = cyclic;
    expect(run(cyclic).ok).toBe(true);
    const trap = {
      get routeId(): string {
        throw new Error('boom');
      },
    };
    const result = run(trap);
    expect(result.ok).toBe(false);
    expect(result.problems).toEqual(['The route could not be read.']);
  });

  it('answers too large for 5,000 steps without reading them', () => {
    const big = copy();
    big.steps = Array.from({ length: 5000 }, () => ({}));
    const result = run(big);
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toMatch(/too large/);
  });

  it('rejects stop orders with gaps, and a repeated id', () => {
    const gap = copy();
    ((gap.stops as Array<Record<string, unknown>>)[1] as Record<string, unknown>).order = 5;
    expect(run(gap).problems.join(' ')).toMatch(/1 to n/);
    const dup = copy();
    const steps = dup.steps as Array<Record<string, unknown>>;
    (steps[1] as Record<string, unknown>).stepId = (steps[0] as Record<string, unknown>).stepId;
    expect(run(dup).problems.join(' ')).toMatch(/stepId/);
  });

  it('rejects a step that names no stop', () => {
    const bad = copy();
    ((bad.steps as Array<Record<string, unknown>>)[0] as Record<string, unknown>).stopId = 'ghost';
    expect(run(bad).problems.join(' ')).toMatch(/does not exist/);
  });

  it('rejects counts that do not add up or do not match', () => {
    const bad = copy();
    (bad.counts as Record<string, number>).inStops = 9;
    const result = run(bad);
    expect(result.problems.join(' ')).toMatch(/add up/);
    const off = copy();
    (off.counts as Record<string, number>).owned = 1;
    expect(run(off).problems.join(' ')).toMatch(/match the steps and lists/);
  });

  it('rejects a missing slot and a repeated slot', () => {
    const missing = copy();
    (missing.lists as unknown[]).length = 0;
    expect(run(missing).problems.join(' ')).toMatch(/Slot 3 is missing/);
    const twice = copy();
    const steps = twice.steps as Array<Record<string, unknown>>;
    (steps[1] as Record<string, unknown>).slotPositions = ['Slot 1'];
    expect(run(twice).problems.join(' ')).toMatch(/appears 2 times/);
  });
});
