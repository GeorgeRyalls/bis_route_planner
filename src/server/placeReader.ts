// PlaceReader (C9 upstream, BR1.12, BR1.13, SD6): the only place that knows Wowhead's search,
// boss and zone answers. Each function makes one request and reads one answer; PlaceResolver
// chains them and owns the time limit and the memos.
//
// Formats found by real requests on 2026-12-21 (saved under tests/fixtures/wowhead/):
//   GET https://www.wowhead.com/forever/search/suggestions-template?q=<name>
//     200 {"search": ..., "results": [{"type": 1, "id": 10439, "name": "...", "boss": true}, ...]}
//   GET https://nether.wowhead.com/forever/tooltip/npc/<id>
//     200 {"name": ..., "tooltip": ..., "map": {"zone": 2017, ...}}
//   GET https://nether.wowhead.com/forever/tooltip/zone/<zone>
//     200 {"name": "Stratholme", "tooltip": "...Type: Dungeon<br>...<br>Location: Eastern Plaguelands..."}

import {
  bossKey,
  MAX_PLACE_TEXT_LENGTH,
  MAX_PLACE_TYPE_LENGTH,
  placeKind,
  placeText,
} from '../shared/places.js';
import type { Place } from '../shared/types.js';
import { USER_AGENT } from './config.js';
import type { FetchFn } from './config.js';

export const SEARCH_BASE = 'https://www.wowhead.com/forever/search/suggestions-template?q=';
export const NPC_BASE = 'https://nether.wowhead.com/forever/tooltip/npc/';
export const ZONE_BASE = 'https://nether.wowhead.com/forever/tooltip/zone/';
/** BR1.12: Wowhead ids and zone numbers are whole numbers from 1 to 9,999,999. */
const MAX_WOWHEAD_ID = 9_999_999;
/** Search results of type 1 are NPCs. */
const NPC_TYPE = 1;

/** C9 error kinds, as the page sees them. */
export type PlaceError =
  | { kind: 'not-found'; message: string }
  | { kind: 'rate-limited'; message: string; retryAfterSeconds: number | null }
  | { kind: 'upstream'; message: string }
  | { kind: 'timeout'; message: string };

export type Step<T> = { ok: true; value: T } | { ok: false; error: PlaceError };

/** A zone as Wowhead describes it; the boss is added by the resolver. */
export type ZoneInfo = Omit<Place, 'boss'>;

export function buildSearchUrl(boss: string): string {
  return `${SEARCH_BASE}${encodeURIComponent(boss)}`;
}

function isWowheadId(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_WOWHEAD_ID;
}

export function buildNpcUrl(npcId: number): string {
  if (!isWowheadId(npcId)) throw new RangeError('npc id must be a whole number from 1');
  return `${NPC_BASE}${npcId}`;
}

export function buildZoneUrl(zoneId: number): string {
  if (!isWowheadId(zoneId)) throw new RangeError('zone id must be a whole number from 1');
  return `${ZONE_BASE}${zoneId}`;
}

const notFound = (message: string): Step<never> => ({
  ok: false,
  error: { kind: 'not-found', message },
});
const upstream = (message: string): Step<never> => ({
  ok: false,
  error: { kind: 'upstream', message },
});

function parseJson(body: string): Record<string, unknown> | undefined {
  try {
    const data: unknown = JSON.parse(body);
    return typeof data === 'object' && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * BR1.12: the NPC id for a boss name from the search answer. Only results of type 1 whose name
 * equals the boss name (spaces tidied, case ignored) count: exactly one marked `boss` is taken,
 * else, when none is marked, exactly one match; anything else finds nothing.
 */
export function parseSearch(body: string, boss: string): Step<number> {
  const data = parseJson(body);
  if (data === undefined || !Array.isArray(data.results)) {
    return upstream('Wowhead answered the search in a shape the reader does not understand');
  }
  const want = bossKey(boss);
  const matches = (data.results as unknown[]).filter((raw): raw is Record<string, unknown> => {
    if (typeof raw !== 'object' || raw === null) return false;
    const r = raw as Record<string, unknown>;
    return r.type === NPC_TYPE && typeof r.name === 'string' && bossKey(r.name) === want;
  });
  const bosses = matches.filter((r) => r.boss === true);
  const pick =
    bosses.length === 1
      ? bosses[0]
      : bosses.length === 0 && matches.length === 1
        ? matches[0]
        : undefined;
  if (pick === undefined || !isWowheadId(pick.id)) {
    return notFound('Wowhead has no single boss with that name');
  }
  return { ok: true, value: pick.id };
}

/** BR1.12: the zone number of a boss from its tooltip (`map.zone`). */
export function parseNpc(body: string): Step<number> {
  const data = parseJson(body);
  if (data === undefined) {
    return upstream('Wowhead answered the boss in a shape the reader does not understand');
  }
  const map = data.map;
  const zone =
    typeof map === 'object' && map !== null ? (map as Record<string, unknown>).zone : undefined;
  return isWowheadId(zone)
    ? { ok: true, value: zone }
    : notFound('Wowhead gives no zone for that boss');
}

/**
 * BR1.13, SD6: a zone's name, kind and area from its tooltip. The type is "Raid" for a raid and
 * "Dungeon" for anything else (a zone or world boss shows as a dungeon); the area is the
 * "Location:" text, or the zone's own name when there is none.
 */
export function parseZone(body: string): Step<ZoneInfo> {
  const data = parseJson(body);
  if (data === undefined || typeof data.name !== 'string' || typeof data.tooltip !== 'string') {
    return upstream('Wowhead answered the zone in a shape the reader does not understand');
  }
  const name = placeText(data.name, MAX_PLACE_TEXT_LENGTH);
  if (name === '') return notFound('Wowhead gives no name for that zone');
  const tooltip = data.tooltip;
  const typeWord = placeText(
    /Type:\s*([^<]{0,200})/i.exec(tooltip)?.[1] ?? '',
    MAX_PLACE_TYPE_LENGTH,
  );
  const location = placeText(/Location:\s*([^<]{0,500})/i.exec(tooltip)?.[1] ?? '');
  return {
    ok: true,
    value: {
      name,
      type: placeKind(typeWord) === 'raid' ? 'Raid' : 'Dungeon',
      area: location === '' ? name : location,
    },
  };
}

function retryAfter(header: string | null): number | null {
  const raw = header === null || header.trim() === '' ? Number.NaN : Number(header);
  return Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/** One Wowhead request: the body on 200, a typed error otherwise. Never throws. */
async function ask(url: string, fetchFn: FetchFn, signal: AbortSignal): Promise<Step<string>> {
  try {
    const response = await fetchFn(url, {
      signal,
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
    });
    if (response.status === 429) {
      return {
        ok: false,
        error: {
          kind: 'rate-limited',
          message: 'Wowhead asked to slow down',
          retryAfterSeconds: retryAfter(response.headers.get('Retry-After')),
        },
      };
    }
    if (response.status === 404) return notFound('Wowhead does not know that');
    if (response.status !== 200) return upstream(`Wowhead answered with status ${response.status}`);
    return { ok: true, value: await response.text() };
  } catch {
    return signal.aborted
      ? { ok: false, error: { kind: 'timeout', message: 'stopped waiting for Wowhead' } }
      : upstream('Wowhead could not be reached');
  }
}

/** Step 1 of 3: the boss's NPC id from the search suggestions. */
export async function searchBoss(
  boss: string,
  fetchFn: FetchFn,
  signal: AbortSignal,
): Promise<Step<number>> {
  const answer = await ask(buildSearchUrl(boss), fetchFn, signal);
  return answer.ok ? parseSearch(answer.value, boss) : answer;
}

/** Step 2 of 3: the boss's zone number from its tooltip. */
export async function npcZone(
  npcId: number,
  fetchFn: FetchFn,
  signal: AbortSignal,
): Promise<Step<number>> {
  const answer = await ask(buildNpcUrl(npcId), fetchFn, signal);
  return answer.ok ? parseNpc(answer.value) : answer;
}

/** Step 3 of 3: the zone's name, kind and area from its tooltip. */
export async function readZone(
  zoneId: number,
  fetchFn: FetchFn,
  signal: AbortSignal,
): Promise<Step<ZoneInfo>> {
  const answer = await ask(buildZoneUrl(zoneId), fetchFn, signal);
  return answer.ok ? parseZone(answer.value) : answer;
}
