// PageController: the page state machine from functional-spec.md.
// Empty -> Ready -> Reading -> Looking up -> Route shown. Retry runs the lookups again.
// U5: holds the owned set, re-plans the route on every tick without a lookup (Q1), reads the
// ticks file when the page opens, and saves it after each tick (Workflows 3 and 4; PD1, PD3, SD4).

import { readClaudeEnvelope } from '../shared/claude/claudeEnvelope.js';
import {
  CLAUDE_INSTRUCTION,
  buildClaudeRequest,
  checkClaudeRequest,
  claudeRequestText,
} from '../shared/claude/claudeRequest.js';
import { applyOwned, buildClaudeRoute } from '../shared/claude/claudeRoute.js';
import type { ClaudeSnapshot } from '../shared/claude/claudeRoute.js';
import { readGearSet } from '../shared/gearImporter.js';
import { planRoute } from '../shared/routePlanner.js';
import type { ClaudeRequest, GearSet, ItemFacts, LookupOutcome, Route } from '../shared/types.js';
import {
  NOTHING_TO_ORDER_NOTE,
  NOT_INSTALLED_NOTE,
  NO_ROUTE_NOTE,
  createClaudeBar,
} from './claudeBar.js';
import type { ClaudeBar, ClaudeBarView, ClaudeMessage } from './claudeBar.js';
import { askClaudeAvailable, sendClaudeRequest } from './claudeClient.js';
import type { ClaudeCall, ClaudeReply } from './claudeClient.js';
import { createGearSheet } from './gearSheet.js';
import { createItemTooltip } from './itemTooltip.js';
import type { PageFetch } from './itemLookup.js';
import { createLinkImporter } from './linkImporter.js';
import type { LinkImporter } from './linkImporter.js';
import { realClock } from './lookupQueue.js';
import type { Clock } from './lookupQueue.js';
import { ageText, runLookups, runPlaceLookups } from './lookupRun.js';
import { createProgressStore, TICKS_DAMAGED_NOTICE, TICKS_SAVE_FAILED } from './progressStore.js';
import type { TicksLoad } from './progressStore.js';
import { findingPlacesText, renderRouteList, setRouteBusy } from './routeList.js';
import { createSavedStore, readSaved } from './savedLookups.js';
import { el } from './dom.js';
import { applyPlaces, bossesWithoutPlace } from '../shared/places.js';
import {
  characterLineText,
  countsText,
  failureText,
  progressText,
  staleBannerText,
} from './views.js';

export type PageState =
  | 'empty'
  | 'ready'
  | 'reading'
  | 'looking-up'
  /** U3 (Workflow 4): the route is shown while the bosses' places are asked for. */
  | 'finding-places'
  | 'route-shown';

/** U3: how the place step of the last build went, for U5 to show (n of m, and not found). */
export interface PlaceStatus {
  done: number;
  total: number;
  notFound: number;
}

export interface PageController {
  getState(): PageState;
  /** Resolves when the current build or retry (if any) has finished. */
  whenIdle(): Promise<void>;
  /** Resolves when the ticks read has ended and been applied to the page. */
  whenTicksRead(): Promise<void>;
  /** Resolves when no ticks save is running or waiting. */
  whenSaved(): Promise<void>;
  /** U7: resolves when the availability answer has been applied (at once without the bar). */
  whenClaudeKnown(): Promise<void>;
  /** U7: resolves when the current Claude request (if any) has ended and been applied. */
  whenClaudeIdle(): Promise<void>;
  /** U7: which route is on the page. */
  getRouteShown(): RouteShown;
  /** U2 link import: resolves when the current link read (if any) has ended and been shown. */
  whenLinkRead(): Promise<void>;
  /** U2 Forget saved lookups: resolves when the current Forget (if any) has ended. */
  whenForgotten(): Promise<void>;
  /** U3: the place step of the last build; the words for it are U5's. */
  getPlaceStatus(): PlaceStatus;
}

/** U2 StartFresh texts (L13, L14). */
export const EMPTY_ROUTE_TEXT = 'Your route will appear here.';
export const NOTHING_SAVED_TEXT = 'Nothing is saved.';
export const FORGOTTEN_TEXT = 'Saved lookups forgotten.';
export const NOT_FORGOTTEN_TEXT = 'The saved lookups could not be forgotten.';
export const FORGET_LABEL = 'Forget';
export const FORGET_CANCEL_LABEL = 'Cancel';
export const FORGET_UNREADABLE_QUESTION =
  'The saved Wowhead answers could not be read. Forget them anyway? The next build looks every item up again.';

export function forgetQuestion(count: number): string {
  return `Forget the saved Wowhead answers for ${count} item${count === 1 ? '' : 's'}? The next build looks every item up again, and if Wowhead can't be reached, items show as not found instead of their saved answer.`;
}

/** U7 page state (frontend-components.md). */
export type RequestState = 'idle' | 'asking-permission' | 'waiting';
export type RouteShown = 'plain' | 'claude';

/** U7 failure lines (functional-spec.md Workflows 2 and 3). */
export const CLAUDE_UNUSABLE_LINE = "Claude's route could not be used:";
export const CLAUDE_TIMEOUT_LINE = 'Claude took too long. The plain route is unchanged.';
export const CLAUDE_CANCELLED_LINE = 'Cancelled. The plain route is unchanged.';
export const PROGRAM_UNREACHABLE_LINE =
  'The program cannot be reached. Start it again with "npm start".';
export const CLAUDE_STALE_LINE =
  "The route was built again while Claude was asked, so Claude's answer was not used.";

export function claudeProblemLine(problem: string): string {
  const text = problem.trim();
  return `Claude Code could not answer: ${/[.!?]$/.test(text) ? text : `${text}.`}`;
}

export interface PageOptions {
  /** How long the page waits for one lookup answer (default 10 seconds). */
  lookupTimeoutMs?: number;
  /** Time source for spacing, waits and saved times; tests pass a fake one. */
  clock?: Clock;
}

/** PD3: Build route waits this long for the ticks read before it goes on without ticks. */
export const BUILD_WAITS_FOR_TICKS_MS = 2000;

/** Workflow 4 step 4: the note after a build that carried saved ticks in. */
export function carryOverText(count: number): string {
  return `${count} item${count === 1 ? '' : 's'} kept as owned from before.`;
}

function required<T extends HTMLElement>(doc: Document, id: string): T {
  const node = doc.getElementById(id);
  if (node === null) throw new Error(`The page is missing the element "${id}"`);
  return node as T;
}

const UNEXPECTED = 'Something unexpected went wrong. Try Build route again.';

/** What the last build looked up, so a tick can re-plan without a lookup (PD1). */
interface LastInput {
  gearSet: GearSet;
  gearIds: ReadonlySet<number>;
  outcomes: LookupOutcome[];
  facts: Map<number, ItemFacts>;
}

export function initPage(
  doc: Document,
  fetchFn: PageFetch,
  options: PageOptions = {},
): PageController {
  const clock = options.clock ?? realClock;
  const input = required<HTMLTextAreaElement>(doc, 'gear-input');
  const button = required<HTMLButtonElement>(doc, 'build-button');
  const message = required(doc, 'paste-message');
  const character = required(doc, 'character-line');
  const progress = required(doc, 'progress-line');
  const counts = required(doc, 'counts-line');
  const failure = required(doc, 'failure-line');
  const area = required(doc, 'route-area');
  const banner = required(doc, 'stale-banner');
  const bannerText = required(doc, 'stale-text');
  const retryButton = required<HTMLButtonElement>(doc, 'retry-button');
  const fileNotice = required(doc, 'file-notice');
  const ticksNotice = required(doc, 'ticks-notice');
  const ticksNoticeText = required(doc, 'ticks-notice-text');
  const ticksDismiss = required<HTMLButtonElement>(doc, 'ticks-dismiss');
  const ticksNote = required(doc, 'ticks-note');
  const ticksSaveLine = required(doc, 'ticks-save-line');
  const tooltip = createItemTooltip(doc);
  const sheet = createGearSheet(doc, required(doc, 'sheet-area'), tooltip);

  let state: PageState = 'empty';
  let running: Promise<void> = Promise.resolve();
  let currentGear: GearSet | undefined;
  /**
   * U3 (RD7): the saved file's one owner on the page, holding saved items and places. Good answers
   * that could not be written stay in it for this page's life (BR1.2).
   */
  const store = createSavedStore(fetchFn, clock);
  let placeStatus: PlaceStatus = { done: 0, total: 0, notFound: 0 };

  /** The single source of ticks: owned item ids. */
  let owned = new Set<number>();
  /** Stops opened or closed by hand, by stop id. */
  const stopOpen = new Map<string, boolean>();
  let lastInput: LastInput | undefined;
  let lastRoute: Route | undefined;
  /** The last build went on without the ticks (the read took over 2 seconds). */
  let builtWhilePending = false;
  let ticksReadDone = false;

  // U7: the Claude bar is used only when the page has its elements.
  const claudeBarEl = doc.getElementById('claude-bar');
  const claudeDialogEl = doc.getElementById('claude-dialog') as HTMLDialogElement | null;
  /** Undefined until the program has answered (R16). */
  let claudeAvailable: boolean | undefined;
  let requestState: RequestState = 'idle';
  let routeShown: RouteShown = 'plain';
  let claudeMessage: ClaudeMessage | undefined;
  /** The Claude route as built, with owned marks re-applied on each tick (R13). */
  let claudeRoute: Route | undefined;
  /** The request shown in the ask-first box; the same text is sent (R2). */
  let shownRequest: ClaudeRequest | undefined;
  let claudeCall: ClaudeCall | undefined;
  let claudeRunning: Promise<void> = Promise.resolve();
  /** Counts builds, so an answer to a request sent before a new build is not used. */
  let buildCount = 0;
  let claudeBar: ClaudeBar | undefined;

  const ticks = createProgressStore(fetchFn, {
    clock,
    // SD5: the line shows after a failed save and clears after a good one.
    onSaveResult: (ok) => {
      ticksSaveLine.textContent = ok ? '' : TICKS_SAVE_FAILED;
    },
  });

  // U3: finding places is busy too, so Clear, Forget, Build route, Retry, Read link and the
  // Claude button are off while it runs.
  const isBusy = (): boolean =>
    state === 'reading' || state === 'looking-up' || state === 'finding-places';
  /** Tick boxes stay on while places are found: ticks are item ids and survive the rebuild. */
  const ticksOff = (): boolean => state === 'reading' || state === 'looking-up';

  function applyTickLock(): void {
    if (state !== 'finding-places') return;
    for (const box of area.querySelectorAll<HTMLInputElement>('input.tick')) box.disabled = false;
  }
  /** U2 link import (US1.3): present when the page has the link box. */
  let linkImporter: LinkImporter | undefined;
  // U2 StartFresh (US1.4; L13, L14): used only when the page has its elements.
  const clearButton = doc.getElementById('clear-button') as HTMLButtonElement | null;
  const forgetButton = doc.getElementById('forget-button') as HTMLButtonElement | null;
  const freshMessage = doc.getElementById('fresh-message');
  const forgetDialog = doc.getElementById('forget-dialog') as HTMLDialogElement | null;
  /** True from Forget saved lookups until its answer is shown. */
  let forgetting = false;

  function setState(next: PageState): void {
    state = next;
    // BR1.7: Build route and Retry are on only when no lookup is running; so are the tick boxes.
    const busy = isBusy();
    // U2 (L1): while a link is read, the JSON box and Build route are off too.
    const linkReading = linkImporter?.isReading() === true;
    // U7 (R5): Build route is also off while Claude is asked.
    button.disabled =
      busy || linkReading || input.value.trim() === '' || requestState === 'waiting';
    retryButton.disabled = busy;
    input.disabled = busy || linkReading;
    button.textContent = busy ? 'Building...' : 'Build route';
    setRouteBusy(area, busy);
    applyTickLock();
    // U2 (L1): the link box and its list are locked while lookups run or Claude is asked.
    linkImporter?.setLocked(busy || requestState === 'waiting');
    // U2 (L13): Clear is off while a page is read, a lookup runs or Claude is asked.
    if (clearButton !== null) {
      clearButton.disabled = busy || linkReading || requestState === 'waiting';
    }
    // U2 (L14): Forget is off while a lookup runs (and while it is already asking).
    if (forgetButton !== null) forgetButton.disabled = busy || forgetting;
    updateClaudeBar();
  }

  /** U7 (R1, R5): which line the Claude bar shows. */
  function updateClaudeBar(): void {
    if (claudeBar === undefined) return;
    let view: ClaudeBarView;
    if (requestState === 'waiting') view = { kind: 'waiting' };
    else if (routeShown === 'claude') view = { kind: 'claude-route' };
    else if (claudeAvailable === undefined) view = { kind: 'hidden' };
    else if (!claudeAvailable) view = { kind: 'note', text: NOT_INSTALLED_NOTE };
    else if (lastRoute === undefined) view = { kind: 'note', text: NO_ROUTE_NOTE };
    else if (lastRoute.stops.length === 0) view = { kind: 'note', text: NOTHING_TO_ORDER_NOTE };
    else view = { kind: 'button', disabled: isBusy() || requestState !== 'idle' };
    claudeBar.render(view, claudeMessage);
  }

  function hideBanner(): void {
    banner.hidden = true;
    bannerText.textContent = '';
  }

  function ownedInGear(): number[] {
    const gearIds = lastInput?.gearIds;
    return gearIds === undefined ? [] : [...owned].filter((id) => gearIds.has(id));
  }

  /**
   * U5 (PD5): a place answer changes only "Finding dungeons: n of m" in the route header; the
   * list is not redrawn, so a focused tick box keeps its focus. Without that text, it draws.
   */
  function showPlaceProgress(): void {
    const text = area.querySelector('.route-header .route-places');
    if (text === null) {
      draw();
      return;
    }
    text.textContent = findingPlacesText(placeStatus.done, placeStatus.total);
  }

  /** Draws the last route, keeping the scroll position (PD1). */
  function draw(): void {
    if (lastInput === undefined || lastRoute === undefined) return;
    const view = doc.defaultView;
    const pageY = view?.scrollY ?? 0;
    const areaTop = area.scrollTop;
    // U5 (PD5): a tick made while dungeons are found redraws the list; keep keyboard focus on
    // the same item's tick box.
    const focused = doc.activeElement as HTMLElement | null;
    const focusedTick =
      state === 'finding-places' &&
      focused !== null &&
      focused.tagName === 'INPUT' &&
      focused.classList.contains('tick') &&
      area.contains(focused)
        ? focused.dataset.itemId
        : undefined;
    renderRouteList(
      doc,
      area,
      {
        route: lastRoute,
        facts: lastInput.facts,
        busy: isBusy(),
        stopOpen,
        // U5 (PD5): U3's place status and whether the step is running, for the header text.
        places: placeStatus,
        findingPlaces: state === 'finding-places',
      },
      {
        tick: onTick,
        toggleStop: onToggleStop,
        retry: startRetry,
        pasteAgain: () => {
          input.focus();
          input.select();
        },
      },
      tooltip,
    );
    applyTickLock();
    if (focusedTick !== undefined) {
      area.querySelector<HTMLInputElement>(`input.tick[data-item-id="${focusedTick}"]`)?.focus();
    }
    area.scrollTop = areaTop;
    if (view !== null && view.scrollY !== pageY) view.scrollTo(view.scrollX, pageY);
    // AC2.1.3: "Owned n/total" counts route slots only, so "Owned 14/14" is reachable.
    sheet.setOwned(lastRoute.counts.owned, lastRoute.counts.routable);
    sheet.setOwnedItems(new Set(ownedInGear()));
    updateClaudeBar();
  }

  /**
   * Works the route out again from the last lookup answers and the owned set (Q1). While Claude's
   * route is shown, only its owned marks are re-applied; it is not re-planned (U7 R13).
   */
  function replanAndDraw(closeNewStops = false): void {
    if (lastInput === undefined) return;
    const before = lastRoute;
    if (routeShown === 'claude' && claudeRoute !== undefined) {
      claudeRoute = applyOwned(claudeRoute, ownedInGear());
      lastRoute = claudeRoute;
    } else {
      lastRoute = planRoute({
        gearSlots: lastInput.gearSet.slots,
        outcomes: lastInput.outcomes,
        owned: { itemIds: ownedInGear() },
      });
    }
    // A stop that just became done closes; one that stops being done opens again.
    for (const stop of lastRoute.stops) {
      const was = before?.stops.find((s) => s.stopId === stop.stopId);
      if (was !== undefined && was.isDone !== stop.isDone) stopOpen.delete(stop.stopId);
      // U3: after the places are found, a stop with a new id shows closed.
      if (closeNewStops && was === undefined) stopOpen.set(stop.stopId, false);
    }
    draw();
  }

  function onTick(itemId: number, isOwned: boolean): void {
    if (ticksOff() || lastInput === undefined) return;
    if (isOwned) owned.add(itemId);
    else owned.delete(itemId);
    replanAndDraw();
    // PD2: the save starts after the redraw and is never waited on here.
    ticks.saveTicks(owned);
  }

  function onToggleStop(stopId: string): void {
    const stop = lastRoute?.stops.find((s) => s.stopId === stopId);
    if (stop === undefined) return;
    stopOpen.set(stopId, !(stopOpen.get(stopId) ?? !stop.isDone));
    draw();
  }

  /** Applies the ticks read when it ends (Workflow 4 step 1; PD3 late read). */
  function onTicksRead(load: TicksLoad): void {
    ticksReadDone = true;
    if (load.couldNotRead) {
      ticksNoticeText.textContent = TICKS_DAMAGED_NOTICE;
      ticksNotice.hidden = false;
    }
    if (lastInput === undefined || !builtWhilePending) {
      // No route waits on the read: the saved ticks become the owned set.
      owned = new Set([...load.owned, ...owned]);
      return;
    }
    // A build went on without the ticks: merge the saved ticks in the gear set with ticks made
    // since, re-plan once, show the note, then prune and save.
    builtWhilePending = false;
    const gearIds = lastInput.gearIds;
    const carried = load.owned.filter((id) => gearIds.has(id));
    owned = new Set([...carried, ...ownedInGear()]);
    replanAndDraw();
    if (carried.length > 0) ticksNote.textContent = carryOverText(carried.length);
    // SD4: a damaged or unreadable file is only replaced by a tick made after the notice.
    if (load.state === 'loaded' || load.state === 'none') {
      const fileIds = new Set(load.owned);
      const changed = fileIds.size !== owned.size || [...owned].some((id) => !fileIds.has(id));
      if (changed) ticks.saveTicks(owned);
    }
  }

  const ticksRead: Promise<void> = ticks.loadTicks().then(onTicksRead, () => {
    ticksReadDone = true;
  });

  /** PD3: waits for the ticks read for at most 2 seconds. */
  function waitForTicks(): Promise<void> {
    if (ticksReadDone) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const cancel = clock.setTimer(resolve, BUILD_WAITS_FOR_TICKS_MS);
      void ticksRead.then(() => {
        cancel();
        resolve();
      });
    });
  }

  ticksNotice.hidden = true;
  ticksDismiss.addEventListener('click', () => {
    ticksNotice.hidden = true;
  });

  // U2 link import (US1.3): used only when the page has the link box.
  const linkInput = doc.getElementById('link-input') as HTMLInputElement | null;
  const linkButton = doc.getElementById('link-button') as HTMLButtonElement | null;
  const linkMessage = doc.getElementById('link-message');
  const linkList = doc.getElementById('link-list');
  if (linkInput !== null && linkButton !== null && linkMessage !== null && linkList !== null) {
    linkImporter = createLinkImporter(
      doc,
      { input: linkInput, button: linkButton, message: linkMessage, list: linkList },
      {
        fetchFn,
        clock,
        onBuild: (gearSet) => buildFromLink(gearSet),
        onReadingChange: () => setState(state),
      },
    );
  }

  // ---- U2 StartFresh: Clear (L13) and Forget saved lookups (L14) ----

  /** L13, PD10: empties the page at once; saved ticks and saved lookups are kept. */
  function clearPage(): void {
    if (isBusy() || linkImporter?.isReading() === true || requestState === 'waiting') return;
    if (requestState === 'asking-permission') {
      claudeBar?.closeDialog();
      shownRequest = undefined;
      requestState = 'idle';
    }
    input.value = '';
    message.textContent = '';
    linkImporter?.clear();
    character.textContent = '';
    progress.textContent = '';
    counts.textContent = '';
    failure.textContent = '';
    ticksNote.textContent = '';
    if (freshMessage !== null) freshMessage.textContent = '';
    hideBanner();
    sheet.clear(); // back to "Paste a gear set", the Owned count with it
    area.replaceChildren(el(doc, 'p', 'empty', EMPTY_ROUTE_TEXT));
    // The plain route, a Claude route and its message all go; a late answer is not used.
    buildCount += 1;
    claudeMessage = undefined;
    routeShown = 'plain';
    claudeRoute = undefined;
    lastInput = undefined;
    lastRoute = undefined;
    currentGear = undefined;
    builtWhilePending = false;
    stopOpen.clear();
    setState('empty');
  }

  /** L14: asks with the page's small dialog; resolves true for Forget, false for Cancel. */
  function askForget(question: string): Promise<boolean> {
    const dialog = forgetDialog;
    if (dialog === null) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let answered = false;
      const finish = (answer: boolean): void => {
        if (answered) return;
        answered = true;
        if (typeof dialog.close === 'function' && dialog.open) dialog.close();
        dialog.removeAttribute('open');
        dialog.replaceChildren();
        resolve(answer);
      };
      const choice = (className: string, label: string, answer: boolean): HTMLButtonElement => {
        const node = el(doc, 'button', className, label) as HTMLButtonElement;
        node.type = 'button';
        node.addEventListener('click', () => finish(answer));
        return node;
      };
      const actions = el(doc, 'div', 'forget-actions');
      actions.append(
        choice('forget-confirm', FORGET_LABEL, true),
        choice('forget-cancel', FORGET_CANCEL_LABEL, false),
      );
      dialog.replaceChildren(el(doc, 'p', 'forget-question', question), actions);
      // Escape counts as Cancel.
      dialog.oncancel = (event) => {
        event.preventDefault();
        finish(false);
      };
      if (typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
          return;
        } catch {
          // already open or not attached: fall back to the open attribute
        }
      }
      dialog.setAttribute('open', '');
    });
  }

  /** L14, SD16: count, ask, then write an empty saved file through C2. */
  async function forgetSaved(): Promise<void> {
    forgetting = true;
    setState(state);
    try {
      if (freshMessage !== null) freshMessage.textContent = '';
      const read = await readSaved(fetchFn, clock);
      let question: string;
      if (read.notice !== undefined) {
        question = FORGET_UNREADABLE_QUESTION; // NFR10.1: a bad file can still be forgotten
      } else if (read.saved.size === 0) {
        if (freshMessage !== null) freshMessage.textContent = NOTHING_SAVED_TEXT;
        return;
      } else {
        question = forgetQuestion(read.saved.size);
      }
      if (!(await askForget(question))) return; // Cancel changes nothing
      // U3 (RD8): both lists go, in memory first, then the empty file through the save chain.
      const forgotten = await store.forget();
      if (freshMessage !== null) {
        freshMessage.textContent = forgotten ? FORGOTTEN_TEXT : NOT_FORGOTTEN_TEXT;
      }
    } finally {
      forgetting = false;
      setState(state);
    }
  }

  let forgetRun: Promise<void> = Promise.resolve();
  clearButton?.addEventListener('click', () => {
    if (clearButton.disabled) return;
    clearPage();
  });
  forgetButton?.addEventListener('click', () => {
    if (forgetButton.disabled || forgetting || isBusy()) return;
    forgetRun = forgetSaved().catch(() => {
      if (freshMessage !== null) freshMessage.textContent = NOT_FORGOTTEN_TEXT;
    });
  });

  setState(input.value.trim() === '' ? 'empty' : 'ready');
  hideBanner();
  sheet.clear();

  input.addEventListener('input', () => {
    if (isBusy()) return;
    message.textContent = ''; // pasting new text clears the message
    setState(input.value.trim() === '' ? 'empty' : 'ready');
  });

  /** One lookup run over the gear set, then the route (BR1.1 to BR1.9). */
  async function lookupAndRoute(gearSet: GearSet, isRetry: boolean): Promise<void> {
    // U7 (R13): a new build always shows the plain route; any Claude route is discarded.
    buildCount += 1;
    // U5 (PD5): a new build starts the place status again, so the last "not found" line goes.
    placeStatus = { done: 0, total: 0, notFound: 0 };
    area.querySelector('.route-places-missed')?.remove();
    claudeMessage = undefined;
    if (routeShown === 'claude') leaveClaudeRoute();
    setState('looking-up');
    fileNotice.textContent = '';
    ticksNote.textContent = '';
    const notices: string[] = [];
    const ids = [...new Set(gearSet.slots.map((slot) => slot.itemId))];
    progress.textContent = progressText(0, ids.length);

    const read = await store.load();
    if (read.notice !== undefined) notices.push(read.notice);
    const saved = new Map(store.lookups());

    const result = await runLookups({
      ids,
      saved,
      fetchFn,
      clock,
      ...(options.lookupTimeoutMs === undefined ? {} : { timeoutMs: options.lookupTimeoutMs }),
      onOutcome: (outcome, done, total) => {
        const staleAge =
          outcome.freshness === 'stale' ? (outcome.ageOfResult ?? undefined) : undefined;
        for (const slot of gearSet.slots) {
          if (slot.itemId === outcome.itemId) {
            sheet.update(slot.slotKey, outcome.facts ?? undefined, staleAge);
          }
        }
        progress.textContent = progressText(done, total);
      },
    });

    // BR1.2: save once at the end of the run.
    if (result.fresh.size > 0) {
      const savedAt = new Date(clock.now()).toISOString();
      store.addLookups([...result.fresh].map(([itemId, facts]) => ({ itemId, savedAt, facts })));
      const write = await store.save();
      if (write.notice !== undefined) notices.push(write.notice);
    }
    fileNotice.textContent = notices.join(' ');

    const looked = result.outcomes.filter((o) => o.facts !== null);
    if (result.programUnreachable) {
      message.textContent = 'The program cannot be reached. Start it again with "npm start".';
      if (looked.length === 0) {
        // U1's plain line stays: nothing to build a route from.
        progress.textContent = '';
        hideBanner();
        setState(isRetry ? 'route-shown' : 'ready');
        return;
      }
    }

    // BR1.8: the banner shows the oldest saved result's age while any item is stale.
    if (result.oldestStaleSavedAtMs !== undefined) {
      banner.hidden = false;
      bannerText.textContent = staleBannerText(ageText(clock.now() - result.oldestStaleSavedAtMs));
    } else {
      hideBanner();
    }

    // BR1.15: saved places go into the drop sources before the first route is drawn.
    const placed = applyPlaces(result.outcomes, store.places());
    const facts = factsOf(placed);
    const failed = result.outcomes.filter((o) => o.freshness === 'not-found').length;

    // PD3: the build waits up to 2 seconds for the ticks read, then goes on without it.
    await waitForTicks();
    const gearIds = new Set(ids);
    const ticksState = ticks.getState();
    // SD4 (U5 review point, fixed in U7): a late read prunes and saves only after a build that
    // looked something up; after one that looked nothing up it just merges the ticks in.
    builtWhilePending = ticksState === 'pending' && looked.length > 0;
    let dropped = false;
    // SD4: only a build that looked something up, with the file read, prunes and saves.
    if (ticksState === 'loaded' && looked.length > 0) {
      const carried = [...owned].filter((id) => gearIds.has(id));
      dropped = carried.length !== owned.size;
      owned = new Set(carried);
      if (carried.length > 0) ticksNote.textContent = carryOverText(carried.length);
    }

    lastInput = { gearSet, gearIds, outcomes: placed, facts };
    lastRoute = undefined;
    stopOpen.clear(); // a new build opens every stop, except done ones
    progress.textContent = progressText(ids.length, ids.length);
    setState('route-shown');
    replanAndDraw();
    showCounts(failed);
    if (dropped) ticks.saveTicks(owned);

    await findPlaces(result.outcomes, failed, notices);
  }

  function factsOf(outcomes: readonly LookupOutcome[]): Map<number, ItemFacts> {
    const facts = new Map<number, ItemFacts>();
    for (const outcome of outcomes) {
      if (outcome.facts !== null) facts.set(outcome.itemId, outcome.facts);
    }
    return facts;
  }

  function showCounts(failed: number): void {
    const route = lastRoute;
    if (route === undefined) return;
    counts.textContent = countsText(route.counts);
    failure.textContent = failureText(failed, Math.max(0, route.counts.notFound - failed));
  }

  /**
   * U3 Workflow 4 (PD6, BR1.15, BR1.16): asks where each boss without a saved place is, saves the
   * places found, and builds the route once more after the last one. Failures stay Unknown and
   * are not saved. An answer that arrives after a newer build is dropped.
   */
  async function findPlaces(
    outcomes: LookupOutcome[],
    failed: number,
    notices: string[],
  ): Promise<void> {
    const sinceBuild = buildCount;
    const bosses = bossesWithoutPlace(lastInput?.facts.values() ?? [], store.places());
    placeStatus = { done: 0, total: bosses.length, notFound: 0 };
    if (bosses.length === 0) return;
    setState('finding-places');
    draw(); // U5 (PD5): "Finding dungeons: 0 of m" in the header
    try {
      const run = await runPlaceLookups({
        bosses,
        fetchFn,
        clock,
        ...(options.lookupTimeoutMs === undefined ? {} : { timeoutMs: options.lookupTimeoutMs }),
        onPlace: (done, total) => {
          if (sinceBuild !== buildCount) return;
          placeStatus = { done, total, notFound: 0 };
          showPlaceProgress(); // U5 (PD5): only the header text changes, so focus stays put
        },
      });
      if (sinceBuild !== buildCount || lastInput === undefined) return;
      placeStatus = { done: bosses.length, total: bosses.length, notFound: run.notFound };
      if (run.found.length === 0) return;
      const savedAt = new Date(clock.now()).toISOString();
      store.addPlaces(run.found.map((place) => ({ ...place, savedAt })));
      const write = await store.save();
      if (write.notice !== undefined && !notices.includes(write.notice)) {
        notices.push(write.notice);
        fileNotice.textContent = notices.join(' ');
      }
      if (sinceBuild !== buildCount || lastInput === undefined) return;
      const placed = applyPlaces(outcomes, store.places());
      lastInput = { ...lastInput, outcomes: placed, facts: factsOf(placed) };
      // The one rebuild: ticks kept, stops whose id is unchanged keep their open state.
      setState('route-shown');
      replanAndDraw(true);
      showCounts(failed);
    } finally {
      if (state === 'finding-places' && sinceBuild === buildCount) {
        setState('route-shown');
        draw(); // U5 (PD5): no place found to rebuild with; drawn once with the finished status
      }
    }
  }

  /** Shows the sheet for a gear set and runs its lookups; shared by the JSON and link (PD8). */
  async function buildFrom(gearSet: GearSet): Promise<void> {
    character.textContent = characterLineText(gearSet.character);
    counts.textContent = '';
    failure.textContent = '';
    hideBanner();
    currentGear = gearSet;
    sheet.show(gearSet, gearSet.slots.length);
    await lookupAndRoute(gearSet, false);
  }

  async function build(): Promise<void> {
    setState('reading');
    message.textContent = '';
    const read = readGearSet(input.value);
    if (!read.ok) {
      message.textContent = read.problem; // BR1.6: text kept, route area unchanged
      setState('ready');
      return;
    }
    const { gearSet } = read;
    if (read.notice !== undefined) message.textContent = read.notice;
    await buildFrom(gearSet);
  }

  /** U2 (L9, PD8): Build route from these runs the same path as a pasted gear set. */
  function buildFromLink(gearSet: GearSet): void {
    if (isBusy() || requestState === 'waiting' || gearSet.slots.length === 0) return;
    running = buildFrom(gearSet).catch(() => {
      message.textContent = UNEXPECTED;
      setState(input.value.trim() === '' ? 'empty' : 'ready');
    });
  }

  button.addEventListener('click', () => {
    if (button.disabled) return;
    running = build().catch(() => {
      message.textContent = UNEXPECTED;
      setState('ready');
    });
  });

  function startRetry(): void {
    if (isBusy() || currentGear === undefined) return;
    const gearSet = currentGear;
    bannerText.textContent = 'Retrying...';
    message.textContent = '';
    running = lookupAndRoute(gearSet, true).catch(() => {
      message.textContent = UNEXPECTED;
      setState('route-shown');
    });
  }

  retryButton.addEventListener('click', () => {
    if (retryButton.disabled) return;
    startRetry();
  });

  // ---- U7: Build with Claude (functional-spec.md Workflows 1 to 4) ----

  /** R13: back to the plain route, planned again with the current ticks. */
  function leaveClaudeRoute(): void {
    routeShown = 'plain';
    claudeRoute = undefined;
    stopOpen.clear();
    replanAndDraw();
  }

  /** R2: builds the request and opens the ask-first box with its exact text; nothing is sent. */
  function onBuildWithClaude(): void {
    if (requestState !== 'idle' || isBusy() || routeShown !== 'plain') return;
    if (lastInput === undefined || lastRoute === undefined || lastRoute.stops.length === 0) return;
    claudeMessage = undefined;
    const request = buildClaudeRequest({
      route: lastRoute,
      gearSlots: lastInput.gearSet.slots,
      facts: lastInput.facts,
    });
    const checked = checkClaudeRequest(request);
    if (!checked.ok) {
      claudeMessage = { line: claudeProblemLine(checked.problem), problems: [] };
      updateClaudeBar();
      return;
    }
    shownRequest = request;
    requestState = 'asking-permission';
    updateClaudeBar();
    claudeBar?.openDialog(CLAUDE_INSTRUCTION, claudeRequestText(request));
  }

  function onCancelDialog(): void {
    if (requestState !== 'asking-permission') return;
    claudeBar?.closeDialog();
    shownRequest = undefined;
    requestState = 'idle';
    updateClaudeBar();
  }

  /** R15: the snapshot is taken here; the request sent is the one shown. */
  function onSend(): void {
    if (requestState !== 'asking-permission' || shownRequest === undefined) return;
    if (lastInput === undefined || lastRoute === undefined) return;
    claudeBar?.closeDialog();
    const snapshot: ClaudeSnapshot = {
      request: shownRequest,
      plainRoute: lastRoute,
      gearSlots: lastInput.gearSet.slots,
    };
    shownRequest = undefined;
    requestState = 'waiting';
    setState(state); // R5: Build route and Build with Claude are off while waiting
    const sentAtBuild = buildCount;
    const call = sendClaudeRequest(fetchFn, snapshot.request, clock);
    claudeCall = call;
    claudeRunning = call.result.then(
      (reply) => onClaudeReply(reply, snapshot, sentAtBuild),
      () => onClaudeReply({ kind: 'unreachable' }, snapshot, sentAtBuild),
    );
  }

  /** R6: Cancel stops waiting and closes the request, so the program stops Claude Code. */
  function onCancelWaiting(): void {
    claudeCall?.cancel();
  }

  function failureOf(reply: ClaudeReply): ClaudeMessage {
    switch (reply.kind) {
      case 'problem':
        return { line: claudeProblemLine(reply.problem), problems: [] };
      case 'timeout':
        return { line: CLAUDE_TIMEOUT_LINE, problems: [] };
      case 'cancelled':
        return { line: CLAUDE_CANCELLED_LINE, problems: [] };
      case 'unreachable':
        return { line: PROGRAM_UNREACHABLE_LINE, problems: [] };
      case 'failed':
        return {
          line: `Claude Code could not be asked: the program answered with status ${reply.status}.`,
          problems: [],
        };
      default:
        return { line: CLAUDE_UNUSABLE_LINE, problems: [] };
    }
  }

  /** R7 to R12: a passing route replaces the plain one; any failure leaves it as it was. */
  function onClaudeReply(reply: ClaudeReply, snapshot: ClaudeSnapshot, sentAtBuild: number): void {
    claudeCall = undefined;
    requestState = 'idle';
    if (sentAtBuild !== buildCount) {
      claudeMessage = { line: CLAUDE_STALE_LINE, problems: [] };
    } else if (reply.kind !== 'answer') {
      claudeMessage = failureOf(reply);
    } else {
      const read = readClaudeEnvelope(reply.answerText);
      const built = read.ok
        ? buildClaudeRoute({ envelope: read.envelope, snapshot, owned: ownedInGear() })
        : read;
      if (!built.ok) {
        claudeMessage = { line: CLAUDE_UNUSABLE_LINE, problems: built.problems.slice(0, 5) };
      } else {
        claudeMessage = undefined;
        routeShown = 'claude';
        claudeRoute = built.route;
        lastRoute = built.route;
        stopOpen.clear();
      }
    }
    setState(state);
    draw();
  }

  if (claudeBarEl !== null && claudeDialogEl !== null) {
    claudeBar = createClaudeBar(doc, claudeBarEl, claudeDialogEl, {
      build: onBuildWithClaude,
      send: onSend,
      cancelDialog: onCancelDialog,
      cancelWaiting: onCancelWaiting,
      back: () => {
        if (routeShown !== 'claude') return;
        claudeMessage = undefined;
        leaveClaudeRoute();
      },
    });
    updateClaudeBar();
  }
  // R16, PD1: asked once at page load, in parallel with the other reads; nothing waits on it.
  const claudeKnown: Promise<void> =
    claudeBar === undefined
      ? Promise.resolve()
      : askClaudeAvailable(fetchFn, clock).then((available) => {
          claudeAvailable = available;
          updateClaudeBar();
        });

  return {
    getState: () => state,
    whenIdle: () => running,
    whenTicksRead: () => ticksRead,
    whenSaved: () => ticks.whenSaved(),
    whenClaudeKnown: () => claudeKnown,
    whenClaudeIdle: () => claudeRunning,
    getRouteShown: () => routeShown,
    whenLinkRead: () => linkImporter?.whenRead() ?? Promise.resolve(),
    whenForgotten: () => forgetRun,
    getPlaceStatus: () => ({ ...placeStatus }),
  };
}
