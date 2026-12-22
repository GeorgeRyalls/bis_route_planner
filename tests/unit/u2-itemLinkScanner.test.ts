// U2 link import, Layer 2: ItemLinkScanner (SD10, PD6; L5 to L7; NFR8.5). Uses the saved guide
// page in tests/fixtures/link/ and small made-up pages; nothing is fetched.
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  isWowheadHost,
  itemIdFromHref,
  scanItemLinks,
  tidyName,
} from '../../src/server/itemLinkScanner.js';

const GUIDE_URL =
  'https://www.wowhead.com/classic/guide/classes/paladin/healer-bis-gear-pve-phase-3';
const GUIDE_PATH = join(process.cwd(), 'tests/fixtures/link/wowhead-guide.html');
const guide = readFileSync(GUIDE_PATH, 'utf8');
const MB3 = 3 * 1024 * 1024;

const OTHER_PAGE = 'https://www.example.com/bis/list';
const a = (href: string, text: string): string => `<a href="${href}">${text}</a>`;

describe('U2 ItemLinkScanner: the saved guide page (AC1.3.1, AC1.3.4)', () => {
  it('is a saved copy within the 3 MB limit', () => {
    expect(statSync(GUIDE_PATH).size).toBeLessThan(MB3);
  });

  it('gives its items in page order, each once, with their link text as names', () => {
    const { items, leftOut } = scanItemLinks(guide, GUIDE_URL);
    // Independent count: every `/classic/item=<id>` link in the page, first place kept.
    const expected = [
      ...new Set([...guide.matchAll(/href="\/classic\/item=(\d+)/g)].map((m) => Number(m[1]))),
    ];
    expect(items.map((i) => i.itemId)).toEqual(expected);
    expect(expected.length).toBeGreaterThan(50);
    expect(new Set(items.map((i) => i.itemId)).size).toBe(items.length);
    expect(leftOut).toBe(0);
    expect(items.slice(0, 2)).toMatchObject([
      { itemId: 19437, name: 'Boots of Pure Thought' },
      { itemId: 19395, name: 'Rejuvenating Gem' },
    ]);
    for (const item of items) {
      expect(item.name.length).toBeGreaterThan(0);
      expect(item.name.length).toBeLessThanOrEqual(100);
      expect(item.name).not.toMatch(/[<>]/);
    }
  });
});

describe('U2 ItemLinkScanner: which links count (L5)', () => {
  it('rejects look-alike hosts and accepts wowhead.com and its subdomains', () => {
    expect(isWowheadHost('wowhead.com')).toBe(true);
    expect(isWowheadHost('www.wowhead.com')).toBe(true);
    expect(isWowheadHost('evilwowhead.com')).toBe(false);
    expect(isWowheadHost('wowhead.com.evil.net')).toBe(false);
    const page = [
      a('https://evilwowhead.com/classic/item=1/a', 'Fake one'),
      a('https://wowhead.com.evil.net/classic/item=2/b', 'Fake two'),
      a('https://www.wowhead.com/classic/item=3/c', 'Real'),
    ].join('');
    expect(scanItemLinks(page, OTHER_PAGE).items).toEqual([
      { itemId: 3, name: 'Real', group: 'Top of the page', list: 'Top of the page', bis: false },
    ]);
  });

  it('reads protocol-relative links, and relative links only on a Wowhead page', () => {
    const page = [
      a('//www.wowhead.com/classic/item=11/x', 'Protocol relative'),
      a('/classic/item=12/y', 'Relative'),
      a('item=13', 'Relative to the page folder'),
    ].join('');
    expect(scanItemLinks(page, GUIDE_URL).items.map((i) => i.itemId)).toEqual([11, 12, 13]);
    expect(scanItemLinks(page, OTHER_PAGE).items.map((i) => i.itemId)).toEqual([11]);
  });

  it('ignores item= in the query or fragment, and reads data-wowhead', () => {
    const page = [
      a('https://www.wowhead.com/search?q=item=21', 'Query'),
      a('https://www.wowhead.com/classic/guide#item=22', 'Fragment'),
      a('https://www.wowhead.com/classic/item=23x', 'Bad end'),
      a('https://www.wowhead.com/classic/item=0', 'Zero'),
      `<a href="https://elsewhere.example/" data-wowhead="item=24&amp;domain=classic">Data link</a>`,
      a('https://www.wowhead.com/classic/item=25?bonus=1', 'Query after id'),
    ].join(' ');
    expect(scanItemLinks(page, OTHER_PAGE).items).toMatchObject([
      { itemId: 24, name: 'Data link' },
      { itemId: 25, name: 'Query after id' },
    ]);
    expect(itemIdFromHref('javascript:item=5', GUIDE_URL)).toBeUndefined();
    expect(itemIdFromHref('http://[bad', GUIDE_URL)).toBeUndefined();
  });

  it('keeps each id once at its first place, mixing both patterns in page order', () => {
    const page = [
      `<a href="https://elsewhere.example/x" data-wowhead='item=31'>First</a>`,
      a('/classic/item=32/second', 'Second'),
      a('/classic/item=31/first-again', 'First again'),
      `<a data-wowhead="item=33"></a>`,
    ].join('');
    expect(scanItemLinks(page, GUIDE_URL).items).toMatchObject([
      { itemId: 31, name: 'First' },
      { itemId: 32, name: 'Second' },
      { itemId: 33, name: 'Item 33' },
    ]);
  });
});

describe('U2 ItemLinkScanner: names (L7, NFR8.4)', () => {
  it('removes tags, decodes the five entities and tidies spaces', () => {
    const page = a(
      '/classic/item=41/x',
      '<span class="q4">Fang &amp; Claw</span>\n  &lt;b&gt; &quot;Hi&quot; &#39;yo&#39;',
    );
    expect(scanItemLinks(page, GUIDE_URL).items[0]?.name).toBe(`Fang & Claw <b> "Hi" 'yo'`);
    expect(tidyName('&amp;lt;')).toBe('&lt;'); // decoded once only
  });

  it('cuts a long name to 100 characters', () => {
    const page = a('/classic/item=42/x', 'N'.repeat(250));
    expect(scanItemLinks(page, GUIDE_URL).items[0]?.name).toBe('N'.repeat(100));
  });

  it('falls back to the slug, then to "Item <id>", when the link has no text', () => {
    const page = [
      `<a href="/classic/item=18723/animated-chain-necklace"><img src="x.png"></a>`,
      `<a href="/classic/item=43">   </a>`,
      `<a href="/classic/item=44/no-close-tag">`,
    ].join('');
    expect(scanItemLinks(page, GUIDE_URL).items).toMatchObject([
      { itemId: 18723, name: 'animated chain necklace' },
      { itemId: 43, name: 'Item 43' },
      { itemId: 44, name: 'no close tag' },
    ]);
  });
});

describe('U2 ItemLinkScanner: limits (L6, PD6)', () => {
  it('keeps the first 300 items and counts the rest as left out', () => {
    const links = Array.from({ length: 320 }, (_, i) => a(`/classic/item=${i + 1}/n`, `N${i + 1}`));
    links.push(a('/classic/item=5/again', 'again')); // a repeat is not counted as left out
    const { items, leftOut } = scanItemLinks(links.join('\n'), GUIDE_URL);
    expect(items).toHaveLength(300);
    expect(items[299]).toMatchObject({ itemId: 300, name: 'N300' });
    expect(leftOut).toBe(20);
  });

  it('scans three crafted 3 MB pages and the saved page in under 1 second each', () => {
    const fill = (unit: string): string => unit.repeat(Math.ceil(MB3 / unit.length)).slice(0, MB3);
    const pages = [
      // Long unclosed tags and attribute openings.
      ('<a href="' + fill('<div class="x y z ')).slice(0, MB3),
      // Thousands of href= with no closing quote, and some with long runs of spaces.
      fill('href="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa href   =    \''),
      // Many short Wowhead links with no </a>.
      fill('<a href="/classic/item=1234/x">t'),
    ];
    for (const page of [...pages, guide]) {
      expect(page.length).toBeLessThanOrEqual(MB3);
      const started = performance.now();
      scanItemLinks(page, GUIDE_URL);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });
});

// ---- Second change (2026-12-18): groups and best-in-slot ticks (SD14; L6, L11, L12; NFR8.7) ----

const FOREVER_URL = 'https://www.wowhead.com/forever/guide/classes/paladin/holy/bis-gear';
const forever = readFileSync(
  join(process.cwd(), 'tests/fixtures/link/wowhead-forever-guide.html'),
  'utf8',
);
const ids = (html: string): number[] => [...html.matchAll(/item=(\d+)/g)].map((m) => Number(m[1]));
const ticked = (html: string, url = OTHER_PAGE): number[] =>
  scanItemLinks(html, url)
    .items.filter((i) => i.bis)
    .map((i) => i.itemId);
const W = 'https://www.wowhead.com/classic/item=';
const link = (id: number): string => a(`${W}${id}/x`, `I${id}`);
const row = (...cells: string[]): string =>
  `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;

describe('U2 ItemLinkScanner: the saved Forever guide (L11, L12 rule 1)', () => {
  const result = scanItemLinks(forever, FOREVER_URL);
  // Independent reading of the first table: the second cell of every row after the header.
  const firstTable = forever.slice(forever.indexOf('<table'), forever.indexOf('</table>'));
  const nameCells = [...firstTable.matchAll(/<tr><td>[^<]*<\/td><td>(.*?)<\/td>/g)].slice(1);
  const nameIds = [...new Set(nameCells.flatMap((m) => ids(m[1] ?? '')))];

  it('lists 178 items and ticks only the Name column of the BiS table, both gloves included', () => {
    // Third change: an id is kept once per list; one item is also linked in "Comments".
    expect(new Set(result.items.map((i) => i.itemId)).size).toBe(178);
    expect(result.items).toHaveLength(179);
    expect([...new Set(result.items.map((i) => i.list))]).toEqual([
      'Phase 1 Best In Slot Gear for Holy Paladin in WoW: Forever',
      'Comments',
    ]);
    expect(result.leftOut).toBe(0);
    expect(result.bisFound).toBe(true);
    expect(result.bisRule).toBe('name-column');
    expect(nameIds).toHaveLength(18);
    expect(nameIds).toContain(274250); // Horde gloves
    expect(nameIds).toContain(273329); // Alliance gloves, same cell
    expect([...new Set(result.items.filter((i) => i.bis).map((i) => i.itemId))]).toEqual(nameIds);
    const phase1 = result.items.filter((i) => i.group.startsWith('Phase 1 Best In Slot Gear'));
    expect(phase1.filter((i) => i.bis)).toHaveLength(18);
  });

  it('leaves Source materials, the enchant table and the slot alternatives unticked', () => {
    const byId = new Map(result.items.map((i) => [i.itemId, i]));
    expect(byId.get(8170)).toMatchObject({ name: 'Rugged Leather', bis: false }); // a material
    const enchantTable = forever.slice(forever.indexOf('<td>Enchant</td>'));
    const enchantIds = ids(enchantTable.slice(0, enchantTable.indexOf('</table>')));
    expect(enchantIds.length).toBeGreaterThan(0);
    for (const id of enchantIds) {
      if (!nameIds.includes(id)) expect(byId.get(id)?.bis, String(id)).toBe(false);
    }
    expect(result.items.filter((i) => i.group.includes('Head Armor')).every((i) => !i.bis)).toBe(
      true,
    );
  });

  it('groups by slot heading in page order, with one "Comments" group', () => {
    const groups = [...new Set(result.items.map((i) => i.group))];
    expect(groups[0]).toBe('Phase 1 Best In Slot Gear for Holy Paladin in WoW: Forever');
    expect(groups).toContain('Best in Slot Head Armor for Holy Paladin in WoW: Forever');
    expect(groups).toContain('Best in Slot Librams for Holy Paladin in WoW: Forever');
    expect(groups.at(-1)).toBe('Comments');
    expect(groups.filter((g) => /comment/i.test(g))).toEqual(['Comments']);
    expect(groups).toHaveLength(17);
  });
});

describe('U2 ItemLinkScanner: the saved Classic guide (L12 rule 2, unclosed markup)', () => {
  it('ticks the item of every "Best" row, "Best -- PvP" included, despite its unclosed table', () => {
    // The page really has one more <table> than </table>.
    expect(guide.match(/<table/g)).toHaveLength(15);
    expect(guide.match(/<\/table/g)).toHaveLength(14);
    const bestRows = [
      ...guide.matchAll(
        /<tr>\s*(?:<br \/>)?\s*<td>(Best[^<]*)<\/td>\s*(?:<br \/>)?\s*<td>(.*?)<\/td>/gi,
      ),
    ];
    const expected = [...new Set(bestRows.flatMap((m) => ids(m[2] ?? '')))].sort();
    expect(bestRows.map((m) => m[1])).toContain('Best -- PvP');
    expect(expected).toHaveLength(25);
    const result = scanItemLinks(guide, GUIDE_URL);
    expect(result.bisFound).toBe(true);
    expect(
      result.items
        .filter((i) => i.bis)
        .map((i) => i.itemId)
        .sort(),
    ).toEqual(expected);
    expect(result.items.find((i) => i.itemId === 23454)?.bis).toBe(true); // Best -- PvP
  });
});

describe('U2 ItemLinkScanner: tick rules on made-up pages (L12)', () => {
  it('rule 2 matches "best" or "bis" only before a non-letter or the end', () => {
    const page =
      '<table>' +
      row('Rank', 'Item') +
      row('Best', link(1)) +
      row('BiS -- PvP', link(2)) +
      row('best-optional', link(3)) +
      row('Bestial', link(4)) +
      row('Bisque', link(5)) +
      row('Optional', link(6)) +
      row('<b>BIS</b>', link(7)) +
      '</table>';
    expect(ticked(page)).toEqual([1, 2, 3, 7]);
  });

  it('reads a header row of <th> or <td> cells, whatever comes first', () => {
    const th = `<table><tr><th>Slot</th><th>NAME</th></tr>${row('Head', link(1))}</table>`;
    const td = `<table>${row('Slot', '<b>Name</b>')}${row('Head', link(2))}</table>`;
    expect(ticked(th)).toEqual([1]);
    expect(ticked(td)).toEqual([2]);
  });

  it('falls to rule 2 when the Name table links nothing, and to rule 3 with no BiS at all', () => {
    const page =
      `<table>${row('Slot', 'Name')}${row('Head', 'Lionheart Helm')}</table>` +
      `<table>${row('Rank', 'Item')}${row('Best', link(9))}${row('Optional', link(8))}</table>`;
    expect(ticked(page)).toEqual([9]);
    const none = scanItemLinks(`<h2>List</h2>${link(1)}${link(2)}`, OTHER_PAGE);
    expect(none.bisFound).toBe(false);
    expect(none.items.every((i) => !i.bis)).toBe(true);
  });

  it('uses only the first Name table, and ticks an item whose first place is in another group', () => {
    const page =
      `<h2>Intro</h2><p>${link(5)}</p>` +
      `<h2>BiS</h2><table>${row('Slot', 'Name', 'Source')}${row('Head', link(5), link(6))}</table>` +
      `<table>${row('Slot', 'Name')}${row('Neck', link(7))}</table>`;
    const { items } = scanItemLinks(page, OTHER_PAGE);
    // Rule 1 decides by id, so item 5 is best in both lists it is in (third change).
    expect(items.map((i) => [i.itemId, i.group, i.list, i.bis])).toEqual([
      [5, 'Intro', 'Intro', true],
      [5, 'BiS', 'BiS', true],
      [6, 'BiS', 'BiS', false],
      [7, 'BiS', 'BiS', false],
    ]);
  });

  it('counts a nested cell in its innermost row, and prose after an inner table in no column', () => {
    const inner = `<table>${row('Name')}${row(link(2))}</table>`;
    const outer = (header: string): string =>
      `<table><tr><td>Slot</td><td>${header}</td></tr>` +
      `<tr><td>Head</td><td>${inner} after ${link(3)}</td></tr></table>`;
    // The inner table is the first with a Name header: its cell's link 2 is ticked.
    expect(ticked(outer('Gear'))).toEqual([2]);
    // With a Name header outside too, the outer table comes first; link 3 sits after the inner
    // table closed, so it is in no column, the outer Name column links nothing, and rule 1 fails.
    expect(ticked(outer('Name'))).toEqual([]);
  });

  it('follows tables 8 deep, ignores deeper ones, and closes the right table after them', () => {
    const deep = (n: number, body: string): string =>
      '<table><tr><td>'.repeat(n) + body + '</td></tr></table>'.repeat(n);
    // A Name table nested 9 deep is ignored: its cells count as outside any table.
    const tooDeep = deep(8, `<table>${row('Name')}${row(link(1))}</table>`);
    expect(ticked(tooDeep)).toEqual([]);
    // After 12 nested tables close, the first table is still followed.
    const page =
      `<table>${row('Slot', 'Name')}<tr><td>Head</td><td>` +
      deep(12, link(4)) +
      ` ${link(5)}</td></tr>${row('Neck', link(6))}</table>`;
    expect(ticked(page)).toEqual([6]);
  });
});

describe('U2 ItemLinkScanner: groups (L11, NFR8.6)', () => {
  it('puts items before the first heading under "Top of the page" and skips "Comment by"', () => {
    const page =
      `${link(1)}<h1>Guide</h1>${link(2)}<h2>Comments</h2>` +
      `<h3>Comment by <a href="/user=x">someone</a></h3>${link(3)}` +
      `<h3>comment BY other</h3>${link(4)}<h3></h3>${link(5)}`;
    expect(scanItemLinks(page, OTHER_PAGE).items.map((i) => [i.itemId, i.group])).toEqual([
      [1, 'Top of the page'],
      [2, 'Guide'],
      [3, 'Comments'],
      [4, 'Comments'],
      [5, 'Comments'],
    ]);
  });

  it('reads a heading within 500 characters, decodes entities and cuts it to 100', () => {
    const long = `<h2>${'Long '.repeat(40)}</h2>${link(1)}`;
    const entities = `<h3><span>Rings &amp; &quot;Trinkets&quot;</span></h3>${link(2)}`;
    const unclosed = `<h2>Head ${'x'.repeat(600)}${link(3)}`;
    const closeTooFar = `<h2>${'y'.repeat(499)}z</h2>${link(4)}`;
    const group = (page: string): string => scanItemLinks(page, OTHER_PAGE).items[0]?.group ?? '';
    expect(group(long)).toBe('Long '.repeat(20).trim());
    expect(group(long).length).toBeLessThanOrEqual(100);
    expect(group(entities)).toBe('Rings & "Trinkets"');
    expect(group(unclosed)).toBe(`Head ${'x'.repeat(95)}`);
    expect(group(closeTooFar)).toBe('y'.repeat(100));
  });
});

describe('U2 ItemLinkScanner: the cap and crafted pages (L6, PD9)', () => {
  it('keeps BiS items first under the 300 cap and returns the list in page order', () => {
    const plain = Array.from({ length: 320 }, (_, i) => link(i + 1)).join('');
    const bisTable = `<table>${row('Slot', 'Name')}${[1001, 1002, 1003].map((id) => row('S', link(id))).join('')}</table>`;
    const { items, leftOut, bisFound } = scanItemLinks(`${plain}${bisTable}`, OTHER_PAGE);
    expect(bisFound).toBe(true);
    expect(items).toHaveLength(300);
    expect(leftOut).toBe(23);
    expect(items.slice(-3).map((i) => [i.itemId, i.bis])).toEqual([
      [1001, true],
      [1002, true],
      [1003, true],
    ]);
    expect(items[296]?.itemId).toBe(297);
    const order = items.map((i) => i.itemId);
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });

  it('scans the crafted heading and table pages, and both saved pages, in under 1 second each', () => {
    const fill = (unit: string): string => unit.repeat(Math.ceil(MB3 / unit.length)).slice(0, MB3);
    const pages = [
      fill(`<h2>Unclosed heading ${link(7)} `),
      fill(`<table><tr><td>${link(8)}`),
      fill('<table><tr><td>'.repeat(50) + link(9) + '</td></tr></table>'.repeat(50)),
      fill('<a <td <h2 <table <tr '),
      fill(`<table>${row('Name')}<tr><td>${'z'.repeat(5000)}`),
    ];
    for (const page of [...pages, guide, forever]) {
      expect(page.length).toBeLessThanOrEqual(MB3);
      const started = performance.now();
      scanItemLinks(page, FOREVER_URL);
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });
});

// ---- Third change (2026-12-21): lists, "Best" labels and the new caps (SD18, SD21; L6, L12
// rule 3, L15; PD11; NFR1.8, NFR1.10, NFR8.10, NFR9.3) ----

const MYTHICSIM_URL = 'https://mythicsim.com/wow-forever/bis/shockadin-paladin';
const MYTHICSIM_PATH = join(process.cwd(), 'tests/fixtures/link/mythicsim-shockadin.html');
const mythicsim = readFileSync(MYTHICSIM_PATH, 'utf8');
const best = (id: number): string => `${link(id)}<span class="x">Best</span>`;
const alt = (id: number): string => `${link(id)}<span class="x">-0.58%</span>`;
const lists = (page: string): string[] => [
  ...new Set(scanItemLinks(page, OTHER_PAGE).items.map((i) => i.list)),
];
const entries = (page: string): [number, string, boolean][] =>
  scanItemLinks(page, OTHER_PAGE).items.map((i) => [i.itemId, i.list, i.bis]);

describe('U2 ItemLinkScanner: the saved mythicsim page (L12 rule 3, L15, AC1.3.6, AC1.3.7)', () => {
  const result = scanItemLinks(mythicsim, MYTHICSIM_URL);
  const inList = (name: string) => result.items.filter((i) => i.list === name);

  it('is a saved copy within the 3 MB limit, with 321 item links to 156 items', () => {
    expect(statSync(MYTHICSIM_PATH).size).toBeLessThan(MB3);
    expect(mythicsim.match(/href="https:\/\/www\.wowhead\.com\/forever\/item=\d+/g)).toHaveLength(
      321,
    );
    expect(new Set(result.items.map((i) => i.itemId)).size).toBe(156);
    expect(result.leftOut).toBe(0);
  });

  it('finds two best-in-slot lists by their "Best" labels, 16 and 17 best', () => {
    expect(result.bisRule).toBe('label');
    expect(result.bisFound).toBe(true);
    expect([...new Set(result.items.map((i) => i.list))]).toEqual([
      'Tier 1 best in slot',
      'Pre-raid best in slot',
      'Where to get it',
      'Where to get it (2)',
    ]);
    expect(inList('Tier 1 best in slot').filter((i) => i.bis)).toHaveLength(16);
    expect(inList('Pre-raid best in slot').filter((i) => i.bis)).toHaveLength(17);
    expect(inList('Where to get it').some((i) => i.bis)).toBe(false);
    expect(inList('Where to get it (2)').some((i) => i.bis)).toBe(false);
    // Each slot is a group (<h3>) inside its list (<h2>).
    expect(inList('Pre-raid best in slot')[0]).toMatchObject({
      itemId: 250599,
      name: 'Stalwart Helm',
      group: 'Head',
      bis: true,
    });
    expect(inList('Pre-raid best in slot').find((i) => i.itemId === 22403)).toMatchObject({
      name: 'Nacreous Shell Necklace',
      group: 'Neck',
      bis: true,
    });
    expect(result.items.find((i) => i.itemId === 278495)?.name).toBe("King's Covenant");
  });

  it('does not count the "Best in slot" legend as a label', () => {
    expect(mythicsim).toMatch(/>Best in slot</);
    const labels = mythicsim.match(/>\s*best\s*</gi) ?? [];
    expect(labels).toHaveLength(33);
    expect(result.items.filter((i) => i.bis)).toHaveLength(33);
  });

  it('keeps both Wowhead fixtures as before, decided by rule 1 and rule 2', () => {
    expect(scanItemLinks(forever, FOREVER_URL).bisRule).toBe('name-column');
    const classic = scanItemLinks(guide, GUIDE_URL);
    expect(classic.bisRule).toBe('best-rows');
    expect(new Set(classic.items.filter((i) => i.bis).map((i) => i.itemId)).size).toBe(25);
  });
});

describe('U2 ItemLinkScanner: "Best" label windows (L12 rule 3, SD18)', () => {
  it('finds a label only before the next item link, the next heading and 2,000 characters', () => {
    const cases: [string, number[]][] = [
      [best(1), [1]],
      [`${link(1)}<h3>Next</h3><b>Best</b>`, []],
      [`${link(1)}${'x'.repeat(2001)}<b>Best</b>`, []],
      [`${link(1)}${'x'.repeat(1900)}<b>Best</b>`, [1]],
      [`${link(1)}${link(2)}<b>Best</b>`, [2]],
      [`${link(1)}<span>Best in slot</span>`, []],
      [`${link(1)}<span> best </span>`, [1]],
      [`${link(1)}<span>Bestial</span>`, []],
    ];
    for (const [page, expected] of cases) {
      expect(ticked(`<h2>L</h2>${page}`), page.slice(0, 80)).toEqual(expected);
    }
  });

  it('counts the window from the end of </a>, or from the tag when no close is near', () => {
    const longText = `<a href="${W}1/x">${'n'.repeat(2100)}</a><b>Best</b>`;
    // No </a> within 2,000 characters: the window starts at the tag and ends before the label.
    expect(ticked(longText)).toEqual([]);
    const shortText = `<a href="${W}1/x">Name <i>here</i></a><b>Best</b>`;
    expect(ticked(shortText)).toEqual([1]);
  });

  it('gives a best entry when a later link of the id in the same list is labelled', () => {
    const page = `<h2>List</h2>${alt(1)}${best(2)}${best(1)}`;
    expect(entries(page)).toEqual([
      [1, 'List', true],
      [2, 'List', true],
    ]);
    expect(scanItemLinks(page, OTHER_PAGE).bisRule).toBe('label');
  });

  it('marks an id best in one list and an alternative in another', () => {
    const page = `<h2>Tier 1</h2>${best(1)}${alt(2)}<h2>Pre-raid</h2>${alt(1)}${best(2)}`;
    expect(entries(page)).toEqual([
      [1, 'Tier 1', true],
      [2, 'Tier 1', false],
      [1, 'Pre-raid', false],
      [2, 'Pre-raid', true],
    ]);
  });

  it('lets rules 1 and 2 decide before labels, by id in every list', () => {
    const page =
      `<h2>A</h2><table>${row('Slot', 'Name')}${row('Head', link(1))}</table>${best(2)}` +
      `<h2>B</h2>${alt(1)}`;
    const result = scanItemLinks(page, OTHER_PAGE);
    expect(result.bisRule).toBe('name-column');
    expect(entries(page)).toEqual([
      [1, 'A', true],
      [2, 'A', false],
      [1, 'B', true],
    ]);
    expect(scanItemLinks(`<h2>A</h2>${alt(1)}`, OTHER_PAGE).bisRule).toBe('none');
  });
});

describe('U2 ItemLinkScanner: lists (L15)', () => {
  it('opens a list at each <h1> or <h2>, not <h3> or "Comment by", and numbers repeated names', () => {
    const page =
      `${link(1)}<h2>Gear</h2><h3>Head</h3>${link(2)}<h2>Gear</h2>${link(3)}<h1>Gear</h1>` +
      `${link(4)}<h2>Comment by x</h2>${link(5)}<h2></h2>${link(6)}`;
    const items = scanItemLinks(page, OTHER_PAGE).items;
    expect(items.map((i) => [i.itemId, i.list, i.group])).toEqual([
      [1, 'Top of the page', 'Top of the page'],
      [2, 'Gear', 'Head'],
      [3, 'Gear (2)', 'Gear'],
      [4, 'Gear (3)', 'Gear'],
      [5, 'Gear (3)', 'Gear'],
      [6, 'Gear (3)', 'Gear'],
    ]);
    const name = 'N'.repeat(100);
    const long = lists(`<h2>${name}</h2>${link(1)}<h2>${name}</h2>${link(2)}`);
    expect(long).toEqual([name, `${'N'.repeat(96)} (2)`]);
    expect(long[1]?.length).toBe(100);
  });
});

describe('U2 ItemLinkScanner: the third-change caps and crafted pages (L6, PD11)', () => {
  it('cuts one list to 300 with its best first and leaves other lists alone', () => {
    const many = Array.from({ length: 320 }, (_, i) => alt(i + 1)).join('');
    const page = `<h2>A</h2>${many}${best(1001)}${best(1002)}<h2>B</h2>${[1, 2, 3].map(alt).join('')}`;
    const result = scanItemLinks(page, OTHER_PAGE);
    const a = result.items.filter((i) => i.list === 'A');
    expect(a).toHaveLength(300);
    expect(a.slice(-2).map((i) => [i.itemId, i.bis])).toEqual([
      [1001, true],
      [1002, true],
    ]);
    expect(result.items.filter((i) => i.list === 'B')).toHaveLength(3);
    expect(result.leftOut).toBe(22);
  });

  it('keeps a best list placed 51st after 50 lists with no best items', () => {
    const plain = Array.from({ length: 50 }, (_, i) => `<h2>L${i + 1}</h2>${alt(i + 1)}`).join('');
    const result = scanItemLinks(`${plain}<h2>Best list</h2>${best(999)}`, OTHER_PAGE);
    const kept = [...new Set(result.items.map((i) => i.list))];
    expect(kept).toHaveLength(50);
    expect(kept.at(-1)).toBe('Best list');
    expect(kept).not.toContain('L50');
    expect(result.leftOut).toBe(1);
    expect(result.items.at(-1)).toMatchObject({ itemId: 999, bis: true });
  });

  it('keeps 2,000 entries in all, the crossing list keeping its best entries first', () => {
    const list = (n: number): string =>
      `<h2>L${n}</h2>` +
      Array.from({ length: 299 }, (_, i) => alt(n * 1000 + i)).join('') +
      best(n * 1000 + 999);
    const result = scanItemLinks(
      Array.from({ length: 7 }, (_, i) => list(i + 1)).join(''),
      OTHER_PAGE,
    );
    expect(result.items).toHaveLength(2000);
    expect(result.leftOut).toBe(100);
    const seventh = result.items.filter((i) => i.list === 'L7');
    expect(seventh).toHaveLength(200);
    expect(seventh.at(-1)).toMatchObject({ itemId: 7999, bis: true });
  });

  it('scans crafted 3 MB pages of labels, headings and one-item lists in under 1 second each', () => {
    const fill = (unit: string): string => unit.repeat(Math.ceil(MB3 / unit.length)).slice(0, MB3);
    const hundred = Array.from({ length: 100 }, (_, i) => link(i + 1)).join('');
    const pages = [
      fill(`<b>Best</b>`).slice(0, MB3 - 200) + link(1),
      fill(`<h2>H</h2>${best(7)}<h3>S</h3><b>Best</b>`),
      fill(`<h2>One item list</h2>${link(7)}`),
      fill(`<h2>L</h2>${hundred}`),
    ];
    for (const page of pages) {
      expect(page.length).toBeLessThanOrEqual(MB3);
      const started = performance.now();
      const result = scanItemLinks(page, OTHER_PAGE);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(new Set(result.items.map((i) => i.list)).size).toBeLessThanOrEqual(50);
      expect(result.items.length).toBeLessThanOrEqual(2000);
      expect(JSON.stringify(result).length).toBeLessThan(1024 * 1024);
    }
    const oneItemLists = scanItemLinks(pages[2] ?? '', OTHER_PAGE);
    expect(oneItemLists.items).toHaveLength(50);
    expect(oneItemLists.leftOut).toBeGreaterThan(10_000);
    const hundreds = scanItemLinks(pages[3] ?? '', OTHER_PAGE);
    expect(hundreds.items).toHaveLength(2000);
  });
});
