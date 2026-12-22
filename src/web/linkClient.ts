// U2 linkClient (PD5, C8; L2, L10): checks the link in the page, asks the local program for the
// page's items with an 11-second limit, and turns every outcome into one L10 message. Never throws.

import { checkLinkAnswer, LINK_ITEMS_PATH, MAX_LINK_LENGTH } from '../shared/linkItems.js';
import type { LinkItemsAnswer } from '../shared/linkItems.js';
import type { PageFetch } from './itemLookup.js';
import { realClock } from './lookupQueue.js';
import type { Clock } from './lookupQueue.js';

/** PD5: the page waits 10 + 1 seconds, so the program's own 10-second limit answers first. */
export const LINK_REQUEST_LIMIT_MS = 11_000;

/** L10: one line under the link box for each outcome. */
export const LINK_MESSAGES = {
  notALink: 'That is not a web address',
  unreachable: "Couldn't reach that page",
  tooBig: 'That page is too big to read',
  notAWebPage: "That isn't a web page",
  noItems: 'No Wowhead item links found on that page',
  notRunning: "The app's local program isn't running. Start it again and reload the page.",
  busy: 'Already reading a page, try again in a moment',
  other: 'Something went wrong reading the link',
} as const;

const MESSAGE_BY_KIND: Readonly<Record<string, string>> = {
  'not-a-link': LINK_MESSAGES.notALink,
  unreachable: LINK_MESSAGES.unreachable,
  'too-big': LINK_MESSAGES.tooBig,
  'not-a-web-page': LINK_MESSAGES.notAWebPage,
  'no-items': LINK_MESSAGES.noItems,
  busy: LINK_MESSAGES.busy,
};

export type LinkReply = ({ ok: true } & LinkItemsAnswer) | { ok: false; message: string };

/** L2: an `http` or `https` web address of at most 2,000 characters, with no user or password. */
export function isWebAddress(text: string): boolean {
  if (text.length === 0 || text.length > MAX_LINK_LENGTH) return false;
  try {
    const url = new URL(text);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.hostname !== '' &&
      url.username === '' &&
      url.password === ''
    );
  } catch {
    return false;
  }
}

async function messageOf(response: { status: number; json(): Promise<unknown> }): Promise<string> {
  try {
    const data = await response.json();
    const kind =
      typeof data === 'object' && data !== null ? (data as Record<string, unknown>).kind : '';
    return typeof kind === 'string'
      ? (MESSAGE_BY_KIND[kind] ?? LINK_MESSAGES.other)
      : LINK_MESSAGES.other;
  } catch {
    return LINK_MESSAGES.other;
  }
}

/** Asks the local program for the page's items (C8). Every outcome is a reply, never a throw. */
export function readLink(
  fetchFn: PageFetch,
  link: string,
  clock: Clock = realClock,
): Promise<LinkReply> {
  const text = link.trim();
  if (!isWebAddress(text)) return Promise.resolve({ ok: false, message: LINK_MESSAGES.notALink });
  const controller = new AbortController();
  return new Promise<LinkReply>((resolve) => {
    let settled = false;
    const settle = (reply: LinkReply): void => {
      if (settled) return;
      settled = true;
      stopTimer();
      resolve(reply);
    };
    // PD5: no answer within 11 seconds counts as the page not being reached.
    const stopTimer = clock.setTimer(() => {
      controller.abort();
      settle({ ok: false, message: LINK_MESSAGES.unreachable });
    }, LINK_REQUEST_LIMIT_MS);
    fetchFn(LINK_ITEMS_PATH, {
      signal: controller.signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: text }),
    })
      .then(async (response) => {
        if (!response.ok) return settle({ ok: false, message: await messageOf(response) });
        let data: unknown;
        try {
          data = await response.json();
        } catch {
          return settle({ ok: false, message: LINK_MESSAGES.other });
        }
        const answer = checkLinkAnswer(data);
        settle(
          answer === undefined
            ? { ok: false, message: LINK_MESSAGES.other }
            : { ok: true, ...answer },
        );
      })
      // No answer at all: the local program is not running.
      .catch(() => settle({ ok: false, message: LINK_MESSAGES.notRunning }));
  });
}
