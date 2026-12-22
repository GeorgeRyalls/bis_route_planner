// U2 link import, Layer 3: PageFetcher (SD8, SD9, SD13; L3; NFR8.5). A fake resolver and a fake
// connection stand in for the network; the fake connection calls the `lookup` hook the way Node
// does, so the address it "connects" to is the one the hook handed back. The one real connection
// test talks to a test server on this PC through `defaultConnect` only.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo, LookupFunction } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkedLookup,
  defaultConnect,
  fetchPage,
  MAX_PAGE_BYTES,
  PAGE_REQUEST_HEADERS,
} from '../../src/server/pageFetcher.js';
import type {
  ConnectFn,
  PageFetcherDeps,
  ResolvedAddress,
  Resolver,
} from '../../src/server/pageFetcher.js';

const GUIDE_URL =
  'https://www.wowhead.com/classic/guide/classes/paladin/healer-bis-gear-pve-phase-3';
const guide = readFileSync(join(process.cwd(), 'tests/fixtures/link/wowhead-guide.html'));
const PUBLIC: ResolvedAddress = { address: '151.101.1.1', family: 4 };

interface FakePage {
  status?: number;
  headers?: IncomingHttpHeaders;
  body?: Uint8Array | (() => AsyncIterable<Uint8Array>);
}

interface Seen {
  url: string;
  headers: Readonly<Record<string, string>>;
  /** The address the lookup hook handed to the connection (absent for a typed number). */
  connectedTo?: string;
}

/** A fake resolver giving set answers, and a fake connection serving set pages. */
function fakes(
  pages: Record<string, FakePage>,
  dns: Record<string, ResolvedAddress[]> = {},
): { deps: Partial<PageFetcherDeps>; seen: Seen[]; destroyed: () => number } {
  const seen: Seen[] = [];
  let destroyed = 0;
  const resolve: Resolver = (hostname) => {
    const answer = dns[hostname];
    return answer === undefined
      ? Promise.reject(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }))
      : Promise.resolve(answer);
  };
  const lookupOnce = (lookup: LookupFunction, host: string): Promise<string> =>
    new Promise((ok, fail) =>
      lookup(host, { all: true }, (err, addresses) => {
        if (err !== null) fail(err);
        else ok(Array.isArray(addresses) ? (addresses[0]?.address ?? '') : addresses);
      }),
    );
  const connect: ConnectFn = async (url, init) => {
    const entry: Seen = { url: url.href, headers: init.headers };
    seen.push(entry);
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
    if (!/^[\d.]+$/.test(host) && !host.includes(':')) {
      entry.connectedTo = await lookupOnce(init.lookup, host);
    }
    const page = pages[url.href];
    if (page === undefined) throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
    const body = page.body ?? new Uint8Array();
    return {
      status: page.status ?? 200,
      headers: page.headers ?? { 'content-type': 'text/html; charset=utf-8' },
      body:
        typeof body === 'function'
          ? body()
          : (async function* () {
              yield body;
            })(),
      destroy: () => {
        destroyed += 1;
      },
    };
  };
  return { deps: { resolve, connect }, seen, destroyed: () => destroyed };
}

const html = (text: string): Uint8Array => new TextEncoder().encode(text);
const redirect = (to: string): FakePage => ({ status: 302, headers: { location: to } });
const wowheadDns = { 'www.wowhead.com': [PUBLIC] };

describe('U2 PageFetcher: a good page (SD9)', () => {
  it('serves the saved guide page through the checked address, with only three headers', async () => {
    const { deps, seen } = fakes({ [GUIDE_URL]: { body: guide } }, wowheadDns);
    const result = await fetchPage(GUIDE_URL, deps);
    expect(result).toEqual({ ok: true, html: guide.toString('utf8'), finalUrl: GUIDE_URL });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.connectedTo).toBe('151.101.1.1');
    expect(seen[0]?.headers).toEqual({
      Accept: 'text/html',
      'Accept-Encoding': 'identity',
      'User-Agent': 'PreBiS-Route-Planner',
    });
    const names = Object.keys(seen[0]?.headers ?? {}).map((n) => n.toLowerCase());
    expect(names).not.toContain('cookie');
    expect(names).not.toContain('referer');
  });

  it('follows up to 3 redirects, each checked, and accepts TEXT/HTML in any case', async () => {
    const { deps, seen } = fakes(
      {
        'http://a.example/': redirect('https://b.example/one'),
        'https://b.example/one': redirect('/two'),
        'https://b.example/two': redirect('//c.example/three'),
        'https://c.example/three': {
          headers: { 'content-type': 'TEXT/HTML;charset=UTF-8', 'content-encoding': 'identity' },
          body: html('<p>ok</p>'),
        },
      },
      { 'a.example': [PUBLIC], 'b.example': [PUBLIC], 'c.example': [PUBLIC] },
    );
    const result = await fetchPage('http://a.example/', deps);
    expect(result).toEqual({ ok: true, html: '<p>ok</p>', finalUrl: 'https://c.example/three' });
    expect(seen.map((s) => s.url)).toHaveLength(4);
  });
});

describe('U2 PageFetcher: refused addresses (SD8, NFR8.5)', () => {
  it('refuses a redirect to a refused address without connecting to it', async () => {
    const { deps, seen } = fakes(
      {
        'http://a.example/': redirect('http://169.254.169.254/latest/meta-data/'),
        'http://b.example/': redirect('http://inside.example/'),
        'http://c.example/': redirect('ftp://c.example/file'),
      },
      {
        'a.example': [PUBLIC],
        'b.example': [PUBLIC],
        'inside.example': [{ address: '10.0.0.5', family: 4 }],
        'c.example': [PUBLIC],
      },
    );
    expect(await fetchPage('http://a.example/', deps)).toEqual({ ok: false, code: 'unreachable' });
    expect(await fetchPage('http://b.example/', deps)).toEqual({ ok: false, code: 'unreachable' });
    expect(await fetchPage('http://c.example/', deps)).toEqual({ ok: false, code: 'unreachable' });
    expect(seen.map((s) => s.url)).not.toContain('http://169.254.169.254/latest/meta-data/');
    expect(seen.find((s) => s.url === 'http://inside.example/')?.connectedTo).toBeUndefined();
  });

  it('stops after 3 redirects', async () => {
    const { deps, seen } = fakes(
      {
        'http://a.example/1': redirect('/2'),
        'http://a.example/2': redirect('/3'),
        'http://a.example/3': redirect('/4'),
        'http://a.example/4': redirect('/5'),
        'http://a.example/5': { body: html('never') },
      },
      { 'a.example': [PUBLIC] },
    );
    expect(await fetchPage('http://a.example/1', deps)).toEqual({ ok: false, code: 'unreachable' });
    expect(seen).toHaveLength(4);
  });

  it('refuses a name that looks up to a refused address, and a mixed answer as a whole', async () => {
    const { deps } = fakes(
      {
        'http://local.example/': { body: html('x') },
        'http://mixed.example/': { body: html('x') },
      },
      {
        'local.example': [{ address: '127.0.0.1', family: 4 }],
        'mixed.example': [PUBLIC, { address: '::ffff:192.168.1.1', family: 6 }],
      },
    );
    expect(await fetchPage('http://local.example/', deps)).toEqual({
      ok: false,
      code: 'unreachable',
    });
    expect(await fetchPage('http://mixed.example/', deps)).toEqual({
      ok: false,
      code: 'unreachable',
    });
    expect(await fetchPage('http://unknown.example/', deps)).toEqual({
      ok: false,
      code: 'unreachable',
    });
  });

  it('refuses typed numbers and bad links before any connection', async () => {
    const { deps, seen } = fakes({});
    for (const link of ['http://127.0.0.1/', 'http://[::1]/', 'http://2130706433/']) {
      expect(await fetchPage(link, deps)).toEqual({ ok: false, code: 'unreachable' });
    }
    expect(await fetchPage('ftp://example.com/', deps)).toEqual({ ok: false, code: 'not-a-link' });
    expect(seen).toHaveLength(0);
  });

  it('hands back the checked list, or its first entry, from the lookup hook', async () => {
    const lookup = checkedLookup(() =>
      Promise.resolve([PUBLIC, { address: '2606:4700::1', family: 6 }]),
    );
    const call = (options: Parameters<LookupFunction>[1]) =>
      new Promise<unknown[]>((ok) =>
        lookup('x.example', options, (err, address, family) => ok([err, address, family])),
      );
    expect(await call({})).toEqual([null, '151.101.1.1', 4]);
    expect(await call({ family: 6 })).toEqual([null, '2606:4700::1', 6]);
    const all = await call({ all: true });
    expect(all[1]).toEqual([PUBLIC, { address: '2606:4700::1', family: 6 }]);
    const none = await new Promise<unknown>((ok) =>
      checkedLookup(() => Promise.resolve([]))('x.example', {}, (err) => ok(err)),
    );
    expect(none).toBeInstanceOf(Error);
  });
});

describe('U2 PageFetcher: answers that are refused (SD9, NFR8.5)', () => {
  it('maps a 404 to unreachable, a non-HTML answer and a compressed one to not-a-web-page', async () => {
    const { deps } = fakes(
      {
        'http://a.example/404': { status: 404, body: html('gone') },
        'http://a.example/json': {
          headers: { 'content-type': 'application/json' },
          body: html('{}'),
        },
        'http://a.example/none': { headers: {}, body: html('x') },
        'http://a.example/gzip': {
          headers: { 'content-type': 'text/html', 'content-encoding': 'gzip' },
          body: html('x'),
        },
        'http://a.example/html5': { headers: { 'content-type': 'text/html5' }, body: html('x') },
      },
      { 'a.example': [PUBLIC] },
    );
    expect(await fetchPage('http://a.example/404', deps)).toEqual({
      ok: false,
      code: 'unreachable',
    });
    for (const path of ['json', 'none', 'gzip', 'html5']) {
      expect(await fetchPage(`http://a.example/${path}`, deps), path).toEqual({
        ok: false,
        code: 'not-a-web-page',
      });
    }
  });

  it('stops a page over 3 MB as it arrives, and one that says so in advance', async () => {
    let sent = 0;
    const { deps, destroyed } = fakes(
      {
        'http://a.example/big': {
          body: async function* () {
            const chunk = new Uint8Array(512 * 1024);
            for (;;) {
              sent += chunk.byteLength;
              yield chunk;
            }
          },
        },
        'http://a.example/said': {
          headers: { 'content-type': 'text/html', 'content-length': String(MAX_PAGE_BYTES + 1) },
          body: html('x'),
        },
      },
      { 'a.example': [PUBLIC] },
    );
    expect(await fetchPage('http://a.example/big', deps)).toEqual({ ok: false, code: 'too-big' });
    expect(sent).toBeLessThanOrEqual(MAX_PAGE_BYTES + 512 * 1024);
    expect(destroyed()).toBeGreaterThan(0);
    expect(await fetchPage('http://a.example/said', deps)).toEqual({
      ok: false,
      code: 'too-big',
    });
  });
});

describe('U2 PageFetcher: time (SD9, NFR8.5)', () => {
  const slowPage = (): AsyncIterable<Uint8Array> =>
    (async function* () {
      for (;;) {
        await new Promise((r) => setTimeout(r, 10));
        yield html('x'); // one byte at a time, never ending
      }
    })();

  it('stops a slow page sending a byte at a time with the one overall timer', async () => {
    const { deps } = fakes({ 'http://a.example/': { body: slowPage } }, { 'a.example': [PUBLIC] });
    const started = Date.now();
    const result = await fetchPage('http://a.example/', { ...deps, timeoutMs: 150 });
    expect(result).toEqual({ ok: false, code: 'unreachable' });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('stops when the request signal aborts because the page went away', async () => {
    const { deps } = fakes({ 'http://a.example/': { body: slowPage } }, { 'a.example': [PUBLIC] });
    const gone = new AbortController();
    setTimeout(() => gone.abort(), 50);
    const result = await fetchPage('http://a.example/', deps, gone.signal);
    expect(result).toEqual({ ok: false, code: 'unreachable' });
    const already = new AbortController();
    already.abort();
    expect(await fetchPage('http://a.example/', deps, already.signal)).toEqual({
      ok: false,
      code: 'unreachable',
    });
  });
});

describe('U2 PageFetcher: the real connection (defaultConnect)', () => {
  it('sends only the three headers and reads the answer from a test server on this PC', async () => {
    let received: IncomingHttpHeaders = {};
    const server = createServer((req, res) => {
      received = req.headers;
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<p>local</p>');
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      const { port } = server.address() as AddressInfo;
      const controller = new AbortController();
      const response = await defaultConnect(new URL(`http://127.0.0.1:${port}/`), {
        headers: PAGE_REQUEST_HEADERS,
        lookup: checkedLookup(() => Promise.reject(new Error('not used for a number'))),
        signal: controller.signal,
      });
      const parts: Uint8Array[] = [];
      for await (const part of response.body) parts.push(part);
      response.destroy();
      expect(response.status).toBe(200);
      expect(Buffer.concat(parts).toString('utf8')).toBe('<p>local</p>');
      expect(received.accept).toBe('text/html');
      expect(received['accept-encoding']).toBe('identity');
      expect(received['user-agent']).toBe('PreBiS-Route-Planner');
      expect(received.cookie).toBeUndefined();
      expect(received.referer).toBeUndefined();
      await expect(
        defaultConnect(new URL('https://127.0.0.1:1/'), {
          headers: PAGE_REQUEST_HEADERS,
          lookup: checkedLookup(() => Promise.resolve([PUBLIC])),
          signal: controller.signal,
        }),
      ).rejects.toThrow();
    } finally {
      await new Promise((ok) => server.close(ok));
    }
  });
});
