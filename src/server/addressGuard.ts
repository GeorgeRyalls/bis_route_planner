// U2 AddressGuard (SD7, SD8 steps 1 to 3; L2, L3): the one place an address is judged before the
// link import connects anywhere. `isRefusedAddress` is a pure check of one IP address against the
// refused ranges; `checkLinkAddress` applies the URL rules and checks a host typed as a number.

import { BlockList, isIP } from 'node:net';
import { MAX_LINK_LENGTH } from '../shared/linkItems.js';

/** L3: the refused ranges, IPv4 and IPv6. */
const refused = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['224.0.0.0', 3], // 224.0.0.0/4 and everything above it, up to 255.255.255.255
] as const) {
  refused.addSubnet(network, prefix, 'ipv4');
}
refused.addAddress('::', 'ipv6');
refused.addAddress('::1', 'ipv6');
refused.addSubnet('fc00::', 7, 'ipv6');
refused.addSubnet('fe80::', 10, 'ipv6');
refused.addSubnet('ff00::', 8, 'ipv6');

/** Turns an IPv6 address into its 8 groups, or undefined when it cannot be read. */
function ipv6Groups(ip: string): number[] | undefined {
  let text = ip.toLowerCase();
  // A trailing dotted IPv4 part (`::ffff:127.0.0.1`) becomes two groups.
  const dotted = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted !== null) {
    const bytes = dotted.slice(2, 6).map(Number);
    if (bytes.some((b) => b > 255)) return undefined;
    const [a = 0, b = 0, c = 0, d = 0] = bytes;
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const part = (s: string | undefined): string[] =>
    s === undefined || s === '' ? [] : s.split(':');
  const head = part(halves[0]);
  const tail = part(halves[1]);
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return undefined;
  return groups.map((g) => parseInt(g, 16));
}

/** SD7: `::ffff:a.b.c.d` (in any spelling) gives back `a.b.c.d`; anything else undefined. */
export function mappedIPv4(ip: string): string | undefined {
  const groups = ipv6Groups(ip);
  if (groups === undefined) return undefined;
  if (groups.slice(0, 5).some((g) => g !== 0) || groups[5] !== 0xffff) return undefined;
  const high = groups[6] ?? 0;
  const low = groups[7] ?? 0;
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

/**
 * SD7: true when the link import must not connect to `ip`. An IPv4-mapped IPv6 address is judged
 * by its IPv4 address. Anything that is not an IP address is refused.
 */
export function isRefusedAddress(ip: string): boolean {
  const family = isIP(ip);
  try {
    if (family === 4) return refused.check(ip, 'ipv4');
    if (family === 6) {
      if (ip.includes('%')) return true; // a zone id names a local network link
      const v4 = mappedIPv4(ip);
      return v4 === undefined ? refused.check(ip, 'ipv6') : refused.check(v4, 'ipv4');
    }
  } catch {
    return true; // an address the check cannot read is refused
  }
  return true;
}

export type LinkAddressCheck =
  | {
      ok: true;
      url: URL;
      /** The host when it is typed as a number (brackets removed), else null. */
      literalIp: string | null;
    }
  | { ok: false; code: 'not-a-link' | 'unreachable' };

/**
 * SD8 steps 1 to 3 for one address (the first, and again for each redirect):
 * - not a link (L2): over 2,000 characters, unreadable, not `http`/`https`, or a user name or
 *   password in it;
 * - unreachable (L3): a port other than 80 or 443, or a host typed as a refused number.
 */
export function checkLinkAddress(text: string): LinkAddressCheck {
  if (text.length === 0 || text.length > MAX_LINK_LENGTH) return { ok: false, code: 'not-a-link' };
  let url: URL;
  try {
    // Also turns forms like `http://2130706433/` into dotted numbers.
    url = new URL(text);
  } catch {
    return { ok: false, code: 'not-a-link' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, code: 'not-a-link' };
  }
  if (url.username !== '' || url.password !== '') return { ok: false, code: 'not-a-link' };
  if (url.hostname === '') return { ok: false, code: 'not-a-link' };
  if (url.port !== '' && url.port !== '80' && url.port !== '443') {
    return { ok: false, code: 'unreachable' };
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host) === 0) return { ok: true, url, literalIp: null };
  if (isRefusedAddress(host)) return { ok: false, code: 'unreachable' };
  return { ok: true, url, literalIp: host };
}
