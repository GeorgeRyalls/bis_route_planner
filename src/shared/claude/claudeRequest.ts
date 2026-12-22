// U7 ClaudeRequest (R3, SD4, NFR3.1, NFR3.3): builds the request from a plain route and the gear
// (page side) and checks a received one (program side). One shape for both.
// Pure code: no clock, no network, no DOM and no Node API, so the page and the program share it.

import { isUsableSource } from '../planner/classify.js';
import type {
  ClaudeRequest,
  ClaudeRequestItem,
  ClaudeRequestSlot,
  ClaudeRequestSource,
  GearSlot,
  ItemFacts,
  Route,
  SourceKind,
} from '../types.js';

export const CLAUDE_REQUEST_VERSION = 1;
/** SD4 limits: wide headroom over real gear (at most 19 slots). */
export const MAX_REQUEST_SLOTS = 100;
export const MAX_SOURCES_PER_ITEM = 50;
export const MAX_REQUEST_TEXT = 200;

/**
 * The fixed instruction the program gives Claude Code as its system prompt (C7). It holds no data
 * from the page; the page shows it in the ask-first box beside the data (NFR3.2).
 */
export const CLAUDE_INSTRUCTION = [
  'You order a World of Warcraft Classic gear route. The user message is JSON with:',
  '"slots" (gear slot position, item id, item name, slot), "items" (each item id with the places',
  'that drop or give it: place name, kind, lockout) and "plainStops" (a plain route\'s stop order).',
  'Group the slots into stops and order the stops to reduce travel, using what you know about',
  'where the places are in WoW Classic. Rules: put every slot position in exactly one stop; keep',
  'the slot positions of one item id at the same stop; name each stop with one of the place names',
  'listed for every item placed there, spelled as listed; use each place for one stop only; give',
  "each stop's zone and continent (an empty string when you do not know).",
  'Answer with this JSON only, and no other text:',
  '{"stops":[{"placeName":"...","zone":"...","continent":"...","slotPositions":["..."]}]}',
].join('\n');

const USABLE_KINDS: ReadonlySet<string> = new Set([
  'dungeon',
  'raid',
  'quest',
  'vendor',
  'reputation',
]);

function cut(text: string): string {
  return text.length > MAX_REQUEST_TEXT ? text.slice(0, MAX_REQUEST_TEXT) : text;
}

/**
 * R3: each routable slot (in a route step) with its item's name and slot, each routed item's
 * usable sources (place, kind, lockout), and the plain stops in order. No character, ticks,
 * side-list items or file contents. Text is cut to the SD4 limit and sources to 50 per item.
 */
export function buildClaudeRequest(input: {
  route: Route;
  gearSlots: readonly GearSlot[];
  facts: ReadonlyMap<number, ItemFacts>;
}): ClaudeRequest {
  const { route, gearSlots, facts } = input;
  const routable = new Set<string>();
  for (const step of route.steps) for (const p of step.slotPositions) routable.add(p);

  const slots: ClaudeRequestSlot[] = [];
  for (const gear of gearSlots) {
    if (!routable.has(gear.slotPosition)) continue;
    const item = facts.get(gear.itemId);
    slots.push({
      slotPosition: cut(gear.slotPosition),
      itemId: gear.itemId,
      name: cut(item?.name ?? `Item ${gear.itemId}`),
      slot: cut(item?.slot ?? ''),
    });
  }

  const items: ClaudeRequestItem[] = [];
  const seen = new Set<number>();
  for (const step of route.steps) {
    if (seen.has(step.itemId)) continue;
    seen.add(step.itemId);
    const sources: ClaudeRequestSource[] = (facts.get(step.itemId)?.sources ?? [])
      .filter(isUsableSource)
      .slice(0, MAX_SOURCES_PER_ITEM)
      .map((s) => ({
        placeName: cut(s.placeName),
        kind: s.kind,
        lockout: s.lockout === null ? null : cut(s.lockout),
      }));
    items.push({ itemId: step.itemId, sources });
  }

  return {
    version: CLAUDE_REQUEST_VERSION,
    slots,
    items,
    plainStops: route.stops.map((s) => cut(s.placeName)),
  };
}

/** The exact data text: shown in the ask-first box and written to Claude Code's input. */
export function claudeRequestText(request: ClaudeRequest): string {
  return JSON.stringify(request, null, 2);
}

export type RequestCheck = { ok: true; request: ClaudeRequest } | { ok: false; problem: string };

type Bag = Record<string, unknown>;

function isBag(value: unknown): value is Bag {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactly(bag: Bag, names: readonly string[]): boolean {
  const keys = Object.keys(bag);
  return keys.length === names.length && names.every((n) => Object.hasOwn(bag, n));
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_REQUEST_TEXT;
}

function isItemId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

class Refusal extends Error {}

function refuse(problem: string): never {
  throw new Refusal(problem);
}

function readSlot(value: unknown, i: number): ClaudeRequestSlot {
  const label = `Slot ${i + 1}`;
  if (!isBag(value) || !hasExactly(value, ['slotPosition', 'itemId', 'name', 'slot'])) {
    refuse(`${label} must have exactly slotPosition, itemId, name and slot.`);
  }
  const { slotPosition, itemId, name, slot } = value;
  if (!isText(slotPosition) || !isText(name) || !isText(slot)) {
    refuse(`${label} needs text of at most ${MAX_REQUEST_TEXT} characters.`);
  }
  if (!isItemId(itemId)) refuse(`${label} needs a whole-number itemId from 1 up.`);
  return { slotPosition, itemId, name, slot };
}

function readSource(value: unknown, label: string): ClaudeRequestSource {
  if (!isBag(value) || !hasExactly(value, ['placeName', 'kind', 'lockout'])) {
    refuse(`${label} must have exactly placeName, kind and lockout.`);
  }
  const { placeName, kind, lockout } = value;
  if (!isText(placeName)) refuse(`${label} needs a place name of at most ${MAX_REQUEST_TEXT}.`);
  if (typeof kind !== 'string' || !USABLE_KINDS.has(kind)) refuse(`${label} has an unknown kind.`);
  if (lockout !== null && !isText(lockout))
    refuse(`${label} has a lockout that is not short text.`);
  return { placeName, kind: kind as SourceKind, lockout };
}

function readItem(value: unknown, i: number): ClaudeRequestItem {
  const label = `Item ${i + 1}`;
  if (!isBag(value) || !hasExactly(value, ['itemId', 'sources'])) {
    refuse(`${label} must have exactly itemId and sources.`);
  }
  const { itemId, sources } = value;
  if (!isItemId(itemId)) refuse(`${label} needs a whole-number itemId from 1 up.`);
  if (!Array.isArray(sources)) refuse(`${label} needs a list of sources.`);
  if (sources.length > MAX_SOURCES_PER_ITEM) {
    refuse(`${label} has more than ${MAX_SOURCES_PER_ITEM} sources.`);
  }
  return {
    itemId,
    sources: sources.map((s: unknown, j) => readSource(s, `${label} source ${j + 1}`)),
  };
}

/**
 * SD4: exactly version 1, slots, items and plainStops; no unknown field at any level; at most
 * 100 slots, items and plain stops, 50 sources per item, and text of at most 200 characters.
 * The checked request is rebuilt field by field, so only checked fields go on to Claude.
 */
export function checkClaudeRequest(data: unknown): RequestCheck {
  try {
    if (!isBag(data) || !hasExactly(data, ['version', 'slots', 'items', 'plainStops'])) {
      refuse('The request must have exactly version, slots, items and plainStops.');
    }
    if (data.version !== CLAUDE_REQUEST_VERSION) refuse('The request version must be 1.');
    const { slots, items, plainStops } = data;
    if (!Array.isArray(slots) || !Array.isArray(items) || !Array.isArray(plainStops)) {
      refuse('The request needs lists of slots, items and plainStops.');
    }
    if (
      slots.length > MAX_REQUEST_SLOTS ||
      items.length > MAX_REQUEST_SLOTS ||
      plainStops.length > MAX_REQUEST_SLOTS
    ) {
      refuse(`The request has more than ${MAX_REQUEST_SLOTS} slots, items or stops.`);
    }
    if (!plainStops.every(isText)) {
      refuse(`Each plain stop must be text of at most ${MAX_REQUEST_TEXT} characters.`);
    }
    return {
      ok: true,
      request: {
        version: CLAUDE_REQUEST_VERSION,
        slots: slots.map((s: unknown, i) => readSlot(s, i)),
        items: items.map((s: unknown, i) => readItem(s, i)),
        plainStops: [...(plainStops as string[])],
      },
    };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, problem: error.message };
    return { ok: false, problem: 'The request could not be read.' };
  }
}
