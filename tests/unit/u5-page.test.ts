// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import type { ItemFacts, ItemSource } from '../../src/shared/types.js';
import type { PageFetch } from '../../src/web/itemLookup.js';
import { BUILD_WAITS_FOR_TICKS_MS, initPage } from '../../src/web/pageController.js';
import type { PageController } from '../../src/web/pageController.js';
import { TICKS_DAMAGED_NOTICE, TICKS_SAVE_FAILED } from '../../src/web/progressStore.js';
import { ALL_OWNED_TEXT, NOTHING_LOOKED_UP_TEXT } from '../../src/web/routeList.js';
import { FakeClock } from '../helpers/fakeClock.js';
import { addBanner, newFakeTicks, withSavedFile } from '../helpers/pageFixtures.js';
import type { FakeTicks } from '../helpers/pageFixtures.js';
import { dungeonA, dungeonB, raidC, src } from '../fixtures/planner/items.js';

const NOW = Date.parse('2026-12-17T12:00:00.000Z');

function buildPage(): void {
  document.body.replaceChildren();
  const mk = (tag: string, id: string): void => {
    const node = document.createElement(tag);
    node.id = id;
    document.body.appendChild(node);
  };
  mk('textarea', 'gear-input');
  mk('button', 'build-button');
  for (const id of [
    'paste-message',
    'character-line',
    'progress-line',
    'counts-line',
    'failure-line',
  ]) {
    mk('p', id);
  }
  mk('div', 'route-area');
  mk('div', 'sheet-area');
  addBanner(document);
}

const facts = (itemId: number, sources: ItemSource[]): ItemFacts => ({
  itemId,
  name: `Thing ${itemId}`,
  iconUrl: '',
  slot: 'Neck',
  quality: 'epic',
  detailsText: '',
  sources,
});

/** Items 1 and 2 in the Deadmines, 3 in Wailing Caverns, 4 in Molten Core, 5 crafted. */
const CATALOG = new Map<number, ItemFacts>([
  [1, facts(1, [dungeonA()])],
  [2, facts(2, [dungeonA()])],
  [3, facts(3, [dungeonB()])],
  [4, facts(4, [raidC()])],
  [5, facts(5, [src('crafted', 'Forge')])],
]);

const gearJson = (ids: number[]): string =>
  JSON.stringify({
    player: { race: 'RaceHuman', equipment: { items: ids.map((id) => ({ id })) } },
  });

const reply = (status: number, body: unknown = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

interface Setup {
  clock: FakeClock;
  page: PageController;
  ticks: FakeTicks;
  lookups: () => number;
}

function setup(
  ticks: FakeTicks = newFakeTicks(),
  answer: (id: number) => ReturnType<typeof reply> = (id) => {
    const f = CATALOG.get(id);
    return f === undefined ? reply(404) : reply(200, f);
  },
): Setup {
  const clock = new FakeClock(NOW);
  let lookups = 0;
  const fetchFn: PageFetch = withSavedFile(
    (url) => {
      lookups += 1;
      return Promise.resolve(answer(Number(url.split('/').pop())));
    },
    undefined,
    ticks,
  );
  const page = initPage(document, fetchFn, { clock });
  return { clock, page, ticks, lookups: () => lookups };
}

const textarea = () => document.getElementById('gear-input') as HTMLTextAreaElement;
const button = () => document.getElementById('build-button') as HTMLButtonElement;
const text = (id: string) => document.getElementById(id)?.textContent ?? '';
const row = (id: number) =>
  document.querySelector<HTMLElement>(`#route-area li.step[data-item-id="${id}"]`);
const box = (id: number) => row(id)?.querySelector<HTMLInputElement>('input.tick');
const stopOf = (id: number) => row(id)?.closest<HTMLElement>('section.stop');
const ownedIdsIn = (put: string | undefined): number[] =>
  (JSON.parse(put ?? '{"owned":[]}') as { owned: { itemId: number }[] }).owned
    .map((e) => e.itemId)
    .sort((a, b) => a - b);

function paste(value: string): void {
  textarea().value = value;
  textarea().dispatchEvent(new Event('input'));
}

async function buildWith(s: Setup, ids: number[]): Promise<void> {
  paste(gearJson(ids));
  button().click();
  await s.clock.until(s.page.whenIdle());
}

const ticksFile = (ids: number[]): string =>
  JSON.stringify({
    version: 1,
    owned: ids.map((itemId) => ({ itemId, tickedAt: '2026-12-01T00:00:00.000Z' })),
  });

beforeEach(buildPage);

describe('U5 page: ticking (Workflow 3)', () => {
  it('re-plans on a tick without a lookup, dims the row, and saves the ticks', async () => {
    const s = setup();
    await buildWith(s, [1, 2, 3]);
    const before = s.lookups();
    box(3)?.click();
    expect(s.lookups()).toBe(before);
    expect(row(3)?.classList.contains('owned')).toBe(true);
    expect(row(3)?.textContent).toContain('owned, skipped');
    expect(stopOf(3)?.classList.contains('done')).toBe(true);
    expect(stopOf(3)?.classList.contains('closed')).toBe(true);
    expect(text('sheet-area')).toContain('Owned 1/3');
    expect(document.querySelectorAll('#sheet-area .slot.owned')).toHaveLength(1);
    await s.page.whenSaved();
    expect(ownedIdsIn(s.ticks.puts.at(-1))).toEqual([3]);
  });

  it('puts an unticked item back into the route', async () => {
    const s = setup();
    await buildWith(s, [1, 3]);
    box(3)?.click();
    box(3)?.click();
    expect(row(3)?.classList.contains('owned')).toBe(false);
    expect(stopOf(3)?.classList.contains('done')).toBe(false);
    expect(stopOf(3)?.classList.contains('open')).toBe(true);
    await s.page.whenSaved();
    expect(ownedIdsIn(s.ticks.puts.at(-1))).toEqual([]);
  });

  it('says "You have everything" when every routed item is owned; one tick covers two slots', async () => {
    const s = setup();
    await buildWith(s, [1, 1, 5]);
    expect(document.querySelectorAll('#route-area li.step')).toHaveLength(1);
    box(1)?.click();
    expect(text('route-area')).toContain(ALL_OWNED_TEXT);
    expect(text('sheet-area')).toContain('Owned 2/2');
    expect(document.querySelectorAll('#sheet-area .slot.owned')).toHaveLength(2);
  });

  it('keeps hand-set open and closed stops across a tick', async () => {
    const s = setup();
    await buildWith(s, [1, 2, 3]);
    const toggle = stopOf(1)?.querySelector<HTMLButtonElement>('.stop-toggle');
    toggle?.click();
    expect(stopOf(1)?.classList.contains('closed')).toBe(true);
    box(3)?.click();
    expect(stopOf(1)?.classList.contains('closed')).toBe(true);
    // A done stop opened by hand stays open.
    stopOf(3)?.querySelector<HTMLButtonElement>('.stop-toggle')?.click();
    expect(stopOf(3)?.classList.contains('open')).toBe(true);
  });

  it('disables the tick boxes while a lookup runs', async () => {
    const s = setup();
    await buildWith(s, [1, 3]);
    button().click();
    expect(box(1)?.disabled).toBe(true);
    await s.clock.until(s.page.whenIdle());
    expect(box(1)?.disabled).toBe(false);
  });
});

describe('U5 page: empty routes (Workflow 5) and leaving the file alone (SD4)', () => {
  it('shows Retry and Paste again when nothing could be looked up, and leaves the ticks file', async () => {
    const ticks = newFakeTicks();
    ticks.text = ticksFile([1, 9]);
    const s = setup(ticks, () => reply(404));
    await buildWith(s, [7, 8]);
    expect(text('route-area')).toContain(NOTHING_LOOKED_UP_TEXT);
    const again = document.querySelector<HTMLButtonElement>('#route-area .route-paste-again');
    again?.click();
    expect(document.activeElement).toBe(textarea());
    const before = s.lookups();
    document.querySelector<HTMLButtonElement>('#route-area .route-retry')?.click();
    await s.clock.until(s.page.whenIdle());
    expect(s.lookups()).toBeGreaterThan(before);
    await s.page.whenSaved();
    expect(ticks.puts).toHaveLength(0);
  });

  it('leaves the ticks file alone after a paste that cannot be read', async () => {
    const ticks = newFakeTicks();
    ticks.text = ticksFile([9]);
    const s = setup(ticks);
    paste('not json');
    button().click();
    await s.clock.until(s.page.whenIdle());
    await s.page.whenSaved();
    expect(ticks.puts).toHaveLength(0);
  });
});

describe('U5 page: remembering ticks (Workflow 4)', () => {
  it('carries saved ticks into a new gear set, drops the rest from the file, and shows the note', async () => {
    const ticks = newFakeTicks();
    ticks.text = ticksFile([1, 3, 9]);
    const s = setup(ticks);
    await buildWith(s, [1, 2, 3]);
    expect(text('ticks-note')).toBe('2 items kept as owned from before.');
    expect(box(1)?.checked).toBe(true);
    expect(box(3)?.checked).toBe(true);
    await s.page.whenSaved();
    expect(ticks.puts).toHaveLength(1);
    expect(ownedIdsIn(ticks.puts[0])).toEqual([1, 3]);
  });

  it('does not save after a build when nothing was dropped, and says "1 item"', async () => {
    const ticks = newFakeTicks();
    ticks.text = ticksFile([3]);
    const s = setup(ticks);
    await buildWith(s, [1, 3]);
    expect(text('ticks-note')).toBe('1 item kept as owned from before.');
    await s.page.whenSaved();
    expect(ticks.puts).toHaveLength(0);
  });

  it('builds without ticks when the read is late, then applies them with no PUT before', async () => {
    const ticks = newFakeTicks();
    ticks.text = ticksFile([3, 9]);
    let release: () => void = () => undefined;
    ticks.getGate = new Promise<void>((r) => (release = r));
    const s = setup(ticks);
    paste(gearJson([1, 3]));
    button().click();
    await s.clock.until(s.page.whenIdle());
    expect(s.clock.now()).toBeGreaterThanOrEqual(NOW + BUILD_WAITS_FOR_TICKS_MS);
    expect(box(3)?.checked).toBe(false);
    box(1)?.click(); // a tick made while the read is pending is held
    await s.page.whenSaved();
    expect(ticks.puts).toHaveLength(0);
    await s.clock.advance(1000); // the read answers after 3 seconds
    release();
    await s.page.whenTicksRead();
    expect(box(3)?.checked).toBe(true);
    expect(box(1)?.checked).toBe(true);
    expect(text('ticks-note')).toBe('1 item kept as owned from before.');
    await s.page.whenSaved();
    expect(ticks.puts).toHaveLength(1);
    expect(ownedIdsIn(ticks.puts[0])).toEqual([1, 3]);
  });

  it('shows the damaged notice with Dismiss, saves nothing on build, then a tick replaces the file', async () => {
    const ticks = newFakeTicks();
    ticks.getStatus = 422;
    const s = setup(ticks);
    await s.page.whenTicksRead();
    const notice = document.getElementById('ticks-notice') as HTMLElement;
    expect(notice.hidden).toBe(false);
    expect(text('ticks-notice-text')).toBe(TICKS_DAMAGED_NOTICE);
    await buildWith(s, [1, 3]);
    await s.page.whenSaved();
    expect(ticks.puts).toHaveLength(0);
    box(1)?.click();
    await s.page.whenSaved();
    expect(ownedIdsIn(ticks.puts[0])).toEqual([1]);
    document.getElementById('ticks-dismiss')?.click();
    expect(notice.hidden).toBe(true);
  });

  it('shows the failed-save line, keeps the ticks, and clears the line after a good save', async () => {
    const ticks = newFakeTicks();
    ticks.putStatus = 500;
    const s = setup(ticks);
    await buildWith(s, [1, 3]);
    box(1)?.click();
    await s.page.whenSaved();
    expect(text('ticks-save-line')).toBe(TICKS_SAVE_FAILED);
    expect(box(1)?.checked).toBe(true);
    ticks.putStatus = 204;
    box(3)?.click();
    await s.page.whenSaved();
    expect(text('ticks-save-line')).toBe('');
    expect(ownedIdsIn(ticks.puts.at(-1))).toEqual([1, 3]);
  });
});

describe('U5 page: speed of a tick (PD1, NFR1.1)', () => {
  it('re-plans 20 ticks on a 17-slot route, each under 3 seconds, with no lookup', async () => {
    // 17 slots, 17 items over 6 places so the planner has real work to do.
    const places = [
      dungeonA(),
      dungeonB(),
      raidC(),
      src('dungeon', 'Scholomance', {
        zone: 'Western Plaguelands',
        continent: 'Eastern Kingdoms',
        lockout: '1 hour',
      }),
      src('raid', 'Onyxia', { zone: 'Dustwallow Marsh', continent: 'Kalimdor', lockout: 'Weekly' }),
      src('dungeon', 'Stratholme', {
        zone: 'Eastern Plaguelands',
        continent: 'Eastern Kingdoms',
        lockout: '1 hour',
      }),
    ];
    const ids = Array.from({ length: 17 }, (_, i) => 100 + i);
    const big = new Map(
      ids.map((id, i) => [
        id,
        facts(id, [places[i % 6] as ItemSource, places[(i * 5 + 1) % 6] as ItemSource]),
      ]),
    );
    const s = setup(newFakeTicks(), (id) => reply(200, big.get(id)));
    // Saves are stubbed: the fake answers 204 at once.
    await buildWith(s, ids);
    const before = s.lookups();
    let slowest = 0;
    for (let i = 0; i < 20; i += 1) {
      const id = ids[i % ids.length] as number;
      const started = performance.now();
      box(id)?.click();
      slowest = Math.max(slowest, performance.now() - started);
    }
    if (slowest > 1000) console.warn(`The slowest tick took ${Math.round(slowest)} ms`);
    expect(slowest).toBeLessThan(3000);
    expect(s.lookups()).toBe(before);
    await s.page.whenSaved();
  });
});
