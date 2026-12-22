// U3 item feed (BR1.17, BR1.18, SD8): the feed text read from saved answers. No request is made.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildFeedUrl, codeSource, MAX_FEED_LENGTH, parseFeed } from '../../src/server/itemFeed.js';
import type { FeedAnswer, FeedRead } from '../../src/server/itemFeed.js';

function feedFixture(id: number): string {
  return readFileSync(new URL(`../fixtures/wowhead/feed-${id}.xml`, import.meta.url), 'utf8');
}

function readOk(result: FeedRead): FeedAnswer {
  if (!result.ok) throw new Error(`expected a feed, got ${result.reason}`);
  return result.feed;
}

/** A small feed with the given json inside, for the cases no saved answer shows. */
function feedWith(id: number, json: string, name = 'Test Item'): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?><wowhead><item id="${id}">` +
    `<name><![CDATA[${name}]]></name><quality id="4">Epic</quality>` +
    `<icon displayId="1">inv_misc_test</icon><inventorySlot id="1">Head</inventorySlot>` +
    `<htmlTooltip><![CDATA[<b>${name}</b>]]></htmlTooltip>` +
    `<json><![CDATA[${json}]]></json></item></wowhead>`
  );
}

describe('itemFeed: saved answers', () => {
  it('reads a crafted item with its profession and the item facts', () => {
    const feed = readOk(parseFeed(250599, feedFixture(250599)));
    expect(feed.facts).toEqual({
      itemId: 250599,
      name: 'Stalwart Helm',
      iconUrl: 'https://wow.zamimg.com/images/wow/icons/large/inv_helmet_22.jpg',
      slot: 'Head',
      quality: 'epic',
      detailsText: '',
    });
    expect(feed.codes).toEqual([1]);
    expect(feed.sources).toEqual([
      {
        kind: 'crafted',
        name: 'Blacksmithing',
        zoneId: null,
        boxId: null,
        fromZone: false,
        dropChance: null,
      },
    ]);
  });

  it('reads a creature drop with its zone and puts the drop chance on that creature', () => {
    const feed = readOk(parseFeed(22403, feedFixture(22403)));
    expect(feed.facts.slot).toBe('Neck');
    expect(feed.facts.quality).toBe('rare');
    expect(feed.sources).toEqual([
      {
        kind: 'drop',
        name: 'Cannon Master Willey',
        zoneId: 2017,
        boxId: null,
        fromZone: false,
        dropChance: 17.42,
      },
    ]);
  });

  it('reads a named vendor, a zone-only vendor, a quest by its category and a zone-only quest', () => {
    expect(readOk(parseFeed(272411, feedFixture(272411))).sources).toMatchObject([
      { kind: 'vendor', name: 'Pix Xizzix', zoneId: 33, fromZone: false },
    ]);
    expect(readOk(parseFeed(19325, feedFixture(19325))).sources).toMatchObject([
      { kind: 'vendor', name: null, zoneId: 36, fromZone: true },
    ]);
    expect(readOk(parseFeed(12543, feedFixture(12543))).sources).toMatchObject([
      { kind: 'quest', name: "The Princess's Surprise", zoneId: 1584, fromZone: false },
    ]);
    expect(readOk(parseFeed(13965, feedFixture(13965))).sources).toMatchObject([
      { kind: 'quest', name: null, zoneId: 1583, fromZone: true },
    ]);
  });

  it('reads a token set as a box to follow, and the box itself as codes only', () => {
    expect(readOk(parseFeed(226975, feedFixture(226975))).sources).toEqual([
      {
        kind: 'box',
        name: 'Radiant Gloves and Belt Set',
        zoneId: null,
        boxId: 227344,
        fromZone: false,
        dropChance: null,
      },
    ]);
    const box = readOk(parseFeed(227344, feedFixture(227344)));
    expect(box.codes).toEqual([4]);
    expect(box.sources).toEqual([]);
    expect(box.facts.slot).toBe('Unknown');
  });

  it('reads a world drop with no details as code 2 alone', () => {
    const feed = readOk(parseFeed(2801, feedFixture(2801)));
    expect(feed.facts.name).toBe('Blade of Hanna');
    expect(feed.codes).toEqual([2]);
    expect(feed.sources).toEqual([]);
    expect(codeSource(feed.codes)).toMatchObject({ kind: 'world', name: 'World drop' });
  });
});

describe('itemFeed: refused and odd answers', () => {
  it('gives not-found for "Item not found!"', () => {
    const body = '<?xml version="1.0"?><wowhead><error>Item not found!</error></wowhead>';
    expect(parseFeed(99, body)).toEqual({ ok: false, reason: 'not-found' });
  });

  it('gives unreadable for broken json, a missing json part and a missing name', () => {
    expect(parseFeed(7, feedWith(7, '"source":[2'))).toEqual({ ok: false, reason: 'unreadable' });
    expect(parseFeed(7, feedWith(7, '"id":7').replace(/<json>.*<\/json>/, ''))).toMatchObject({
      ok: false,
    });
    expect(parseFeed(7, feedWith(7, '"id":7', '<b></b>'))).toMatchObject({ ok: false });
    expect(parseFeed(7, 'not a feed at all')).toMatchObject({ ok: false, reason: 'unreadable' });
  });

  it('refuses text over 1 MB', () => {
    const body = feedWith(7, '"id":7,"source":[2]') + ' '.repeat(MAX_FEED_LENGTH);
    expect(parseFeed(7, body)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it("refuses another item's feed, by the item tag or by the json id", () => {
    expect(parseFeed(22404, feedFixture(22403))).toEqual({ ok: false, reason: 'unreadable' });
    const body = feedWith(7, '"id":8,"source":[2]');
    expect(parseFeed(7, body)).toEqual({ ok: false, reason: 'unreadable' });
  });

  it('makes names plain and cuts them to 100 characters', () => {
    const long = 'x'.repeat(300);
    const json =
      '"id":7,"source":[2],"sourcemore":[' +
      `{"n":"<script>alert(1)</script>Boss &amp; Co","t":1,"z":2017},{"n":"${long}","t":2}]`;
    const feed = readOk(parseFeed(7, feedWith(7, json, '<i>Shiny</i> &amp; Sharp')));
    expect(feed.facts.name).toBe('Shiny & Sharp');
    expect(feed.sources[0]?.name).toBe('alert(1) Boss & Co');
    expect(feed.sources[1]?.name).toHaveLength(100);
  });

  it('ignores zone and box numbers out of range, and skips entries it does not know', () => {
    const json =
      '"id":7,"source":[2,4],"sourcemore":[' +
      '{"n":"A","t":1,"z":0},{"n":"B","t":1,"z":10000000},{"n":"Box","t":3,"ti":-5},' +
      '{"z":1.5},{"n":"Odd","t":9,"z":33},"text",{"n":"Q","t":5,"c":-1}]';
    const feed = readOk(parseFeed(7, feedWith(7, json)));
    expect(feed.sources).toMatchObject([
      { kind: 'drop', name: 'A', zoneId: null },
      { kind: 'drop', name: 'B', zoneId: null },
      { kind: 'quest', name: 'Q', zoneId: null },
    ]);
    expect(() => buildFeedUrl(0)).toThrow(RangeError);
    expect(() => buildFeedUrl(10_000_000)).toThrow(RangeError);
    expect(buildFeedUrl(22403)).toBe('https://www.wowhead.com/forever/item=22403&xml');
  });

  it('gives Crafted for an unknown profession and a creature vendor only without code 2', () => {
    const json =
      '"id":7,"source":[1,5],"sourcemore":[{"n":"Recipe","t":6,"s":999},{"n":"Vendor","t":1}]';
    expect(readOk(parseFeed(7, feedWith(7, json))).sources).toMatchObject([
      { kind: 'crafted', name: 'Crafted' },
      { kind: 'vendor', name: 'Vendor' },
    ]);
    const both = '"id":7,"source":[2,5],"sourcemore":[{"n":"Boss","t":1}]';
    expect(readOk(parseFeed(7, feedWith(7, both))).sources).toMatchObject([{ kind: 'drop' }]);
  });

  it('turns codes with no details into one source, and no codes into none', () => {
    expect(codeSource([1, 2])).toMatchObject({ kind: 'crafted', name: 'Crafted' });
    expect(codeSource([2])).toMatchObject({ kind: 'world' });
    expect(codeSource([2, 5])).toMatchObject({ kind: 'other', name: null });
    expect(codeSource([3])).toMatchObject({ kind: 'other' });
    expect(codeSource([])).toBeUndefined();
  });

  it('reads at most 50 source entries', () => {
    const entries = Array.from({ length: 80 }, (_, i) => `{"n":"Boss ${i}","t":1,"z":2017}`);
    const json = `"id":7,"source":[2],"sourcemore":[${entries.join(',')}]`;
    const feed = readOk(parseFeed(7, feedWith(7, json)));
    expect(feed.sources).toHaveLength(50);
    expect(feed.sources[49]?.name).toBe('Boss 49');
  });

  it('reads about 1 MB of repeated, unclosed text in under 1 second', () => {
    const unclosed = [
      '<item id="7"><name><![CDATA[' + '<name<a'.repeat(140_000),
      '<item id="7"><name>A</name><json><![CDATA[' + '"sourcemore":[{'.repeat(65_000),
      '<' + 'item '.repeat(200_000),
      '<item id="7"><name>A</name><error>' + '<error'.repeat(160_000),
    ];
    for (const body of unclosed) {
      expect(body.length).toBeGreaterThan(900_000);
      expect(body.length).toBeLessThanOrEqual(MAX_FEED_LENGTH);
      const started = performance.now();
      const result = parseFeed(7, body);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(result).toEqual({ ok: false, reason: 'unreadable' });
    }
    // A closed feed whose tooltip repeats the drop words without an end still reads quickly.
    const tooltip = 'Dropped by: Drop Chance: 1'.repeat(38_000);
    const body = feedWith(7, '"id":7,"source":[2]').replace('<b>Test Item</b>', tooltip);
    expect(body.length).toBeGreaterThan(900_000);
    const started = performance.now();
    expect(readOk(parseFeed(7, body)).codes).toEqual([2]);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
