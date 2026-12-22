// @vitest-environment happy-dom
// U5 stop heading (Workflow 1 steps 7 and 10; PD5, PD6, SD7, SD8; FR4.10, FR4.11, AC4.1.5,
// AC4.1.6): inside a dungeon box a boss reads "1. Boss" and a zone stop "2. Quest or vendor";
// outside a box every stop keeps the first heading (kind word, name, zone and area). Since
// 2026-12-22 the dungeon, its kind and its area are in the box's header, not in each boss heading.
import { beforeEach, describe, expect, it } from 'vitest';
import type { Route, Stop } from '../../src/shared/types.js';
import { ZONE_IN_GROUP_TEXT, renderRouteList, stopHeading } from '../../src/web/routeList.js';
import type { RouteListEvents } from '../../src/web/routeList.js';

const stopOf = (over: Partial<Stop> = {}): Stop => ({
  stopId: 'stop-1',
  order: 1,
  stopKind: 'dungeon',
  placeName: 'Ramstein the Gorger',
  zone: 'Stratholme',
  continent: 'Eastern Plaguelands',
  lockout: null,
  isDone: false,
  ...over,
});

const textOf = (stop: Stop, inGroup = false): string =>
  stopHeading(stop, inGroup)
    .map((p) => p.text)
    .join(' ');

const events: RouteListEvents = {
  tick: () => undefined,
  toggleStop: () => undefined,
  retry: () => undefined,
  pasteAgain: () => undefined,
};

function drawOne(stop: Stop): HTMLElement {
  const area = document.createElement('div');
  document.body.appendChild(area);
  const route: Route = {
    routeId: 'r',
    stops: [stop],
    steps: [],
    lists: [],
    counts: {
      imported: 1,
      inStops: 1,
      notFound: 0,
      craftedAuction: 0,
      noUsableSource: 0,
      owned: 0,
      routable: 1,
    },
  };
  renderRouteList(
    document,
    area,
    { route, facts: new Map(), busy: false, stopOpen: new Map() },
    events,
  );
  return area.querySelector<HTMLElement>('.stop-toggle') as HTMLElement;
}

beforeEach(() => document.body.replaceChildren());

describe('stopHeading', () => {
  it('reads the number and the boss only inside a dungeon box', () => {
    expect(textOf(stopOf(), true)).toBe('1. Ramstein the Gorger');
    expect(stopHeading(stopOf(), true).map((p) => p.className)).toEqual([
      'stop-number',
      'stop-place',
    ]);
  });

  it('reads the number and the boss only for a raid boss in a box', () => {
    const raid = stopOf({ order: 3, stopKind: 'raid', placeName: 'Onyxia', zone: "Onyxia's Lair" });
    expect(textOf(raid, true)).toBe('3. Onyxia');
  });

  it('reads "Quest or vendor" for a zone stop inside a box', () => {
    const zone = stopOf({ order: 2, stopKind: 'zone', placeName: 'Stratholme' });
    expect(textOf(zone, true)).toBe(`2. ${ZONE_IN_GROUP_TEXT}`);
    expect(ZONE_IN_GROUP_TEXT).toBe('Quest or vendor');
  });

  it('keeps the first heading outside a box, with no long boss heading', () => {
    expect(textOf(stopOf())).toBe(
      '1. DUNGEON Ramstein the Gorger - Stratholme, Eastern Plaguelands',
    );
    expect(textOf(stopOf())).not.toContain('(Dungeon)');
  });

  it("keeps today's heading for a boss whose place was not found", () => {
    expect(textOf(stopOf({ zone: 'Unknown', continent: 'Unknown' }))).toBe(
      '1. DUNGEON Ramstein the Gorger',
    );
  });

  it("keeps today's heading for a zone stop on its own", () => {
    const zone = stopOf({
      stopKind: 'zone',
      placeName: 'Westfall',
      zone: 'Westfall',
      continent: 'Eastern Kingdoms',
    });
    expect(textOf(zone)).toBe('1. ZONE Westfall - Westfall, Eastern Kingdoms');
  });

  it("keeps a Claude stop's marked heading", () => {
    const claude = stopOf({ placeFrom: 'claude', continent: '' });
    expect(textOf(claude)).toBe(
      '1. DUNGEON Ramstein the Gorger - Stratholme (from Claude), unknown (from Claude)',
    );
  });

  it('still shows the lockout after the boss, in the drawn heading inside its box', () => {
    const toggle = drawOne(stopOf({ lockout: '5 days' }));
    expect(toggle.textContent).toBe('1. Ramstein the Gorger - Lockout: 5 days');
    expect(toggle.querySelector('.stop-kind')).toBeNull();
    expect(toggle.closest('section.dungeon-group')).not.toBeNull();
  });
});
