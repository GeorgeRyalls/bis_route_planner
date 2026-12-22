// ItemFeed (C5, BR1.17, BR1.18, SD8): reads Wowhead's WoW Forever item feed text. Pure code:
// no requests, no clock. WowheadReader asks for the feed and turns these raw sources into item
// sources once the boxes and zones they name are read.
//
// Format found by real requests on 2026-12-22 (saved under tests/fixtures/wowhead/feed-<id>.xml):
//   GET https://www.wowhead.com/forever/item=<id>&xml
//   200 <wowhead><item id="N"><name><![CDATA[..]]></name><quality id="4">..</quality>
//       <icon displayId="..">inv_..</icon><inventorySlot id="..">Head</inventorySlot>
//       <htmlTooltip><![CDATA[..Dropped by: X..Drop Chance: n%..]]></htmlTooltip>
//       <json><![CDATA["id":N,"source":[2],"sourcemore":[{"t":1,"n":"..","z":2017}],..]]></json>
//   200 <wowhead><error>Item not found!</error></wowhead> for an unknown item.
// No XML parser is used: each part is found by its tag name with indexOf, which stays linear on
// long or unclosed text (SD8).

import { MAX_PLACE_TEXT_LENGTH, bossKey, placeText } from '../shared/places.js';
import type { ItemFacts } from '../shared/types.js';

export const FEED_BASE = 'https://www.wowhead.com/forever/item=';
export const ICON_BASE = 'https://wow.zamimg.com/images/wow/icons/large/';
export const QUALITY_NAMES = [
  'poor',
  'common',
  'uncommon',
  'rare',
  'epic',
  'legendary',
  'artifact',
];
/**
 * SD8: feed text above this many characters is refused as unreadable. The check runs once the
 * answer has been read, so it bounds the parsing work, not the download; the 8-second limit
 * bounds that.
 */
export const MAX_FEED_LENGTH = 1024 * 1024;
/** SC4: source entries read per item. */
export const MAX_SOURCE_ENTRIES = 50;
/** SD8: Wowhead ids and zone numbers are whole numbers from 1 to 9,999,999. */
export const MAX_WOWHEAD_ID = 9_999_999;
/** An opening tag longer than this is not one the reader knows. */
const MAX_OPEN_TAG = 200;
/** Raw text is cut to this length before it is made plain, so no helper sees a long string. */
const MAX_RAW_TEXT = 1000;

/** BR1.18: skill numbers of the professions that craft items. */
export const PROFESSIONS: Readonly<Record<number, string>> = {
  129: 'First Aid',
  164: 'Blacksmithing',
  165: 'Leatherworking',
  171: 'Alchemy',
  185: 'Cooking',
  186: 'Mining',
  197: 'Tailoring',
  202: 'Engineering',
  333: 'Enchanting',
  755: 'Jewelcrafting',
};

/** BR1.18 source codes. */
export const CODE_CRAFTED = 1;
export const CODE_DROP = 2;
export const CODE_QUEST = 4;
export const CODE_VENDOR = 5;

export type FeedKind = 'drop' | 'vendor' | 'quest' | 'crafted' | 'world' | 'other' | 'box';

/** One source as the feed gives it, before its box or zone is read. */
export interface FeedSource {
  kind: FeedKind;
  /** The name Wowhead gives, made plain; null when it gives none. */
  name: string | null;
  /** The zone number to read (BR1.19), or null. */
  zoneId: number | null;
  /** The box or token item to read (BR1.20), or null. */
  boxId: number | null;
  /** True for an entry with no type and only a zone: its place is the zone's name. */
  fromZone: boolean;
  dropChance: number | null;
}

export interface FeedAnswer {
  facts: Omit<ItemFacts, 'sources'>;
  /** The source codes (1 crafted, 2 drop, 3 PvP, 4 quest, 5 vendor). */
  codes: number[];
  /** The sources the first 50 entries gave, in Wowhead's order. */
  sources: FeedSource[];
}

export type FeedRead =
  { ok: true; feed: FeedAnswer } | { ok: false; reason: 'not-found' | 'unreadable' };

export function isWowheadId(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_WOWHEAD_ID;
}

/** SD8: fixed text plus a checked number. */
export function buildFeedUrl(itemId: number): string {
  if (!isWowheadId(itemId)) {
    throw new RangeError('item id must be a whole number from 1 to 9,999,999');
  }
  return `${FEED_BASE}${itemId}&xml`;
}

interface Part {
  attrs: string;
  text: string;
}

/** The first `<tag ...>text</tag>`, with a CDATA wrapper removed, found by indexOf only. */
function partOf(body: string, tag: string): Part | undefined {
  const open = `<${tag}`;
  let at = body.indexOf(open);
  while (at !== -1) {
    const next = body.charAt(at + open.length);
    if (next === '>' || next === ' ') break;
    at = body.indexOf(open, at + open.length);
  }
  if (at === -1) return undefined;
  const openEnd = body.indexOf('>', at);
  if (openEnd === -1 || openEnd - at > MAX_OPEN_TAG) return undefined;
  const close = body.indexOf(`</${tag}>`, openEnd);
  if (close === -1) return undefined;
  let text = body.slice(openEnd + 1, close);
  if (text.startsWith('<![CDATA[') && text.endsWith(']]>')) text = text.slice(9, -3);
  return { attrs: body.slice(at + open.length, openEnd), text };
}

function idAttr(part: Part | undefined): number | undefined {
  const raw = /\bid="(-?[0-9]{1,8})"/.exec(part?.attrs ?? '')?.[1];
  return raw === undefined ? undefined : Number(raw);
}

/** SD6, SD8: plain text of at most 100 characters, or null when nothing is left. */
function plain(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = placeText(raw.slice(0, MAX_RAW_TEXT), MAX_PLACE_TEXT_LENGTH);
  return text === '' ? null : text;
}

function wowheadIdOrNull(raw: unknown): number | null {
  return isWowheadId(raw) ? raw : null;
}

/** The json part is the inside of an object; braces are added and it is read as JSON. */
function readJson(text: string): Record<string, unknown> | undefined {
  try {
    const data: unknown = JSON.parse(`{${text}}`);
    return typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The dropper named by the tooltip part and its drop chance, if both are there. */
function tooltipDrop(tooltip: string): { dropper: string; chance: number } | undefined {
  const dropper = /Dropped by: ([^<]{1,200})</.exec(tooltip)?.[1];
  const chance = /Drop Chance: ([0-9]{1,3}(?:\.[0-9]{1,4})?)%/.exec(tooltip)?.[1];
  const name = plain(dropper);
  if (name === null || chance === undefined) return undefined;
  return { dropper: name, chance: Number(chance) };
}

function source(
  kind: FeedKind,
  name: string | null,
  zoneId: number | null,
  extra: Partial<FeedSource> = {},
): FeedSource {
  return { kind, name, zoneId, boxId: null, fromZone: false, dropChance: null, ...extra };
}

/** BR1.18: one sourcemore entry as one source, or undefined when it is skipped. */
function entrySource(
  entry: Record<string, unknown>,
  codes: readonly number[],
  drop: { dropper: string; chance: number } | undefined,
): FeedSource | undefined {
  const name = plain(entry.n);
  const zone = wowheadIdOrNull(entry.z);
  switch (entry.t) {
    case 1: {
      const vendor = codes.includes(CODE_VENDOR) && !codes.includes(CODE_DROP);
      if (vendor) return source('vendor', name, zone);
      const chance =
        drop !== undefined && name !== null && bossKey(drop.dropper) === bossKey(name)
          ? drop.chance
          : null;
      return source('drop', name, zone, { dropChance: chance });
    }
    case 2:
      return source('drop', name, zone);
    case 3: {
      const boxId = wowheadIdOrNull(entry.ti);
      return boxId === null ? undefined : source('box', name, null, { boxId });
    }
    case 5: {
      const category = typeof entry.c === 'number' && entry.c >= 1 ? entry.c : undefined;
      return source('quest', name, zone ?? wowheadIdOrNull(category));
    }
    case 6: {
      const skill = typeof entry.s === 'number' ? PROFESSIONS[entry.s] : undefined;
      return source('crafted', skill ?? 'Crafted', null);
    }
    case undefined: {
      if (zone === null) return undefined;
      const kind = codes.includes(CODE_QUEST)
        ? 'quest'
        : codes.includes(CODE_VENDOR)
          ? 'vendor'
          : codes.includes(CODE_DROP)
            ? 'drop'
            : undefined;
      return kind === undefined ? undefined : source(kind, null, zone, { fromZone: true });
    }
    default:
      return undefined;
  }
}

/**
 * BR1.18: when no entry gave a source, one source stands for the codes: crafted for 1, world for
 * 2 alone, else other. No code gives no source.
 */
export function codeSource(codes: readonly number[]): FeedSource | undefined {
  if (codes.length === 0) return undefined;
  if (codes.includes(CODE_CRAFTED)) return source('crafted', 'Crafted', null);
  if (codes.length === 1 && codes[0] === CODE_DROP) return source('world', 'World drop', null);
  return source('other', null, null);
}

/** BR1.17, BR1.18, SD8: the feed text as item facts and raw sources, or why it cannot be. */
export function parseFeed(itemId: number, body: string): FeedRead {
  const unreadable: FeedRead = { ok: false, reason: 'unreadable' };
  if (body.length > MAX_FEED_LENGTH) return unreadable;
  const error = partOf(body, 'error');
  if (error !== undefined && /item not found/i.test(error.text.slice(0, 100))) {
    return { ok: false, reason: 'not-found' };
  }
  const item = partOf(body, 'item');
  if (idAttr(item) !== itemId) return unreadable;
  const name = plain(partOf(body, 'name')?.text);
  const json = partOf(body, 'json');
  const data = json === undefined ? undefined : readJson(json.text);
  if (name === null || data === undefined) return unreadable;
  if (data.id !== undefined && data.id !== itemId) return unreadable;

  const quality = idAttr(partOf(body, 'quality'));
  const icon = partOf(body, 'icon')?.text.trim() ?? '';
  const slot = plain(partOf(body, 'inventorySlot')?.text);
  const codes = Array.isArray(data.source)
    ? data.source.filter((c): c is number => typeof c === 'number' && Number.isInteger(c))
    : [];
  const drop = tooltipDrop(partOf(body, 'htmlTooltip')?.text ?? '');
  const entries = Array.isArray(data.sourcemore)
    ? data.sourcemore.slice(0, MAX_SOURCE_ENTRIES)
    : [];
  const sources: FeedSource[] = [];
  for (const entry of entries) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const made = entrySource(entry as Record<string, unknown>, codes, drop);
    if (made !== undefined) sources.push(made);
  }
  return {
    ok: true,
    feed: {
      facts: {
        itemId,
        name,
        iconUrl: /^[A-Za-z0-9_]{1,100}$/.test(icon) ? `${ICON_BASE}${icon.toLowerCase()}.jpg` : '',
        slot: slot ?? 'Unknown',
        quality: (quality === undefined ? undefined : QUALITY_NAMES[quality]) ?? 'common',
        detailsText: '',
      },
      codes,
      sources,
    },
  };
}
