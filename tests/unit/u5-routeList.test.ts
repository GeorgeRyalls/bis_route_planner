// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { planRoute } from '../../src/shared/routePlanner.js';
import type { ItemFacts, LookupOutcome, Route } from '../../src/shared/types.js';
import {
  ALL_OWNED_TEXT,
  NOTHING_LOOKED_UP_TEXT,
  NOTHING_ROUTABLE_TEXT,
  OWNED_LABEL,
  emptyCase,
  renderRouteList,
  setRouteBusy,
} from '../../src/web/routeList.js';
import type { RouteListEvents } from '../../src/web/routeList.js';
import {
  dungeonA,
  dungeonB,
  fresh,
  notFound,
  questWestfall,
  slotsFor,
  src,
} from '../fixtures/planner/items.js';

let area: HTMLElement;
beforeEach(() => {
  document.body.replaceChildren();
  area = document.createElement('div');
  document.body.appendChild(area);
});

function factsOf(outcomes: LookupOutcome[]): Map<number, ItemFacts> {
  const map = new Map<number, ItemFacts>();
  for (const o of outcomes) if (o.facts !== null) map.set(o.itemId, o.facts);
  return map;
}

/** Records what the route list sends out. */
function recorder() {
  const ticks: Array<[number, boolean]> = [];
  const toggles: string[] = [];
  let retries = 0;
  let pastes = 0;
  const events: RouteListEvents = {
    tick: (id, owned) => ticks.push([id, owned]),
    toggleStop: (id) => toggles.push(id),
    retry: () => (retries += 1),
    pasteAgain: () => (pastes += 1),
  };
  return { events, ticks, toggles, retries: () => retries, pastes: () => pastes };
}

// A sample: two dungeons, a quest with a prerequisite, a crafted item, an item with no usable
// source, a not-found item, and one item that fills two slots (ids 3 and 3).
const outcomes: LookupOutcome[] = [
  fresh(1, [dungeonA({ dropChance: 12.5 })]),
  fresh(2, [dungeonB({ lockout: null })]),
  fresh(3, [dungeonA()]),
  fresh(4, [questWestfall()]),
  fresh(5, [src('crafted', 'Forge')]),
  fresh(6, [src('world', 'Anywhere')]),
  notFound(7),
];
const gear = slotsFor([1, 2, 3, 3, 4, 5, 6, 7]);
const plan = (owned: number[] = []): Route =>
  planRoute({ gearSlots: gear, outcomes, owned: { itemIds: owned } });
const draw = (route: Route, stopOpen = new Map<string, boolean>(), busy = false) => {
  const rec = recorder();
  renderRouteList(document, area, { route, facts: factsOf(outcomes), busy, stopOpen }, rec.events);
  return rec;
};
const rows = () => [...area.querySelectorAll<HTMLElement>('li.step')];
const row = (id: number) => area.querySelector<HTMLElement>(`li.step[data-item-id="${id}"]`);
const stops = () => [...area.querySelectorAll<HTMLElement>('section.stop')];

describe('RouteList: stops and rows (Workflow 1)', () => {
  it('draws the stops in the route order with kind, place, zone, continent and lockout', () => {
    const route = plan();
    draw(route);
    expect(stops().map((s) => s.dataset.stopId)).toEqual(route.stops.map((s) => s.stopId));
    const deadmines = stops().find((s) => s.textContent?.includes('Deadmines'));
    expect(deadmines?.querySelector('.stop-toggle')?.textContent).toMatch(
      // 2026-12-22 (FR4.11): the dungeon, its kind and its area moved to the box header above.
      /^\d+\. Deadmines - Lockout: 1 hour$/,
    );
    expect(
      deadmines?.closest('section.dungeon-group')?.querySelector('.dungeon-heading')?.textContent,
    ).toBe('Westfall (Dungeon), Eastern Kingdoms');
    expect(area.querySelector('.route-header')?.textContent).toBe(
      `${route.stops.length} stops, ${route.counts.inStops} items`,
    );
  });

  it('draws one row per step with a labelled tick box, quality colour, source and drop chance', () => {
    draw(plan());
    const one = row(1);
    const box = one?.querySelector<HTMLInputElement>('input.tick');
    expect(box?.type).toBe('checkbox');
    expect(box?.checked).toBe(false);
    expect(box?.closest('label')?.textContent).toContain('Item 1');
    expect(one?.querySelector('.name')?.className).toContain('quality-rare');
    expect(one?.querySelector('.detail')?.textContent).toBe(
      'Head - Dropped by Deadmines - 12.5% drop chance',
    );
    // No drop chance given: none shown.
    expect(row(2)?.querySelector('.detail')?.textContent).not.toContain('drop chance');
  });

  it('shows one row and both slots for an item that fills two slots', () => {
    draw(plan());
    expect(rows().filter((r) => r.dataset.itemId === '3')).toHaveLength(1);
    expect(row(3)?.querySelector('.detail')?.textContent).toContain(
      'Head (2 slots: Slot 3, Slot 4)',
    );
  });

  it('shows warnings under a step, a prerequisite line before it, and "!" with the count when closed', () => {
    const route = plan();
    draw(route);
    expect(row(2)?.querySelectorAll('.warning').length).toBeGreaterThan(0);
    expect(row(4)?.previousElementSibling?.textContent).toBe('Needs first: Deadmines');
    const wailing = route.stops.find((s) => s.placeName === 'Wailing Caverns');
    expect(wailing).toBeDefined();
    const count = route.steps
      .filter((s) => s.stopId === wailing?.stopId)
      .reduce((n, s) => n + s.warnings.length, 0);
    draw(route, new Map([[wailing?.stopId ?? '', false]]));
    const closed = stops().find((s) => s.dataset.stopId === wailing?.stopId);
    expect(closed?.classList.contains('closed')).toBe(true);
    expect(closed?.querySelector('.stop-warn')?.textContent).toBe(`! ${count}`);
    expect(closed?.querySelector<HTMLElement>('ul.steps')?.hidden).toBe(true);
  });

  it('dims an owned row with a checked box and "owned, skipped", and closes a done stop', () => {
    const route = plan([2]);
    draw(route);
    const owned = row(2);
    expect(owned?.classList.contains('owned')).toBe(true);
    expect(owned?.querySelector<HTMLInputElement>('input.tick')?.checked).toBe(true);
    expect(owned?.querySelector('.owned-label')?.textContent).toBe(OWNED_LABEL);
    const done = stops().find((s) => s.classList.contains('done'));
    expect(done?.classList.contains('closed')).toBe(true);
    expect(done?.querySelector('.stop-done')?.textContent).toBe('done');
    // A done stop opened by hand stays open.
    draw(route, new Map([[done?.dataset.stopId ?? '', true]]));
    const reopened = stops().find((s) => s.classList.contains('done'));
    expect(reopened?.classList.contains('open')).toBe(true);
  });

  it('sends tick and toggle events, and disables the boxes while busy', () => {
    const rec = draw(plan());
    const box = row(1)?.querySelector<HTMLInputElement>('input.tick');
    box?.click();
    expect(rec.ticks).toEqual([[1, true]]);
    stops()[0]?.querySelector<HTMLButtonElement>('.stop-toggle')?.click();
    expect(rec.toggles).toEqual([plan().stops[0]?.stopId]);
    draw(plan(), new Map(), true);
    expect(area.querySelectorAll<HTMLInputElement>('input.tick:disabled')).toHaveLength(
      rows().length,
    );
    setRouteBusy(area, false);
    expect(area.querySelectorAll('input.tick:disabled')).toHaveLength(0);
  });
});

describe('RouteList: side lists (Workflow 2)', () => {
  it('shows the three lists in order with their counts and the adding-up line', () => {
    const route = plan();
    draw(route);
    const headings = [...area.querySelectorAll('.side-lists h4')].map((h) => h.textContent);
    expect(headings).toEqual([
      'Crafted and Auction House (1)',
      'No usable source (1)',
      'Not found (1)',
    ]);
    expect(area.querySelector('[data-list="not-found"] li')?.textContent).toContain('Item 7');
    expect(area.querySelector('[data-list="crafted-auction"] li')?.textContent).toContain('Item 5');
    expect(area.querySelector('.adding-up')?.textContent).toBe(
      '8 slots = 5 in route + 1 + 1 + 1 (owned items still count as in the route)',
    );
    expect(route.counts.imported).toBe(8);
  });

  it('shows every list at 0 when nothing is in it, and side items have no tick box', () => {
    const only = [fresh(1, [dungeonA()])];
    const route = planRoute({ gearSlots: slotsFor([1]), outcomes: only, owned: { itemIds: [] } });
    renderRouteList(
      document,
      area,
      { route, facts: factsOf(only), busy: false, stopOpen: new Map() },
      recorder().events,
    );
    const headings = [...area.querySelectorAll('.side-lists h4')].map((h) => h.textContent);
    expect(headings).toEqual([
      'Crafted and Auction House (0)',
      'No usable source (0)',
      'Not found (0)',
    ]);
    draw(plan());
    expect(area.querySelectorAll('.side-lists input')).toHaveLength(0);
  });
});

describe('RouteList: empty routes (Workflow 5)', () => {
  it('says "You have everything" when every routed item is owned, with the stops below', () => {
    const route = plan([1, 2, 3, 4]);
    expect(emptyCase(route)).toBe('all-owned');
    draw(route);
    expect(area.querySelector('.empty-text')?.textContent).toBe(ALL_OWNED_TEXT);
    expect(stops().length).toBeGreaterThan(0);
    expect(area.querySelector('.side-lists')).not.toBeNull();
  });

  it('says "Nothing could be looked up." with Retry and Paste again when every slot is not found', () => {
    const none = [notFound(1), notFound(2)];
    const route = planRoute({
      gearSlots: slotsFor([1, 2]),
      outcomes: none,
      owned: { itemIds: [] },
    });
    const rec = recorder();
    renderRouteList(
      document,
      area,
      { route, facts: new Map(), busy: false, stopOpen: new Map() },
      rec.events,
    );
    expect(area.querySelector('.empty-text')?.textContent).toBe(NOTHING_LOOKED_UP_TEXT);
    area.querySelector<HTMLButtonElement>('button.route-retry')?.click();
    area.querySelector<HTMLButtonElement>('button.route-paste-again')?.click();
    expect([rec.retries(), rec.pastes()]).toEqual([1, 1]);
    setRouteBusy(area, true);
    expect(area.querySelector<HTMLButtonElement>('button.route-retry')?.disabled).toBe(true);
  });

  it('says nothing can be reached when items were found but none can be routed', () => {
    const side = [fresh(1, [src('crafted', 'Forge')]), notFound(2)];
    const route = planRoute({
      gearSlots: slotsFor([1, 2]),
      outcomes: side,
      owned: { itemIds: [] },
    });
    expect(emptyCase(route)).toBe('nothing-routable');
    renderRouteList(
      document,
      area,
      { route, facts: factsOf(side), busy: false, stopOpen: new Map() },
      recorder().events,
    );
    expect(area.querySelector('.empty-text')?.textContent).toBe(NOTHING_ROUTABLE_TEXT);
    expect(area.querySelector('button.route-retry')).toBeNull();
    expect(emptyCase(plan())).toBeUndefined();
  });
});

describe('RouteList: plain text and layout (SD2, PD4)', () => {
  it('shows tags and symbols in names, places, lockouts, warnings and reasons literally', () => {
    const evil = '<b>x</b><script>alert(1)</script>&amp;';
    const tricky: LookupOutcome[] = [
      {
        ...fresh(1, [src('dungeon', evil, { zone: evil, continent: 'K', lockout: evil })]),
        facts: {
          ...(fresh(1, []).facts as ItemFacts),
          name: evil,
          sources: [src('dungeon', evil, { zone: evil, lockout: evil })],
        },
      },
      notFound(2, evil),
    ];
    const route = planRoute({
      gearSlots: slotsFor([1, 2]),
      outcomes: tricky,
      owned: { itemIds: [] },
    });
    route.steps[0]?.warnings.push(evil);
    renderRouteList(
      document,
      area,
      { route, facts: factsOf(tricky), busy: false, stopOpen: new Map() },
      recorder().events,
    );
    expect(area.querySelector('b')).toBeNull();
    expect(area.querySelector('script')).toBeNull();
    expect(area.querySelector('.name')?.textContent).toBe(evil);
    expect(area.querySelector('.stop-place')?.textContent).toBe(evil);
    expect(area.querySelector('.warning:last-child')?.textContent).toBe(evil);
    expect(area.textContent).toContain(`Lockout: ${evil}`);
  });

  it('has no innerHTML in the new page files, and style.css stacks the sides under 1280 px', () => {
    for (const file of ['routeList.ts', 'progressStore.ts', 'pageController.ts', 'gearSheet.ts']) {
      const source = readFileSync(join(process.cwd(), 'src/web', file), 'utf8');
      expect(source).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/);
    }
    const css = readFileSync(join(process.cwd(), 'web/style.css'), 'utf8');
    expect(css).toMatch(
      /@media \(max-width: 1279px\)\s*\{\s*\.layout\s*\{\s*grid-template-columns: 1fr;/,
    );
  });
});
