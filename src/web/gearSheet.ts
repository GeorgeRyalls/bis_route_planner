// GearSheet: the character sheet laid out like the in-game sheet (AC2.1.1 to AC2.1.3).
// Slot state: loading -> populated | not found. Item text goes in as text only (SD4).

import type { GearSet, GearSlot, ItemFacts } from '../shared/types.js';
import { el, safeQuality } from './dom.js';
import type { ItemTooltip } from './itemTooltip.js';

/** Where an item's icon may come from (SD5): the Wowhead icon address only. */
export const ICON_ADDRESS_PREFIX = 'https://wow.zamimg.com/images/wow/icons/';

// The place number in the list (1 to 17) -> where it sits on the sheet.
// The order is the in-game one: head, neck, shoulder, back, chest, wrist | hands, waist,
// legs, feet, two rings, two trinkets | main hand, off hand, ranged.
const LAYOUT: Record<number, { column: 'left' | 'right' | 'bottom'; label: string }> = {
  1: { column: 'left', label: 'Head' },
  2: { column: 'left', label: 'Neck' },
  3: { column: 'left', label: 'Shoulder' },
  4: { column: 'left', label: 'Back' },
  5: { column: 'left', label: 'Chest' },
  6: { column: 'left', label: 'Wrist' },
  7: { column: 'right', label: 'Hands' },
  8: { column: 'right', label: 'Waist' },
  9: { column: 'right', label: 'Legs' },
  10: { column: 'right', label: 'Feet' },
  11: { column: 'right', label: 'Ring 1' },
  12: { column: 'right', label: 'Ring 2' },
  13: { column: 'right', label: 'Trinket 1' },
  14: { column: 'right', label: 'Trinket 2' },
  15: { column: 'bottom', label: 'Main hand' },
  16: { column: 'bottom', label: 'Off hand' },
  17: { column: 'bottom', label: 'Ranged' },
};

export const EMPTY_SHEET_TEXT = 'Paste a gear set';
/** L9: the header of a gear set from a link, in place of the character line. */
export const FROM_A_LINK_TEXT = 'From a link';

/**
 * L9 placement table for a gear set from a link: the Wowhead slot word (lower case) -> the sheet
 * places it may take, in order. Anything else stays at the bottom.
 */
const PLACES_BY_SLOT_WORD: Readonly<Record<string, readonly number[]>> = {
  head: [1],
  neck: [2],
  shoulder: [3],
  back: [4],
  chest: [5],
  wrist: [6],
  hands: [7],
  waist: [8],
  legs: [9],
  feet: [10],
  finger: [11, 12],
  trinket: [13, 14],
  'main hand': [15],
  'two-hand': [15],
  'one-hand': [15, 16],
  'off hand': [16],
  'held in off-hand': [16],
  shield: [16],
  ranged: [17],
  thrown: [17],
  relic: [17],
  wand: [17],
};

/** L9: the places an item with this Wowhead slot word may take (none for anything else). */
export function placesForSlotWord(slotWord: string): readonly number[] {
  return PLACES_BY_SLOT_WORD[slotWord.trim().toLowerCase()] ?? [];
}

export interface GearSheet {
  /** Draws every slot in its loading state, with the header. */
  show(gearSet: GearSet, routeItemCount: number): void;
  /** Fills one slot: the facts when found, `undefined` when the lookup gave nothing. */
  update(slotKey: string, facts: ItemFacts | undefined, staleAge?: string): void;
  /** Sets the owned count shown in the header: "Owned n/total" (U5: route slots). */
  setOwned(owned: number, total: number): void;
  /**
   * U5: dims and marks the slots holding an owned item. The sheet only shows ticks; they are
   * made in the route (Q2), so nothing here is clickable.
   */
  setOwnedItems(itemIds: ReadonlySet<number>): void;
  clear(): void;
}

export const SHEET_OWNED_MARK = '\u2713 owned';

export function headerText(character: GearSet['character']): string {
  if (character === undefined) return '';
  return [character.race, character.className, character.firstProfession]
    .filter((part): part is string => part !== undefined)
    .join(' - ');
}

function placeNumber(slot: GearSlot): number | undefined {
  const match = /^Slot (\d+)$/.exec(slot.slotPosition);
  return match === null ? undefined : Number(match[1]);
}

export function iconAddressAllowed(address: string): boolean {
  return address.startsWith(ICON_ADDRESS_PREFIX);
}

export function createGearSheet(
  doc: Document,
  container: HTMLElement,
  tooltip: ItemTooltip,
): GearSheet {
  const slotNodes = new Map<string, HTMLElement>();
  const factsByKey = new Map<string, ItemFacts>();
  let ownedNode: HTMLElement | undefined;
  let ownedIds: ReadonlySet<number> = new Set();

  /** Owned: dimmed, plus the word "owned", so colour is never the only signal. */
  function markOwned(node: HTMLElement, slot: GearSlot): void {
    const owned = ownedIds.has(slot.itemId);
    node.classList.toggle('owned', owned);
    const mark = node.querySelector('.slot-owned');
    if (owned && mark === null) node.appendChild(el(doc, 'span', 'slot-owned', SHEET_OWNED_MARK));
    if (!owned && mark !== null) mark.remove();
  }

  function showEmpty(): void {
    container.replaceChildren(el(doc, 'p', 'empty', EMPTY_SHEET_TEXT));
  }

  function fillSlot(
    node: HTMLElement,
    slot: GearSlot,
    facts: ItemFacts | undefined,
    staleAge: string | undefined,
  ): void {
    node.classList.remove('loading');
    node.replaceChildren();
    const quality = facts === undefined ? 'common' : safeQuality(facts.quality);
    if (facts !== undefined && facts.iconUrl !== '' && iconAddressAllowed(facts.iconUrl)) {
      const icon = doc.createElement('img');
      icon.className = 'slot-icon';
      icon.src = facts.iconUrl;
      icon.alt = '';
      node.appendChild(icon);
    } else {
      node.appendChild(el(doc, 'span', 'slot-icon placeholder'));
    }
    node.appendChild(
      el(doc, 'span', `slot-name quality-${quality}`, facts?.name ?? `Item ${slot.itemId}`),
    );
    // BR1.8: a saved result is marked "stale" with its age.
    if (staleAge !== undefined) {
      node.appendChild(el(doc, 'span', 'slot-stale', `stale (${staleAge})`));
    }
    node.classList.toggle('stale', staleAge !== undefined);
    node.classList.toggle('not-found', facts === undefined);
    markOwned(node, slot);
  }

  const slotsByKey = new Map<string, GearSlot>();
  /** L9: set for a gear set from a link; places are taken as facts arrive. */
  let linkPlacement:
    | {
        columns: Record<'left' | 'right' | 'bottom', HTMLElement>;
        /** Sheet place number -> the slot key that took it. */
        taken: Map<number, string>;
        placed: Set<string>;
      }
    | undefined;

  /** L9: moves a link slot to the first free place for its slot word; else it stays put. */
  function placeLinkSlot(slotKey: string, node: HTMLElement, facts: ItemFacts): void {
    if (linkPlacement === undefined || linkPlacement.placed.has(slotKey)) return;
    const { columns, taken, placed } = linkPlacement;
    const place = placesForSlotWord(facts.slot).find((p) => !taken.has(p));
    const spot = place === undefined ? undefined : LAYOUT[place];
    if (place === undefined || spot === undefined) return;
    taken.set(place, slotKey);
    placed.add(slotKey);
    node.dataset.place = String(place);
    const column = columns[spot.column];
    const after = [...column.children].find((child) => {
      const other = Number((child as HTMLElement).dataset.place);
      return Number.isFinite(other) && other > place;
    });
    column.insertBefore(node, after ?? null);
  }

  return {
    show(gearSet, routeItemCount) {
      slotNodes.clear();
      factsByKey.clear();
      slotsByKey.clear();
      linkPlacement = undefined;
      container.replaceChildren();

      const fromLink = gearSet.source === 'link';
      const header = el(doc, 'div', 'sheet-header');
      header.appendChild(
        el(
          doc,
          'span',
          'sheet-character',
          fromLink ? FROM_A_LINK_TEXT : headerText(gearSet.character),
        ),
      );
      ownedNode = el(doc, 'span', 'sheet-owned', `Owned 0/${routeItemCount}`);
      header.appendChild(ownedNode);
      container.appendChild(header);

      const columns = {
        left: el(doc, 'div', 'sheet-col sheet-left'),
        right: el(doc, 'div', 'sheet-col sheet-right'),
        bottom: el(doc, 'div', 'sheet-col sheet-bottom'),
        extra: el(doc, 'div', 'sheet-col sheet-extra'),
      };
      if (fromLink) {
        // L9: a link gear set has no position numbers; every slot waits at the bottom.
        linkPlacement = {
          columns: { left: columns.left, right: columns.right, bottom: columns.bottom },
          taken: new Map(),
          placed: new Set(),
        };
      }
      const mapped = gearSet.slots
        .map((slot) => ({ slot, place: placeNumber(slot) }))
        .filter((entry) => entry.place !== undefined && LAYOUT[entry.place] !== undefined)
        .sort((a, b) => (a.place ?? 0) - (b.place ?? 0));
      const unmapped = gearSet.slots.filter((slot) => {
        const place = placeNumber(slot);
        return place === undefined || LAYOUT[place] === undefined;
      });

      const build = (slot: GearSlot, label: string, target: HTMLElement): void => {
        const node = el(doc, 'div', 'slot loading');
        node.dataset.slotKey = slot.slotKey;
        node.title = '';
        node.appendChild(el(doc, 'span', 'slot-icon placeholder'));
        node.appendChild(el(doc, 'span', 'slot-label', label));
        slotNodes.set(slot.slotKey, node);
        slotsByKey.set(slot.slotKey, slot);
        tooltip.bind(node, slot.itemId, () => factsByKey.get(slot.slotKey));
        target.appendChild(node);
      };
      for (const { slot, place } of mapped) {
        const spot = LAYOUT[place ?? 0];
        if (spot !== undefined) build(slot, spot.label, columns[spot.column]);
      }
      for (const slot of unmapped) build(slot, slot.slotPosition, columns.extra);

      const body = el(doc, 'div', 'sheet-body');
      body.appendChild(columns.left);
      body.appendChild(columns.right);
      container.appendChild(body);
      container.appendChild(columns.bottom);
      container.appendChild(columns.extra);
    },

    update(slotKey, facts, staleAge) {
      const node = slotNodes.get(slotKey);
      const slot = slotsByKey.get(slotKey);
      if (node === undefined || slot === undefined) return;
      if (facts !== undefined) factsByKey.set(slotKey, facts);
      else factsByKey.delete(slotKey);
      fillSlot(node, slot, facts, staleAge);
      // L9: a not-found item stays at the bottom showing its id.
      if (facts !== undefined) placeLinkSlot(slotKey, node, facts);
    },

    setOwned(owned, total) {
      if (ownedNode !== undefined) ownedNode.textContent = `Owned ${owned}/${total}`;
    },

    setOwnedItems(itemIds) {
      ownedIds = new Set(itemIds);
      for (const [key, node] of slotNodes) {
        const slot = slotsByKey.get(key);
        if (slot !== undefined) markOwned(node, slot);
      }
    },

    clear: showEmpty,
  };
}
