// @vitest-environment happy-dom
// U5 place text (Workflow 1 steps 8 and 9, Workflow 3 step 8; PD5): "Finding dungeons: n of m"
// in the route header while U3 finds places, the "Dungeon not found" line after it, and ticks
// during the step. Place answers are U3's saved answers (Stratholme, Blackrock Spire); no test
// calls Wowhead.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ItemFacts } from '../../src/shared/types.js';
import type { PageFetch } from '../../src/web/itemLookup.js';
import { initPage } from '../../src/web/pageController.js';
import { findingPlacesText, placesNotFoundText } from '../../src/web/routeList.js';
import { FakeClock } from '../helpers/fakeClock.js';
import { addBanner, newFakeFile, newFakeTicks, withSavedFile } from '../helpers/pageFixtures.js';
import type { FakeFile } from '../helpers/pageFixtures.js';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');

/** The dungeon of a saved zone answer from U3's fixtures, as C9 gives it. */
function zoneFixture(file: string, area: string): { name: string; type: string; area: string } {
  const data = JSON.parse(
    readFileSync(join(process.cwd(), 'tests/fixtures/wowhead', file), 'utf8'),
  ) as { name: string };
  return { name: data.name, type: 'Dungeon', area };
}
const STRATHOLME = zoneFixture('zone-2017.json', 'Eastern Plaguelands');
const SPIRE = zoneFixture('zone-1583.json', 'Burning Steppes');

const BOSS_OF: Record<number, string> = {
  1: 'Ramstein the Gorger',
  2: 'General Drakkisath',
  3: 'Baron Rivendare',
  4: 'Nobody Knows',
  5: 'Nobody Either',
};
const WHERE: Record<string, typeof STRATHOLME> = {
  'Ramstein the Gorger': STRATHOLME,
  'Baron Rivendare': STRATHOLME,
  'General Drakkisath': SPIRE,
};

const factsFor = (id: number): ItemFacts => ({
  itemId: id,
  name: `Item ${id}`,
  iconUrl: '',
  slot: 'Neck',
  quality: 'rare',
  detailsText: '',
  sources: [
    {
      sourceId: `npc-${id}`,
      kind: 'dungeon',
      placeName: BOSS_OF[id] ?? `Boss ${id}`,
      zone: 'Unknown',
      continent: 'Unknown',
      dropChance: 0.1,
      lockout: null,
      prerequisite: null,
    },
  ],
});

type Reply = { ok: boolean; status: number; json(): Promise<unknown> };
const reply = (status: number, body: unknown = {}): Reply => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});
const placeAnswer = (boss: string): Reply => {
  const where = WHERE[boss] ?? (/^Boss \d+$/.test(boss) ? SPIRE : undefined);
  return where === undefined
    ? reply(404, { kind: 'not-found', message: 'm' })
    : reply(200, { boss, ...where });
};

function buildPage(): void {
  document.body.replaceChildren();
  const mk = (tag: string, id: string): void => {
    const node = document.createElement(tag);
    node.id = id;
    document.body.appendChild(node);
  };
  mk('textarea', 'gear-input');
  mk('button', 'build-button');
  for (const id of ['paste-message', 'character-line', 'progress-line', 'counts-line']) {
    mk('p', id);
  }
  for (const id of ['failure-line', 'fresh-message', 'link-message']) mk('p', id);
  mk('div', 'route-area');
  mk('div', 'sheet-area');
  mk('button', 'clear-button');
  mk('button', 'forget-button');
  mk('dialog', 'forget-dialog');
  mk('input', 'link-input');
  mk('button', 'link-button');
  mk('div', 'link-list');
  addBanner(document);
}

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const header = () => document.querySelector('#route-area .route-header')?.textContent ?? '';
const missed = () => document.querySelector('#route-area .route-places-missed')?.textContent;
/** U5 (2026-12-22, FR4.11): each stop heading after its dungeon box header, "<header> | <stop>". */
const placedHeadings = () =>
  [...document.querySelectorAll('#route-area .stop-toggle')].map((t) => {
    const box = t.closest('section.dungeon-group')?.querySelector('.dungeon-heading');
    return `${box?.textContent ?? ''} | ${t.textContent ?? ''}`;
  });

/** Place answers held per boss until the test lets them through. */
function gates(): {
  answer: (boss: string) => Promise<Reply>;
  release: (boss?: string) => void;
} {
  const waiting = new Map<string, () => void>();
  let all = false;
  return {
    answer: (boss) =>
      new Promise<Reply>((done) => {
        if (all) done(placeAnswer(boss));
        else waiting.set(boss, () => done(placeAnswer(boss)));
      }),
    release: (boss) => {
      if (boss === undefined) all = true;
      for (const [name, go] of [...waiting]) {
        if (boss === undefined || name === boss) {
          waiting.delete(name);
          go();
        }
      }
    },
  };
}

function start(
  ids: number[],
  answer: (boss: string) => Reply | Promise<Reply> = placeAnswer,
  file: FakeFile = newFakeFile(),
) {
  const clock = new FakeClock(NOW);
  const inner: PageFetch = (url) => {
    if (url.startsWith('/api/places?boss=')) {
      return Promise.resolve(answer(decodeURIComponent(url.slice('/api/places?boss='.length))));
    }
    return Promise.resolve(reply(200, factsFor(Number(url.split('/').pop()))));
  };
  const page = initPage(document, withSavedFile(inner, file, newFakeTicks()), { clock });
  const build = (list: number[]) => {
    const input = byId<HTMLTextAreaElement>('gear-input');
    input.value = JSON.stringify({
      player: { race: 'RaceHuman', equipment: { items: list.map((id) => ({ id })) } },
    });
    input.dispatchEvent(new Event('input'));
    byId<HTMLButtonElement>('build-button').click();
  };
  build(ids);
  return { page, clock, build };
}

beforeEach(buildPage);

describe('U5 place text: header and not-found line (PD5)', () => {
  it('counts "Finding dungeons: n of m" up in the header while the step runs', async () => {
    const gate = gates();
    const { page, clock } = start([1, 2], gate.answer);
    await clock.advance(500);
    expect(page.getState()).toBe('finding-places');
    expect(header()).toBe(`2 stops, 2 items. ${findingPlacesText(0, 2)}`);
    gate.release('Ramstein the Gorger');
    await clock.advance(0);
    expect(header()).toContain('Finding dungeons: 1 of 2');
    gate.release();
    await clock.until(page.whenIdle());
    expect(header()).toBe('2 stops, 2 items');
    expect(missed()).toBeUndefined();
  });

  it('shows the not-found line for 1 boss and for several', async () => {
    const one = start([1, 4]);
    await one.clock.until(one.page.whenIdle());
    expect(missed()).toBe('Dungeon not found for 1 boss; build again to try again.');

    buildPage();
    const two = start([1, 4, 5]);
    await two.clock.until(two.page.whenIdle());
    expect(missed()).toBe(placesNotFoundText(2));
    expect(missed()).toBe('Dungeon not found for 2 bosses; build again to try again.');
  });

  it('shows no place text when there is nothing to find (total 0)', async () => {
    const file = newFakeFile();
    file.text = JSON.stringify({
      version: 1,
      lookups: [],
      places: [
        { boss: 'Ramstein the Gorger', ...STRATHOLME, savedAt: new Date(NOW).toISOString() },
      ],
    });
    const { page, clock } = start([1], placeAnswer, file);
    await clock.until(page.whenIdle());
    expect(page.getPlaceStatus().total).toBe(0);
    expect(header()).toBe('1 stop, 1 item');
    expect(missed()).toBeUndefined();
    expect(placedHeadings()[0]).toBe(
      'Stratholme (Dungeon), Eastern Plaguelands | 1. Ramstein the Gorger',
    );
  });

  it('drops the not-found line at the next build', async () => {
    let found = false;
    const { page, clock, build } = start([1, 4], (boss) =>
      found || boss !== 'Nobody Knows' ? placeAnswer(boss) : reply(404),
    );
    await clock.until(page.whenIdle());
    expect(missed()).toBeDefined();
    found = true;
    WHERE['Nobody Knows'] = SPIRE;
    try {
      build([1, 4]);
      await clock.advance(0);
      expect(missed()).toBeUndefined(); // gone as soon as the new build draws
      await clock.until(page.whenIdle());
      expect(missed()).toBeUndefined();
    } finally {
      delete WHERE['Nobody Knows'];
    }
  });

  it('draws stops in the same dungeon one after another, each under its header', async () => {
    const { page, clock } = start([1, 2, 3]);
    await clock.until(page.whenIdle());
    const shown = placedHeadings().map((h) => h.replace(/\| \d+\. /, '| '));
    const ram = shown.indexOf('Stratholme (Dungeon), Eastern Plaguelands | Ramstein the Gorger');
    const baron = shown.indexOf('Stratholme (Dungeon), Eastern Plaguelands | Baron Rivendare');
    expect(ram).toBeGreaterThanOrEqual(0);
    expect(baron).toBeGreaterThanOrEqual(0);
    expect(Math.abs(ram - baron)).toBe(1);
    expect(shown).toContain('Blackrock Spire (Dungeon), Burning Steppes | General Drakkisath');
    // The two Stratholme bosses share one box.
    expect(document.querySelectorAll('#route-area section.dungeon-group')).toHaveLength(2);
  });
});

describe('U5 place text: ticks during the step (Workflow 3 step 8)', () => {
  it('keeps tick boxes on and a tick through the rebuild, with the other controls off', async () => {
    const gate = gates();
    const { page, clock } = start([1, 2], gate.answer);
    await clock.advance(500);
    expect(page.getState()).toBe('finding-places');
    for (const id of ['build-button', 'retry-button', 'clear-button', 'forget-button']) {
      expect(byId<HTMLButtonElement>(id).disabled, id).toBe(true);
    }
    expect(byId<HTMLButtonElement>('link-button').disabled).toBe(true);
    const box = document.querySelector<HTMLInputElement>('#route-area li[data-item-id="2"] input');
    expect(box?.disabled).toBe(false);
    box?.click();
    await clock.advance(0);
    gate.release();
    await clock.until(page.whenIdle());
    const after = document.querySelector<HTMLInputElement>(
      '#route-area li[data-item-id="2"] input',
    );
    expect(after?.checked).toBe(true);
    expect(placedHeadings().some((h) => h.startsWith('Blackrock Spire (Dungeon)'))).toBe(true);
  });

  it('keeps keyboard focus on a tick box through place answers and a tick redraw', async () => {
    const gate = gates();
    const { page, clock } = start([1, 2, 3], gate.answer);
    await clock.advance(500);
    expect(page.getState()).toBe('finding-places');
    const tickOf = (id: number) =>
      document.querySelector<HTMLInputElement>(`#route-area li[data-item-id="${id}"] input.tick`);
    const box = tickOf(2);
    box?.focus();
    expect(document.activeElement).toBe(box);
    // A place answer changes only the header text: the same box keeps focus.
    gate.release('Ramstein the Gorger');
    await clock.advance(0);
    expect(header()).toContain('Finding dungeons: 1 of 3');
    expect(tickOf(2)).toBe(box);
    expect(document.activeElement).toBe(box);
    // A tick redraws the list; focus comes back to the same item's new box.
    box?.click();
    await clock.advance(0);
    expect(tickOf(2)).not.toBe(box);
    expect(document.activeElement).toBe(tickOf(2));
    gate.release();
    await clock.until(page.whenIdle());
    expect(tickOf(2)?.checked).toBe(true);
  });

  it('redraws each of 20 ticks during the step on a 17-slot route within 1 second (PD1)', async () => {
    const gate = gates();
    const ids = Array.from({ length: 17 }, (_, i) => 100 + i);
    const { page, clock } = start(ids, gate.answer);
    // 17 item lookups, 2 at a time and 200 ms apart, come first.
    for (let n = 0; n < 100 && page.getState() !== 'finding-places'; n += 1) {
      await clock.advance(200);
    }
    expect(page.getState()).toBe('finding-places');
    for (let n = 0; n < 20; n += 1) {
      const id = ids[n % ids.length] as number;
      const box = document.querySelector<HTMLInputElement>(
        `#route-area li[data-item-id="${id}"] input.tick`,
      );
      expect(box?.disabled).toBe(false);
      const started = performance.now();
      box?.click();
      const ms = performance.now() - started;
      expect(ms).toBeLessThan(1000);
      const redrawn = document.querySelector<HTMLInputElement>(
        `#route-area li[data-item-id="${id}"] input.tick`,
      );
      expect(redrawn?.checked).toBe(n < ids.length);
    }
    gate.release();
    await clock.until(page.whenIdle());
    expect(page.getState()).toBe('route-shown');
  });
});
