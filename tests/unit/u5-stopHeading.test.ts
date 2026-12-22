// @vitest-environment happy-dom
// U5 stop heading (Workflow 1 step 7; PD5, SD7; FR4.10, AC4.1.5): a found dungeon or raid reads
// "1. Boss - Zone (Dungeon), Area"; every other stop keeps today's heading.
import { beforeEach, describe, expect, it } from 'vitest';
import type { Route, Stop } from '../../src/shared/types.js';
import { renderRouteList, stopHeading } from '../../src/web/routeList.js';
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

const textOf = (stop: Stop): string =>
  stopHeading(stop)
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
  it('reads "Boss - Zone (Dungeon), Area" for a found dungeon, with no kind word in front', () => {
    expect(textOf(stopOf())).toBe(
      '1. Ramstein the Gorger - Stratholme (Dungeon), Eastern Plaguelands',
    );
    expect(stopHeading(stopOf()).map((p) => p.className)).toEqual([
      'stop-number',
      'stop-place',
      'stop-where',
    ]);
  });

  it('reads "(Raid)" for a found raid', () => {
    const raid = stopOf({
      order: 3,
      stopKind: 'raid',
      placeName: 'Onyxia',
      zone: "Onyxia's Lair",
      continent: 'Dustwallow Marsh',
    });
    expect(textOf(raid)).toBe("3. Onyxia - Onyxia's Lair (Raid), Dustwallow Marsh");
  });

  it('leaves the area out when it is the same as the zone, or Unknown', () => {
    expect(textOf(stopOf({ continent: 'Stratholme' }))).toBe(
      '1. Ramstein the Gorger - Stratholme (Dungeon)',
    );
    expect(textOf(stopOf({ continent: 'Unknown' }))).toBe(
      '1. Ramstein the Gorger - Stratholme (Dungeon)',
    );
    expect(textOf(stopOf({ continent: '' }))).toBe('1. Ramstein the Gorger - Stratholme (Dungeon)');
  });

  it("keeps today's heading for a boss whose place was not found", () => {
    expect(textOf(stopOf({ zone: 'Unknown', continent: 'Unknown' }))).toBe(
      '1. DUNGEON Ramstein the Gorger',
    );
  });

  it("keeps today's heading for a zone stop", () => {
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

  it('still shows the lockout after the place, in the drawn heading', () => {
    const toggle = drawOne(stopOf({ lockout: '5 days' }));
    expect(toggle.textContent).toBe(
      '1. Ramstein the Gorger - Stratholme (Dungeon), Eastern Plaguelands - Lockout: 5 days',
    );
    expect(toggle.querySelector('.stop-kind')).toBeNull();
  });

  it('shows tags and "&" in a dungeon and area literally (SD7)', () => {
    const toggle = drawOne(stopOf({ zone: '<b>Strat</b> & Co', continent: '<i>East</i> &amp;' }));
    expect(toggle.querySelector('.stop-where')?.textContent).toBe(
      '- <b>Strat</b> & Co (Dungeon), <i>East</i> &amp;',
    );
    expect(toggle.querySelector('b')).toBeNull();
    expect(toggle.querySelector('i')).toBeNull();
  });
});
