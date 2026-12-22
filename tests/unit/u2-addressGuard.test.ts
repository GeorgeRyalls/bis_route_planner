// U2 link import, Layer 2: AddressGuard (SD7, SD8 steps 1 to 3; L2, L3; NFR8.5). Pure checks, no
// network.
import { describe, expect, it } from 'vitest';
import { checkLinkAddress, isRefusedAddress, mappedIPv4 } from '../../src/server/addressGuard.js';

describe('U2 AddressGuard: isRefusedAddress (L3)', () => {
  it('refuses every IPv4 range of L3, at both ends', () => {
    for (const ip of [
      '0.0.0.0',
      '0.255.255.255',
      '10.0.0.1',
      '10.255.255.255',
      '100.64.0.1',
      '100.127.255.255',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '224.0.0.1',
      '239.255.255.255',
      '240.0.0.1',
      '255.255.255.255',
    ]) {
      expect(isRefusedAddress(ip), ip).toBe(true);
    }
  });

  it('allows public IPv4 addresses next to the refused ranges', () => {
    for (const ip of [
      '1.1.1.1',
      '9.255.255.255',
      '11.0.0.1',
      '100.63.255.255',
      '100.128.0.1',
      '172.15.255.255',
      '172.32.0.1',
      '192.167.255.255',
      '223.255.255.255',
      '151.101.1.1',
    ]) {
      expect(isRefusedAddress(ip), ip).toBe(false);
    }
  });

  it('refuses the IPv6 local kinds: ::, ::1, fc00::/7, fe80::/10, ff00::/8', () => {
    for (const ip of ['::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1', 'ff02::1']) {
      expect(isRefusedAddress(ip), ip).toBe(true);
    }
  });

  it('allows public IPv6 addresses', () => {
    for (const ip of ['2606:4700::6810:1', '2001:4860:4860::8888', 'fec0::1']) {
      expect(isRefusedAddress(ip), ip).toBe(false);
    }
  });

  it('judges IPv4-mapped IPv6 by its IPv4 address, in every spelling', () => {
    expect(mappedIPv4('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(mappedIPv4('::FFFF:7f00:1')).toBe('127.0.0.1');
    expect(mappedIPv4('0:0:0:0:0:ffff:a9fe:a9fe')).toBe('169.254.169.254');
    expect(mappedIPv4('2001:db8::1')).toBeUndefined();
    expect(isRefusedAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isRefusedAddress('::ffff:7f00:1')).toBe(true);
    expect(isRefusedAddress('::ffff:192.168.0.10')).toBe(true);
    expect(isRefusedAddress('0:0:0:0:0:ffff:a9fe:a9fe')).toBe(true);
    expect(isRefusedAddress('::ffff:1.1.1.1')).toBe(false);
  });

  it('refuses anything that is not an IP address', () => {
    for (const text of ['', 'localhost', 'www.wowhead.com', '1.2.3', '999.1.1.1', '[::1]']) {
      expect(isRefusedAddress(text), text).toBe(true);
    }
    expect(isRefusedAddress('fe80::1%eth0')).toBe(true);
  });
});

describe('U2 AddressGuard: checkLinkAddress (L2, SD8)', () => {
  it('accepts a public http or https link and leaves a name for the lookup', () => {
    const https = checkLinkAddress(
      'https://www.wowhead.com/classic/guide/classes/paladin/healer-bis-gear-pve-phase-3',
    );
    expect(https).toMatchObject({ ok: true, literalIp: null });
    expect(checkLinkAddress('http://example.com:80/page')).toMatchObject({ ok: true });
    expect(checkLinkAddress('https://example.com:443/')).toMatchObject({ ok: true });
    expect(checkLinkAddress('http://151.101.1.1/')).toMatchObject({
      ok: true,
      literalIp: '151.101.1.1',
    });
  });

  it('refuses a host typed as a refused number before any connection', () => {
    for (const link of [
      'http://127.0.0.1/',
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://2130706433/',
      'http://0x7f.1/',
      'http://[::ffff:127.0.0.1]/',
    ]) {
      expect(checkLinkAddress(link), link).toEqual({ ok: false, code: 'unreachable' });
    }
  });

  it('says "not a link" for a wrong scheme, a user name or password, or no address', () => {
    for (const link of [
      'ftp://example.com/list',
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'https://user:pass@example.com/',
      'https://user@example.com/',
      'www.wowhead.com/classic',
      'not a link',
      '',
    ]) {
      expect(checkLinkAddress(link), link).toEqual({ ok: false, code: 'not-a-link' });
    }
  });

  it('refuses any port but 80 or 443 as unreachable', () => {
    expect(checkLinkAddress('http://example.com:8080/')).toEqual({
      ok: false,
      code: 'unreachable',
    });
    expect(checkLinkAddress('https://example.com:22/')).toEqual({
      ok: false,
      code: 'unreachable',
    });
  });

  it('refuses a link of more than 2,000 characters and accepts one of exactly 2,000', () => {
    const base = 'https://example.com/';
    expect(checkLinkAddress(base + 'a'.repeat(2000 - base.length))).toMatchObject({ ok: true });
    expect(checkLinkAddress(base + 'a'.repeat(2001 - base.length))).toEqual({
      ok: false,
      code: 'not-a-link',
    });
  });
});
