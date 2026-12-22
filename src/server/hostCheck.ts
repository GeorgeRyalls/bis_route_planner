// Host check (SD2): only `127.0.0.1:<port>` and `localhost:<port>` are accepted, so a web page
// reached through a made-up name that points at this PC cannot use the program.

export function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (hostHeader === undefined) return false;
  const host = hostHeader.trim().toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}
