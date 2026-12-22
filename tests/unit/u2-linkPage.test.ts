// @vitest-environment happy-dom
// U2 link import, Layer 5: LinkImporter, LinkItemList, linkClient and the sheet placement for a
// gear set from a link (frontend-components.md; L1, L2, L6 to L10; PD5, PD7, PD8; SD12). The local
// program is a fake fetch; nothing is fetched for real.
import { beforeEach, describe, expect, it } from 'vitest';
import type { LinkItem } from '../../src/shared/linkItems.js';
import { gearSetFromLinkItems } from '../../src/shared/linkItems.js';
import type { ItemFacts } from '../../src/shared/types.js';
import { createGearSheet } from '../../src/web/gearSheet.js';
import type { PageFetch } from '../../src/web/itemLookup.js';
import { createItemTooltip } from '../../src/web/itemTooltip.js';
import {
  isWebAddress,
  LINK_MESSAGES,
  LINK_REQUEST_LIMIT_MS,
  readLink,
} from '../../src/web/linkClient.js';
import {
  ALTERNATIVES_PART_TITLE,
  BEST_PART_TITLE,
  CHANGE_LIST_LABEL,
  createLinkItemList,
  LIST_QUESTION,
  listChoiceText,
  NO_BIS_NOTE,
} from '../../src/web/linkImporter.js';
import {
  EMPTY_ROUTE_TEXT,
  FORGET_UNREADABLE_QUESTION,
  FORGOTTEN_TEXT,
  forgetQuestion,
  initPage,
  NOT_FORGOTTEN_TEXT,
  NOTHING_SAVED_TEXT,
} from '../../src/web/pageController.js';
import { facts as claudeFacts, GEAR_IDS } from '../fixtures/claude/answers.js';
import { FakeClock } from '../helpers/fakeClock.js';
import {
  addBanner,
  newFakeFile,
  newFakeTicks,
  SAVED_URL,
  TICKS_URL,
  withSavedFile,
} from '../helpers/pageFixtures.js';
import type { FakeFile, FakeTicks } from '../helpers/pageFixtures.js';

const LINK = 'https://www.wowhead.com/classic/guide/classes/paladin/healer-bis-gear-pve-phase-3';
const ICON = 'https://wow.zamimg.com/images/wow/icons/large/inv_misc_questionmark.jpg';

function buildPage(): void {
  document.body.replaceChildren();
  const mk = (tag: string, id: string): HTMLElement => {
    const node = document.createElement(tag);
    node.id = id;
    document.body.appendChild(node);
    return node;
  };
  mk('textarea', 'gear-input');
  mk('button', 'build-button').textContent = 'Build route';
  for (const id of ['paste-message', 'character-line', 'progress-line', 'counts-line']) {
    mk('p', id);
  }
  mk('p', 'failure-line');
  mk('div', 'route-area');
  mk('div', 'sheet-area');
  addBanner(document);
  (mk('input', 'link-input') as HTMLInputElement).type = 'text';
  mk('button', 'link-button').textContent = 'Read link';
  mk('p', 'link-message');
  mk('div', 'link-list');
  // U2 StartFresh (L13, L14).
  mk('button', 'clear-button').textContent = 'Clear';
  mk('button', 'forget-button').textContent = 'Forget saved lookups';
  mk('p', 'fresh-message');
  mk('dialog', 'forget-dialog');
}

const facts = (id: number, slot = 'Neck'): ItemFacts => ({
  itemId: id,
  name: `Thing ${id}`,
  iconUrl: ICON,
  slot,
  quality: 'epic',
  detailsText: '',
  sources: [],
});

const reply = (status: number, body: unknown) =>
  Promise.resolve({ ok: status < 300, status, json: () => Promise.resolve(body) });

// All three are best in slot, so they start ticked (L12); the second change's own tests below
// use mixed answers.
const ITEMS: LinkItem[] = [
  { itemId: 12640, name: 'Lionheart Helm', group: 'Phase 1', list: 'Phase 1', bis: true },
  { itemId: 13404, name: 'Mask of the Unforgiven', group: 'Phase 1', list: 'Phase 1', bis: true },
  { itemId: 18723, name: 'Animated Chain Necklace', group: 'Phase 1', list: 'Phase 1', bis: true },
];

interface Fake {
  fetchFn: PageFetch;
  /** Every item id looked up. */
  lookedUp: number[];
  /** Every link request body. */
  linkBodies: string[];
}

/** The local program: the link route answers `linkAnswer`, items answer their facts. */
function fakeProgram(
  linkAnswer: () => ReturnType<PageFetch> = () =>
    reply(200, { items: ITEMS, bisRule: 'name-column', bisFound: true, leftOut: 0 }),
  slots: Record<number, string> = {},
  file: FakeFile = newFakeFile(),
  ticks: FakeTicks = newFakeTicks(),
): Fake {
  const lookedUp: number[] = [];
  const linkBodies: string[] = [];
  const inner: PageFetch = (url, init) => {
    if (url === '/api/link-items') {
      linkBodies.push(init.body ?? '');
      return linkAnswer();
    }
    if (url.startsWith('/api/items/')) {
      const id = Number(url.split('/').pop());
      lookedUp.push(id);
      return reply(200, facts(id, slots[id] ?? 'Neck'));
    }
    return reply(404, { kind: 'not-found', message: 'x' });
  };
  return { fetchFn: withSavedFile(inner, file, ticks), lookedUp, linkBodies };
}

const byId = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const linkInput = () => byId<HTMLInputElement>('link-input');
const readButton = () => byId<HTMLButtonElement>('link-button');
const text = (id: string) => byId(id).textContent ?? '';
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('#link-list .link-tick')];
const listButton = (cls: string) =>
  document.querySelector<HTMLButtonElement>(`#link-list .${cls}`) as HTMLButtonElement;
const count = () => document.querySelector('#link-list .link-count')?.textContent ?? '';

function typeLink(value: string): void {
  linkInput().value = value;
  linkInput().dispatchEvent(new Event('input'));
}

function untick(index: number): void {
  const box = boxes()[index] as HTMLInputElement;
  box.checked = false;
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

async function readListed(fake: Fake, clock: FakeClock) {
  const page = initPage(document, fake.fetchFn, { clock });
  typeLink(LINK);
  readButton().click();
  await clock.until(page.whenLinkRead());
  return page;
}

beforeEach(buildPage);

describe('U2 link box: reading (L1, L2, L10, AC1.3.3)', () => {
  it('keeps Read link disabled while the box is empty, and enables it with text', () => {
    initPage(document, fakeProgram().fetchFn, { clock: new FakeClock() });
    expect(readButton().disabled).toBe(true);
    expect(byId('link-list').hidden).toBe(true);
    typeLink(LINK);
    expect(readButton().disabled).toBe(false);
    typeLink('   ');
    expect(readButton().disabled).toBe(true);
  });

  it('shows "Reading the page..." and locks both boxes while waiting', async () => {
    const clock = new FakeClock();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const fake = fakeProgram(async () => {
      await gate;
      return reply(200, { items: ITEMS, leftOut: 0 });
    });
    const page = initPage(document, fake.fetchFn, { clock });
    byId<HTMLTextAreaElement>('gear-input').value = '{}';
    byId('gear-input').dispatchEvent(new Event('input'));
    typeLink(LINK);
    readButton().click();
    expect(text('link-message')).toBe('Reading the page...');
    expect(readButton().disabled).toBe(true);
    expect(linkInput().disabled).toBe(true);
    expect(byId<HTMLTextAreaElement>('gear-input').disabled).toBe(true);
    expect(byId<HTMLButtonElement>('build-button').disabled).toBe(true);
    release();
    await clock.until(page.whenLinkRead());
    expect(text('link-message')).toBe('');
    expect(readButton().disabled).toBe(false);
    expect(byId<HTMLButtonElement>('build-button').disabled).toBe(false);
    expect(JSON.parse(fake.linkBodies[0] ?? '')).toEqual({ url: LINK });
  });

  it('shows "That is not a web address" without contacting anything', async () => {
    const clock = new FakeClock();
    const fake = fakeProgram();
    const page = initPage(document, fake.fetchFn, { clock });
    for (const bad of ['www.wowhead.com', 'ftp://x.example/', 'https://u:p@x.example/']) {
      typeLink(bad);
      readButton().click();
      await clock.until(page.whenLinkRead());
      expect(text('link-message')).toBe(LINK_MESSAGES.notALink);
    }
    expect(fake.linkBodies).toHaveLength(0);
  });

  it('shows each L10 message and changes nothing else', async () => {
    const cases: [() => ReturnType<PageFetch>, string][] = [
      [() => reply(400, { kind: 'not-a-link', message: 'x' }), 'That is not a web address'],
      [() => reply(502, { kind: 'unreachable', message: 'x' }), "Couldn't reach that page"],
      [() => reply(502, { kind: 'too-big', message: 'x' }), 'That page is too big to read'],
      [() => reply(502, { kind: 'not-a-web-page', message: 'x' }), "That isn't a web page"],
      [
        () => reply(422, { kind: 'no-items', message: 'x' }),
        'No Wowhead item links found on that page',
      ],
      [
        () => reply(429, { kind: 'busy', message: 'x' }),
        'Already reading a page, try again in a moment',
      ],
      [() => reply(403, { kind: 'forbidden-origin', message: 'x' }), LINK_MESSAGES.other],
      [() => reply(200, { items: [] }), LINK_MESSAGES.other],
      [() => Promise.reject(new TypeError('Failed to fetch')), LINK_MESSAGES.notRunning],
    ];
    for (const [answer, expected] of cases) {
      buildPage();
      const clock = new FakeClock();
      const page = initPage(document, fakeProgram(answer).fetchFn, { clock });
      byId<HTMLTextAreaElement>('gear-input').value = 'my json';
      const sheetBefore = text('sheet-area');
      typeLink(LINK);
      readButton().click();
      await clock.until(page.whenLinkRead());
      expect(text('link-message'), expected).toBe(expected);
      expect(byId<HTMLTextAreaElement>('gear-input').value).toBe('my json');
      expect(text('sheet-area')).toBe(sheetBefore);
      expect(text('route-area')).toBe('');
      expect(byId('link-list').hidden).toBe(true);
    }
    expect(LINK_MESSAGES.notRunning).toBe(
      "The app's local program isn't running. Start it again and reload the page.",
    );
  });

  it('gives up after 11 seconds with "Couldn\'t reach that page" (PD5)', async () => {
    const clock = new FakeClock();
    const never: PageFetch = () => new Promise(() => undefined);
    const result = readLink(never, LINK, clock);
    await clock.advance(LINK_REQUEST_LIMIT_MS - 1);
    let settled = false;
    void result.then(() => (settled = true));
    await clock.advance(0);
    expect(settled).toBe(false);
    await clock.advance(1);
    expect(await result).toEqual({ ok: false, message: LINK_MESSAGES.unreachable });
    expect(LINK_REQUEST_LIMIT_MS).toBe(11_000);
  });

  it('checks web addresses as L2 says', () => {
    expect(isWebAddress(LINK)).toBe(true);
    expect(isWebAddress('http://example.com')).toBe(true);
    expect(isWebAddress('https://user@example.com/')).toBe(false);
    expect(isWebAddress('mailto:a@example.com')).toBe(false);
    expect(isWebAddress('https://example.com/' + 'a'.repeat(2000))).toBe(false);
  });
});

describe('U2 link list (L6, L8, AC1.3.1, AC1.3.2)', () => {
  it('lists the items in order, all ticked, with names as plain text and ids, and the count', async () => {
    const clock = new FakeClock();
    const items = [
      ...ITEMS,
      { itemId: 7, name: '<b>Bold</b> & "odd"', group: 'Phase 1', list: 'Phase 1', bis: true },
    ];
    await readListed(
      fakeProgram(() => reply(200, { items, bisRule: 'best-rows', leftOut: 0 })),
      clock,
    );
    expect(byId('link-list').hidden).toBe(false);
    expect(boxes()).toHaveLength(4);
    expect(boxes().every((b) => b.checked)).toBe(true);
    expect(count()).toBe('4 of 4 ticked');
    const names = [...document.querySelectorAll('#link-list .link-name')].map((n) => n.textContent);
    expect(names).toEqual([...ITEMS.map((i) => i.name), '<b>Bold</b> & "odd"']);
    expect(document.querySelector('#link-list b')).toBeNull(); // SD12: never page code
    const ids = [...document.querySelectorAll('#link-list .link-id')].map((n) => n.textContent);
    expect(ids).toEqual(['12640', '13404', '18723', '7']);
    expect(document.querySelector('#link-list .link-left-out')).toBeNull();
  });

  it('says how many items were left out past 300', async () => {
    const clock = new FakeClock();
    await readListed(
      fakeProgram(() => reply(200, { items: ITEMS, leftOut: 12 })),
      clock,
    );
    expect(document.querySelector('#link-list .link-left-out')?.textContent).toBe(
      'The page had 12 more items; not all of them are listed.',
    );
  });

  it('builds the route from the ticked items only, through the same lookups (PD8)', async () => {
    const clock = new FakeClock();
    const fake = fakeProgram();
    const page = await readListed(fake, clock);
    untick(1);
    expect(count()).toBe('2 of 3 ticked');
    listButton('link-build').click();
    await clock.until(page.whenIdle());
    expect(fake.lookedUp.sort()).toEqual([12640, 18723]);
    expect(page.getState()).toBe('route-shown');
    expect(text('progress-line')).toBe('2 of 2 looked up');
    expect(text('route-area')).toContain('Thing 12640');
    expect(text('route-area')).not.toContain('Thing 13404');
  });

  it('ticks and unticks all, and disables Build route from these with none ticked', async () => {
    const clock = new FakeClock();
    await readListed(fakeProgram(), clock);
    listButton('link-untick-all').click();
    expect(boxes().some((b) => b.checked)).toBe(false);
    expect(count()).toBe('0 of 3 ticked');
    expect(listButton('link-build').disabled).toBe(true);
    listButton('link-tick-all').click();
    expect(boxes().every((b) => b.checked)).toBe(true);
    expect(count()).toBe('3 of 3 ticked');
    expect(listButton('link-build').disabled).toBe(false);
    for (let i = 0; i < 3; i += 1) untick(i);
    expect(listButton('link-build').disabled).toBe(true);
  });

  it('replaces the list when another link is read', async () => {
    const clock = new FakeClock();
    let answer = 0;
    const fake = fakeProgram(() => {
      answer += 1;
      return reply(200, {
        items:
          answer === 1 ? ITEMS : [{ itemId: 99, name: 'Other', group: 'G', list: 'G', bis: true }],
        bisRule: 'name-column',
        leftOut: 0,
      });
    });
    const page = await readListed(fake, clock);
    untick(0);
    typeLink('https://www.wowhead.com/classic/guide/other');
    readButton().click();
    await clock.until(page.whenLinkRead());
    expect(boxes()).toHaveLength(1);
    expect(count()).toBe('1 of 1 ticked');
    expect(document.querySelector('#link-list .link-name')?.textContent).toBe('Other');
  });

  it('locks the link box, the list and the JSON box while lookups run (L1)', async () => {
    const clock = new FakeClock();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const inner = fakeProgram();
    const fetchFn: PageFetch = async (url, init) => {
      if (url.startsWith('/api/items/')) await gate;
      return inner.fetchFn(url, init);
    };
    const page = await readListed({ ...inner, fetchFn }, clock);
    listButton('link-build').click();
    await clock.advance(0);
    expect(readButton().disabled).toBe(true);
    expect(linkInput().disabled).toBe(true);
    expect(boxes().every((b) => b.disabled)).toBe(true);
    expect(listButton('link-tick-all').disabled).toBe(true);
    expect(listButton('link-build').disabled).toBe(true);
    expect(byId<HTMLTextAreaElement>('gear-input').disabled).toBe(true);
    release();
    await clock.until(page.whenIdle());
    expect(readButton().disabled).toBe(false);
    expect(boxes().every((b) => !b.disabled)).toBe(true);
    expect(listButton('link-build').disabled).toBe(false);
  });

  it('shows "From a link" in the sheet header and no character line (L9)', async () => {
    const clock = new FakeClock();
    const page = await readListed(fakeProgram(), clock);
    listButton('link-build').click();
    await clock.until(page.whenIdle());
    expect(document.querySelector('#sheet-area .sheet-character')?.textContent).toBe('From a link');
    expect(text('character-line')).toBe('');
  });

  it('draws 300 rows, and ticks or unticks them all, in under 1 second each (PD7)', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const list = createLinkItemList(document, container, () => undefined);
    const many = Array.from({ length: 300 }, (_, i) => ({
      itemId: i + 1,
      name: `Item ${i + 1}`,
      group: `Group ${Math.floor(i / 20)}`,
      list: 'One list',
      bis: i % 2 === 0,
    }));
    let started = performance.now();
    list.show({ items: many, bisRule: 'best-rows', bisFound: true, leftOut: 0 });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(container.querySelectorAll('.link-row')).toHaveLength(300);
    started = performance.now();
    (container.querySelector('.link-untick-all') as HTMLButtonElement).click();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(list.ticked()).toHaveLength(0);
    started = performance.now();
    (container.querySelector('.link-tick-all') as HTMLButtonElement).click();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(list.ticked()).toHaveLength(300);
  });
});

const groupNames = () =>
  [...document.querySelectorAll('#link-list .link-group')].map((n) => n.textContent);
const ticked = () => boxes().map((b) => b.checked);
const clearButton = () => byId<HTMLButtonElement>('clear-button');
const forgetButton = () => byId<HTMLButtonElement>('forget-button');
const forgetDialog = () => byId<HTMLDialogElement>('forget-dialog');
const dialogOpen = () => forgetDialog().open || forgetDialog().hasAttribute('open');
const savedFileWith = (ids: number[]): string =>
  JSON.stringify({
    version: 1,
    lookups: ids.map((id) => ({ itemId: id, savedAt: new Date().toISOString(), facts: facts(id) })),
  });

/** The list's rows and headings in order: "## part", "# group", or "id [group]". */
const layout = (): string[] =>
  [...document.querySelectorAll('#link-list .link-rows > li')].map((n) => {
    if (n.classList.contains('link-part')) return `## ${n.textContent}`;
    if (n.classList.contains('link-group')) return `# ${n.textContent}`;
    const group = n.querySelector('.link-row-group')?.textContent;
    const id = n.querySelector('.link-id')?.textContent ?? '?';
    return group === undefined ? id : `${id} [${group}]`;
  });

describe('U2 link list: the two parts, groups and starting ticks (L11, L12, L17, AC1.3.6)', () => {
  const MIXED: LinkItem[] = [
    { itemId: 1, name: 'One', group: 'Phase 1 Best In Slot', list: 'P', bis: true },
    { itemId: 2, name: 'Two', group: 'Phase 1 Best In Slot', list: 'P', bis: false },
    { itemId: 3, name: 'Three', group: 'Materials', list: 'P', bis: false },
    { itemId: 4, name: 'Four', group: 'Head', list: 'P', bis: true },
    { itemId: 5, name: 'Five', group: 'Top of the page', list: 'Top of the page', bis: false },
  ];

  it('shows Best in slot (ticked, with groups) above Alternatives (unticked, by group)', async () => {
    const clock = new FakeClock();
    const fake = fakeProgram(() =>
      reply(200, { items: MIXED, bisRule: 'name-column', bisFound: true, leftOut: 0 }),
    );
    const page = await readListed(fake, clock);
    expect(layout()).toEqual([
      '## Best in slot',
      '1 [Phase 1 Best In Slot]',
      '4 [Head]',
      '## Alternatives',
      '# Phase 1 Best In Slot',
      '2',
      '# Materials',
      '3',
      '# Top of the page',
      '5',
    ]);
    expect(BEST_PART_TITLE).toBe('Best in slot');
    expect(ALTERNATIVES_PART_TITLE).toBe('Alternatives');
    expect(groupNames()).toEqual(['Phase 1 Best In Slot', 'Materials', 'Top of the page']);
    expect(ticked()).toEqual([true, true, false, false, false]);
    expect(count()).toBe('2 of 5 ticked');
    expect(document.querySelector('#link-list .link-no-bis')).toBeNull();
    expect(document.querySelector('#link-list .link-question')).toBeNull();
    expect(document.querySelector('#link-list .link-change-list')).toBeNull();
    listButton('link-build').click();
    await clock.until(page.whenIdle());
    expect(fake.lookedUp.sort()).toEqual([1, 4]);
  });

  it('shows only the groups under the L12 note when bisRule is none', async () => {
    const clock = new FakeClock();
    await readListed(
      fakeProgram(() => reply(200, { items: MIXED, bisRule: 'none', bisFound: false, leftOut: 0 })),
      clock,
    );
    expect(ticked().some(Boolean)).toBe(false);
    expect(layout()).toEqual([
      '# Phase 1 Best In Slot',
      '1',
      '2',
      '# Materials',
      '3',
      '# Head',
      '4',
      '# Top of the page',
      '5',
    ]);
    expect(count()).toBe('0 of 5 ticked');
    expect(listButton('link-build').disabled).toBe(true);
    expect(document.querySelector('#link-list .link-no-bis')?.textContent).toBe(NO_BIS_NOTE);
    expect(NO_BIS_NOTE).toBe("Couldn't tell which items are best in slot. Tick the ones you want.");
  });

  it('puts a missing or bad group under "Top of the page" and treats an odd bis as false', async () => {
    const clock = new FakeClock();
    const odd = [
      { itemId: 1, name: 'A', group: '   ', bis: 'yes' },
      { itemId: 2, name: 'B', group: 'x'.repeat(101), bis: 1 },
      { itemId: 3, name: 'C', bis: true },
      { itemId: 4, name: 'D', group: 7, bis: true },
      { itemId: 5, name: 'E', group: ' Real ', bis: false },
    ];
    await readListed(
      fakeProgram(() => reply(200, { items: odd, bisRule: 'best-rows', leftOut: 0 })),
      clock,
    );
    expect(layout()).toEqual([
      '## Best in slot',
      '3 [Top of the page]',
      '4 [Top of the page]',
      '## Alternatives',
      '# Top of the page',
      '1',
      '2',
      '# Real',
      '5',
    ]);
    expect(ticked()).toEqual([true, true, false, false, false]);
    expect(document.querySelector('#link-list .link-no-bis')).toBeNull();
  });

  it('treats a bad bisRule as none: no ticks, and the note (SD19)', async () => {
    const clock = new FakeClock();
    await readListed(
      fakeProgram(() => reply(200, { items: MIXED, bisRule: 'magic', bisFound: true, leftOut: 0 })),
      clock,
    );
    expect(ticked().some(Boolean)).toBe(false);
    expect(document.querySelector('#link-list .link-no-bis')?.textContent).toBe(NO_BIS_NOTE);
    expect(document.querySelector('#link-list .link-part')).toBeNull();
  });
});

describe('U2 Clear (L13, AC1.4.1, NFR1.6, NFR8.6)', () => {
  it('empties the boxes, the list, the sheet, the route and the lines, and keeps saved data', async () => {
    const clock = new FakeClock();
    const file = newFakeFile();
    const ticks = newFakeTicks();
    const fake = fakeProgram(undefined, {}, file, ticks);
    const page = await readListed(fake, clock);
    listButton('link-build').click();
    await clock.until(page.whenIdle());
    expect(page.getState()).toBe('route-shown');
    expect(text('route-area')).toContain('Thing 12640');
    byId('fresh-message').textContent = 'an old message';
    const filePuts = file.puts.length;
    const ticksPuts = ticks.puts.length;
    const fetchesBefore = fake.lookedUp.length;
    expect(clearButton().disabled).toBe(false);
    clearButton().click();
    expect(page.getState()).toBe('empty');
    expect(byId<HTMLTextAreaElement>('gear-input').value).toBe('');
    expect(linkInput().value).toBe('');
    expect(text('link-message')).toBe('');
    expect(byId('link-list').hidden).toBe(true);
    expect(boxes()).toHaveLength(0);
    for (const id of ['paste-message', 'character-line', 'progress-line', 'counts-line']) {
      expect(text(id), id).toBe('');
    }
    expect(text('failure-line')).toBe('');
    expect(text('fresh-message')).toBe('');
    expect(text('route-area')).toBe(EMPTY_ROUTE_TEXT);
    expect(text('sheet-area')).not.toContain('Thing 12640');
    expect(text('sheet-area')).not.toContain('From a link');
    expect(byId<HTMLButtonElement>('build-button').disabled).toBe(true);
    expect(readButton().disabled).toBe(true);
    // Nothing is written or fetched: saved ticks and saved lookups stay as they were.
    await clock.advance(5000);
    expect(file.puts).toHaveLength(filePuts);
    expect(ticks.puts).toHaveLength(ticksPuts);
    expect(fake.lookedUp).toHaveLength(fetchesBefore);
  });

  it('is disabled while the page is read and while lookups run (L13)', async () => {
    const clock = new FakeClock();
    let releaseLink: () => void = () => undefined;
    const linkGate = new Promise<void>((r) => (releaseLink = r));
    let releaseItems: () => void = () => undefined;
    const itemGate = new Promise<void>((r) => (releaseItems = r));
    const inner = fakeProgram(async () => {
      await linkGate;
      return reply(200, { items: ITEMS, bisRule: 'name-column', bisFound: true, leftOut: 0 });
    });
    const fetchFn: PageFetch = async (url, init) => {
      if (url.startsWith('/api/items/')) await itemGate;
      return inner.fetchFn(url, init);
    };
    const page = initPage(document, fetchFn, { clock });
    typeLink(LINK);
    readButton().click();
    expect(clearButton().disabled).toBe(true);
    clearButton().click(); // ignored
    expect(linkInput().value).toBe(LINK);
    releaseLink();
    await clock.until(page.whenLinkRead());
    expect(clearButton().disabled).toBe(false);
    listButton('link-build').click();
    await clock.advance(0);
    expect(clearButton().disabled).toBe(true);
    clearButton().click(); // ignored
    expect(boxes()).toHaveLength(3);
    releaseItems();
    await clock.until(page.whenIdle());
    expect(clearButton().disabled).toBe(false);
    expect(page.getState()).toBe('route-shown');
  });

  it('is disabled while Claude is asked, and closes the ask-first box when used before Send', async () => {
    const mk = (tag: string, id: string): void => {
      const node = document.createElement(tag);
      node.id = id;
      document.body.appendChild(node);
    };
    mk('div', 'claude-bar');
    mk('dialog', 'claude-dialog');
    const clock = new FakeClock();
    const posts: string[] = [];
    const fetchFn = withSavedFile((url, init) => {
      if (url === '/api/claude') return reply(200, { available: true });
      if (url === '/api/claude-route') {
        posts.push(init.body ?? '');
        return new Promise((_resolve, reject) =>
          init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
        );
      }
      const f = claudeFacts.get(Number(url.split('/').pop()));
      return f === undefined ? reply(404, {}) : reply(200, f);
    });
    const page = initPage(document, fetchFn, { clock });
    const gear = byId<HTMLTextAreaElement>('gear-input');
    const build = async (): Promise<void> => {
      gear.value = JSON.stringify({
        player: { equipment: { items: GEAR_IDS.map((id) => ({ id })) } },
      });
      gear.dispatchEvent(new Event('input'));
      byId<HTMLButtonElement>('build-button').click();
      await clock.until(page.whenIdle());
      await page.whenClaudeKnown();
    };
    const claudeDialog = () => byId<HTMLDialogElement>('claude-dialog');
    const claudeOpen = () => claudeDialog().open || claudeDialog().hasAttribute('open');
    await build();
    document.querySelector<HTMLButtonElement>('#claude-bar .claude-build')?.click();
    expect(claudeOpen()).toBe(true);
    expect(clearButton().disabled).toBe(false);
    clearButton().click();
    expect(claudeOpen()).toBe(false);
    expect(page.getState()).toBe('empty');
    expect(posts).toHaveLength(0);
    await build();
    document.querySelector<HTMLButtonElement>('#claude-bar .claude-build')?.click();
    document.querySelector<HTMLButtonElement>('#claude-dialog .claude-send')?.click();
    await clock.advance(0);
    expect(posts).toHaveLength(1);
    expect(clearButton().disabled).toBe(true);
    clearButton().click(); // ignored while Claude works
    expect(page.getState()).toBe('route-shown');
  });

  it('clears 300 listed items and a full route in under 1 second (PD10)', async () => {
    const clock = new FakeClock();
    const many: LinkItem[] = Array.from({ length: 300 }, (_, i) => ({
      itemId: i + 1,
      name: `Item ${i + 1}`,
      group: `Group ${Math.floor(i / 20)}`,
      list: 'One list',
      bis: true,
    }));
    const page = await readListed(
      fakeProgram(() =>
        reply(200, { items: many, bisRule: 'name-column', bisFound: true, leftOut: 0 }),
      ),
      clock,
    );
    listButton('link-build').click();
    await clock.until(page.whenIdle());
    expect(page.getState()).toBe('route-shown');
    const started = performance.now();
    clearButton().click();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(boxes()).toHaveLength(0);
    expect(text('route-area')).toBe(EMPTY_ROUTE_TEXT);
  });
});

describe('U2 Forget saved lookups (L14, AC1.4.2, NFR3.6, NFR8.7, NFR10.1)', () => {
  async function pressForget(file: FakeFile, clock = new FakeClock()) {
    const fake = fakeProgram(undefined, {}, file);
    const page = initPage(document, fake.fetchFn, { clock });
    forgetButton().click();
    // The count is read first; wait for the question or the end.
    await clock.advance(0);
    await clock.advance(0);
    return { page, fake, clock };
  }

  it('says "Nothing is saved." and asks nothing when the file is empty', async () => {
    const file = newFakeFile();
    const { page, clock } = await pressForget(file);
    await clock.until(page.whenForgotten());
    expect(text('fresh-message')).toBe(NOTHING_SAVED_TEXT);
    expect(dialogOpen()).toBe(false);
    expect(file.puts).toHaveLength(0);
    expect(forgetButton().disabled).toBe(false);
  });

  it('asks with the count, and Cancel (or Escape) writes nothing', async () => {
    const file = newFakeFile();
    file.text = savedFileWith([11, 12]);
    const first = await pressForget(file);
    expect(dialogOpen()).toBe(true);
    expect(forgetButton().disabled).toBe(true);
    expect(forgetDialog().querySelector('.forget-question')?.textContent).toBe(forgetQuestion(2));
    forgetDialog().querySelector<HTMLButtonElement>('.forget-cancel')?.click();
    await first.clock.until(first.page.whenForgotten());
    expect(dialogOpen()).toBe(false);
    expect(file.puts).toHaveLength(0);
    expect(text('fresh-message')).toBe('');
    expect(forgetButton().disabled).toBe(false);
    // Escape counts as Cancel.
    forgetButton().click();
    await first.clock.advance(0);
    await first.clock.advance(0);
    expect(dialogOpen()).toBe(true);
    forgetDialog().dispatchEvent(new Event('cancel', { cancelable: true }));
    await first.clock.until(first.page.whenForgotten());
    expect(dialogOpen()).toBe(false);
    expect(file.puts).toHaveLength(0);
    expect(forgetQuestion(1)).toContain('for 1 item?');
  });

  it('writes an empty saved file after Forget and says so; the next build looks items up again', async () => {
    const file = newFakeFile();
    file.text = savedFileWith([12640]);
    const { page, fake, clock } = await pressForget(file);
    forgetDialog().querySelector<HTMLButtonElement>('.forget-confirm')?.click();
    await clock.until(page.whenForgotten());
    // U3 (C2): Forget now empties the saved places too.
    expect(file.puts).toEqual(['{"version":1,"lookups":[],"places":[]}']);
    expect(text('fresh-message')).toBe(FORGOTTEN_TEXT);
    expect(dialogOpen()).toBe(false);
    file.text = file.puts[0] ?? '';
    typeLink(LINK);
    readButton().click();
    await clock.until(page.whenLinkRead());
    listButton('link-build').click();
    await clock.until(page.whenIdle());
    expect(fake.lookedUp).toContain(12640);
  });

  it('says the lookups could not be forgotten when the write fails', async () => {
    const file = newFakeFile();
    file.text = savedFileWith([1, 2, 3]);
    file.putStatus = 500;
    const { page, clock } = await pressForget(file);
    expect(forgetDialog().querySelector('.forget-question')?.textContent).toBe(forgetQuestion(3));
    forgetDialog().querySelector<HTMLButtonElement>('.forget-confirm')?.click();
    await clock.until(page.whenForgotten());
    expect(file.puts).toHaveLength(1);
    expect(text('fresh-message')).toBe(NOT_FORGOTTEN_TEXT);
    expect(forgetButton().disabled).toBe(false);
  });

  it('still offers Forget when the saved file is damaged or unreadable', async () => {
    for (const damaged of ['not json at all', '{"version":2,"lookups":[]}']) {
      buildPage();
      const file = newFakeFile();
      file.text = damaged;
      const { page, clock } = await pressForget(file);
      expect(forgetDialog().querySelector('.forget-question')?.textContent, damaged).toBe(
        FORGET_UNREADABLE_QUESTION,
      );
      forgetDialog().querySelector<HTMLButtonElement>('.forget-confirm')?.click();
      await clock.until(page.whenForgotten());
      expect(file.puts).toEqual(['{"version":1,"lookups":[],"places":[]}']);
      expect(text('fresh-message')).toBe(FORGOTTEN_TEXT);
    }
    expect(SAVED_URL).toBe('/api/saved-lookups');
    expect(TICKS_URL).toBe('/api/ticks');
  });
});

// ---- Third change (2026-12-21): the list question (L16, ListChoice, AC1.3.7; SD20, PD12) ----

const entry = (itemId: number, list: string, group: string, bis: boolean): LinkItem => ({
  itemId,
  name: `Thing ${itemId}`,
  group,
  list,
  bis,
});
/** Like mythicsim: two best lists and a "Where to get it" list with no best items. */
const TWO_LISTS: LinkItem[] = [
  entry(1, 'Tier 1', 'Head', true),
  entry(2, 'Tier 1', 'Head', false),
  entry(3, 'Tier 1', 'Neck', true),
  entry(1, 'Pre-raid', 'Head', true),
  entry(4, 'Pre-raid', 'Head', false),
  entry(5, 'Pre-raid', 'Neck', true),
  entry(6, 'Pre-raid', 'Neck', false),
  entry(5, 'Where to get it', 'Dungeons', false),
];
const labelAnswer =
  (items: LinkItem[] = TWO_LISTS) =>
  () =>
    reply(200, { items, bisRule: 'label', bisFound: true, leftOut: 0 });
const choiceButtons = () => [
  ...document.querySelectorAll<HTMLButtonElement>('#link-list .link-choice'),
];
const choose = (label: string): void =>
  choiceButtons()
    .find((b) => b.textContent === label)
    ?.click();
const changeList = () => document.querySelector<HTMLButtonElement>('#link-list .link-change-list');
const question = () => document.querySelector('#link-list .link-question')?.textContent;

describe('U2 list question (L16, AC1.3.7)', () => {
  it('asks which best-in-slot list, one button per list, before showing any item', async () => {
    const clock = new FakeClock();
    await readListed(fakeProgram(labelAnswer()), clock);
    expect(question()).toBe(LIST_QUESTION);
    expect(LIST_QUESTION).toBe(
      'This page has more than one best-in-slot list. Which one do you want?',
    );
    // "Where to get it" has no best items, so it is not offered.
    expect(choiceButtons().map((b) => b.textContent)).toEqual([
      'Tier 1 (2 best)',
      'Pre-raid (2 best)',
    ]);
    expect(listChoiceText('Pre-raid best in slot', 17)).toBe('Pre-raid best in slot (17 best)');
    expect(boxes()).toHaveLength(0);
    expect(document.querySelector('#link-list .link-build')).toBeNull();
    expect(document.querySelector('#link-list .link-count')).toBeNull();
    expect(document.querySelector('#link-list .link-no-bis')).toBeNull();
  });

  it('shows only the picked list, laid out in two parts, with Change list above', async () => {
    const clock = new FakeClock();
    const fake = fakeProgram(labelAnswer());
    const page = await readListed(fake, clock);
    choose('Pre-raid (2 best)');
    expect(question()).toBeUndefined();
    expect(changeList()?.textContent).toBe(CHANGE_LIST_LABEL);
    expect(layout()).toEqual([
      '## Best in slot',
      '1 [Head]',
      '5 [Neck]',
      '## Alternatives',
      '# Head',
      '4',
      '# Neck',
      '6',
    ]);
    expect(count()).toBe('2 of 4 ticked');
    listButton('link-build').click();
    await clock.until(page.whenIdle());
    expect(fake.lookedUp.sort()).toEqual([1, 5]);
    expect(fake.linkBodies).toHaveLength(1);
  });

  it('asks again on Change list without reading the page, and starts the ticks afresh', async () => {
    const clock = new FakeClock();
    const fake = fakeProgram(labelAnswer());
    await readListed(fake, clock);
    choose('Pre-raid (2 best)');
    untick(0);
    listButton('link-tick-all').click();
    expect(count()).toBe('4 of 4 ticked');
    changeList()?.click();
    expect(question()).toBe(LIST_QUESTION);
    expect(boxes()).toHaveLength(0);
    choose('Tier 1 (2 best)');
    expect(layout()).toEqual([
      '## Best in slot',
      '1 [Head]',
      '3 [Neck]',
      '## Alternatives',
      '# Head',
      '2',
    ]);
    expect(ticked()).toEqual([true, true, false]);
    changeList()?.click();
    choose('Pre-raid (2 best)');
    expect(ticked()).toEqual([true, true, false, false]);
    expect(count()).toBe('2 of 4 ticked');
    expect(fake.linkBodies).toHaveLength(1);
  });

  it('counts two best lists with the very same best ids as one and asks nothing', async () => {
    const clock = new FakeClock();
    const same = [
      entry(1, 'Phase 1', 'Head', true),
      entry(2, 'Phase 1', 'Head', false),
      entry(1, 'Phase 1 again', 'Head', true),
      entry(3, 'Phase 1 again', 'Neck', false),
    ];
    await readListed(fakeProgram(labelAnswer(same)), clock);
    expect(question()).toBeUndefined();
    expect(changeList()).toBeNull();
    expect(layout()).toEqual([
      '## Best in slot',
      '1 [Head]',
      '## Alternatives',
      '# Head',
      '2',
      '# Neck',
      '3',
    ]);
  });

  it('never asks for answers decided by rule 1 or 2, and shows each id once', async () => {
    for (const bisRule of ['name-column', 'best-rows']) {
      buildPage();
      const clock = new FakeClock();
      await readListed(
        fakeProgram(() => reply(200, { items: TWO_LISTS, bisRule, bisFound: true, leftOut: 0 })),
        clock,
      );
      expect(question(), bisRule).toBeUndefined();
      expect(layout()).toEqual([
        '## Best in slot',
        '1 [Head]',
        '3 [Neck]',
        '5 [Neck]',
        '## Alternatives',
        '# Head',
        '2',
        '4',
        '# Neck',
        '6',
      ]);
      expect(count()).toBe('3 of 6 ticked');
    }
  });

  it("ticks an id shown once when any of its entries is best, at its first entry's group", async () => {
    const clock = new FakeClock();
    const one = [
      entry(1, 'Overview', 'Overview', false),
      entry(2, 'Overview', 'Overview', false),
      entry(1, 'Best list', 'Head', true),
    ];
    await readListed(fakeProgram(labelAnswer(one)), clock);
    expect(question()).toBeUndefined();
    expect(layout()).toEqual([
      '## Best in slot',
      '1 [Overview]',
      '## Alternatives',
      '# Overview',
      '2',
    ]);
    expect(ticked()).toEqual([true, false]);
  });

  it('locks the list buttons and Change list while a page is read and while lookups run', async () => {
    const clock = new FakeClock();
    let gate: Promise<void> = Promise.resolve();
    let release: () => void = () => undefined;
    const inner = fakeProgram(labelAnswer());
    const fetchFn: PageFetch = async (url, init) => {
      if (url === '/api/link-items' || url.startsWith('/api/items/')) await gate;
      return inner.fetchFn(url, init);
    };
    const page = await readListed({ ...inner, fetchFn }, clock);
    gate = new Promise<void>((r) => (release = r));
    readButton().click(); // read the same link again, held at the gate
    await clock.advance(0);
    expect(choiceButtons().every((b) => b.disabled)).toBe(true);
    release();
    await clock.until(page.whenLinkRead());
    expect(choiceButtons().every((b) => !b.disabled)).toBe(true);
    choose('Tier 1 (2 best)');
    gate = new Promise<void>((r) => (release = r));
    listButton('link-build').click();
    await clock.advance(0);
    expect(changeList()?.disabled).toBe(true);
    changeList()?.click(); // ignored while locked
    expect(question()).toBeUndefined();
    release();
    await clock.until(page.whenIdle());
    expect(changeList()?.disabled).toBe(false);
  });

  it('puts entries with a bad list under "Top of the page", so one list asks nothing', async () => {
    const clock = new FakeClock();
    const bad = [
      { itemId: 1, name: 'A', group: 'Head', list: 7, bis: true },
      { itemId: 2, name: 'B', group: 'Head', list: '', bis: false },
      { itemId: 3, name: 'C', group: 'Neck', list: 'L'.repeat(101), bis: true },
      { itemId: 4, name: 'D', group: 'Neck', bis: true },
    ];
    await readListed(
      fakeProgram(() => reply(200, { items: bad, bisRule: 'label', bisFound: true, leftOut: 0 })),
      clock,
    );
    expect(question()).toBeUndefined();
    expect(ticked()).toEqual([true, true, true, false]);
  });

  it('draws at most 50 list buttons, and a pick of 300 entries in under 1 second (PD12)', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const list = createLinkItemList(document, container, () => undefined);
    const lists = Array.from({ length: 60 }, (_, l) => entry(l + 1, `L${l + 1}`, 'G', true));
    list.show({ items: lists, bisRule: 'label', bisFound: true, leftOut: 0 });
    expect(container.querySelectorAll('.link-choice')).toHaveLength(50);
    const big = (name: string, offset: number): LinkItem[] =>
      Array.from({ length: 300 }, (_, i) =>
        entry(offset + i, name, `Group ${Math.floor(i / 20)}`, i % 30 === 0),
      );
    list.show({
      items: [...big('A', 1), ...big('B', 1001)],
      bisRule: 'label',
      bisFound: true,
      leftOut: 0,
    });
    const started = performance.now();
    (container.querySelector('.link-choice') as HTMLButtonElement).click();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(container.querySelectorAll('.link-row')).toHaveLength(300);
    expect(list.ticked()).toHaveLength(10);
  });

  it('is emptied by Clear while the question is up (L13)', async () => {
    const clock = new FakeClock();
    await readListed(fakeProgram(labelAnswer()), clock);
    expect(question()).toBe(LIST_QUESTION);
    clearButton().click();
    expect(question()).toBeUndefined();
    expect(choiceButtons()).toHaveLength(0);
    expect(byId('link-list').hidden).toBe(true);
    expect(linkInput().value).toBe('');
  });
});

describe('U2 sheet placement for a gear set from a link (L9)', () => {
  function sheetFor(items: { itemId: number; name: string }[]) {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const sheet = createGearSheet(document, container, createItemTooltip(document));
    sheet.show(gearSetFromLinkItems(items), items.length);
    const where = (key: string): string => {
      const node = container.querySelector(`[data-slot-key="${key}"]`) as HTMLElement;
      const column = node.parentElement?.className ?? '';
      return /sheet-(left|right|bottom|extra)/.exec(column)?.[1] ?? '?';
    };
    return { sheet, container, where };
  }

  it('waits at the bottom while loading, then takes the place for its slot word', () => {
    const items = [1, 2, 3, 4, 5, 6].map((id) => ({ itemId: id, name: `N${id}` }));
    const { sheet, container, where } = sheetFor(items);
    expect([0, 1, 2, 3, 4, 5].map((i) => where(`slot-${i}`))).toEqual(Array(6).fill('extra'));
    expect(container.querySelector('[data-slot-key="slot-0"] .slot-label')?.textContent).toBe(
      'Item 1',
    );
    sheet.update('slot-0', facts(1, 'Finger'));
    sheet.update('slot-1', facts(2, 'Head'));
    sheet.update('slot-2', facts(3, 'Finger'));
    sheet.update('slot-3', facts(4, 'Head')); // a second Head: the place is taken
    sheet.update('slot-4', undefined); // not found: stays at the bottom with its id
    sheet.update('slot-5', facts(6, 'Finger')); // a third ring: no free place
    expect(where('slot-1')).toBe('left');
    expect(where('slot-0')).toBe('right');
    expect(where('slot-2')).toBe('right');
    expect(where('slot-3')).toBe('extra');
    expect(where('slot-4')).toBe('extra');
    expect(where('slot-5')).toBe('extra');
    expect(container.querySelector('[data-slot-key="slot-4"]')?.textContent).toContain('Item 5');
    const right = [...container.querySelectorAll('.sheet-right .slot')].map(
      (n) => (n as HTMLElement).dataset.place,
    );
    expect(right).toEqual(['11', '12']);
  });

  it('keeps sheet order, sends One-Hand to Off hand when Main hand is taken, and leaves odd words', () => {
    const items = [1, 2, 3, 4, 5, 6].map((id) => ({ itemId: id, name: `N${id}` }));
    const { sheet, container, where } = sheetFor(items);
    sheet.update('slot-0', facts(1, 'Ranged'));
    sheet.update('slot-1', facts(2, 'Two-Hand'));
    sheet.update('slot-2', facts(3, 'One-Hand'));
    sheet.update('slot-3', facts(4, 'Held In Off-hand')); // Off hand already taken
    sheet.update('slot-4', facts(5, 'Shirt'));
    sheet.update('slot-5', facts(6, 'feet'));
    const bottom = [...container.querySelectorAll('.sheet-bottom .slot')].map(
      (n) => (n as HTMLElement).dataset.place,
    );
    expect(bottom).toEqual(['15', '16', '17']);
    expect(where('slot-3')).toBe('extra');
    expect(where('slot-4')).toBe('extra');
    expect(where('slot-5')).toBe('right');
    // A later answer for a placed slot keeps it where it is.
    sheet.update('slot-2', facts(3, 'One-Hand'));
    expect(where('slot-2')).toBe('bottom');
  });
});
