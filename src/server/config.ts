// Settings in one place (SD1, [Q4]): the default port, the host and the two time limits.

export const DEFAULT_PORT = 8472;
/** The program listens on this PC's own address only (SD1). */
export const HOST = '127.0.0.1';
/** The program waits this long for Wowhead, then answers 504 (PD2). */
export const WOWHEAD_TIMEOUT_MS = 8000;

/** The name the program gives Wowhead in every request. */
export const USER_AGENT = 'PrebisRoutePlanner/0.1 (personal local tool)';

/**
 * The fetch function the Wowhead readers use, injected so tests give saved answers. Kept here so
 * the item reader and the place reader do not import each other.
 */
export type FetchFn = (
  url: string,
  init: { signal: AbortSignal; headers: Record<string, string> },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export type PortResult = { ok: true; port: number } | { ok: false; message: string };

/** Reads the port from PREBIS_PORT; an invalid value gives one plain line (RD4). */
export function readPort(env: Record<string, string | undefined>): PortResult {
  const raw = env.PREBIS_PORT;
  if (raw === undefined || raw.trim() === '') return { ok: true, port: DEFAULT_PORT };
  const text = raw.trim();
  const port = Number(text);
  if (!/^[0-9]{1,5}$/.test(text) || !Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      message: `PREBIS_PORT is "${text}", which is not a port number from 1 to 65535. Change or remove the PREBIS_PORT setting.`,
    };
  }
  return { ok: true, port };
}
