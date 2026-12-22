// U7 ClaudeEnvelope (R7, R14, SD5, NFR8.6): reads Claude's `answerText` into an envelope with type
// checks only. The text is parsed as JSON and never run. One surrounding ```json fence is allowed.

import type { ClaudeEnvelope, ClaudeProposedStop } from '../types.js';

export const MAX_ENVELOPE_STOPS = 100;
/** Place names, zones and continents (R14). */
export const MAX_PLACE_TEXT = 100;
/** Slot positions come from the request, whose text limit is 200. */
const MAX_POSITION_TEXT = 200;
const STOP_FIELDS = ['placeName', 'zone', 'continent', 'slotPositions'] as const;

export type EnvelopeRead =
  { ok: true; envelope: ClaudeEnvelope } | { ok: false; problems: string[] };

const FENCE = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?```$/i;

/** Removes one surrounding code fence, if the whole text is one. */
export function stripFence(text: string): string {
  const trimmed = text.trim();
  const match = FENCE.exec(trimmed);
  return match === null ? trimmed : (match[1] ?? '').trim();
}

type Bag = Record<string, unknown>;

function isBag(value: unknown): value is Bag {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readStop(value: unknown, label: string, problems: string[]): ClaudeProposedStop | null {
  if (!isBag(value)) {
    problems.push(`${label} is not an object.`);
    return null;
  }
  const keys = Object.keys(value);
  const unknown = keys.filter((k) => !(STOP_FIELDS as readonly string[]).includes(k));
  if (unknown.length > 0) {
    problems.push(`${label} has a field that is not allowed: ${unknown.join(', ')}.`);
    return null;
  }
  const missing = STOP_FIELDS.filter((f) => !Object.hasOwn(value, f));
  if (missing.length > 0) {
    problems.push(`${label} is missing ${missing.join(', ')}.`);
    return null;
  }
  const { placeName, zone, continent, slotPositions } = value;
  for (const [name, text] of [
    ['placeName', placeName],
    ['zone', zone],
    ['continent', continent],
  ] as const) {
    if (typeof text !== 'string') {
      problems.push(`${label} has a ${name} that is not text.`);
      return null;
    }
    if (text.length > MAX_PLACE_TEXT) {
      problems.push(`${label} has a ${name} longer than ${MAX_PLACE_TEXT} characters.`);
      return null;
    }
  }
  if (
    !Array.isArray(slotPositions) ||
    slotPositions.length === 0 ||
    !slotPositions.every((p) => typeof p === 'string' && p.length <= MAX_POSITION_TEXT)
  ) {
    problems.push(`${label} needs a list of slot positions.`);
    return null;
  }
  return {
    placeName: placeName as string,
    zone: zone as string,
    continent: continent as string,
    slotPositions: [...(slotPositions as string[])],
  };
}

/** R7: `{ "stops": [...] }` only, at most 100 stops, each with exactly the four fields. */
export function readClaudeEnvelope(answerText: string): EnvelopeRead {
  let data: unknown;
  try {
    data = JSON.parse(stripFence(answerText));
  } catch {
    return { ok: false, problems: ["Claude's answer is not the JSON envelope alone."] };
  }
  if (!isBag(data)) return { ok: false, problems: ["Claude's answer is not a JSON object."] };
  const extra = Object.keys(data).filter((k) => k !== 'stops');
  if (extra.length > 0) {
    return {
      ok: false,
      problems: [`Claude's answer has a field that is not allowed: ${extra.join(', ')}.`],
    };
  }
  const { stops } = data;
  if (!Array.isArray(stops)) return { ok: false, problems: ["Claude's answer has no stops list."] };
  if (stops.length > MAX_ENVELOPE_STOPS) {
    return {
      ok: false,
      problems: [`Claude's answer has more than ${MAX_ENVELOPE_STOPS} stops.`],
    };
  }
  const problems: string[] = [];
  const out: ClaudeProposedStop[] = [];
  stops.forEach((value: unknown, i) => {
    const stop = readStop(value, `Stop ${i + 1}`, problems);
    if (stop !== null) out.push(stop);
  });
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, envelope: { stops: out } };
}
