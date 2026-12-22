// U2 link import, Layer 4: the link route through the router (SD11, SD11a, C8; L4). A fake page
// fetcher stands in for PageFetcher; the saved guide page is served by it. No network.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bodyLimitFor } from '../../src/server/app.js';
import { createLinkItemsHandler, hostForLog } from '../../src/server/linkItemsHandler.js';
import type { PageFetchResult } from '../../src/server/pageFetcher.js';
import { route } from '../../src/server/router.js';
import type { RequestInfo, RouterDeps } from '../../src/server/router.js';

const PORT = 8472;
const HOST = `127.0.0.1:${PORT}`;
const GUIDE_URL =
  'https://www.wowhead.com/classic/guide/classes/paladin/healer-bis-gear-pve-phase-3?secret=1';
const guide = readFileSync(join(process.cwd(), 'tests/fixtures/link/wowhead-guide.html'), 'utf8');

type FakeFetch = (link: string, signal?: AbortSignal) => Promise<PageFetchResult>;

function depsWith(fetchPage: FakeFetch = () => goodPage()): {
  deps: RouterDeps;
  lines: string[];
  calls: string[];
} {
  const lines: string[] = [];
  const calls: string[] = [];
  const handler = createLinkItemsHandler({
    fetchPage: (link, signal) => {
      calls.push(link);
      return fetchPage(link, signal);
    },
    now: () => 0,
    sink: (line) => lines.push(line),
  });
  return {
    deps: {
      port: PORT,
      staticRoot: '.',
      read: () => Promise.reject(new Error('no lookups here')),
      sink: (line) => lines.push(line),
      linkItems: handler,
    },
    lines,
    calls,
  };
}

const goodPage = (): Promise<PageFetchResult> =>
  Promise.resolve({ ok: true, html: guide, finalUrl: GUIDE_URL });

const post = (over: Partial<RequestInfo> = {}): RequestInfo => ({
  method: 'POST',
  url: '/api/link-items',
  host: HOST,
  contentType: 'application/json',
  body: JSON.stringify({ url: GUIDE_URL }),
  ...over,
});

const bodyOf = (reply: { body: string | Uint8Array }): Record<string, unknown> =>
  JSON.parse(String(reply.body)) as Record<string, unknown>;

describe('U2 link route: the happy path (C8, AC1.3.1)', () => {
  it('answers the items in page order with leftOut, and logs the host only', async () => {
    const { deps, lines, calls } = depsWith();
    const reply = await route(post({ origin: `http://localhost:${PORT}` }), deps);
    expect(reply.status).toBe(200);
    expect(reply.headers['Content-Type']).toContain('application/json');
    const body = bodyOf(reply);
    const items = body.items as { itemId: number; name: string }[];
    expect(items[0]).toEqual({
      itemId: 19437,
      name: 'Boots of Pure Thought',
      group: 'Best In Slot Gear for Holy Paladin Healing in Season of Mastery Phase 4',
      list: 'Best In Slot Gear for Holy Paladin Healing in Season of Mastery Phase 4',
      bis: true,
    });
    expect(items.length).toBeGreaterThan(50);
    expect(body.leftOut).toBe(0);
    expect(body.bisFound).toBe(true);
    expect(body.bisRule).toBe('best-rows');
    // Never the page itself (C8: the second change adds bisFound, the third bisRule).
    expect(Object.keys(body).sort()).toEqual(['bisFound', 'bisRule', 'items', 'leftOut']);
    expect(calls).toEqual([GUIDE_URL]);
    expect(lines).toEqual([`link www.wowhead.com ok 0ms ${items.length} items`]);
    expect(lines.join('\n')).not.toContain('secret');
  });
});

describe('U2 link route: refusals (SD11, SD11a, L4)', () => {
  it('answers 405 for GET, 415 for the wrong type, 413 over 4 KB and 400 for a bad shape', async () => {
    const { deps, calls } = depsWith();
    const get = await route(post({ method: 'GET' }), deps);
    expect(get.status).toBe(405);
    expect(bodyOf(get)).toMatchObject({ kind: 'method-not-allowed' });
    const type = await route(post({ contentType: 'text/plain' }), deps);
    expect([type.status, bodyOf(type).kind]).toEqual([415, 'bad-request']);
    const big = await route(post({ bodyTooLarge: true }), deps);
    expect([big.status, bodyOf(big).kind]).toEqual([413, 'bad-request']);
    for (const body of ['not json', '[]', 'null', '{"link":"x"}', '{"url":5}']) {
      const bad = await route(post({ body }), deps);
      expect([bad.status, bodyOf(bad).kind], body).toEqual([400, 'bad-request']);
    }
    expect(calls).toHaveLength(0);
  });

  it('gives the link route its own 4 KB body limit', () => {
    expect(bodyLimitFor('/api/link-items')).toBe(4096);
    expect(bodyLimitFor('/api/link-items?x=1')).toBe(4096);
    expect(bodyLimitFor('/api/claude-route')).toBe(64 * 1024);
  });

  it('refuses a foreign Origin with 403, and allows no Origin or this app own address', async () => {
    const { deps, calls } = depsWith();
    for (const origin of ['https://evil.example', 'null', `http://localhost:${PORT + 1}`]) {
      const reply = await route(post({ origin }), deps);
      expect([reply.status, bodyOf(reply).kind], origin).toEqual([403, 'forbidden-origin']);
    }
    expect(calls).toHaveLength(0);
    expect((await route(post(), deps)).status).toBe(200);
    expect((await route(post({ origin: `http://127.0.0.1:${PORT}` }), deps)).status).toBe(200);
  });

  it('refuses a wrong host with 403 in the same {kind, message} shape', async () => {
    const { deps, calls } = depsWith();
    const reply = await route(post({ host: 'evil.example' }), deps);
    expect(reply.status).toBe(403);
    expect(bodyOf(reply)).toEqual({ kind: 'forbidden-host', message: expect.any(String) });
    expect(calls).toHaveLength(0);
  });

  it('answers busy (429) while a read runs, and frees it afterwards even when the fetch throws', async () => {
    let release: (r: PageFetchResult) => void = () => undefined;
    let calls = 0;
    const { deps } = depsWith(() => {
      calls += 1;
      if (calls === 1) return new Promise<PageFetchResult>((r) => (release = r));
      if (calls === 2) return Promise.reject(new Error('broke'));
      return goodPage();
    });
    const first = route(post(), deps);
    await new Promise((r) => setImmediate(r));
    const busy = await route(post(), deps);
    expect([busy.status, bodyOf(busy).kind]).toEqual([429, 'busy']);
    release({ ok: false, code: 'unreachable' });
    expect((await first).status).toBe(502);
    expect((await route(post(), deps)).status).toBe(500); // one plain error; the slot is freed
    expect((await route(post(), deps)).status).toBe(200);
  });

  it('passes the request signal on to the fetcher', async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const { deps } = depsWith((_link, signal) => {
      seen.push(signal);
      return goodPage();
    });
    const controller = new AbortController();
    await route(post({ signal: controller.signal }), deps);
    expect(seen).toEqual([controller.signal]);
  });
});

describe('U2 link route: fetcher errors (C8, L10, AC1.3.3)', () => {
  it('maps each fetcher error to its status, code and L10 message, with no page text', async () => {
    const cases: [PageFetchResult, number, string, string][] = [
      [{ ok: false, code: 'not-a-link' }, 400, 'not-a-link', 'That is not a web address'],
      [{ ok: false, code: 'unreachable' }, 502, 'unreachable', "Couldn't reach that page"],
      [{ ok: false, code: 'too-big' }, 502, 'too-big', 'That page is too big to read'],
      [{ ok: false, code: 'not-a-web-page' }, 502, 'not-a-web-page', "That isn't a web page"],
      [
        { ok: true, html: '<p>no links <a href="/x">x</a></p>', finalUrl: GUIDE_URL },
        422,
        'no-items',
        'No Wowhead item links found on that page',
      ],
    ];
    for (const [result, status, kind, message] of cases) {
      const { deps, lines } = depsWith(() => Promise.resolve(result));
      const reply = await route(post(), deps);
      expect(reply.status, kind).toBe(status);
      expect(bodyOf(reply)).toEqual({ kind, message });
      expect(lines).toEqual([`link www.wowhead.com ${kind} 0ms`]);
    }
  });

  it('names only a readable host in the log', () => {
    expect(hostForLog('https://www.wowhead.com/classic/guide?token=abc')).toBe('www.wowhead.com');
    expect(hostForLog('not a link')).toBe('-');
    expect(hostForLog('http://[::1]:80/')).toBe('[::1]');
  });
});
