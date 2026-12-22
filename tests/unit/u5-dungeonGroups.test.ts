// @vitest-environment happy-dom
// U5 dungeon boxes (Workflow 1 steps 8 and 10; PD6, SD8; FR4.11, AC4.1.6): the stops of one
// dungeon or raid sit in a box under a header naming it. `groupStops` never reorders the stops.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { planRoute } from '../../src/shared/routePlanner.js';
import type { ItemFacts, LookupOutcome, Route, RouteStep, Stop } from '../../src/shared/types.js';
import { groupStops, renderRouteList } from '../../src/web/routeList.js';
import type { RouteListEvents, StopGroup, StopRun } from '../../src/web/routeList.js';
import { fresh, slotsFor, src } from '../fixtures/planner/items.js';

let next = 0;
const stopOf = (over: Partial<Stop> = {}): Stop => {
  next += 1;
  return {
    stopId: `stop-${next}`,
    order: next,
    stopKind: 'dungeon',
    placeName: `Boss ${next}`,
    zone: 'Stratholme',
    continent: 'Eastern Plaguelands',
    lockout: null,
    isDone: false,
    ...over,
  };
};

/** Each run as a short text: "G:<name>(<kind>,<area>)[ids]" or "S:<id>". */
const shape = (runs: StopRun[]): string[] =>
  runs.map((r) =>
    r.type === 'group'
      ? `G:${r.name}(${r.kind},${r.area ?? '-'})[${r.stops.map((s) => s.stopId).join(',')}]`
      : `S:${r.stop.stopId}`,
  );

const onlyGroup = (runs: StopRun[]): StopGroup => {
  const first = runs[0];
  if (runs.length !== 1 || first?.type !== 'group') throw new Error('expected one group');
  return first;
};

describe('groupStops', () => {
  it('puts two bosses of one dungeon in one group, in their order', () => {
    const a = stopOf({ stopId: 'a' });
    const b = stopOf({ stopId: 'b' });
    expect(shape(groupStops([a, b]))).toEqual(['G:Stratholme(Dungeon,Eastern Plaguelands)[a,b]']);
    expect(groupStops([b, a]).flatMap((r) => (r.type === 'group' ? r.stops : []))).toEqual([b, a]);
  });

  it('gives one boss alone a group of its own, and a raid the Raid kind', () => {
    const boss = stopOf({ stopId: 'a' });
    const ony = stopOf({
      stopId: 'o',
      stopKind: 'raid',
      zone: "Onyxia's Lair",
      continent: 'Dustwallow Marsh',
    });
    expect(shape(groupStops([boss, ony]))).toEqual([
      'G:Stratholme(Dungeon,Eastern Plaguelands)[a]',
      "G:Onyxia's Lair(Raid,Dustwallow Marsh)[o]",
    ]);
  });

  it('leaves the area out when it is Unknown, empty or the same as the name', () => {
    expect(onlyGroup(groupStops([stopOf({ continent: 'Unknown' })])).area).toBeNull();
    expect(onlyGroup(groupStops([stopOf({ continent: '  ' })])).area).toBeNull();
    expect(onlyGroup(groupStops([stopOf({ continent: 'stratholme ' })])).area).toBeNull();
  });

  it('compares zones trimmed and in any letter case; the header comes from the first boss', () => {
    const a = stopOf({ stopId: 'a', zone: 'Blackrock Spire', continent: 'Burning Steppes' });
    const b = stopOf({ stopId: 'b', zone: ' blackrock spire ', stopKind: 'raid', continent: 'X' });
    expect(shape(groupStops([a, b]))).toEqual(['G:Blackrock Spire(Dungeon,Burning Steppes)[a,b]']);
    expect(shape(groupStops([b, a]))).toEqual(['G: blackrock spire (Raid,X)[b,a]']);
  });

  it('lets a zone stop in the same zone next to the bosses join, even first', () => {
    const quest = stopOf({
      stopId: 'q',
      stopKind: 'zone',
      placeName: 'Stratholme',
      continent: 'Unknown',
    });
    const boss = stopOf({ stopId: 'a' });
    expect(shape(groupStops([quest, boss]))).toEqual([
      'G:Stratholme(Dungeon,Eastern Plaguelands)[q,a]',
    ]);
  });

  it('keeps a zone stop that is not next to the bosses, or alone, outside any group', () => {
    const boss = stopOf({ stopId: 'a' });
    const west = stopOf({
      stopId: 'w',
      stopKind: 'zone',
      zone: 'Westfall',
      continent: 'Eastern Kingdoms',
    });
    const quest = stopOf({ stopId: 'q', stopKind: 'zone', placeName: 'Stratholme' });
    expect(shape(groupStops([boss, west, quest]))).toEqual([
      'G:Stratholme(Dungeon,Eastern Plaguelands)[a]',
      'S:w',
      'S:q',
    ]);
  });

  it('keeps a boss whose place was not found outside, and it ends a run', () => {
    const a = stopOf({ stopId: 'a' });
    const lost = stopOf({ stopId: 'u', zone: 'Unknown', continent: 'Unknown' });
    const b = stopOf({ stopId: 'b' });
    expect(shape(groupStops([a, lost, b]))).toEqual([
      'G:Stratholme(Dungeon,Eastern Plaguelands)[a]',
      'S:u',
      'G:Stratholme(Dungeon,Eastern Plaguelands)[b]',
    ]);
  });

  it('never puts a Claude stop in a group, and it ends a run', () => {
    const a = stopOf({ stopId: 'a' });
    const claude = stopOf({ stopId: 'c', placeFrom: 'claude' });
    const b = stopOf({ stopId: 'b' });
    expect(shape(groupStops([a, claude, b]))).toEqual([
      'G:Stratholme(Dungeon,Eastern Plaguelands)[a]',
      'S:c',
      'G:Stratholme(Dungeon,Eastern Plaguelands)[b]',
    ]);
    expect(shape(groupStops([stopOf({ stopId: 'd', placeFrom: 'claude' })]))).toEqual(['S:d']);
  });

  it('splits a dungeon where a prerequisite stop sits between two bosses, and says done', () => {
    const a = stopOf({ stopId: 'a', isDone: true });
    const pre = stopOf({ stopId: 'p', stopKind: 'zone', zone: 'Westfall', continent: 'Elwynn' });
    const b = stopOf({ stopId: 'b', isDone: false });
    const runs = groupStops([a, pre, b]);
    expect(shape(runs)).toEqual([
      'G:Stratholme(Dungeon,Eastern Plaguelands)[a]',
      'S:p',
      'G:Stratholme(Dungeon,Eastern Plaguelands)[b]',
    ]);
    expect(runs.map((r) => (r.type === 'group' ? r.isDone : null))).toEqual([true, null, false]);
    expect(groupStops([])).toEqual([]);
  });
});

// ---- Drawing the boxes (Step 4) ----

const stepOf = (stop: Stop, itemId: number, over: Partial<RouteStep> = {}): RouteStep => ({
  stepId: `step-${itemId}`,
  stopId: stop.stopId,
  itemId,
  slotPositions: [`Slot ${itemId}`],
  sourceDescription: `Dropped by ${stop.placeName}`,
  dropChance: null,
  warnings: [],
  prerequisite: null,
  isOwned: false,
  ...over,
});

const routeOf = (stops: Stop[], steps: RouteStep[]): Route => ({
  routeId: 'r',
  stops,
  steps,
  lists: [],
  counts: {
    imported: steps.length,
    inStops: steps.length,
    notFound: 0,
    craftedAuction: 0,
    noUsableSource: 0,
    owned: steps.filter((s) => s.isOwned).length,
    routable: steps.length,
  },
});

let area: HTMLElement;
beforeEach(() => {
  document.body.replaceChildren();
  area = document.createElement('div');
  document.body.appendChild(area);
});

function draw(route: Route, stopOpen = new Map<string, boolean>()) {
  const ticks: Array<[number, boolean]> = [];
  const toggles: string[] = [];
  const events: RouteListEvents = {
    tick: (id, owned) => ticks.push([id, owned]),
    toggleStop: (id) => toggles.push(id),
    retry: () => undefined,
    pasteAgain: () => undefined,
  };
  renderRouteList(document, area, { route, facts: new Map(), busy: false, stopOpen }, events);
  return { ticks, toggles };
}

const groups = () => [...area.querySelectorAll<HTMLElement>('section.dungeon-group')];
const headerText = (g: HTMLElement | undefined) =>
  g?.querySelector('.dungeon-heading')?.textContent ?? '';
const toggleTexts = (root: ParentNode) =>
  [...root.querySelectorAll('.stop-toggle')].map((t) => t.textContent ?? '');

/** Two Stratholme bosses, a quest on its own in Westfall, and a boss whose place was not found. */
function sampleRoute(): Route {
  const ram = stopOf({ stopId: 's-ram', order: 1, placeName: 'Ramstein the Gorger' });
  const baron = stopOf({ stopId: 's-baron', order: 2, placeName: 'Baron Rivendare' });
  const quest = stopOf({
    stopId: 's-west',
    order: 3,
    stopKind: 'zone',
    placeName: 'Westfall',
    zone: 'Westfall',
    continent: 'Eastern Kingdoms',
  });
  const lost = stopOf({
    stopId: 's-lost',
    order: 4,
    placeName: 'Nobody Knows',
    zone: 'Unknown',
    continent: 'Unknown',
  });
  return routeOf(
    [ram, baron, quest, lost],
    [stepOf(ram, 1), stepOf(baron, 2), stepOf(quest, 3), stepOf(lost, 4)],
  );
}

describe('dungeon boxes on the page', () => {
  it('draws a labelled box with the header text, which is not a stop and not a button', () => {
    draw(sampleRoute());
    const [box] = groups();
    expect(groups()).toHaveLength(1);
    expect(headerText(box)).toBe('Stratholme (Dungeon), Eastern Plaguelands');
    const heading = box?.querySelector('h3.dungeon-heading');
    expect(heading?.id).toBe('dungeon-heading-1');
    expect(box?.getAttribute('aria-labelledby')).toBe('dungeon-heading-1');
    expect(box?.classList.contains('stop')).toBe(false);
    expect(heading?.querySelector('button')).toBeNull();
  });

  it('puts the bosses inside the box with h4 headings and the other stops outside with h3', () => {
    draw(sampleRoute());
    const [box] = groups();
    expect(toggleTexts(box as HTMLElement)).toEqual([
      '1. Ramstein the Gorger',
      '2. Baron Rivendare',
    ]);
    expect(box?.querySelectorAll('section.stop h4.stop-heading')).toHaveLength(2);
    const outside = [...area.querySelectorAll<HTMLElement>('section.stop')].filter(
      (s) => s.closest('section.dungeon-group') === null,
    );
    expect(outside.map((s) => s.dataset.stopId)).toEqual(['s-west', 's-lost']);
    expect(
      outside.map((s) => s.querySelector('h3.stop-heading .stop-toggle')?.textContent),
    ).toEqual(['3. ZONE Westfall - Westfall, Eastern Kingdoms', '4. DUNGEON Nobody Knows']);
  });

  it('keeps the stop numbers running on through boxes and single stops, in route order', () => {
    draw(sampleRoute());
    const numbers = [...area.querySelectorAll('.stop-number')].map((n) => n.textContent);
    expect(numbers).toEqual(['1.', '2.', '3.', '4.']);
    expect(
      [...area.querySelectorAll<HTMLElement>('section.stop')].map((s) => s.dataset.stopId),
    ).toEqual(['s-ram', 's-baron', 's-west', 's-lost']);
  });

  it('shows the same dungeon again over its done stops, with a done and dimmed header', () => {
    const ram = stopOf({ stopId: 'a', order: 1, placeName: 'Ramstein the Gorger' });
    const spire = stopOf({
      stopId: 'b',
      order: 2,
      zone: 'Blackrock Spire',
      continent: 'Burning Steppes',
    });
    const baron = stopOf({ stopId: 'c', order: 3, placeName: 'Baron Rivendare', isDone: true });
    draw(
      routeOf(
        [ram, spire, baron],
        [stepOf(ram, 1), stepOf(spire, 2), stepOf(baron, 3, { isOwned: true })],
      ),
    );
    expect(groups().map(headerText)).toEqual([
      'Stratholme (Dungeon), Eastern Plaguelands',
      'Blackrock Spire (Dungeon), Burning Steppes',
      'Stratholme (Dungeon), Eastern Plaguelands done',
    ]);
    expect(groups().map((g) => g.classList.contains('done'))).toEqual([false, false, true]);
    expect(groups()[2]?.querySelector('.dungeon-done')?.textContent).toBe('done');
    expect(groups()[2]?.querySelector('section.stop')?.classList.contains('closed')).toBe(true);
  });

  it('opens, closes and ticks a stop inside a box as before, and keeps its lockout', () => {
    const route = sampleRoute();
    const baron = route.stops[1] as Stop;
    route.stops[1] = { ...baron, lockout: '5 days' };
    const { ticks, toggles } = draw(route, new Map([['s-ram', false]]));
    const [box] = groups();
    const ram = box?.querySelector<HTMLElement>('section.stop[data-stop-id="s-ram"]');
    expect(ram?.classList.contains('closed')).toBe(true);
    expect(ram?.querySelector<HTMLElement>('ul.steps')?.hidden).toBe(true);
    ram?.querySelector<HTMLButtonElement>('.stop-toggle')?.click();
    expect(toggles).toEqual(['s-ram']);
    const tick = box?.querySelector<HTMLInputElement>('li.step[data-item-id="2"] input.tick');
    tick?.click();
    expect(ticks).toEqual([[2, true]]);
    expect(toggleTexts(box as HTMLElement)[1]).toBe('2. Baron Rivendare - Lockout: 5 days');
  });

  it('reads "Quest or vendor" for a zone stop that joins a box', () => {
    const quest = stopOf({ stopId: 'q', order: 1, stopKind: 'zone', placeName: 'Stratholme' });
    const ram = stopOf({ stopId: 'a', order: 2, placeName: 'Ramstein the Gorger' });
    draw(routeOf([quest, ram], [stepOf(quest, 1), stepOf(ram, 2)]));
    expect(groups()).toHaveLength(1);
    expect(toggleTexts(groups()[0] as HTMLElement)).toEqual([
      '1. Quest or vendor',
      '2. Ramstein the Gorger',
    ]);
    expect(groups()[0]?.querySelector('h3')?.id).toBe('dungeon-heading-1');
  });

  it('shows tags and "&" in the dungeon name and area literally (SD8)', () => {
    const odd = stopOf({
      stopId: 'x',
      order: 7,
      placeName: '<i>Boss</i> & Co',
      zone: '<b>Strat</b> & Co',
      continent: '<i>East</i> &amp;',
    });
    draw(routeOf([odd], [stepOf(odd, 1)]));
    const [box] = groups();
    expect(headerText(box)).toBe('<b>Strat</b> & Co (Dungeon), <i>East</i> &amp;');
    expect(toggleTexts(box as HTMLElement)).toEqual(['7. <i>Boss</i> & Co']);
    expect(box?.querySelector('b')).toBeNull();
    expect(box?.querySelector('i')).toBeNull();
    expect(box?.getAttribute('aria-labelledby')).toBe('dungeon-heading-7');
  });

  it('gives the box a visible edge and a larger header in style.css, and explains it in the legend', () => {
    const css = readFileSync(join(process.cwd(), 'web/style.css'), 'utf8');
    const rule = (selector: string) =>
      new RegExp(`(^|\\n)${selector.replace('.', '\\.')} \\{([^}]*)\\}`).exec(css)?.[2] ?? '';
    expect(rule('.dungeon-group')).toMatch(/border: 1px solid var\(--muted\)/);
    expect(rule('.dungeon-group')).toMatch(/padding:/);
    expect(rule('.dungeon-heading')).toMatch(/font-size: 1\.15rem/);
    expect(rule('.stop-heading')).toMatch(/font-size: 1rem/);
    expect(css).not.toMatch(/\.stop h3 \{/);
    draw(sampleRoute());
    const legend = [...area.querySelectorAll('.legend li')].map((l) => l.textContent);
    expect(legend[0]).toBe('Boxes: one dungeon or raid, with its bosses');
  });

  it('re-plans and redraws 20 ticks on a 17-slot route with boxes, each within 1 second', () => {
    // 17 items over Stratholme, Blackrock Spire, Scholomance, a raid and a quest zone.
    const places: [string, string, 'dungeon' | 'raid'][] = [
      ['Stratholme', 'Eastern Plaguelands', 'dungeon'],
      ['Blackrock Spire', 'Burning Steppes', 'dungeon'],
      ['Scholomance', 'Western Plaguelands', 'dungeon'],
      ["Onyxia's Lair", 'Dustwallow Marsh', 'raid'],
    ];
    const ids = Array.from({ length: 17 }, (_, i) => 200 + i);
    const outcomes: LookupOutcome[] = ids.map((id, i) => {
      if (i % 6 === 5) return fresh(id, [src('quest', `Quest ${i}`, { zone: 'Westfall' })]);
      const [zone, continent, kind] = places[i % places.length] as [
        string,
        string,
        'dungeon' | 'raid',
      ];
      return fresh(id, [src(kind, `Boss ${i % 8}`, { zone, continent })]);
    });
    const facts = new Map<number, ItemFacts>();
    for (const o of outcomes) if (o.facts !== null) facts.set(o.itemId, o.facts);
    const gearSlots = slotsFor(ids);
    const events: RouteListEvents = {
      tick: () => undefined,
      toggleStop: () => undefined,
      retry: () => undefined,
      pasteAgain: () => undefined,
    };
    const owned = new Set<number>();
    let slowest = 0;
    for (let t = 0; t < 20; t += 1) {
      const id = ids[(t * 7) % ids.length] as number;
      if (owned.has(id)) owned.delete(id);
      else owned.add(id);
      const started = performance.now();
      const route = planRoute({ gearSlots, outcomes, owned: { itemIds: [...owned] } });
      renderRouteList(document, area, { route, facts, busy: false, stopOpen: new Map() }, events);
      slowest = Math.max(slowest, performance.now() - started);
    }
    expect(groups().length).toBeGreaterThan(0);
    expect(slowest).toBeLessThan(1000);
  });
});
