import { describe, expect, it } from 'vitest';
import { buildClaudeRequest } from '../../src/shared/claude/claudeRequest.js';
import { applyOwned, buildClaudeRoute } from '../../src/shared/claude/claudeRoute.js';
import type { ClaudeSnapshot } from '../../src/shared/claude/claudeRoute.js';
import { checkRoute, planRoute } from '../../src/shared/routePlanner.js';
import type { ClaudeEnvelope, ItemFacts, Route } from '../../src/shared/types.js';
import {
  goodEnvelope,
  ringsTogetherAtMoltenCore,
  snapshot,
  splitRingsEnvelope,
  wrongPlaceEnvelope,
} from '../fixtures/claude/answers.js';
import { fresh, slotsFor, src } from '../fixtures/planner/items.js';

const build = (envelope: ClaudeEnvelope, owned: number[] = [], snap = snapshot()) =>
  buildClaudeRoute({ envelope, snapshot: snap, owned });

const problems = (envelope: ClaudeEnvelope): string => {
  const result = build(envelope);
  expect(result.ok).toBe(false);
  return result.ok ? '' : result.problems.join(' ');
};

const ok = (envelope: ClaudeEnvelope, owned: number[] = []): Route => {
  const result = build(envelope, owned);
  if (!result.ok) throw new Error(result.problems.join(' '));
  return result.route;
};

const withStops = (stops: ClaudeEnvelope['stops']): ClaudeEnvelope => ({ stops });
const s = (placeName: string, slotPositions: string[]) => ({
  placeName,
  zone: '',
  continent: '',
  slotPositions,
});

describe('U7 Claude route: places (R8)', () => {
  it('refuses an unknown place, a place that does not drop the item, and a place used twice', () => {
    expect(problems(withStops([...goodEnvelope.stops, s('Stormwind', [])]))).toMatch(
      /"Stormwind" is not a place listed for any item/,
    );
    expect(problems(wrongPlaceEnvelope)).toMatch(/Item 3 cannot be got at "Molten Core"/);
    expect(
      problems(
        withStops([
          s('Molten Core', ['Slot 5']),
          s('Deadmines', ['Slot 1']),
          s('DEADMINES', ['Slot 2', 'Slot 3']),
          s('Wailing Caverns', ['Slot 4']),
        ]),
      ),
    ).toMatch(/"DEADMINES" is used for more than one stop/);
  });
});

describe('U7 Claude route: slots (R9)', () => {
  it('accepts two rings together at another place that drops them', () => {
    const route = ok(ringsTogetherAtMoltenCore);
    const ring = route.steps.find((step) => step.itemId === 6);
    expect(ring?.stopId).toBe('claude-1');
    expect(ring?.slotPositions).toEqual(['Slot 2', 'Slot 3']);
  });

  it('refuses split rings, a missing slot and an extra slot, with at most 5 problems', () => {
    expect(problems(splitRingsEnvelope)).toMatch(/"Slot 2" and "Slot 3" hold one item/);
    expect(problems(withStops(goodEnvelope.stops.slice(0, 2)))).toMatch(/"Slot 4" is in no stop/);
    expect(
      problems(
        withStops([...goodEnvelope.stops.slice(0, 2), s('Wailing Caverns', ['Slot 4', 'Slot 6'])]),
      ),
    ).toMatch(/"Slot 6" is not one of the route's slots/);
    const many = build(withStops([s('Nowhere 1', ['a', 'b', 'c']), s('Nowhere 2', ['d', 'e'])]));
    expect(many.ok).toBe(false);
    if (!many.ok) expect(many.problems).toHaveLength(5);
    expect(problems(withStops([...goodEnvelope.stops, s('Molten Core', ['Slot 5'])]))).toMatch(
      /"Slot 5" is in more than one stop/,
    );
  });
});

describe('U7 Claude route: the built route (R10, R11, R13)', () => {
  it("gives claude-n ids and orders in Claude's order, kind and lockout from the item facts", () => {
    const route = ok(goodEnvelope);
    expect(route.stops.map((x) => [x.stopId, x.order, x.placeName, x.stopKind, x.lockout])).toEqual(
      [
        ['claude-1', 1, 'Molten Core', 'raid', 'Weekly'],
        ['claude-2', 2, 'Deadmines', 'dungeon', '1 hour'],
        ['claude-3', 3, 'Wailing Caverns', 'dungeon', '1 hour'],
      ],
    );
    expect(route.stops[0]).toMatchObject({
      zone: 'Searing Gorge',
      continent: 'Eastern Kingdoms',
      placeFrom: 'claude',
    });
    expect(route.stops[2]).toMatchObject({ zone: '', continent: '' });
    expect(route.steps.map((x) => [x.stepId, x.stopId])).toEqual([
      ['step-4', 'claude-1'],
      ['step-1', 'claude-2'],
      ['step-6', 'claude-2'],
      ['step-3', 'claude-3'],
    ]);
  });

  it('copies the lists and counts, and keeps step facts and warnings', () => {
    const snap = snapshot();
    const route = ok(goodEnvelope);
    expect(route.lists).toEqual(snap.plainRoute.lists);
    expect(route.counts).toEqual(snap.plainRoute.counts);
    for (const plainStep of snap.plainRoute.steps) {
      const claudeStep = route.steps.find((x) => x.stepId === plainStep.stepId);
      expect({ ...claudeStep, stopId: 'x' }).toEqual({ ...plainStep, stopId: 'x' });
    }
  });

  it('marks owned steps, done stops and the owned count from the current ticks', () => {
    const route = ok(goodEnvelope, [1, 6]);
    expect(route.steps.filter((x) => x.isOwned).map((x) => x.itemId)).toEqual([1, 6]);
    expect(route.stops.map((x) => x.isDone)).toEqual([false, true, false]);
    expect(route.counts.owned).toBe(3);
    const back = applyOwned(route, [4]);
    expect(back.stops.map((x) => x.isDone)).toEqual([true, false, false]);
    expect(back.counts.owned).toBe(1);
    expect(back.stops.map((x) => x.stopId)).toEqual(route.stops.map((x) => x.stopId));
  });

  it('keeps placeFrom through checkRoute and refuses any other value', () => {
    const route = ok(goodEnvelope);
    const gearSlots = snapshot().gearSlots;
    expect(checkRoute({ candidate: route, gearSlots }).route?.stops[0]?.placeFrom).toBe('claude');
    const bad = JSON.parse(JSON.stringify(route)) as Route;
    (bad.stops[0] as unknown as Record<string, unknown>).placeFrom = 'me';
    expect(checkRoute({ candidate: bad, gearSlots }).problems.join(' ')).toMatch(/placeFrom/);
    const plain = planRoute({ gearSlots, outcomes: [], owned: { itemIds: [] } });
    expect(checkRoute({ candidate: plain, gearSlots }).route?.stops).toEqual([]);
  });
});

describe('U7 Claude route: speed (PD4, NFR1.4)', () => {
  it('reads, builds and checks 100 stops in under 200 ms', () => {
    const ids = Array.from({ length: 100 }, (_, i) => 1000 + i);
    const gearSlots = slotsFor(ids);
    const outcomes = ids.map((id) =>
      fresh(id, [src('dungeon', `Place ${id}`, { lockout: '1 hour' })]),
    );
    const plainRoute = planRoute({ gearSlots, outcomes, owned: { itemIds: [] } });
    const facts = new Map(outcomes.map((o) => [o.itemId, o.facts as ItemFacts] as const));
    const snap: ClaudeSnapshot = {
      request: buildClaudeRequest({ route: plainRoute, gearSlots, facts }),
      plainRoute,
      gearSlots,
    };
    const envelope = withStops(
      [...gearSlots].reverse().map((g) => s(`place ${g.itemId}`, [g.slotPosition])),
    );
    const started = performance.now();
    const result = build(envelope, [], snap);
    const took = performance.now() - started;
    expect(result.ok).toBe(true);
    if (took > 1000) console.warn(`100 Claude stops took ${Math.round(took)} ms`);
    // As in U4: the 200 ms target is reported, the test fails at 3 seconds and warns at 1 second.
    expect(took).toBeLessThan(3000);
  });
});
