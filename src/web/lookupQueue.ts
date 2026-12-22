// LookupQueue (PD1, PD3, BR1.6): at most 2 requests in flight, starts at least 200 ms apart,
// and a pause that holds back every new start. Time comes from an injected clock so tests can
// run it with a fake one.

export interface Clock {
  now(): number;
  /** Runs `fn` after `ms`; the returned function cancels it. */
  setTimer(fn: () => void, ms: number): () => void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    return () => clearTimeout(handle);
  },
};

export const MAX_IN_FLIGHT = 2;
export const START_SPACING_MS = 200;
/** A slow-down wait longer than this ends the item (BR1.6). */
export const MAX_PAUSE_MS = 60_000;

export interface LookupQueue {
  /** Starts `task` when a place is free and the spacing and pause allow; settles with its result. */
  run<T>(task: () => Promise<T>): Promise<T>;
  /** Holds back every new start until `ms` from now (never shortens an earlier pause). */
  pause(ms: number): void;
}

interface Waiting {
  start: () => void;
}

export function createLookupQueue(
  clock: Clock,
  maxInFlight: number = MAX_IN_FLIGHT,
  spacingMs: number = START_SPACING_MS,
): LookupQueue {
  const waiting: Waiting[] = [];
  let inFlight = 0;
  let nextStartAt = Number.NEGATIVE_INFINITY;
  let pausedUntil = Number.NEGATIVE_INFINITY;
  let cancelTimer: (() => void) | undefined;

  function pump(): void {
    if (cancelTimer !== undefined) return; // a timer will pump again
    while (waiting.length > 0 && inFlight < maxInFlight) {
      const now = clock.now();
      const wait = Math.max(nextStartAt, pausedUntil) - now;
      if (wait > 0) {
        cancelTimer = clock.setTimer(() => {
          cancelTimer = undefined;
          pump();
        }, wait);
        return;
      }
      nextStartAt = now + spacingMs;
      inFlight += 1;
      waiting.shift()?.start();
    }
  }

  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push({
          start: () => {
            let running: Promise<T>;
            try {
              running = task();
            } catch (error) {
              running = Promise.reject(error instanceof Error ? error : new Error(String(error)));
            }
            running.then(resolve, reject).finally(() => {
              inFlight -= 1;
              pump();
            });
          },
        });
        pump();
      });
    },
    pause(ms) {
      pausedUntil = Math.max(pausedUntil, clock.now() + ms);
    },
  };
}
