// ItemTooltip: the hover box for an item (AC2.2.1, AC2.2.2). Opens on mouse hover,
// closes on leave, never opens from the keyboard (NFR12). All text goes in through
// textContent, so tags and symbols are shown exactly as received.

import type { ItemFacts } from '../shared/types.js';
import { el, safeQuality } from './dom.js';

export interface ItemTooltip {
  /** The tooltip element, hidden until a hover. */
  element: HTMLElement;
  /** Makes hovering `target` open this tooltip with what `getFacts` returns at that moment. */
  bind(target: HTMLElement, itemId: number, getFacts: () => ItemFacts | undefined): void;
  hide(): void;
}

function sourceLine(source: ItemFacts['sources'][number]): string {
  const where =
    source.zone === 'Unknown' ? source.placeName : `${source.placeName}, ${source.zone}`;
  const chance =
    source.dropChance === null ? 'drop chance unknown' : `${source.dropChance}% drop chance`;
  return `${where} - ${chance}`;
}

export function fillTooltip(
  doc: Document,
  box: HTMLElement,
  itemId: number,
  facts: ItemFacts | undefined,
): void {
  box.replaceChildren();
  if (facts === undefined) {
    box.appendChild(el(doc, 'div', 'tip-name', `Item ${itemId}`));
    box.appendChild(el(doc, 'div', 'tip-detail', 'No information was found for this item.'));
    return;
  }
  const quality = safeQuality(facts.quality);
  box.appendChild(el(doc, 'div', `tip-name quality-${quality}`, facts.name));
  box.appendChild(el(doc, 'div', 'tip-quality', quality));
  if (facts.detailsText !== '') box.appendChild(el(doc, 'div', 'tip-detail', facts.detailsText));
  if (facts.sources.length === 0) {
    box.appendChild(el(doc, 'div', 'tip-source', 'No known source.'));
  }
  for (const source of facts.sources) {
    box.appendChild(el(doc, 'div', 'tip-source', sourceLine(source)));
  }
}

export function createItemTooltip(doc: Document): ItemTooltip {
  const element = el(doc, 'div', 'item-tooltip');
  element.hidden = true;
  element.setAttribute('role', 'tooltip');
  doc.body.appendChild(element);

  function hide(): void {
    element.hidden = true;
  }

  function bind(target: HTMLElement, itemId: number, getFacts: () => ItemFacts | undefined): void {
    target.addEventListener('mouseenter', () => {
      fillTooltip(doc, element, itemId, getFacts());
      element.hidden = false;
      const rect = target.getBoundingClientRect();
      element.style.left = `${Math.round(rect.right + 8)}px`;
      element.style.top = `${Math.round(rect.top)}px`;
    });
    target.addEventListener('mouseleave', hide);
  }

  return { element, bind, hide };
}
