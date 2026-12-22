// RouteList (Workflows 1, 2 and 5 of functional-spec.md; SD2; PD1; PD4): draws the route the
// planner gave, in its order, with tick boxes, warnings, the three side lists, the adding-up line,
// the empty-route messages and the legend. It keeps no state: which stops are open comes in as a
// map, and ticks, Retry, Paste again and opening a stop go out as events.
// Every text goes in through textContent (the `el` helper); nothing is placed as page code.

import type { ItemFacts, ListName, Route, RouteStep, Stop } from '../shared/types.js';
import { el, safeQuality } from './dom.js';
import type { ItemTooltip } from './itemTooltip.js';

export const ALL_OWNED_TEXT =
  'You have everything in the route. Untick an item above to put it back.';
export const NOTHING_LOOKED_UP_TEXT = 'Nothing could be looked up.';
export const NOTHING_ROUTABLE_TEXT =
  'Nothing here can be reached by the route; see the lists below.';
export const OWNED_LABEL = 'owned, skipped';
export const ADDING_UP_NOTE = '(owned items still count as in the route)';
/** U7 (R11): beside a zone or continent that Claude Code gave. */
export const FROM_CLAUDE = '(from Claude)';

export type EmptyCase = 'all-owned' | 'nothing-looked-up' | 'nothing-routable';

export interface RouteListInput {
  route: Route;
  /** Item facts by id, from the lookups. */
  facts: ReadonlyMap<number, ItemFacts>;
  /** True while a lookup runs: tick boxes and buttons are off. */
  busy: boolean;
  /** Stops opened or closed by hand, by stop id. Others follow `isStopOpen`. */
  stopOpen: ReadonlyMap<string, boolean>;
  /** PD5: U3's place status of the current build; absent means no place text. */
  places?: RoutePlaceStatus | undefined;
  /** PD5: true while U3 finds the bosses' dungeons (`finding-places`). */
  findingPlaces?: boolean | undefined;
}

/** U3's place status as the route list reads it. */
export interface RoutePlaceStatus {
  done: number;
  total: number;
  notFound: number;
}

/** Workflow 1 step 9: the header text while the dungeons are found. */
export function findingPlacesText(done: number, total: number): string {
  return `Finding dungeons: ${done} of ${total}`;
}

/** Workflow 1 step 9: the line after the step when some bosses' dungeons were not found. */
export function placesNotFoundText(count: number): string {
  const bosses = count === 1 ? '1 boss' : `${count} bosses`;
  return `Dungeon not found for ${bosses}; build again to try again.`;
}

export interface RouteListEvents {
  tick(itemId: number, owned: boolean): void;
  toggleStop(stopId: string): void;
  retry(): void;
  pasteAgain(): void;
}

const SIDE_LISTS: ReadonlyArray<{
  name: ListName;
  title: string;
  count: (route: Route) => number;
}> = [
  {
    name: 'crafted-auction',
    title: 'Crafted and Auction House',
    count: (r) => r.counts.craftedAuction,
  },
  { name: 'no-usable-source', title: 'No usable source', count: (r) => r.counts.noUsableSource },
  { name: 'not-found', title: 'Not found', count: (r) => r.counts.notFound },
];

const LEGEND: readonly string[] = [
  'DUNGEON, RAID, ZONE: the kind of stop',
  '!: the number of warnings in a closed stop',
  `${OWNED_LABEL}: you ticked it, so the route skips it`,
  'done: every item in the stop is owned',
];

/** Which empty-route message applies (Workflow 5), if any. */
export function emptyCase(route: Route): EmptyCase | undefined {
  const { counts } = route;
  if (counts.imported > 0 && counts.notFound === counts.imported) return 'nothing-looked-up';
  if (route.stops.length === 0) return counts.imported > 0 ? 'nothing-routable' : undefined;
  if (counts.routable > 0 && counts.owned === counts.routable) return 'all-owned';
  return undefined;
}

/** A stop is open unless set by hand; done stops start closed. */
export function isStopOpen(stop: Stop, stopOpen: ReadonlyMap<string, boolean>): boolean {
  return stopOpen.get(stop.stopId) ?? !stop.isDone;
}

function known(text: string): boolean {
  return text.trim() !== '' && text !== 'Unknown';
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** The slot an item fills, or its slots when one item fills two (AC4.1.4). */
export function slotText(item: ItemFacts | undefined, slotPositions: readonly string[]): string {
  const positions = slotPositions.join(', ');
  const name = item !== undefined && known(item.slot) ? item.slot : undefined;
  if (slotPositions.length > 1) {
    return name === undefined ? positions : `${name} (${slotPositions.length} slots: ${positions})`;
  }
  return name ?? positions;
}

/** Appends a span with text, after a space when the parent already holds something. */
function part(doc: Document, parent: HTMLElement, className: string, text: string): void {
  if (parent.childNodes.length > 0) parent.appendChild(doc.createTextNode(' '));
  parent.appendChild(el(doc, 'span', className, text));
}

/** One piece of a stop heading: the span's class and its plain text. */
export interface HeadingPart {
  className: string;
  text: string;
}

/**
 * PD5, SD7 (FR4.10, AC4.1.5): the parts of a stop heading before the lockout, warnings and
 * "done". A dungeon or raid stop whose zone is known reads "1. Boss - Zone (Dungeon), Area", with
 * no kind word in front and no area when it is Unknown or the same as the zone. Every other stop
 * (place not found, a zone stop, a Claude stop) keeps the kind word and today's text. The parts
 * are plain text; the caller writes them with `textContent`.
 */
export function stopHeading(stop: Stop): HeadingPart[] {
  const parts: HeadingPart[] = [{ className: 'stop-number', text: `${stop.order}.` }];
  // This rule relies on U3 (applyPlaces) and U4 (the stop's zone) setting a dungeon or raid
  // stop's zone only to the dungeon or raid name, so a known zone here is always that name.
  const placed =
    stop.placeFrom !== 'claude' &&
    (stop.stopKind === 'dungeon' || stop.stopKind === 'raid') &&
    known(stop.zone);
  if (placed) {
    const kind = stop.stopKind === 'raid' ? 'Raid' : 'Dungeon';
    const area =
      known(stop.continent) && stop.continent.trim() !== stop.zone.trim()
        ? `, ${stop.continent}`
        : '';
    parts.push(
      { className: 'stop-place', text: stop.placeName },
      { className: 'stop-where', text: `- ${stop.zone} (${kind})${area}` },
    );
    return parts;
  }
  parts.push(
    { className: 'stop-kind', text: stop.stopKind.toUpperCase() },
    { className: 'stop-place', text: stop.placeName },
  );
  if (stop.placeFrom === 'claude') {
    // U7 (R11): zone and continent came from Claude, so each is marked; a blank shows "unknown".
    const shown = (text: string): string =>
      `${text.trim() === '' ? 'unknown' : text} ${FROM_CLAUDE}`;
    parts.push({
      className: 'stop-where',
      text: `- ${shown(stop.zone)}, ${shown(stop.continent)}`,
    });
  } else {
    const where = [stop.zone, stop.continent].filter(known);
    if (where.length > 0) parts.push({ className: 'stop-where', text: `- ${where.join(', ')}` });
  }
  return parts;
}

function drawStep(
  doc: Document,
  step: RouteStep,
  item: ItemFacts | undefined,
  input: RouteListInput,
  events: RouteListEvents,
  tooltip: ItemTooltip | undefined,
): HTMLElement {
  const row = el(doc, 'li', step.isOwned ? 'step owned' : 'step');
  row.dataset.itemId = String(step.itemId);

  const label = el(doc, 'label', 'step-label');
  const box = doc.createElement('input');
  box.type = 'checkbox';
  box.className = 'tick';
  box.checked = step.isOwned;
  box.disabled = input.busy;
  box.dataset.itemId = String(step.itemId);
  box.addEventListener('change', () => events.tick(step.itemId, box.checked));
  label.appendChild(box);
  label.appendChild(doc.createTextNode(' '));
  label.appendChild(
    el(
      doc,
      'span',
      `name quality-${safeQuality(item?.quality)}`,
      item?.name ?? `Item ${step.itemId}`,
    ),
  );
  row.appendChild(label);

  const details = [slotText(item, step.slotPositions), step.sourceDescription];
  if (step.dropChance !== null) details.push(`${step.dropChance}% drop chance`);
  row.appendChild(el(doc, 'div', 'detail', details.join(' - ')));
  if (step.isOwned) row.appendChild(el(doc, 'span', 'owned-label', OWNED_LABEL));

  if (step.warnings.length > 0) {
    const warnings = el(doc, 'ul', 'warnings');
    for (const warning of step.warnings) warnings.appendChild(el(doc, 'li', 'warning', warning));
    row.appendChild(warnings);
  }
  tooltip?.bind(row, step.itemId, () => item);
  return row;
}

function drawStop(
  doc: Document,
  stop: Stop,
  input: RouteListInput,
  events: RouteListEvents,
  tooltip: ItemTooltip | undefined,
): HTMLElement {
  const open = isStopOpen(stop, input.stopOpen);
  const steps = input.route.steps.filter((s) => s.stopId === stop.stopId);
  const classes = ['stop', open ? 'open' : 'closed'];
  if (stop.isDone) classes.push('done');
  const section = el(doc, 'section', classes.join(' '));
  section.dataset.stopId = stop.stopId;

  const heading = el(doc, 'h3', 'stop-heading');
  const toggle = el(doc, 'button', 'stop-toggle') as HTMLButtonElement;
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', String(open));
  for (const piece of stopHeading(stop)) part(doc, toggle, piece.className, piece.text);
  if (stop.lockout !== null) part(doc, toggle, 'stop-lockout', `- Lockout: ${stop.lockout}`);
  const warningCount = steps.reduce((n, s) => n + s.warnings.length, 0);
  if (!open && warningCount > 0) {
    part(doc, toggle, 'stop-warn', `! ${warningCount}`);
    toggle.lastElementChild?.setAttribute('aria-label', plural(warningCount, 'warning'));
  }
  if (stop.isDone) part(doc, toggle, 'stop-done', 'done');
  toggle.addEventListener('click', () => events.toggleStop(stop.stopId));
  heading.appendChild(toggle);
  section.appendChild(heading);

  const list = el(doc, 'ul', 'steps');
  list.hidden = !open;
  for (const step of steps) {
    // AC4.3.1: a prerequisite is its own line before the step that needs it.
    if (step.prerequisite !== null && !step.isOwned) {
      list.appendChild(el(doc, 'li', 'step-prereq', `Needs first: ${step.prerequisite}`));
    }
    list.appendChild(drawStep(doc, step, input.facts.get(step.itemId), input, events, tooltip));
  }
  section.appendChild(list);
  return section;
}

function drawEmpty(
  doc: Document,
  which: EmptyCase,
  input: RouteListInput,
  events: RouteListEvents,
): HTMLElement {
  const box = el(doc, 'div', `empty-route empty-${which}`);
  const text =
    which === 'all-owned'
      ? ALL_OWNED_TEXT
      : which === 'nothing-looked-up'
        ? NOTHING_LOOKED_UP_TEXT
        : NOTHING_ROUTABLE_TEXT;
  box.appendChild(el(doc, 'p', 'empty-text', text));
  if (which === 'nothing-looked-up') {
    const retry = el(doc, 'button', 'route-retry', 'Retry') as HTMLButtonElement;
    retry.type = 'button';
    retry.disabled = input.busy;
    retry.addEventListener('click', () => events.retry());
    const again = el(doc, 'button', 'route-paste-again', 'Paste again') as HTMLButtonElement;
    again.type = 'button';
    again.disabled = input.busy;
    again.addEventListener('click', () => events.pasteAgain());
    box.append(retry, doc.createTextNode(' '), again);
  }
  return box;
}

function drawSideLists(doc: Document, input: RouteListInput): HTMLElement {
  const { route, facts } = input;
  const section = el(doc, 'section', 'side-lists');
  section.appendChild(el(doc, 'h3', undefined, 'Not in the route'));
  for (const list of SIDE_LISTS) {
    const box = el(doc, 'div', 'side-list');
    box.dataset.list = list.name;
    box.appendChild(el(doc, 'h4', undefined, `${list.title} (${list.count(route)})`));
    const ul = el(doc, 'ul');
    for (const entry of route.lists.filter((e) => e.listName === list.name)) {
      const item = facts.get(entry.itemId);
      const name = item?.name ?? `Item ${entry.itemId}`;
      ul.appendChild(
        el(
          doc,
          'li',
          'side-entry',
          `${name} - ${slotText(item, entry.slotPositions)} - ${entry.reason}`,
        ),
      );
    }
    box.appendChild(ul);
    section.appendChild(box);
  }
  const c = route.counts;
  section.appendChild(
    el(
      doc,
      'p',
      'adding-up',
      `${c.imported} slots = ${c.inStops} in route + ${c.craftedAuction} + ${c.noUsableSource} + ${c.notFound} ${ADDING_UP_NOTE}`,
    ),
  );
  return section;
}

function drawLegend(doc: Document): HTMLElement {
  const box = el(doc, 'div', 'legend');
  box.appendChild(el(doc, 'h4', undefined, 'Legend'));
  const ul = el(doc, 'ul');
  for (const line of LEGEND) ul.appendChild(el(doc, 'li', undefined, line));
  box.appendChild(ul);
  return box;
}

/** Replaces the route area's contents in one go (PD1). */
export function renderRouteList(
  doc: Document,
  area: HTMLElement,
  input: RouteListInput,
  events: RouteListEvents,
  tooltip?: ItemTooltip,
): void {
  const { route } = input;
  const header = el(
    doc,
    'p',
    'route-header',
    `${plural(route.stops.length, 'stop')}, ${plural(route.counts.inStops, 'item')}`,
  );
  const nodes: HTMLElement[] = [header];
  // PD5: the place text, from U3's status; a total of 0 shows nothing.
  const places = input.places;
  if (places !== undefined && places.total > 0) {
    if (input.findingPlaces === true) {
      header.appendChild(doc.createTextNode('. '));
      header.appendChild(
        el(doc, 'span', 'route-places', findingPlacesText(places.done, places.total)),
      );
    } else if (places.notFound > 0) {
      nodes.push(el(doc, 'p', 'route-places-missed', placesNotFoundText(places.notFound)));
    }
  }
  const which = emptyCase(route);
  if (which !== undefined) nodes.push(drawEmpty(doc, which, input, events));
  if (route.stops.length > 0) {
    const stops = el(doc, 'div', 'stops');
    for (const stop of route.stops) stops.appendChild(drawStop(doc, stop, input, events, tooltip));
    nodes.push(stops);
  }
  nodes.push(drawSideLists(doc, input), drawLegend(doc));
  area.replaceChildren(...nodes);
}

/** Turns the tick boxes and the empty-route buttons on or off (no lookup while ticking). */
export function setRouteBusy(area: HTMLElement, busy: boolean): void {
  for (const node of area.querySelectorAll<HTMLInputElement | HTMLButtonElement>(
    'input.tick, button.route-retry, button.route-paste-again',
  )) {
    node.disabled = busy;
  }
}
