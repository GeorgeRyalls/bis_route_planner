// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import { lookupItem } from '../../src/web/itemLookup.js';
import type { PageFetch } from '../../src/web/itemLookup.js';
import { initPage } from '../../src/web/pageController.js';
import type { PageController } from '../../src/web/pageController.js';
import { addBanner, withSavedFile } from '../helpers/pageFixtures.js';

// U3: the page also asks for the saved file; this fake answers it with an empty good file.
const init = (fetchFn: PageFetch): PageController => initPage(document, withSavedFile(fetchFn));

function add(tag: string, id: string, parent: HTMLElement): HTMLElement {
  const node = document.createElement(tag);
  node.id = id;
  parent.appendChild(node);
  return node;
}

function buildPage(): void {
  document.body.replaceChildren();
  add('textarea', 'gear-input', document.body);
  add('button', 'build-button', document.body);
  for (const id of [
    'paste-message',
    'character-line',
    'progress-line',
    'counts-line',
    'failure-line',
  ]) {
    add('p', id, document.body);
  }
  add('div', 'route-area', document.body);
  add('div', 'sheet-area', document.body);
  addBanner(document);
}

const gearJson = (ids: number[], extra = ''): string =>
  JSON.stringify({
    player: {
      race: 'RaceHuman',
      class: 'ClassPaladin',
      profession1: 'Enchanting',
      equipment: { items: ids.map((id) => ({ id })) },
      ...(extra === '' ? {} : { extra }),
    },
  });

function factsFor(id: number, name = `Item ${id}`, dropper = 'Some Boss'): unknown {
  return {
    itemId: id,
    name,
    iconUrl: '',
    slot: 'Neck',
    quality: 'epic',
    detailsText: '',
    sources: [
      {
        sourceId: `drop-${id}-0`,
        kind: 'dungeon',
        placeName: dropper,
        zone: 'Unknown',
        continent: 'Unknown',
        dropChance: 11.13,
        lockout: null,
        prerequisite: null,
      },
    ],
  };
}

function okReply(body: unknown) {
  return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
}

const textarea = () => document.getElementById('gear-input') as HTMLTextAreaElement;
const button = () => document.getElementById('build-button') as HTMLButtonElement;
const text = (id: string) => document.getElementById(id)?.textContent ?? '';

function paste(value: string): void {
  textarea().value = value;
  textarea().dispatchEvent(new Event('input'));
}

async function clickBuild(page: PageController): Promise<void> {
  button().click();
  await page.whenIdle();
}

beforeEach(buildPage);

describe('PageController', () => {
  it('keeps Build route disabled until there is text, then enables it (BR1.1)', () => {
    init(() => okReply({}));
    expect(button().disabled).toBe(true);
    paste('{}');
    expect(button().disabled).toBe(false);
    paste('   ');
    expect(button().disabled).toBe(true);
  });

  it('builds a numbered route with the character line and counts (happy path)', async () => {
    const fetchFn: PageFetch = (url) => okReply(factsFor(Number(url.split('/').pop()), 'Necklace'));
    const page = init(fetchFn);
    paste(gearJson([101, 102]));
    await clickBuild(page);
    expect(page.getState()).toBe('route-shown');
    expect(text('character-line')).toBe('Human - Paladin - Enchanting');
    // U5 route markup: the stop heading shows its number, kind and place.
    expect(document.querySelector('#route-area .stop-toggle')?.textContent).toBe(
      '1. DUNGEON Some Boss',
    );
    expect(text('route-area')).toContain('11.13% drop chance');
    expect(text('counts-line')).toContain('2 items imported');
    expect(text('progress-line')).toBe('2 of 2 looked up');
    expect(text('failure-line')).toBe('');
  });

  it('keeps the text and shows one line when the paste is unreadable (BR1.6)', async () => {
    const page = init(() => okReply({}));
    paste('this is not json');
    await clickBuild(page);
    expect(page.getState()).toBe('ready');
    expect(textarea().value).toBe('this is not json');
    expect(text('paste-message')).toContain('could not be read');
    expect(text('route-area')).toBe('');
  });

  it('looks up to two items at a time and asks once per distinct id (BR2.1, BR1.6)', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const seen: string[] = [];
    const fetchFn: PageFetch = async (url) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      seen.push(url);
      await new Promise((resolve) => setTimeout(resolve, 300)); // longer than the 200 ms spacing
      inFlight -= 1;
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve(factsFor(Number(url.split('/').pop()))),
      };
    };
    const page = init(fetchFn);
    paste(gearJson([5, 6, 5]));
    await clickBuild(page);
    expect(maxInFlight).toBe(2);
    // U3: the place step asks for the bosses afterwards; only item requests are counted here.
    expect(seen.filter((url) => url.startsWith('/api/items/'))).toEqual([
      '/api/items/5',
      '/api/items/6',
    ]);
  });

  it('carries on after one failed lookup and says how many failed (BR2.2)', async () => {
    const fetchFn: PageFetch = (url) => {
      const id = Number(url.split('/').pop());
      return id === 7
        ? Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) })
        : okReply(factsFor(id));
    };
    const page = init(fetchFn);
    paste(gearJson([7, 8]));
    await clickBuild(page);
    expect(page.getState()).toBe('route-shown');
    expect(text('failure-line')).toContain('1 item could not be placed');
    expect(text('route-area')).toContain('Item 8');
  });

  it('shows markup in an item name as plain text (BR4.1)', async () => {
    const evil = '<img src=x onerror=alert(1)>';
    const page = init((url) => okReply(factsFor(Number(url.split('/').pop()), evil)));
    paste(gearJson([9]));
    await clickBuild(page);
    expect(text('route-area')).toContain(evil);
    expect(document.getElementById('route-area')?.querySelector('img')).toBeNull();
  });

  it('tells the person to start the program when it cannot be reached', async () => {
    const page = init(() => Promise.reject(new TypeError('fetch failed')));
    paste(gearJson([10, 11]));
    await clickBuild(page);
    expect(page.getState()).toBe('ready');
    expect(text('paste-message')).toContain('npm start');
    expect(button().disabled).toBe(false);
  });

  it('keeps Build route disabled while looking up', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn: PageFetch = async (url) => {
      await gate;
      return {
        ok: true,
        status: 200,
        json: () => Promise.resolve(factsFor(Number(url.split('/').pop()))),
      };
    };
    const page = init(fetchFn);
    paste(gearJson([12]));
    button().click();
    expect(page.getState()).toBe('looking-up');
    expect(button().disabled).toBe(true);
    release();
    await page.whenIdle();
    expect(button().disabled).toBe(false);
  });
});

describe('ItemLookup', () => {
  it('treats a never-answering program as a timeout', async () => {
    const hang: PageFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const reply = await lookupItem(1, hang, 30);
    expect(reply).toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('treats an answer it does not understand as failed', async () => {
    const reply = await lookupItem(1, () => okReply({ nope: true }));
    expect(reply).toMatchObject({ ok: false, reason: 'failed' });
  });
});
