// U7 ClaudeBar and AskFirstBox (frontend-components.md; R1, R2, R5, R12, R14; NFR8.1): draws one
// line above the stops (the button or a note, the waiting line with Cancel, a message with up to
// five problems, or "Route from Claude Code" with Back) and the ask-first dialog with the exact
// request text. It keeps no page state; clicks go out as events.
// Every text goes in through textContent (the `el` helper); nothing is placed as page code.

import { el } from './dom.js';

export const BUILD_WITH_CLAUDE_LABEL = 'Build with Claude';
export const NOT_INSTALLED_NOTE =
  'Claude Code is not installed. See the how-to. Reload the page after installing.';
export const NOTHING_TO_ORDER_NOTE = 'Nothing to order';
export const NO_ROUTE_NOTE = 'Build a route first to order it with Claude.';
export const WAITING_TEXT = 'Asking Claude… (up to 2 minutes)';
export const CLAUDE_ROUTE_TEXT = 'Route from Claude Code';
export const BACK_LABEL = 'Back to plain route';
export const ASK_FIRST_TITLE = 'This will be sent to Claude Code:';
export const SEND_LABEL = 'Send to Claude';
export const CANCEL_LABEL = 'Cancel';
/** At most this many problems are listed under a failure line (R12). */
export const MAX_LISTED_PROBLEMS = 5;

export type ClaudeBarView =
  | { kind: 'hidden' }
  | { kind: 'note'; text: string }
  | { kind: 'button'; disabled: boolean }
  | { kind: 'waiting' }
  | { kind: 'claude-route' };

export interface ClaudeMessage {
  line: string;
  problems: readonly string[];
}

export interface ClaudeBarEvents {
  build(): void;
  send(): void;
  cancelDialog(): void;
  cancelWaiting(): void;
  back(): void;
}

export interface ClaudeBar {
  render(view: ClaudeBarView, message?: ClaudeMessage): void;
  /** Opens the ask-first box with the fixed instruction and the exact data text (NFR3.2). */
  openDialog(instruction: string, dataText: string): void;
  closeDialog(): void;
}

function button(doc: Document, className: string, label: string, onClick: () => void) {
  const node = el(doc, 'button', className, label) as HTMLButtonElement;
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

export function createClaudeBar(
  doc: Document,
  bar: HTMLElement,
  dialog: HTMLDialogElement,
  events: ClaudeBarEvents,
): ClaudeBar {
  // Escape closes the box like Cancel (the browser's own close is replaced by ours).
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    events.cancelDialog();
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      events.cancelDialog();
    }
  });

  function render(view: ClaudeBarView, message?: ClaudeMessage): void {
    const nodes: HTMLElement[] = [];
    const line = el(doc, 'div', 'claude-line');
    switch (view.kind) {
      case 'note':
        line.appendChild(el(doc, 'span', 'claude-note', view.text));
        break;
      case 'button': {
        const b = button(doc, 'claude-build', BUILD_WITH_CLAUDE_LABEL, () => events.build());
        b.disabled = view.disabled;
        line.appendChild(b);
        break;
      }
      case 'waiting':
        line.append(
          el(doc, 'span', 'claude-waiting', WAITING_TEXT),
          button(doc, 'claude-cancel', CANCEL_LABEL, () => events.cancelWaiting()),
        );
        break;
      case 'claude-route':
        line.append(
          el(doc, 'span', 'claude-route-line', CLAUDE_ROUTE_TEXT),
          button(doc, 'claude-back', BACK_LABEL, () => events.back()),
        );
        break;
      default:
        break;
    }
    if (line.childNodes.length > 0) nodes.push(line);
    if (message !== undefined) {
      const box = el(doc, 'div', 'claude-message');
      box.setAttribute('role', 'alert');
      box.appendChild(el(doc, 'p', 'claude-message-line', message.line));
      if (message.problems.length > 0) {
        const list = el(doc, 'ul', 'claude-problems');
        for (const problem of message.problems.slice(0, MAX_LISTED_PROBLEMS)) {
          list.appendChild(el(doc, 'li', 'claude-problem', problem));
        }
        box.appendChild(list);
      }
      nodes.push(box);
    }
    bar.replaceChildren(...nodes);
    bar.hidden = nodes.length === 0;
  }

  function openDialog(instruction: string, dataText: string): void {
    dialog.replaceChildren(
      el(doc, 'h3', 'claude-dialog-title', ASK_FIRST_TITLE),
      el(doc, 'p', 'claude-dialog-label', 'Instruction written by this app:'),
      el(doc, 'pre', 'claude-dialog-text claude-instruction', instruction),
      el(doc, 'p', 'claude-dialog-label', 'Your route data:'),
      el(doc, 'pre', 'claude-dialog-text claude-data', dataText),
      (() => {
        const actions = el(doc, 'div', 'claude-dialog-actions');
        actions.append(
          button(doc, 'claude-send', SEND_LABEL, () => events.send()),
          button(doc, 'claude-dialog-cancel', CANCEL_LABEL, () => events.cancelDialog()),
        );
        return actions;
      })(),
    );
    if (typeof dialog.showModal === 'function') {
      try {
        dialog.showModal();
        return;
      } catch {
        // already open or not attached: fall back to the open attribute
      }
    }
    dialog.setAttribute('open', '');
  }

  function closeDialog(): void {
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    dialog.removeAttribute('open');
    dialog.replaceChildren();
  }

  return { render, openDialog, closeDialog };
}
