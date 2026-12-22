// Logger (OD1, OD2): one console line per lookup, from fixed fields only.
// Format: lookup <itemId> <result> <time>ms [reason]
// OD4 (2026-12-22): for a good answer the reason says whether the feed or the tooltip answered and
// how many places were left Unknown, for example `lookup 22403 ok 310ms feed`.
// It never receives the gear JSON or any character detail, so none can be written.

export type LookupResult =
  'ok' | 'not-found' | 'slow-down' | 'unreachable' | 'timeout' | 'refused' | 'error';

export type LineSink = (line: string) => void;

const MAX_REASON = 120;

export function formatLookupLine(
  itemId: number | string,
  result: LookupResult,
  ms: number,
  reason?: string,
): string {
  const idText = String(itemId)
    .replace(/[^0-9A-Za-z_-]/g, '?')
    .slice(0, 20);
  let line = `lookup ${idText} ${result} ${Math.max(0, Math.round(ms))}ms`;
  if (reason !== undefined && reason !== '') {
    const clean = reason.replace(/[\r\n\t]+/g, ' ').slice(0, MAX_REASON);
    line += ` ${clean}`;
  }
  return line;
}

/** U3 (OD3): the results a place request can end with. */
export type PlaceLogResult =
  'ok' | 'not-found' | 'bad-request' | 'rate-limited' | 'upstream' | 'timeout' | 'error';

const MAX_LOGGED_BOSS = 60;

/** U3 (OD3): `place "<boss>" <result> <time>ms`. The boss name comes from Wowhead's own text. */
export function formatPlaceLine(boss: string, result: PlaceLogResult, ms: number): string {
  const name = boss
    .replace(/[\u0000-\u001f\u007f"]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LOGGED_BOSS);
  return `place "${name}" ${result} ${Math.max(0, Math.round(ms))}ms`;
}

export function logPlace(
  boss: string,
  result: PlaceLogResult,
  ms: number,
  sink: LineSink = (line) => console.log(line),
): void {
  sink(formatPlaceLine(boss, result, ms));
}

export function logLookup(
  itemId: number | string,
  result: LookupResult,
  ms: number,
  reason?: string,
  sink: LineSink = (line) => console.log(line),
): void {
  sink(formatLookupLine(itemId, result, ms, reason));
}
