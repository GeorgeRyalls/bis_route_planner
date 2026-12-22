// U2 link import (US1.3, contract C8): the request and answer of `POST /api/link-items`, its
// error codes, the item id check, and the gear set made from the ticked items (L9).
// Shared by the local program and the page.

import type { GearSet, GearSlot } from './types.js';

export const LINK_ITEMS_PATH = '/api/link-items';
/** L2: the longest link accepted. */
export const MAX_LINK_LENGTH = 2000;
/** L6: at most this many entries are kept from one list (from the page, before the third change). */
export const MAX_LINK_ITEMS = 300;
/** L5: the largest item id read from a page. */
export const MAX_ITEM_ID = 9_999_999;
/** L7: the longest item name kept from a page. */
export const MAX_LINK_NAME_LENGTH = 100;

/** C8 request body. */
export interface LinkItemsRequest {
  url: string;
}

/** L11: the group of items found before the page's first heading. */
export const TOP_OF_PAGE_GROUP = 'Top of the page';
/** L11, NFR8.6: the longest group name kept. */
export const MAX_GROUP_LENGTH = 100;

/** L6 (third change): at most this many lists are kept from one page. */
export const MAX_LINK_LISTS = 50;
/** L6 (third change): at most this many entries are kept from one page, over all lists. */
export const MAX_LINK_ENTRIES = 2000;

/** L12: which rule told the best-in-slot items apart (C8 `bisRule`, third change). */
export type BisRule = 'name-column' | 'best-rows' | 'label' | 'none';
export const BIS_RULES: readonly BisRule[] = ['name-column', 'best-rows', 'label', 'none'];

/** One entry found on the page, in page order (C8): an item id once per list. */
export interface LinkItem {
  itemId: number;
  name: string;
  /** L11: the page heading the item first appears under (plain text, at most 100 characters). */
  group: string;
  /** L15: the `<h1>`/`<h2>` list the entry sits in (plain text, at most 100 characters). */
  list: string;
  /** L12: whether the entry is one of the page's best-in-slot items (starts ticked). */
  bis: boolean;
}

/**
 * C8 answer 200: `items` is never empty and in page order; `bisRule` says which L12 rule told
 * the best items apart; `bisFound` is true when `bisRule` is not `none` (kept for older
 * readers); `leftOut` counts the entries dropped by the L6 limits.
 */
export interface LinkItemsAnswer {
  items: LinkItem[];
  bisRule: BisRule;
  bisFound: boolean;
  leftOut: number;
}

/** The codes the page fetch can end with (C8). */
export type LinkFetchError = 'not-a-link' | 'unreachable' | 'too-big' | 'not-a-web-page';

/** Every error code of C8, sent as `{kind, message}`. */
export type LinkErrorCode =
  | LinkFetchError
  | 'no-items'
  | 'bad-request'
  | 'forbidden-host'
  | 'forbidden-origin'
  | 'method-not-allowed'
  | 'busy';

/** L5, SD12: a whole number from 1 to 9,999,999. */
export function isItemId(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_ITEM_ID;
}

/**
 * L9: the gear set built from the ticked items, in list order: `source: 'link'`, no character,
 * keys `slot-0`, `slot-1`... and positions "Item 1", "Item 2"... An id that fails the check
 * again (SD12) is not used and is counted as skipped.
 */
export function gearSetFromLinkItems(
  items: readonly (Pick<LinkItem, 'itemId'> & Partial<LinkItem>)[],
): GearSet {
  const slots: GearSlot[] = [];
  let skippedEntries = 0;
  for (const item of items) {
    if (!isItemId(item.itemId)) {
      skippedEntries += 1;
      continue;
    }
    const index = slots.length;
    slots.push({
      slotKey: `slot-${index}`,
      slotPosition: `Item ${index + 1}`,
      itemId: item.itemId,
    });
  }
  return { source: 'link', slots, skippedEntries };
}

/** SD15: a group name as the page may show it; anything else becomes "Top of the page". */
export function checkGroup(group: unknown): string {
  if (typeof group !== 'string') return TOP_OF_PAGE_GROUP;
  const text = group.trim();
  return text === '' || text.length > MAX_GROUP_LENGTH ? TOP_OF_PAGE_GROUP : text;
}

/** SD19: a `bisRule` as the page may use it; anything else becomes `none`. */
export function checkBisRule(rule: unknown): BisRule {
  return BIS_RULES.find((r) => r === rule) ?? 'none';
}

/**
 * SD12, SD15, SD19: the C8 answer 200 checked again in the page. Only good ids are kept (each
 * once per list), names are short text, a bad `group` or `list` becomes "Top of the page", a bad
 * `bisRule` becomes `none`, and a `bis` that is not `true` becomes false. With `bisRule` `none`
 * no entry is best, since nothing told them apart. `bisFound` follows `bisRule`. Undefined when
 * no item is left.
 */
export function checkLinkAnswer(data: unknown): LinkItemsAnswer | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const d = data as Record<string, unknown>;
  if (!Array.isArray(d.items)) return undefined;
  const bisRule = checkBisRule(d.bisRule);
  const items: LinkItem[] = [];
  const seen = new Set<string>();
  for (const raw of d.items as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (!isItemId(r.itemId)) continue;
    const list = checkGroup(r.list);
    const key = `${r.itemId}\n${list}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = typeof r.name === 'string' ? r.name.slice(0, MAX_LINK_NAME_LENGTH).trim() : '';
    items.push({
      itemId: r.itemId,
      name: name === '' ? `Item ${r.itemId}` : name,
      group: checkGroup(r.group),
      list,
      bis: bisRule !== 'none' && r.bis === true,
    });
  }
  if (items.length === 0) return undefined;
  const leftOut =
    typeof d.leftOut === 'number' && Number.isInteger(d.leftOut) && d.leftOut > 0 ? d.leftOut : 0;
  return { items, bisRule, bisFound: bisRule !== 'none', leftOut };
}
