// U2 ItemLinkScanner (SD10, SD14, SD18, PD6, PD9, PD11; L5 to L7, L11, L12, L15, L6's caps): finds
// the Wowhead item links in a page's text in one pass. A single tag pattern walks the headings,
// tables, rows, cells and links in page order with small, bounded state, so the time grows only
// with the page size. After the walk, each item link gets one short "Best" label window; the
// windows never overlap, so together they read the page at most once more. It reads nothing else
// on the page and never runs any of it.

import {
  isItemId,
  MAX_GROUP_LENGTH,
  MAX_LINK_ENTRIES,
  MAX_LINK_ITEMS,
  MAX_LINK_LISTS,
  MAX_LINK_NAME_LENGTH,
  TOP_OF_PAGE_GROUP,
  type BisRule,
  type LinkItem,
} from '../shared/linkItems.js';

/** SD14: the one tag pattern. A tag cannot contain `<`, so a failed match never rescans. */
const TAG_PATTERN = /<(\/?)(h[1-3]|table|tr|td|th|a)\b[^<>]{0,2000}>/gi;
/** SD10: the link address and the `data-wowhead` attribute, read from an `<a>` tag. */
const HREF_PATTERN = /\bhref\s*=\s*["']([^"'<>]{1,2000})["']/i;
const DATA_WOWHEAD_PATTERN = /\bdata-wowhead\s*=\s*["']item=(\d{1,7})/i;
/** SD10: `item=<number>` in the path only, followed by `/`, `?`, `#` or the end. */
const ITEM_PATH_PATTERN = /\/item=(\d{1,7})(?:[/?#]|$)/;
/** L7: the link's last part after the id, for example `animated-chain-necklace`. */
const SLUG_PATTERN = /\/item=\d{1,7}\/([A-Za-z0-9-]{1,200})/;
/** SD10, L11: link text and heading text are looked for within this many characters. */
const TEXT_WINDOW = 500;
/** SD14: open tables followed at most this deep; deeper ones are ignored. */
const MAX_TABLE_DEPTH = 8;
/** SD14: header cells kept per table, and the text kept per cell. */
const MAX_HEADER_CELLS = 50;
const MAX_CELL_TEXT = 200;
/** SD14: the most raw page text read for one cell's text. */
const MAX_CELL_RAW = 2000;
/** L11: a heading starting this way does not start a group. */
const COMMENT_HEADING = /^comment by\b/i;
/** L12 rule 2: a first cell starting "best" or "bis" followed by a non-letter or the end. */
const BEST_ROW = /^(best|bis)(?![a-z])/i;
/** L12 rule 3, SD18: an element whose whole text is "Best" ("Best in slot" does not match). */
const BEST_LABEL = />\s*best\s*</i;
/** SD18: a label window and a link's `</a>` are looked for within this many characters. */
const LABEL_WINDOW = 2000;
/** L15: a repeated list name is cut to this length before " (2)", " (3)"... is added. */
const REPEATED_LIST_NAME_LENGTH = 96;

const ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'", // mythicsim.com writes the apostrophe this way
};

export interface ScanResult {
  /** Each item once per list, at its first place there, within the L6 caps, in page order. */
  items: LinkItem[];
  /** L12: the rule that told the best items apart, or `none`. */
  bisRule: BisRule;
  /** True when `bisRule` is not `none` (C8, kept for older readers). */
  bisFound: boolean;
  /** How many entries the L6 caps dropped (300 per list, 50 lists, 2,000 in all). */
  leftOut: number;
}

/** L5: the host is exactly `wowhead.com` or ends in `.wowhead.com`. */
export function isWowheadHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === 'wowhead.com' || host.endsWith('.wowhead.com');
}

/** L5: the item id of a link, resolved against the page address, or undefined. */
export function itemIdFromHref(href: string, pageUrl: string): number | undefined {
  let url: URL;
  try {
    url = new URL(href.trim(), pageUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (!isWowheadHost(url.hostname)) return undefined;
  const match = ITEM_PATH_PATTERN.exec(url.pathname);
  const id = match === null ? undefined : Number(match[1]);
  return isItemId(id) ? id : undefined;
}

/** Tags removed, the five entities (and `&#x27;`) decoded once, spaces tidied (no length cut). */
function plainText(raw: string): string {
  return raw
    .replace(/<[^<>]*>/g, ' ')
    .replace(/&(?:amp|lt|gt|quot|#39|#x27);/gi, (entity) => ENTITIES[entity] ?? entity)
    .replace(/\s+/g, ' ')
    .trim();
}

/** L7, NFR8.6: plain text cut to 100 characters (item names and group names). */
export function tidyName(raw: string): string {
  return plainText(raw).slice(0, MAX_LINK_NAME_LENGTH).trim();
}

/** SD10: the text from the end of a link's tag to the next `</a>`, within 500 characters. */
function linkText(page: string, tagEnd: number): string {
  const window = page.slice(tagEnd, tagEnd + TEXT_WINDOW);
  const close = window.toLowerCase().indexOf('</a');
  return close < 0 ? '' : tidyName(window.slice(0, close));
}

/**
 * L11: a heading's text up to its closing tag, reading at most 500 characters (the whole window
 * when no closing tag is in it), made plain and cut to 100 characters.
 */
export function headingText(page: string, tagEnd: number, level: string): string {
  const window = page.slice(tagEnd, tagEnd + TEXT_WINDOW);
  const close = window.toLowerCase().indexOf(`</${level.toLowerCase()}`);
  return plainText(close < 0 ? window : window.slice(0, close))
    .slice(0, MAX_GROUP_LENGTH)
    .trim();
}

/** L7: from the link's last part, else "Item <id>". */
function fallbackName(itemId: number, href: string | undefined): string {
  const slug = href === undefined ? null : SLUG_PATTERN.exec(href);
  const words = slug?.[1]?.replace(/-+/g, ' ').trim() ?? '';
  return words === '' ? `Item ${itemId}` : words.slice(0, MAX_LINK_NAME_LENGTH).trim();
}

/** One row of a followed table; the first cell's text is filled in when that cell closes. */
interface Row {
  firstCell: string;
}

/** SD14: the state kept for one open table. */
interface OpenTable {
  /** Tables are numbered in the order they open (L12 rule 1 takes the first). */
  id: number;
  /** -1 before the first `<tr>`; the header row is row 0. */
  rowIndex: number;
  cellIndex: number;
  inRow: boolean;
  inCell: boolean;
  cellStart: number;
  row: Row;
  /** The header row's cell texts (lower case), at most 50. */
  headers: string[];
}

/** One item link found by the walk. */
interface Found {
  itemId: number;
  group: string;
  /** L15: the list's number in page order; -1 is "Top of the page". */
  listIndex: number;
  href: string | undefined;
  /** SD18: where the link's `<a` tag starts. */
  start: number;
  /** SD18: the end of its `</a>`, or of its tag when no close is near enough. */
  end: number;
  textFrom: number;
  /** The followed table and column the link sits in, when it is in a cell of a later row. */
  tableId: number | undefined;
  column: string | undefined;
  row: Row | undefined;
}

interface TableHeaders {
  id: number;
  headers: readonly string[];
}

interface Walked {
  found: Found[];
  tables: TableHeaders[];
  /** L15: the list names in page order, made different from each other. */
  lists: string[];
  /** SD18: the start of every `<h1>` to `<h3>` tag, in page order. */
  headingStarts: number[];
}

/** L15: later lists with a name already used get " (2)", " (3)"... */
function listNamer(): (name: string) => string {
  const used = new Map<string, number>();
  return (name) => {
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    return count === 1 ? name : `${name.slice(0, REPEATED_LIST_NAME_LENGTH).trim()} (${count})`;
  };
}

/**
 * SD14, SD18: one pass over the page, recording every item link with its group, list, table place
 * and where it starts and ends, and every heading's start.
 */
function walk(page: string, pageUrl: string): Walked {
  const found: Found[] = [];
  const tables: TableHeaders[] = [];
  const lists: string[] = [];
  const headingStarts: number[] = [];
  const nameList = listNamer();
  const stack: OpenTable[] = [];
  let ignoredDepth = 0;
  let group = TOP_OF_PAGE_GROUP;
  let listIndex = -1;
  let nextTableId = 0;
  /** SD18: the last item link whose `</a>` has not been seen yet. */
  let open: Found | undefined;

  const closeCell = (table: OpenTable, at: number): void => {
    if (!table.inCell) return;
    table.inCell = false;
    const wantHeader = table.rowIndex === 0 && table.cellIndex < MAX_HEADER_CELLS;
    const wantFirst = table.cellIndex === 0;
    if (!wantHeader && !wantFirst) return;
    const end = Math.min(at, table.cellStart + MAX_CELL_RAW);
    const text = plainText(page.slice(table.cellStart, end)).slice(0, MAX_CELL_TEXT).toLowerCase();
    if (wantHeader) table.headers[table.cellIndex] = text;
    if (wantFirst) table.row.firstCell = text;
  };
  const closeRow = (table: OpenTable, at: number): void => {
    closeCell(table, at);
    table.inRow = false;
  };
  const startRow = (table: OpenTable): void => {
    table.rowIndex += 1;
    table.cellIndex = -1;
    table.inRow = true;
    table.row = { firstCell: '' };
  };

  for (const match of page.matchAll(TAG_PATTERN)) {
    const closing = match[1] === '/';
    const tag = (match[2] ?? '').toLowerCase();
    const at = match.index;
    const tagEnd = at + match[0].length;
    const top = ignoredDepth === 0 ? stack[stack.length - 1] : undefined;

    switch (tag) {
      case 'h1':
      case 'h2':
      case 'h3': {
        if (closing) break;
        headingStarts.push(at);
        // L11, L15: a "Comment by" heading (or an empty one) starts no group and no list.
        const text = headingText(page, tagEnd, tag);
        if (text === '' || COMMENT_HEADING.test(text)) break;
        group = text;
        if (tag !== 'h3') {
          lists.push(nameList(text));
          listIndex = lists.length - 1;
        }
        break;
      }
      case 'table':
        if (!closing) {
          if (ignoredDepth > 0 || stack.length >= MAX_TABLE_DEPTH) {
            ignoredDepth += 1;
            break;
          }
          // The outer table has no open cell until its next `<td>`/`<th>`.
          if (top !== undefined) closeCell(top, at);
          const table: OpenTable = {
            id: nextTableId,
            rowIndex: -1,
            cellIndex: -1,
            inRow: false,
            inCell: false,
            cellStart: tagEnd,
            row: { firstCell: '' },
            headers: [],
          };
          nextTableId += 1;
          stack.push(table);
          tables.push({ id: table.id, headers: table.headers });
        } else if (ignoredDepth > 0) {
          ignoredDepth -= 1;
        } else if (top !== undefined) {
          closeRow(top, at);
          stack.pop();
        }
        break;
      case 'tr':
        if (top === undefined) break;
        closeRow(top, at);
        if (!closing) startRow(top);
        break;
      case 'td':
      case 'th':
        if (top === undefined) break;
        if (closing) {
          closeCell(top, at);
          break;
        }
        closeCell(top, at);
        if (!top.inRow) startRow(top);
        top.cellIndex += 1;
        top.inCell = true;
        top.cellStart = tagEnd;
        break;
      default: {
        // `a`
        if (closing) {
          // SD18: the first `</a>` after an item link ends it, when within 2,000 characters.
          if (open !== undefined && at - open.textFrom <= LABEL_WINDOW) open.end = tagEnd;
          open = undefined;
          break;
        }
        const tagText = match[0];
        const href = HREF_PATTERN.exec(tagText)?.[1];
        let itemId =
          href !== undefined && href.includes('item=') ? itemIdFromHref(href, pageUrl) : undefined;
        let fromHref = itemId !== undefined;
        if (itemId === undefined) {
          const data = DATA_WOWHEAD_PATTERN.exec(tagText)?.[1];
          const dataId = data === undefined ? undefined : Number(data);
          itemId = isItemId(dataId) ? dataId : undefined;
          fromHref = false;
        }
        if (itemId === undefined) break;
        const inColumn =
          fromHref && top !== undefined && top.inCell && top.rowIndex > 0 && top.cellIndex >= 0;
        const entry: Found = {
          itemId,
          group,
          listIndex,
          href: fromHref ? href : undefined,
          start: at,
          end: tagEnd,
          textFrom: tagEnd,
          tableId: inColumn ? top.id : undefined,
          column: inColumn ? top.headers[top.cellIndex] : undefined,
          row: inColumn ? top.row : undefined,
        };
        found.push(entry);
        open = entry;
      }
    }
  }
  return { found, tables, lists, headingStarts };
}

/** The first index in sorted `values` whose value is at least `at`. */
function firstAtOrAfter(values: readonly number[], at: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((values[mid] ?? Infinity) < at) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * L12 rule 3, SD18: for each item link, whether an element whose whole text is "Best" follows it
 * before the next item link, the next heading or 2,000 characters, whichever comes first.
 */
function labelled(
  page: string,
  found: readonly Found[],
  headingStarts: readonly number[],
): boolean[] {
  return found.map((link, k) => {
    const from = link.end;
    const nextHeading = headingStarts[firstAtOrAfter(headingStarts, from)] ?? Infinity;
    const to = Math.min(found[k + 1]?.start ?? Infinity, nextHeading, from + LABEL_WINDOW);
    return to > from && BEST_LABEL.test(page.slice(from, to));
  });
}

/**
 * L12 rules 1 and 2, by item id over the whole page. Rule 1: the "name" column of the first
 * table that has one. Rule 2: the "item" column of every table that has one, on rows whose first
 * cell starts with "best" or "bis". The first rule that ticks at least one item decides.
 */
function bestById(
  found: readonly Found[],
  tables: readonly TableHeaders[],
): { rule: BisRule; ids: Set<number> } | undefined {
  const nameTable = tables.find((t) => t.headers.includes('name'));
  if (nameTable !== undefined) {
    const ids = new Set(
      found.filter((f) => f.tableId === nameTable.id && f.column === 'name').map((f) => f.itemId),
    );
    if (ids.size > 0) return { rule: 'name-column', ids };
  }
  const ids = new Set(
    found
      .filter((f) => f.column === 'item' && BEST_ROW.test(f.row?.firstCell ?? ''))
      .map((f) => f.itemId),
  );
  return ids.size > 0 ? { rule: 'best-rows', ids } : undefined;
}

/** L6: one item id in one list, at its first place there. */
interface Entry {
  first: Found;
  /** L12 rule 3: any of its links in that list carries a "Best" label. */
  labelled: boolean;
  bis: boolean;
}

/** L6: the best entries first, then the others in page order, up to `room`. */
function keepBestFirst(entries: readonly Entry[], room: number): Entry[] {
  if (entries.length <= room) return [...entries];
  const best = entries.filter((e) => e.bis).slice(0, room);
  const others = entries.filter((e) => !e.bis).slice(0, room - best.length);
  return [...best, ...others];
}

/**
 * L6: at most 300 entries per list (best first); then up to 50 lists and 2,000 entries in all,
 * taking first the lists that hold best entries (in page order), then the others. The list that
 * crosses 2,000 keeps its best entries first. Returns the kept entries.
 */
function applyCaps(entries: readonly Entry[]): Set<Entry> {
  const byList = new Map<number, Entry[]>();
  for (const entry of entries) {
    const members = byList.get(entry.first.listIndex);
    if (members === undefined) byList.set(entry.first.listIndex, [entry]);
    else members.push(entry);
  }
  const lists = [...byList.values()].map((members) => keepBestFirst(members, MAX_LINK_ITEMS));
  const ordered = [
    ...lists.filter((l) => l.some((e) => e.bis)),
    ...lists.filter((l) => !l.some((e) => e.bis)),
  ];
  const kept = new Set<Entry>();
  let listCount = 0;
  for (const list of ordered) {
    const room = MAX_LINK_ENTRIES - kept.size;
    if (listCount >= MAX_LINK_LISTS || room <= 0) break;
    listCount += 1;
    for (const entry of keepBestFirst(list, room)) kept.add(entry);
  }
  return kept;
}

/**
 * SD10, SD14, SD18, L5 to L7, L11, L12, L15: the Wowhead items linked on the page, once per list,
 * grouped and marked best, within the L6 caps and in page order.
 */
export function scanItemLinks(page: string, pageUrl: string): ScanResult {
  const { found, tables, lists, headingStarts } = walk(page, pageUrl);
  const labels = labelled(page, found, headingStarts);

  // L6: one entry per (list, id) at its first place; labelled when any of its links there is.
  const byKey = new Map<string, Entry>();
  found.forEach((link, k) => {
    const key = `${link.listIndex}:${link.itemId}`;
    const entry = byKey.get(key);
    if (entry === undefined)
      byKey.set(key, { first: link, labelled: labels[k] === true, bis: false });
    else if (labels[k] === true) entry.labelled = true;
  });
  const entries = [...byKey.values()];

  // L12: rule 1, rule 2 (by id), then rule 3 (per entry), else none.
  let bisRule: BisRule = 'none';
  const byId = bestById(found, tables);
  if (byId !== undefined) {
    bisRule = byId.rule;
    for (const entry of entries) entry.bis = byId.ids.has(entry.first.itemId);
  } else if (entries.some((e) => e.labelled)) {
    bisRule = 'label';
    for (const entry of entries) entry.bis = entry.labelled;
  }

  const kept = applyCaps(entries);
  // Back in page order; names are only worked out for the entries kept.
  const items: LinkItem[] = entries
    .filter((entry) => kept.has(entry))
    .map(({ first, bis }) => {
      const text = linkText(page, first.textFrom);
      return {
        itemId: first.itemId,
        name: text === '' ? fallbackName(first.itemId, first.href) : text,
        group: first.group,
        list: lists[first.listIndex] ?? TOP_OF_PAGE_GROUP,
        bis,
      };
    });
  return {
    items,
    bisRule,
    bisFound: bisRule !== 'none',
    leftOut: entries.length - kept.size,
  };
}
