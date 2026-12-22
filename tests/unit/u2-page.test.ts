// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { PageFetch } from '../../src/web/itemLookup.js';
import { initPage } from '../../src/web/pageController.js';
import { addBanner, withSavedFile } from '../helpers/pageFixtures.js';

// U3: the page also asks for the saved file; this fake answers it with an empty good file.
const init = (fetchFn: PageFetch) => initPage(document, withSavedFile(fetchFn));

const itemBody = JSON.parse(
  readFileSync(join(process.cwd(), 'tests/fixtures/wowhead/item-18723-drop.json'), 'utf8'),
) as unknown;

function buildPage(): void {
  document.body.replaceChildren();
  const mk = (tag: string, id: string): void => {
    const node = document.createElement(tag);
    node.id = id;
    document.body.appendChild(node);
  };
  mk('textarea', 'gear-input');
  const btn = document.createElement('button');
  btn.id = 'build-button';
  btn.textContent = 'Build route';
  document.body.appendChild(btn);
  for (const id of ['paste-message', 'character-line', 'progress-line', 'counts-line']) {
    mk('p', id);
  }
  mk('p', 'failure-line');
  mk('div', 'route-area');
  mk('div', 'sheet-area');
  addBanner(document);
}

const gearJson = (items: unknown[]): string =>
  JSON.stringify({ player: { race: 'RaceHuman', equipment: { items } } });

const facts = (id: number) => ({
  itemId: id,
  name: `Thing ${id}`,
  iconUrl: 'https://wow.zamimg.com/images/wow/icons/large/inv_misc_questionmark.jpg',
  slot: 'Neck',
  quality: 'epic',
  detailsText: '',
  sources: [],
});

const ok = (body: unknown) =>
  Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
const idOf = (url: string): number => Number(url.split('/').pop());

const textarea = () => document.getElementById('gear-input') as HTMLTextAreaElement;
const button = () => document.getElementById('build-button') as HTMLButtonElement;
const text = (id: string) => document.getElementById(id)?.textContent ?? '';
function paste(value: string): void {
  textarea().value = value;
  textarea().dispatchEvent(new Event('input'));
}

beforeEach(buildPage);

describe('U2 page', () => {
  it('shows the sheet prompt and a disabled button before anything is pasted', () => {
    init(() => ok({}));
    expect(text('sheet-area')).toBe('Paste a gear set');
    expect(button().disabled).toBe(true);
    expect(button().textContent).toBe('Build route');
  });

  it('shows "Building..." and disables the box while a lookup runs', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const fetchFn: PageFetch = async (url) => {
      await gate;
      return { ok: true, status: 200, json: () => Promise.resolve(facts(idOf(url))) };
    };
    const page = init(fetchFn);
    paste(gearJson([{ id: 1 }]));
    button().click();
    expect(button().textContent).toBe('Building...');
    expect(textarea().disabled).toBe(true);
    release();
    await page.whenIdle();
    expect(button().textContent).toBe('Build route');
    expect(textarea().disabled).toBe(false);
  });

  it('shows the message under the box and keeps the text, then clears it on a new paste', async () => {
    const page = init(() => ok({}));
    paste('nonsense');
    button().click();
    await page.whenIdle();
    expect(text('paste-message')).toContain('could not be read');
    expect(textarea().value).toBe('nonsense');
    paste('nonsense 2');
    expect(text('paste-message')).toBe('');
  });

  it('shows the empty-list message and the skipped-entries message', async () => {
    const page = init(() => ok({}));
    paste(gearJson([]));
    button().click();
    await page.whenIdle();
    expect(text('paste-message')).toBe('The gear set holds no items.');
    paste(gearJson([{}, {}]));
    button().click();
    await page.whenIdle();
    expect(text('paste-message')).toContain('entry 1, entry 2');
  });

  it('draws the sheet as soon as gear is read, with slots loading', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const fetchFn: PageFetch = async (url) => {
      await gate;
      return { ok: true, status: 200, json: () => Promise.resolve(facts(idOf(url))) };
    };
    const page = init(fetchFn);
    paste(gearJson([{ id: 1 }, { id: 2 }]));
    button().click();
    expect(document.querySelectorAll('#sheet-area .slot.loading')).toHaveLength(2);
    expect(text('sheet-area')).toContain('Human');
    release();
    await page.whenIdle();
    expect(document.querySelectorAll('#sheet-area .slot.loading')).toHaveLength(0);
  });

  it('fills the slots one by one as answers arrive', async () => {
    const seenWhileSecond: number[] = [];
    const fetchFn: PageFetch = (url) => {
      if (idOf(url) === 2) {
        seenWhileSecond.push(document.querySelectorAll('#sheet-area .slot.loading').length);
      }
      return ok(facts(idOf(url)));
    };
    const page = init(fetchFn);
    paste(gearJson([{ id: 1 }, { id: 2 }]));
    button().click();
    await page.whenIdle();
    expect(seenWhileSecond).toEqual([1]);
    expect(text('sheet-area')).toContain('Thing 1');
    expect(text('sheet-area')).toContain('Thing 2');
  });

  it('leaves the item id as a placeholder when a lookup fails', async () => {
    const fetchFn: PageFetch = (url) =>
      idOf(url) === 7
        ? Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
        : ok(facts(idOf(url)));
    const page = init(fetchFn);
    paste(gearJson([{ id: 7 }, { id: 8 }]));
    button().click();
    await page.whenIdle();
    expect(document.querySelectorAll('#sheet-area .slot.not-found')).toHaveLength(1);
    expect(text('sheet-area')).toContain('Item 7');
    expect(text('sheet-area')).toContain('Thing 8');
  });

  it('builds a route and shows skipped entries as a message with the rest used', async () => {
    const page = init((url) =>
      ok({ ...facts(idOf(url)), ...(itemBody as object), itemId: idOf(url) }),
    );
    paste(gearJson([{ id: 5 }, {}]));
    button().click();
    await page.whenIdle();
    expect(page.getState()).toBe('route-shown');
    expect(text('paste-message')).toContain('entry 2');
    expect(text('sheet-area')).toContain('Owned 0/');
  });
});
