// U2 LinkImporter, LinkItemList and ListChoice (frontend-components.md; US1.3; L1, L2, L6, L8,
// L10 to L13, L16, L17; PD7, PD10, PD12, SD12, SD15, SD19, SD20). LinkImporter owns the link box,
// Read link and its one message line. LinkItemList shows the found items as a "Best in slot" part
// (ticked, each with its group in small text) above an "Alternatives" part (unticked, under their
// page headings), with the "n of m ticked" count, Tick all, Untick all and Build route from these.
// When a page has two or more best-in-slot lists told apart by "Best" labels, ListChoice asks
// which one first, and Change list asks again without reading the page again. Ticks live in
// memory only. Every text goes in through textContent (`el`).

import { gearSetFromLinkItems } from '../shared/linkItems.js';
import type { LinkItem, LinkItemsAnswer } from '../shared/linkItems.js';
import type { GearSet } from '../shared/types.js';
import { el } from './dom.js';
import type { PageFetch } from './itemLookup.js';
import { readLink } from './linkClient.js';
import { realClock } from './lookupQueue.js';
import type { Clock } from './lookupQueue.js';

export const READ_LINK_LABEL = 'Read link';
export const READING_TEXT = 'Reading the page...';
export const TICK_ALL_LABEL = 'Tick all';
export const UNTICK_ALL_LABEL = 'Untick all';
export const BUILD_FROM_THESE_LABEL = 'Build route from these';
/** L12 rule 4 (AC1.3.5): the note when no best-in-slot items could be told apart. */
export const NO_BIS_NOTE = "Couldn't tell which items are best in slot. Tick the ones you want.";
/** L17: the two parts of the list. */
export const BEST_PART_TITLE = 'Best in slot';
export const ALTERNATIVES_PART_TITLE = 'Alternatives';
/** L16: the list question, its buttons and Change list. */
export const LIST_QUESTION =
  'This page has more than one best-in-slot list. Which one do you want?';
export const CHANGE_LIST_LABEL = 'Change list';
/** PD12, NFR1.10: ListChoice draws at most this many buttons. */
export const MAX_LIST_CHOICES = 50;

export function listChoiceText(list: string, bestCount: number): string {
  return `${list} (${bestCount} best)`;
}

/** SD20: a best-in-slot list: its name and its best item ids, in page order. */
export interface BestList {
  name: string;
  bestIds: number[];
}

/**
 * L16, SD20: the lists with at least one best entry, in page order; a list whose set of best ids
 * equals an earlier one's is dropped (the first is used).
 */
export function bestLists(items: readonly LinkItem[]): BestList[] {
  const byName = new Map<string, Set<number>>();
  for (const item of items) {
    if (!item.bis) continue;
    const ids = byName.get(item.list);
    if (ids === undefined) byName.set(item.list, new Set([item.itemId]));
    else ids.add(item.itemId);
  }
  const kept: BestList[] = [];
  const seen = new Set<string>();
  for (const [name, ids] of byName) {
    const key = [...ids].sort((x, y) => x - y).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({ name, bestIds: [...ids] });
  }
  return kept;
}

/**
 * L16, SD20: every id once, at its first entry (which gives its group), best when any of its
 * entries is.
 */
export function oncePerId(items: readonly LinkItem[]): LinkItem[] {
  const byId = new Map<number, LinkItem>();
  for (const item of items) {
    const first = byId.get(item.itemId);
    if (first === undefined) byId.set(item.itemId, { ...item });
    else if (item.bis) first.bis = true;
  }
  return [...byId.values()];
}

export function tickedCountText(ticked: number, total: number): string {
  return `${ticked} of ${total} ticked`;
}

/** L6: the note when the page had more than 300 items. */
export function leftOutText(leftOut: number): string {
  return `The page had ${leftOut} more item${leftOut === 1 ? '' : 's'}; not all of them are listed.`;
}

function button(doc: Document, className: string, label: string): HTMLButtonElement {
  const node = el(doc, 'button', className, label) as HTMLButtonElement;
  node.type = 'button';
  return node;
}

// ---- LinkItemList ----

export interface LinkItemList {
  /**
   * Replaces the list with this answer: the list question when it has two or more best-in-slot
   * lists (L16), else every id once in the two parts of L17, with the best items ticked (L8, L12).
   */
  show(answer: LinkItemsAnswer): void;
  /** L1: while a page is read or lookups run, nothing in the list can be used. */
  setLocked(locked: boolean): void;
  /** The ticked items, in list order. */
  ticked(): LinkItem[];
  /** L13: empties the list and its notes, and hides it. */
  clear(): void;
}

export function createLinkItemList(
  doc: Document,
  container: HTMLElement,
  onBuild: (items: LinkItem[]) => void,
): LinkItemList {
  let items: readonly LinkItem[] = [];
  let boxes: HTMLInputElement[] = [];
  let locked = false;
  let countNode: HTMLElement | undefined;
  let tickAll: HTMLButtonElement | undefined;
  let untickAll: HTMLButtonElement | undefined;
  let buildButton: HTMLButtonElement | undefined;
  /** L16: the list buttons of the question, and Change list above a picked list. */
  let choiceButtons: HTMLButtonElement[] = [];
  let changeButton: HTMLButtonElement | undefined;
  /** The checked answer being shown, and its best-in-slot lists when the question applies. */
  let answer: LinkItemsAnswer | undefined;
  let choices: BestList[] = [];

  const tickedCount = (): number => boxes.filter((box) => box.checked).length;

  /** Updates the count and the buttons once (PD7). */
  function refresh(): void {
    const ticked = tickedCount();
    if (countNode !== undefined) countNode.textContent = tickedCountText(ticked, items.length);
    for (const box of boxes) box.disabled = locked;
    if (tickAll !== undefined) tickAll.disabled = locked;
    if (untickAll !== undefined) untickAll.disabled = locked;
    // L8: disabled while none are ticked.
    if (buildButton !== undefined) buildButton.disabled = locked || ticked === 0;
    // L1, L16: the list buttons and Change list lock with the rest.
    for (const choice of choiceButtons) choice.disabled = locked;
    if (changeButton !== undefined) changeButton.disabled = locked;
  }

  function forget(): void {
    items = [];
    boxes = [];
    countNode = undefined;
    tickAll = undefined;
    untickAll = undefined;
    buildButton = undefined;
    choiceButtons = [];
    changeButton = undefined;
  }

  function leftOutNote(): HTMLElement[] {
    const leftOut = answer?.leftOut ?? 0;
    return leftOut > 0 ? [el(doc, 'p', 'link-left-out', leftOutText(leftOut))] : [];
  }

  function setAll(checked: boolean): void {
    if (locked) return;
    for (const box of boxes) box.checked = checked;
    refresh();
  }

  function ticked(): LinkItem[] {
    return items.filter((_, index) => boxes[index]?.checked === true);
  }

  // One listener for every tick box (PD7).
  container.addEventListener('change', (event) => {
    if ((event.target as HTMLElement | null)?.classList.contains('link-tick') === true) refresh();
  });

  /** One row: tick box, plain-text name, the group in small text when asked, and the id. */
  function itemRow(item: LinkItem, withGroup: boolean): HTMLElement {
    const row = el(doc, 'li', 'link-row');
    const label = el(doc, 'label', 'link-label');
    const box = doc.createElement('input');
    box.type = 'checkbox';
    box.className = 'link-tick';
    // L8, L12: only the best-in-slot items start ticked.
    box.checked = item.bis;
    // SD12, SD19: the name and group are plain text.
    label.append(box, el(doc, 'span', 'link-name', item.name));
    row.appendChild(label);
    if (withGroup) row.appendChild(el(doc, 'span', 'link-row-group', item.group));
    row.appendChild(el(doc, 'span', 'link-id', String(item.itemId)));
    boxes.push(box);
    return row;
  }

  /**
   * L17: the rows, each id once: a "Best in slot" part with the best items (in page order, each
   * with its group), then an "Alternatives" part with the rest under their groups (L11). With
   * no best items, only the groups show. `withChange` adds Change list above the rows (L16).
   */
  function showRows(shown: readonly LinkItem[], withChange: boolean): void {
    forget();
    const bestItems = shown.filter((item) => item.bis);
    const otherItems = shown.filter((item) => !item.bis);
    // L11: each group's name, then its items in page order (groups in order of first item).
    const byGroup = new Map<string, LinkItem[]>();
    for (const item of otherItems) {
      const members = byGroup.get(item.group);
      if (members === undefined) byGroup.set(item.group, [item]);
      else members.push(item);
    }
    items = [...bestItems, ...[...byGroup.values()].flat()];

    const head = el(doc, 'div', 'link-list-head');
    countNode = el(doc, 'span', 'link-count');
    tickAll = button(doc, 'link-tick-all', TICK_ALL_LABEL);
    untickAll = button(doc, 'link-untick-all', UNTICK_ALL_LABEL);
    tickAll.addEventListener('click', () => setAll(true));
    untickAll.addEventListener('click', () => setAll(false));
    head.append(countNode, tickAll, untickAll);

    // PD7, PD12: every heading and row is built into one fragment and added once.
    const rows = el(doc, 'ul', 'link-rows');
    const fragment = doc.createDocumentFragment();
    if (bestItems.length > 0) {
      fragment.appendChild(el(doc, 'li', 'link-part link-part-best', BEST_PART_TITLE));
      for (const item of bestItems) fragment.appendChild(itemRow(item, true));
      if (otherItems.length > 0) {
        fragment.appendChild(
          el(doc, 'li', 'link-part link-part-alternatives', ALTERNATIVES_PART_TITLE),
        );
      }
    }
    for (const [group, members] of byGroup) {
      // SD15, NFR8.6: the group name is plain text.
      fragment.appendChild(el(doc, 'li', 'link-group', group));
      for (const item of members) fragment.appendChild(itemRow(item, false));
    }
    rows.appendChild(fragment);

    buildButton = button(doc, 'link-build', BUILD_FROM_THESE_LABEL);
    buildButton.addEventListener('click', () => {
      if (locked || buildButton?.disabled === true) return;
      const chosen = ticked();
      if (chosen.length > 0) onBuild(chosen);
    });

    const nodes: HTMLElement[] = [head];
    if (withChange) {
      changeButton = button(doc, 'link-change-list', CHANGE_LIST_LABEL);
      changeButton.addEventListener('click', () => {
        if (locked) return;
        showChoice(); // L16: asks again; nothing is read again
      });
      nodes.push(changeButton);
    }
    // L12 rule 4 (AC1.3.5): nothing could be told apart, so nothing is ticked.
    if (answer?.bisRule === 'none') nodes.push(el(doc, 'p', 'link-no-bis', NO_BIS_NOTE));
    nodes.push(...leftOutNote(), rows, buildButton);
    container.replaceChildren(...nodes);
    container.hidden = false;
    refresh();
  }

  /** L16, ListChoice: the question and one button per best-in-slot list, at most 50. */
  function showChoice(): void {
    forget();
    const buttons = el(doc, 'div', 'link-choices');
    for (const choice of choices.slice(0, MAX_LIST_CHOICES)) {
      const node = button(doc, 'link-choice', listChoiceText(choice.name, choice.bestIds.length));
      node.addEventListener('click', () => {
        if (locked) return;
        pick(choice.name);
      });
      buttons.appendChild(node);
      choiceButtons.push(node);
    }
    container.replaceChildren(
      el(doc, 'p', 'link-question', LIST_QUESTION),
      buttons,
      ...leftOutNote(),
    );
    container.hidden = false;
    refresh();
  }

  /** L16: only that list's entries, with their own best marks; the ticks start afresh. */
  function pick(list: string): void {
    const entries = (answer?.items ?? []).filter((item) => item.list === list);
    showRows(entries, true);
  }

  function show(next: LinkItemsAnswer): void {
    answer = next;
    choices = next.bisRule === 'label' ? bestLists(next.items) : [];
    // L16, SD20: the question only for "Best" labels with two or more different best lists.
    if (choices.length >= 2) showChoice();
    else showRows(oncePerId(next.items), false);
  }

  function setLocked(next: boolean): void {
    if (locked === next) return;
    locked = next;
    refresh();
  }

  /** L13: the list, the list question and the notes are emptied at once (PD10). */
  function clear(): void {
    forget();
    answer = undefined;
    choices = [];
    container.replaceChildren();
    container.hidden = true;
  }

  return { show, setLocked, ticked, clear };
}

// ---- LinkImporter ----

export interface LinkImporterParts {
  input: HTMLInputElement;
  button: HTMLButtonElement;
  message: HTMLElement;
  list: HTMLElement;
}

export interface LinkImporterOptions {
  fetchFn: PageFetch;
  clock?: Clock;
  /** Build route from these: the ticked items as a gear set (L9). */
  onBuild(gearSet: GearSet): void;
  /** Called when a page read starts or ends, so the page can lock its other parts (L1). */
  onReadingChange(reading: boolean): void;
}

export interface LinkImporter {
  isReading(): boolean;
  /** L1: locked while lookups run (or anything else on the page is running). */
  setLocked(locked: boolean): void;
  /** Resolves when the current read (if any) has ended and been shown. */
  whenRead(): Promise<void>;
  /** L13: empties the link box, its message and the list. */
  clear(): void;
}

export function createLinkImporter(
  doc: Document,
  parts: LinkImporterParts,
  options: LinkImporterOptions,
): LinkImporter {
  const clock = options.clock ?? realClock;
  const { input, button: readButton, message, list } = parts;
  let reading = false;
  let locked = false;
  let readDone: Promise<void> = Promise.resolve();
  const itemList = createLinkItemList(doc, list, (items) =>
    options.onBuild(gearSetFromLinkItems(items)),
  );

  /** L1: Read link is on when the box has text and nothing is running. */
  function refresh(): void {
    const busy = reading || locked;
    input.disabled = busy;
    readButton.disabled = busy || input.value.trim() === '';
    readButton.textContent = READ_LINK_LABEL;
    itemList.setLocked(busy);
  }

  async function read(): Promise<void> {
    reading = true;
    message.textContent = READING_TEXT;
    refresh();
    options.onReadingChange(true);
    const reply = await readLink(options.fetchFn, input.value, clock);
    reading = false;
    if (reply.ok) {
      message.textContent = '';
      // L8: another link replaces the list.
      itemList.show({
        items: reply.items,
        bisRule: reply.bisRule,
        bisFound: reply.bisFound,
        leftOut: reply.leftOut,
      });
    } else {
      message.textContent = reply.message; // L10: one line; nothing else changes
    }
    refresh();
    options.onReadingChange(false);
  }

  input.addEventListener('input', () => {
    if (reading) return;
    refresh();
  });
  readButton.addEventListener('click', () => {
    if (readButton.disabled || reading || locked) return;
    readDone = read();
  });

  list.hidden = true;
  refresh();

  return {
    isReading: () => reading,
    setLocked(next) {
      if (locked === next) return;
      locked = next;
      refresh();
    },
    whenRead: () => readDone,
    clear() {
      // L13: the box, its message, the list and its notes; never while a page is read.
      if (reading) return;
      input.value = '';
      message.textContent = '';
      itemList.clear();
      refresh();
    },
  };
}
