// @vitest-environment happy-dom
// U3 place step (Workflow 4; PD6, RD6 to RD8, BR1.15, BR1.16): the page asks where each boss is
// after the items, saves what it finds, and builds the route once more. No real Wowhead request.
import { beforeEach, describe, expect, it } from 'vitest';
import type { ItemFacts, Place } from '../../src/shared/types.js';
import type { PageFetch } from '../../src/web/itemLookup.js';
import { initPage } from '../../src/web/pageController.js';
import { EMPTY_SAVED_FILE } from '../../src/web/savedLookups.js';
import { FakeClock } from '../helpers/fakeClock.js';
import { addBanner, newFakeFile, withSavedFile } from '../helpers/pageFixtures.js';
import type { FakeFile } from '../helpers/pageFixtures.js';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');

const STRATHOLME = { name: 'Stratholme', type: 'Dungeon', area: 'Eastern Plaguelands' };
const ONYXIA = { name: "Onyxia's Lair", type: 'Raid', area: 'Dustwallow Marsh' };
const SPIRE = { name: 'Blackrock Spire', type: 'Dungeon', area: 'Burning Steppes' };

/** Which boss drops each item. */
const BOSS_OF: Record<number, string> = {
  1: 'Ramstein the Gorger',
  2: 'Baron Rivendare',
  3: 'Onyxia',
  4: 'General Drakkisath',
  5: 'Nobody Knows',
};

const factsFor = (id: number, boss = BOSS_OF[id] ?? `Boss ${id}`): ItemFacts => ({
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
      placeName: boss,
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

function buildPage(): void {
  document.body.replaceChildren();
  const mk = (tag: string, id: string): HTMLElement => {
    const node = document.createElement(tag);
    node.id = id;
    document.body.appendChild(node);
    return node;
  };
  mk('textarea', 'gear-input');
  mk('button', 'build-button');
  for (const id of [
    'paste-message',
    'character-line',
    'progress-line',
    'counts-line',
    'failure-line',
    'fresh-message',
  ]) {
    mk('p', id);
  }
  mk('div', 'route-area');
  mk('div', 'sheet-area');
  mk('button', 'clear-button');
  mk('button', 'forget-button');
  mk('dialog', 'forget-dialog');
  addBanner(document);
}

const gearJson = (ids: number[]): string =>
  JSON.stringify({
    player: { race: 'RaceHuman', equipment: { items: ids.map((id) => ({ id })) } },
  });

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const text = (id: string) => byId(id).textContent ?? '';
const stops = () => [...document.querySelectorAll<HTMLElement>('#route-area section.stop')];
const stopOf = (boss: string) =>
  stops().find((s) => s.querySelector('.stop-place')?.textContent === boss);
/** U5 (2026-12-22, FR4.11): the place is in the header of the boss's dungeon box, if it has one. */
const whereOf = (boss: string) =>
  stopOf(boss)?.closest('section.dungeon-group')?.querySelector('.dungeon-heading')?.textContent ??
  '';

interface Program {
  fetchFn: PageFetch;
  /** Every boss name asked for, in order. */
  asked: string[];
  file: FakeFile;
}

/**
 * The local program: items answer at once; each place answers from `answer` (a Place, a status,
 * or a promise for either).
 */
function program(
  answer: (boss: string) => Reply | Promise<Reply>,
  file: FakeFile = newFakeFile(),
): Program {
  const asked: string[] = [];
  const inner: PageFetch = (url) => {
    if (url.startsWith('/api/places?boss=')) {
      const boss = decodeURIComponent(url.slice('/api/places?boss='.length));
      asked.push(boss);
      return Promise.resolve(answer(boss));
    }
    return Promise.resolve(reply(200, factsFor(Number(url.split('/').pop()))));
  };
  return { fetchFn: withSavedFile(inner, file), asked, file };
}

const placeReply = (boss: string, where: Omit<Place, 'boss'>): Reply =>
  reply(200, { boss, ...where });

/** Ramstein and the Baron in Stratholme, Onyxia in her lair, the rest not found. */
const known = (boss: string): Reply => {
  if (boss === 'Ramstein the Gorger' || boss === 'Baron Rivendare') {
    return placeReply(boss, STRATHOLME);
  }
  if (boss === 'Onyxia') return placeReply(boss, ONYXIA);
  if (boss === 'General Drakkisath') return placeReply(boss, SPIRE);
  return reply(404, { kind: 'not-found', message: 'm' });
};

/** Place answers held back until `open()`; requests made after that answer at once. */
function gated(): { answer: (boss: string) => Promise<Reply>; open: () => void } {
  let opened = false;
  const waiting: (() => void)[] = [];
  return {
    answer: (boss) =>
      new Promise<Reply>((done) => {
        if (opened) done(known(boss));
        else waiting.push(() => done(known(boss)));
      }),
    open: () => {
      opened = true;
      waiting.splice(0).forEach((release) => release());
    },
  };
}

function start(p: Program, ids: number[], clock = new FakeClock(NOW)) {
  const page = initPage(document, p.fetchFn, { clock });
  const input = byId<HTMLTextAreaElement>('gear-input');
  input.value = gearJson(ids);
  input.dispatchEvent(new Event('input'));
  byId<HTMLButtonElement>('build-button').click();
  return { page, clock };
}

const lastSaved = (file: FakeFile) =>
  JSON.parse(file.puts.at(-1) ?? '{}') as {
    lookups?: { itemId: number }[];
    places?: (Place & { savedAt: string })[];
  };

const savedPlace = (boss: string, where: Omit<Place, 'boss'>) => ({
  boss,
  ...where,
  savedAt: new Date(NOW - 86_400_000).toISOString(),
});

beforeEach(buildPage);

describe('U3 page: finding places (Workflow 4)', () => {
  it('puts each found place into its stop and keeps the same dungeon together (BR1.15)', async () => {
    const p = program(known);
    const { page, clock } = start(p, [3, 1, 4, 2]);
    await clock.until(page.whenIdle());
    expect(page.getState()).toBe('route-shown');
    // U5 (FR4.11): the box header gives the kind in brackets after the dungeon or raid.
    expect(whereOf('Ramstein the Gorger')).toBe('Stratholme (Dungeon), Eastern Plaguelands');
    expect(whereOf('Onyxia')).toBe("Onyxia's Lair (Raid), Dustwallow Marsh");
    const order = stops().map((s) => s.querySelector('.stop-place')?.textContent);
    const ram = order.indexOf('Ramstein the Gorger');
    const baron = order.indexOf('Baron Rivendare');
    expect(Math.abs(ram - baron)).toBe(1);
    expect(stopOf('Onyxia')?.dataset.stopId).toContain('-raid-');
    expect(page.getPlaceStatus()).toEqual({ done: 4, total: 4, notFound: 0 });
  });

  it('uses a saved place with no request, and asks for a boss without one', async () => {
    const file = newFakeFile();
    file.text = JSON.stringify({
      version: 1,
      lookups: [],
      places: [savedPlace('ramstein  the GORGER', STRATHOLME)],
    });
    const p = program(known, file);
    const { page, clock } = start(p, [1, 3]);
    await clock.until(page.whenIdle());
    expect(p.asked).toEqual(['Onyxia']);
    expect(whereOf('Ramstein the Gorger')).toBe('Stratholme (Dungeon), Eastern Plaguelands');
    expect(whereOf('Onyxia')).toContain("Onyxia's Lair");
  });

  it('leaves a failed boss Unknown, does not save it, and counts it (BR1.16)', async () => {
    const p = program((boss) =>
      boss === 'Onyxia'
        ? reply(502, { kind: 'upstream', message: 'm' })
        : boss === 'Baron Rivendare'
          ? placeReply('Somebody Else', STRATHOLME) // an answer for another boss is not used
          : known(boss),
    );
    const { page, clock } = start(p, [1, 2, 3, 5]);
    await clock.until(page.whenIdle());
    expect(whereOf('Onyxia')).toBe('');
    expect(whereOf('Baron Rivendare')).toBe('');
    expect(whereOf('Nobody Knows')).toBe('');
    expect(whereOf('Ramstein the Gorger')).toContain('Stratholme');
    expect(page.getPlaceStatus()).toEqual({ done: 4, total: 4, notFound: 3 });
    expect(lastSaved(p.file).places?.map((place) => place.boss)).toEqual(['Ramstein the Gorger']);
  });

  it('saves the places with the items, and a later items save keeps the places (RD7)', async () => {
    const p = program(known);
    const { page, clock } = start(p, [1, 3]);
    await clock.until(page.whenIdle());
    expect(p.file.puts).toHaveLength(2);
    const first = JSON.parse(p.file.puts[0] ?? '{}') as { places: unknown[]; lookups: unknown[] };
    expect(first.lookups).toHaveLength(2);
    expect(first.places).toEqual([]);
    const second = lastSaved(p.file);
    expect(second.lookups).toHaveLength(2);
    expect(second.places?.map((place) => place.boss)).toEqual(['Ramstein the Gorger', 'Onyxia']);
    // Saved with the time the places were found (after the 200 ms request spacing).
    expect(Date.parse(second.places?.[0]?.savedAt ?? '')).toBeGreaterThanOrEqual(NOW);
    // The program keeps what it was sent; the next build saves items and keeps both places.
    p.file.text = p.file.puts.at(-1) ?? '';
    byId<HTMLButtonElement>('build-button').click();
    await clock.until(page.whenIdle());
    expect(p.asked).toEqual(['Ramstein the Gorger', 'Onyxia']);
    expect(lastSaved(p.file).places).toHaveLength(2);
  });

  it('keeps places in memory when their save fails, and the next items save writes them', async () => {
    const p = program(known);
    const { page, clock } = start(p, [1]);
    p.file.putStatus = 500;
    await clock.until(page.whenIdle());
    expect(text('file-notice')).toContain('could not be saved');
    p.file.putStatus = 204;
    byId<HTMLButtonElement>('build-button').click();
    await clock.until(page.whenIdle());
    // No new request: the place found before is still in memory.
    expect(p.asked).toEqual(['Ramstein the Gorger']);
    expect(lastSaved(p.file).places?.map((place) => place.boss)).toEqual(['Ramstein the Gorger']);
    expect(whereOf('Ramstein the Gorger')).toContain('Stratholme');
  });

  it('builds the route exactly once more, after the last place', async () => {
    const gate = gated();
    const p = program(gate.answer);
    // Every full draw of the route list replaces the area's children once, and records whether
    // it already shows the places: only the final draw may.
    const area = byId('route-area');
    const replace = area.replaceChildren.bind(area);
    const placedDraws: boolean[] = [];
    area.replaceChildren = (...nodes) => {
      replace(...nodes);
      placedDraws.push(whereOf('Ramstein the Gorger') !== '');
    };
    const { page, clock } = start(p, [1, 3]);
    await clock.advance(500);
    expect(page.getState()).toBe('finding-places');
    expect(whereOf('Ramstein the Gorger')).toBe('');
    const before = placedDraws.length;
    gate.open();
    await clock.until(page.whenIdle());
    const after = placedDraws.slice(before);
    expect(after.at(-1)).toBe(true);
    expect(after.slice(0, -1).every((placed) => !placed)).toBe(true);
    expect(whereOf('Ramstein the Gorger')).toContain('Stratholme');
  });

  it('finds 10 new bosses within the 60-second target', async () => {
    const clock = new FakeClock(NOW);
    const p = program(
      (boss) =>
        new Promise<Reply>((done) => {
          // Each place takes 3 seconds, as three Wowhead requests might.
          clock.setTimer(() => done(placeReply(boss, SPIRE)), 3000);
        }),
    );
    const ids = Array.from({ length: 10 }, (_, i) => 100 + i);
    const { page } = start(p, ids, clock);
    await clock.until(page.whenIdle());
    expect(p.asked).toHaveLength(10);
    expect(clock.now() - NOW).toBeLessThan(60_000);
    expect(page.getPlaceStatus()).toEqual({ done: 10, total: 10, notFound: 0 });
  });

  it('turns the buttons off but keeps the tick boxes on while places are found', async () => {
    const gate = gated();
    const p = program(gate.answer);
    const { page, clock } = start(p, [1]);
    await clock.advance(500);
    expect(page.getState()).toBe('finding-places');
    for (const id of ['build-button', 'retry-button', 'clear-button', 'forget-button']) {
      expect(byId<HTMLButtonElement>(id).disabled, id).toBe(true);
    }
    expect(byId<HTMLTextAreaElement>('gear-input').disabled).toBe(true);
    // Tick boxes stay on: a tick is an item id, so it survives the rebuild.
    const tick = document.querySelector<HTMLInputElement>('#route-area input.tick');
    expect(tick?.disabled).toBe(false);
    tick?.click();
    await clock.advance(0);
    expect(document.querySelector<HTMLInputElement>('#route-area input.tick')?.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('#route-area input.tick')?.disabled).toBe(
      false,
    );
    gate.open();
    await clock.until(page.whenIdle());
    const after = document.querySelector<HTMLInputElement>('#route-area input.tick');
    expect(after?.checked).toBe(true);
    expect(whereOf('Ramstein the Gorger')).toContain('Stratholme');
    expect(byId<HTMLButtonElement>('build-button').disabled).toBe(false);
    expect(byId<HTMLButtonElement>('forget-button').disabled).toBe(false);
  });

  it('ignores a place answer that comes after the 10-second page wait', async () => {
    const clock = new FakeClock(NOW);
    const p = program(
      (boss) =>
        new Promise<Reply>((done) => {
          clock.setTimer(() => done(known(boss)), 15_000);
        }),
    );
    const { page } = start(p, [1], clock);
    await clock.until(page.whenIdle());
    await clock.advance(10_000);
    expect(whereOf('Ramstein the Gorger')).toBe('');
    expect(page.getPlaceStatus().notFound).toBe(1);
    expect(lastSaved(p.file).places).toEqual([]);
  });

  it('keeps a stop closed by hand, and shows a stop with a new id closed', async () => {
    const gate = gated();
    const p = program(gate.answer);
    const { page, clock } = start(p, [1, 2, 3]);
    await clock.advance(500);
    // Close the Baron's stop by hand while the places are found.
    stopOf('Baron Rivendare')?.querySelector<HTMLButtonElement>('.stop-toggle')?.click();
    gate.open();
    await clock.until(page.whenIdle());
    expect(whereOf('Onyxia')).toContain("Onyxia's Lair");
    expect(stopOf('Baron Rivendare')?.classList.contains('closed')).toBe(true);
    expect(stopOf('Ramstein the Gorger')?.classList.contains('open')).toBe(true);
    // Onyxia became a raid, so her stop has a new id and shows closed.
    expect(stopOf('Onyxia')?.classList.contains('closed')).toBe(true);
  });

  it('Forget empties both lists, so the next build asks for the place again (RD8)', async () => {
    const p = program(known);
    const { page, clock } = start(p, [1]);
    await clock.until(page.whenIdle());
    p.file.text = p.file.puts.at(-1) ?? '';
    byId<HTMLButtonElement>('forget-button').click();
    await clock.advance(0);
    await clock.advance(0);
    document.querySelector<HTMLButtonElement>('#forget-dialog .forget-confirm')?.click();
    await clock.until(page.whenForgotten());
    expect(p.file.puts.at(-1)).toBe(EMPTY_SAVED_FILE);
    p.file.text = EMPTY_SAVED_FILE;
    byId<HTMLButtonElement>('build-button').click();
    await clock.until(page.whenIdle());
    expect(p.asked).toEqual(['Ramstein the Gorger', 'Ramstein the Gorger']);
  });

  it('keeps both lists in memory when the Forget write fails (RD8)', async () => {
    const file = newFakeFile();
    // One older saved item, so Forget has something to ask about.
    file.text = JSON.stringify({
      version: 1,
      lookups: [{ itemId: 99, savedAt: new Date(NOW).toISOString(), facts: factsFor(99) }],
    });
    file.putStatus = 500; // every write fails: the item and place stay in memory only
    const p = program(known, file);
    const { page, clock } = start(p, [1]);
    await clock.until(page.whenIdle());
    byId<HTMLButtonElement>('forget-button').click();
    await clock.advance(0);
    await clock.advance(0);
    document.querySelector<HTMLButtonElement>('#forget-dialog .forget-confirm')?.click();
    await clock.until(page.whenForgotten());
    expect(text('fresh-message')).toBe('The saved lookups could not be forgotten.');
    // The next save works and still carries what was kept in memory.
    file.putStatus = 204;
    byId<HTMLButtonElement>('build-button').click();
    await clock.until(page.whenIdle());
    expect(p.asked).toEqual(['Ramstein the Gorger']);
    const saved = lastSaved(file);
    expect(saved.places?.map((place) => place.boss)).toEqual(['Ramstein the Gorger']);
    expect(saved.lookups?.map((entry) => entry.itemId).sort()).toEqual([1, 99]);
  });

  it('reads an older file with no places, and drops one bad saved place alone', async () => {
    const file = newFakeFile();
    file.text = JSON.stringify({
      version: 1,
      lookups: [],
      places: [
        savedPlace('Onyxia', ONYXIA),
        { boss: 'Baron Rivendare', name: 42, type: 'Dungeon', area: 'x', savedAt: 'x' },
      ],
    });
    const p = program(known, file);
    const { page, clock } = start(p, [2, 3]);
    await clock.until(page.whenIdle());
    expect(p.asked).toEqual(['Baron Rivendare']);
    expect(text('file-notice')).toBe('');

    buildPage();
    const old = program(known); // newFakeFile() is a version 1 file with no places
    const second = start(old, [1]);
    await second.clock.until(second.page.whenIdle());
    expect(old.asked).toEqual(['Ramstein the Gorger']);
    expect(text('file-notice')).toBe('');
  });

  it('waits as told after a 429 on a place, then asks once more', async () => {
    let first = true;
    const p = program((boss) => {
      if (first) {
        first = false;
        return reply(429, { kind: 'rate-limited', message: 'm', retryAfterSeconds: 2 });
      }
      return known(boss);
    });
    const { page, clock } = start(p, [1]);
    await clock.until(page.whenIdle());
    expect(p.asked).toEqual(['Ramstein the Gorger', 'Ramstein the Gorger']);
    expect(whereOf('Ramstein the Gorger')).toContain('Stratholme');
  });
});
