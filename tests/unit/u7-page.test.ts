// @vitest-environment happy-dom
// The page side of U7 with a stubbed fetch and saved sample answers. No test runs Claude Code.
import { beforeEach, describe, expect, it } from 'vitest';
import { CLAUDE_INSTRUCTION, claudeRequestText } from '../../src/shared/claude/claudeRequest.js';
import {
  ASK_FIRST_TITLE,
  NOTHING_TO_ORDER_NOTE,
  NOT_INSTALLED_NOTE,
  WAITING_TEXT,
} from '../../src/web/claudeBar.js';
import { CLAUDE_REQUEST_LIMIT_MS } from '../../src/web/claudeClient.js';
import type { PageFetch } from '../../src/web/itemLookup.js';
import {
  BUILD_WAITS_FOR_TICKS_MS,
  CLAUDE_CANCELLED_LINE,
  CLAUDE_TIMEOUT_LINE,
  CLAUDE_UNUSABLE_LINE,
  initPage,
} from '../../src/web/pageController.js';
import type { PageController } from '../../src/web/pageController.js';
import { FROM_CLAUDE } from '../../src/web/routeList.js';
import {
  GEAR_IDS,
  facts,
  goodAnswer,
  goodEnvelope,
  snapshot,
  splitRingsEnvelope,
} from '../fixtures/claude/answers.js';
import { FakeClock } from '../helpers/fakeClock.js';
import { addBanner, newFakeTicks, withSavedFile } from '../helpers/pageFixtures.js';
import type { FakeTicks } from '../helpers/pageFixtures.js';

const NOW = Date.parse('2026-12-17T12:00:00.000Z');

function buildPage(): void {
  document.body.replaceChildren();
  const mk = (tag: string, id: string): void => {
    const node = document.createElement(tag);
    node.id = id;
    document.body.appendChild(node);
  };
  mk('textarea', 'gear-input');
  mk('button', 'build-button');
  for (const id of ['paste-message', 'character-line', 'progress-line', 'counts-line']) mk('p', id);
  mk('p', 'failure-line');
  mk('div', 'claude-bar');
  mk('div', 'route-area');
  mk('div', 'sheet-area');
  mk('dialog', 'claude-dialog');
  addBanner(document);
}

const reply = (status: number, body: unknown = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: () => Promise.resolve(body),
});

interface FakeClaude {
  available: boolean;
  /** What a POST answers; by default the good sample answer. */
  answer: (signal: AbortSignal) => Promise<ReturnType<typeof reply>>;
  posts: string[];
}

function newFakeClaude(): FakeClaude {
  return {
    available: true,
    answer: () => Promise.resolve(reply(200, { answerText: goodAnswer })),
    posts: [],
  };
}

/** Answers only when the request is aborted (a Claude run that never ends). */
const never = (signal: AbortSignal) =>
  new Promise<ReturnType<typeof reply>>((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(new Error('aborted'))),
  );

interface Setup {
  clock: FakeClock;
  page: PageController;
  claude: FakeClaude;
  ticks: FakeTicks;
}

function setup(claude = newFakeClaude(), ticks = newFakeTicks(), lookups = true): Setup {
  const clock = new FakeClock(NOW);
  const fetchFn: PageFetch = withSavedFile(
    (url, init) => {
      if (url === '/api/claude')
        return Promise.resolve(reply(200, { available: claude.available }));
      if (url === '/api/claude-route') {
        claude.posts.push(init.body ?? '');
        return claude.answer(init.signal);
      }
      const f = lookups ? facts.get(Number(url.split('/').pop())) : undefined;
      return Promise.resolve(f === undefined ? reply(404) : reply(200, f));
    },
    undefined,
    ticks,
  );
  const page = initPage(document, fetchFn, { clock });
  return { clock, page, claude, ticks };
}

const textarea = () => document.getElementById('gear-input') as HTMLTextAreaElement;
const buildButton = () => document.getElementById('build-button') as HTMLButtonElement;
const dialog = () => document.getElementById('claude-dialog') as HTMLDialogElement;
const barText = () => document.getElementById('claude-bar')?.textContent ?? '';
const q = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
const claudeButton = () => q<HTMLButtonElement>('#claude-bar .claude-build');
const isOpen = () => dialog().open || dialog().hasAttribute('open');
const stopPlaces = () =>
  [...document.querySelectorAll('#route-area .stop-place')].map((n) => n.textContent);
const box = (id: number) =>
  q<HTMLInputElement>(`#route-area li.step[data-item-id="${id}"] input.tick`);

async function buildRoute(s: Setup, ids = GEAR_IDS): Promise<void> {
  textarea().value = JSON.stringify({
    player: { equipment: { items: ids.map((id) => ({ id })) } },
  });
  textarea().dispatchEvent(new Event('input'));
  buildButton().click();
  await s.clock.until(s.page.whenIdle());
  await s.page.whenClaudeKnown();
}

async function askAndSend(s: Setup): Promise<void> {
  claudeButton()?.click();
  q<HTMLButtonElement>('#claude-dialog .claude-send')?.click();
  await s.clock.until(s.page.whenClaudeIdle());
}

beforeEach(buildPage);

describe('U7 page: ask first (R2, NFR3.2)', () => {
  it('opens the box with the exact text on every click, and sends nothing before Send', async () => {
    const s = setup();
    await buildRoute(s);
    for (let i = 0; i < 2; i += 1) {
      claudeButton()?.click();
      expect(isOpen()).toBe(true);
      expect(dialog().textContent).toContain(ASK_FIRST_TITLE);
      expect(q('#claude-dialog .claude-instruction')?.textContent).toBe(CLAUDE_INSTRUCTION);
      expect(q('#claude-dialog .claude-data')?.textContent).toBe(
        claudeRequestText(snapshot().request),
      );
      q<HTMLButtonElement>('#claude-dialog .claude-dialog-cancel')?.click();
      expect(isOpen()).toBe(false);
    }
    expect(s.claude.posts).toHaveLength(0);
  });

  it('sends nothing on Cancel or Escape, and Send sends exactly the shown request', async () => {
    const s = setup();
    await buildRoute(s);
    claudeButton()?.click();
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(isOpen()).toBe(false);
    claudeButton()?.click();
    dialog().dispatchEvent(new Event('cancel', { cancelable: true }));
    expect(isOpen()).toBe(false);
    expect(s.claude.posts).toHaveLength(0);
    await askAndSend(s);
    expect(s.claude.posts).toHaveLength(1);
    expect(JSON.parse(s.claude.posts[0] ?? '')).toEqual(snapshot().request);
  });
});

describe('U7 page: waiting (R5, R6, PD3)', () => {
  it('disables both build buttons while waiting, and Cancel leaves the plain route', async () => {
    const s = setup({ ...newFakeClaude(), answer: never });
    await buildRoute(s);
    const plain = stopPlaces();
    claudeButton()?.click();
    q<HTMLButtonElement>('#claude-dialog .claude-send')?.click();
    expect(barText()).toContain(WAITING_TEXT);
    expect(buildButton().disabled).toBe(true);
    expect(claudeButton()).toBeNull();
    box(3)?.click(); // ticks still work while waiting, and re-plan the plain route
    expect(box(3)?.checked).toBe(true);
    q<HTMLButtonElement>('#claude-bar .claude-cancel')?.click();
    await s.page.whenClaudeIdle();
    expect(barText()).toContain(CLAUDE_CANCELLED_LINE);
    expect(stopPlaces()).toEqual(plain);
    expect(buildButton().disabled).toBe(false);
    expect(claudeButton()?.disabled).toBe(false);
    expect(s.page.getRouteShown()).toBe('plain');
  });

  it('stops waiting after 120 seconds and says Claude took too long', async () => {
    const s = setup({ ...newFakeClaude(), answer: never });
    await buildRoute(s);
    const plain = stopPlaces();
    claudeButton()?.click();
    q<HTMLButtonElement>('#claude-dialog .claude-send')?.click();
    await s.clock.advance(CLAUDE_REQUEST_LIMIT_MS - 1);
    expect(barText()).toContain(WAITING_TEXT);
    await s.clock.advance(1);
    await s.page.whenClaudeIdle();
    expect(barText()).toContain(CLAUDE_TIMEOUT_LINE);
    expect(stopPlaces()).toEqual(plain);
  });
});

describe('U7 page: answers (R7 to R12)', () => {
  it('replaces the route with a passing answer, marked "from Claude", with Back', async () => {
    const s = setup();
    await buildRoute(s);
    await askAndSend(s);
    expect(s.page.getRouteShown()).toBe('claude');
    expect(stopPlaces()).toEqual(['Molten Core', 'Deadmines', 'Wailing Caverns']);
    expect(barText()).toContain('Route from Claude Code');
    const where = [...document.querySelectorAll('#route-area .stop-where')].map(
      (n) => n.textContent,
    );
    expect(where[0]).toBe(`- Searing Gorge ${FROM_CLAUDE}, Eastern Kingdoms ${FROM_CLAUDE}`);
    expect(where[2]).toBe(`- unknown ${FROM_CLAUDE}, unknown ${FROM_CLAUDE}`);
  });

  it('keeps the plain route for a bad answer and lists at most 5 problems', async () => {
    const s = setup({
      ...newFakeClaude(),
      answer: () => Promise.resolve(reply(200, { answerText: JSON.stringify(splitRingsEnvelope) })),
    });
    await buildRoute(s);
    const plain = stopPlaces();
    await askAndSend(s);
    expect(stopPlaces()).toEqual(plain);
    expect(barText()).toContain(CLAUDE_UNUSABLE_LINE);
    expect(barText()).toContain('hold one item');
    const many = {
      stops: Array.from({ length: 8 }, (_, i) => ({
        placeName: `Nowhere ${i}`,
        zone: '',
        continent: '',
        slotPositions: [`X${i}`],
      })),
    };
    s.claude.answer = () => Promise.resolve(reply(200, { answerText: JSON.stringify(many) }));
    await askAndSend(s);
    expect(document.querySelectorAll('#claude-bar .claude-problem')).toHaveLength(5);
    s.claude.answer = () => Promise.resolve(reply(200, { problem: 'Not logged in' }));
    await askAndSend(s);
    expect(barText()).toContain('Claude Code could not answer: Not logged in.');
    expect(s.page.getRouteShown()).toBe('plain');
  });

  it("shows tags in Claude's text literally, never as page code", async () => {
    const tagged = {
      stops: goodEnvelope.stops.map((stop, i) =>
        i === 0 ? { ...stop, zone: '<img src=x onerror=alert(1)>' } : stop,
      ),
    };
    const s = setup({
      ...newFakeClaude(),
      answer: () => Promise.resolve(reply(200, { answerText: JSON.stringify(tagged) })),
    });
    await buildRoute(s);
    await askAndSend(s);
    expect(document.querySelectorAll('#route-area img')).toHaveLength(0);
    expect(q('#route-area .stop-where')?.textContent).toContain('<img src=x onerror=alert(1)>');
    s.claude.answer = () => Promise.resolve(reply(200, { problem: '<b>bold</b>' }));
    document.querySelector<HTMLButtonElement>('#claude-bar .claude-back')?.click();
    await askAndSend(s);
    expect(document.querySelectorAll('#claude-bar b')).toHaveLength(0);
    expect(barText()).toContain('<b>bold</b>');
  });

  it('shows the not-installed note and "Nothing to order", with no button', async () => {
    const s = setup({ ...newFakeClaude(), available: false });
    await buildRoute(s);
    expect(barText()).toBe(NOT_INSTALLED_NOTE);
    expect(claudeButton()).toBeNull();
    buildPage();
    const t = setup();
    await buildRoute(t, [5]); // only a crafted item: no stops
    expect(barText()).toBe(NOTHING_TO_ORDER_NOTE);
    expect(claudeButton()).toBeNull();
  });
});

describe('U7 page: ticks and going back (R13)', () => {
  it('ticks and unticks in place on the Claude route, without re-planning, and saves', async () => {
    const s = setup();
    await buildRoute(s);
    await askAndSend(s);
    box(4)?.click();
    expect(stopPlaces()).toEqual(['Molten Core', 'Deadmines', 'Wailing Caverns']);
    const first = q('#route-area section.stop');
    expect(first?.classList.contains('done')).toBe(true);
    expect(document.getElementById('sheet-area')?.textContent).toContain('Owned 1/5');
    await s.page.whenSaved();
    expect(s.ticks.puts.at(-1)).toContain('"itemId":4');
    box(4)?.click();
    expect(q('#route-area section.stop')?.classList.contains('done')).toBe(false);
    expect(s.page.getRouteShown()).toBe('claude');
  });

  it('Back and a new build return to the plain route', async () => {
    const s = setup();
    await buildRoute(s);
    const plain = stopPlaces();
    await askAndSend(s);
    q<HTMLButtonElement>('#claude-bar .claude-back')?.click();
    expect(s.page.getRouteShown()).toBe('plain');
    expect(stopPlaces()).toEqual(plain);
    expect(claudeButton()).not.toBeNull();
    await askAndSend(s);
    expect(s.page.getRouteShown()).toBe('claude');
    buildButton().click();
    await s.clock.until(s.page.whenIdle());
    expect(s.page.getRouteShown()).toBe('plain');
    expect(stopPlaces()).toEqual(plain);
  });
});

describe('U5 review point fixed in U7 (SD4)', () => {
  it('a late ticks read after a build that looked nothing up sends no PUT', async () => {
    const ticks = newFakeTicks();
    ticks.text = JSON.stringify({
      version: 1,
      owned: [{ itemId: 9, tickedAt: '2026-12-01T00:00:00.000Z' }],
    });
    let release: () => void = () => undefined;
    ticks.getGate = new Promise<void>((r) => (release = r));
    const s = setup(newFakeClaude(), ticks, false);
    textarea().value = JSON.stringify({ player: { equipment: { items: [{ id: 7 }] } } });
    textarea().dispatchEvent(new Event('input'));
    buildButton().click();
    await s.clock.until(s.page.whenIdle());
    expect(s.clock.now()).toBeGreaterThanOrEqual(NOW + BUILD_WAITS_FOR_TICKS_MS);
    release();
    await s.page.whenTicksRead();
    await s.page.whenSaved();
    expect(ticks.puts).toHaveLength(0);
  });
});
