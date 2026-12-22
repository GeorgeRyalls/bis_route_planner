// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseItemAnswer } from '../../src/server/wowheadReader.js';
import type { ItemFacts } from '../../src/shared/types.js';
import type { PageFetch } from '../../src/web/itemLookup.js';
import { initPage } from '../../src/web/pageController.js';
import { FakeClock } from '../helpers/fakeClock.js';
import { addBanner, newFakeFile, withSavedFile } from '../helpers/pageFixtures.js';
import type { FakeFile } from '../helpers/pageFixtures.js';

const fixture = readFileSync(
  join(process.cwd(), 'tests/fixtures/wowhead/item-18723-drop.json'),
  'utf8',
);
const factsFor = (id: number, name = `Fresh ${id}`): ItemFacts => {
  const facts = parseItemAnswer(id, fixture);
  if (facts === null) throw new Error('fixture could not be read');
  return { ...facts, name };
};

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-17T12:00:00.000Z');
const idOf = (url: string): number => Number(url.split('/').pop());
const reply = (status: number, body: unknown = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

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

const gearJson = (ids: number[]): string =>
  JSON.stringify({
    player: { race: 'RaceHuman', equipment: { items: ids.map((id) => ({ id })) } },
  });

const textarea = () => document.getElementById('gear-input') as HTMLTextAreaElement;
const button = () => document.getElementById('build-button') as HTMLButtonElement;
const retry = () => document.getElementById('retry-button') as HTMLButtonElement;
const banner = () => document.getElementById('stale-banner') as HTMLElement;
const text = (id: string) => document.getElementById(id)?.textContent ?? '';
const slots = () => [...document.querySelectorAll('#sheet-area .slot')];

function paste(value: string): void {
  textarea().value = value;
  textarea().dispatchEvent(new Event('input'));
}

function savedFile(ids: number[], daysAgo: number): string {
  return JSON.stringify({
    version: 1,
    lookups: ids.map((id) => ({
      itemId: id,
      savedAt: new Date(NOW - daysAgo * DAY).toISOString(),
      facts: factsFor(id, `Saved ${id}`),
    })),
  });
}

/** A page with a fake clock, a fake saved file, and `answer` deciding each item's reply. */
function setup(answer: (id: number) => ReturnType<typeof reply> | Promise<never>, file: FakeFile) {
  const clock = new FakeClock(NOW);
  const fetchFn: PageFetch = withSavedFile((url) => {
    const id = idOf(url);
    return Promise.resolve(answer(id));
  }, file);
  const page = initPage(document, fetchFn, { clock });
  return { clock, page };
}

beforeEach(buildPage);

describe('U3 page: progress, stale items, banner and Retry', () => {
  it('shows "n of N looked up" and fills each slot as its answer arrives (BR1.7)', async () => {
    const clock = new FakeClock(NOW);
    const gates = new Map<number, () => void>();
    const fetchFn: PageFetch = withSavedFile(
      (url) =>
        new Promise((resolve) => {
          const id = idOf(url);
          gates.set(id, () => resolve(reply(200, factsFor(id))));
        }),
    );
    const page = initPage(document, fetchFn, { clock });
    paste(gearJson([1, 2]));
    button().click();
    await clock.advance(0);
    expect(text('progress-line')).toBe('0 of 2 looked up');
    expect(button().disabled).toBe(true);
    gates.get(1)?.();
    await clock.advance(0);
    expect(text('progress-line')).toBe('1 of 2 looked up');
    expect(text('sheet-area')).toContain('Fresh 1');
    expect(slots().filter((s) => s.classList.contains('loading'))).toHaveLength(1);
    await clock.advance(300);
    gates.get(2)?.();
    await clock.until(page.whenIdle());
    expect(text('progress-line')).toBe('2 of 2 looked up');
    expect(page.getState()).toBe('route-shown');
  });

  it('marks stale slots with their age and shows the banner with the oldest age (BR1.8)', async () => {
    const file = newFakeFile();
    file.text = JSON.stringify({
      version: 1,
      lookups: [...JSON.parse(savedFile([1], 3)).lookups, ...JSON.parse(savedFile([2], 5)).lookups],
    });
    const { clock, page } = setup((id) => (id === 3 ? reply(200, factsFor(3)) : reply(502)), file);
    paste(gearJson([1, 2, 3]));
    button().click();
    await clock.until(page.whenIdle());
    expect(banner().hidden).toBe(false);
    expect(text('stale-text')).toContain('5 days ago');
    expect(text('stale-text')).toContain("Wowhead couldn't be reached");
    expect(slots().filter((s) => s.classList.contains('stale'))).toHaveLength(2);
    expect(text('sheet-area')).toContain('stale (3 days)');
    expect(text('sheet-area')).toContain('Saved 1');
    expect(text('sheet-area')).toContain('Fresh 3');
    expect(page.getState()).toBe('route-shown');
  });

  it('saves the good answers once at the end, with the current time (BR1.2)', async () => {
    const file = newFakeFile();
    const { clock, page } = setup((id) => reply(200, factsFor(id)), file);
    paste(gearJson([1, 2]));
    button().click();
    await clock.until(page.whenIdle());
    expect(file.gets).toBe(1);
    expect(file.puts).toHaveLength(1);
    const saved = JSON.parse(file.puts[0] ?? '') as {
      version: number;
      lookups: { savedAt: string }[];
    };
    expect(saved.version).toBe(1);
    expect(saved.lookups).toHaveLength(2);
    expect(saved.lookups[0]?.savedAt).toBe(new Date(clock.now()).toISOString());
    expect(banner().hidden).toBe(true);
  });

  it('Retry that succeeds hides the banner and labels and rebuilds the route', async () => {
    const file = newFakeFile();
    file.text = savedFile([1], 2);
    let up = false;
    const { clock, page } = setup((id) => (up ? reply(200, factsFor(id)) : reply(502)), file);
    paste(gearJson([1]));
    button().click();
    await clock.until(page.whenIdle());
    expect(banner().hidden).toBe(false);
    expect(text('route-area')).toContain('Saved 1');

    up = true;
    retry().click();
    expect(text('stale-text')).toBe('Retrying...');
    expect(retry().disabled).toBe(true);
    expect(button().disabled).toBe(true);
    await clock.until(page.whenIdle());
    expect(banner().hidden).toBe(true);
    expect(document.querySelectorAll('#sheet-area .stale')).toHaveLength(0);
    expect(text('sheet-area')).toContain('Fresh 1');
    expect(text('route-area')).toContain('Fresh 1');
    expect(text('route-area')).not.toContain('Saved 1');
    expect(retry().disabled).toBe(false);
  });

  it('Retry that fails keeps the banner and the stale items', async () => {
    const file = newFakeFile();
    file.text = savedFile([1], 2);
    const { clock, page } = setup(() => reply(504), file);
    paste(gearJson([1]));
    button().click();
    await clock.until(page.whenIdle());
    retry().click();
    await clock.until(page.whenIdle());
    expect(banner().hidden).toBe(false);
    expect(text('stale-text')).toContain('2 days ago');
    expect(document.querySelectorAll('#sheet-area .stale')).toHaveLength(1);
    expect(page.getState()).toBe('route-shown');
  });

  it('a partly successful Retry updates the fresh items and keeps the banner for the rest', async () => {
    const file = newFakeFile();
    file.text = JSON.stringify({
      version: 1,
      lookups: [...JSON.parse(savedFile([1], 4)).lookups, ...JSON.parse(savedFile([2], 1)).lookups],
    });
    let oneIsUp = false;
    const { clock, page } = setup(
      (id) => (id === 1 && oneIsUp ? reply(200, factsFor(1)) : reply(502)),
      file,
    );
    paste(gearJson([1, 2]));
    button().click();
    await clock.until(page.whenIdle());
    expect(text('stale-text')).toContain('4 days ago');

    oneIsUp = true;
    retry().click();
    await clock.until(page.whenIdle());
    expect(banner().hidden).toBe(false);
    expect(text('stale-text')).toContain('1 day ago');
    expect(document.querySelectorAll('#sheet-area .stale')).toHaveLength(1);
    expect(text('sheet-area')).toContain('Fresh 1');
    expect(text('sheet-area')).toContain('Saved 2');
  });

  it('shows a damaged saved file as one notice and carries on as if empty', async () => {
    const file = newFakeFile();
    file.text = '{"version":2,"lookups":[]}';
    const { clock, page } = setup((id) => reply(200, factsFor(id)), file);
    paste(gearJson([1]));
    button().click();
    await clock.until(page.whenIdle());
    const notice = text('file-notice');
    expect(notice.match(/could not be read/g)).toHaveLength(1);
    expect(notice).not.toContain('could not be saved');
    expect(page.getState()).toBe('route-shown');
    expect(file.puts).toHaveLength(1); // the next save replaces the damaged file
  });

  it('says once that results were not saved, keeps them in memory, and tries again next run', async () => {
    const file = newFakeFile();
    file.putStatus = 500;
    const { clock, page } = setup((id) => reply(200, factsFor(id)), file);
    paste(gearJson([1]));
    button().click();
    await clock.until(page.whenIdle());
    expect(text('file-notice').match(/could not be saved/g)).toHaveLength(1);
    expect(text('route-area')).toContain('Fresh 1');

    file.putStatus = 204;
    button().click();
    await clock.until(page.whenIdle());
    expect(text('file-notice')).toBe(''); // cleared at the start of the run, saved this time
    expect(file.puts).toHaveLength(2);
  });

  it('keeps Build route and Retry disabled for the whole run', async () => {
    const file = newFakeFile();
    file.text = savedFile([1], 1);
    const { clock, page } = setup(() => reply(502), file);
    paste(gearJson([1]));
    button().click();
    expect(button().disabled).toBe(true);
    expect(retry().disabled).toBe(true);
    await clock.until(page.whenIdle());
    expect(button().disabled).toBe(false);
    expect(retry().disabled).toBe(false);
    button().click();
    expect(button().disabled).toBe(true);
    await clock.until(page.whenIdle());
  });

  it('shows a 404 item as not found even when a saved result exists, with no banner', async () => {
    const file = newFakeFile();
    file.text = savedFile([1], 1);
    const { clock, page } = setup((id) => (id === 1 ? reply(404) : reply(200, factsFor(id))), file);
    paste(gearJson([1, 2]));
    button().click();
    await clock.until(page.whenIdle());
    expect(banner().hidden).toBe(true);
    expect(document.querySelectorAll('#sheet-area .not-found')).toHaveLength(1);
    expect(text('failure-line')).toContain('1 item could not be placed');
  });
});
