// U7 ClaudeRunner (SD2, SD3, SD5, SD6, NFR4.2, NFR8.2, NFR8.3, NFR8.5, NFR8.7, NFR10.2):
// runs Claude Code once, locked down, and gives back its answer text or a one-line problem.
//
// - A new empty folder in the system temp folder is the working folder; it is removed in every case.
// - The environment is a copy without the paid-API-key and provider switches.
// - The program is started directly with an argument list and no shell; the request goes in on its
//   input, never on the command line.
// - At most 256 KB of output is read. The run is stopped after 125 s, on abort, or when the answer
//   is too large: on Windows with `taskkill /T /F` (the whole tree), elsewhere by process group.
// - The program path is a parameter, so tests run small fake Node programs instead.

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const CLAUDE_RUN_LIMIT_MS = 125_000;
export const MAX_CLAUDE_OUTPUT_BYTES = 256 * 1024;
export const MAX_PROBLEM_TEXT = 300;
const MAX_ERROR_BYTES = 16 * 1024;

/** SD3: never passed to Claude Code, so it answers through the person's subscription sign-in. */
export const REMOVED_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
] as const;

export const TOO_LARGE_PROBLEM = "Claude's answer was too large.";
export const TIMEOUT_PROBLEM = 'Claude Code took too long.';
export const CANCELLED_PROBLEM = 'Cancelled.';
export const UNREADABLE_PROBLEM = "Claude Code's answer could not be read.";
export const NOT_STARTED_PROBLEM = 'Claude Code could not be started.';

/** SD2: the exact arguments. `--bare` is not used: it accepts only a paid API key. */
export function claudeArgs(systemPrompt: string): string[] {
  return [
    '-p',
    '--output-format',
    'json',
    '--tools',
    '',
    '--strict-mcp-config',
    '--setting-sources',
    'project',
    '--no-session-persistence',
    '--system-prompt',
    systemPrompt,
  ];
}

/** SD3: a copy of `env` without the paid-API-key and provider variables (any case on Windows). */
export function claudeEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const removed = new Set<string>(REMOVED_ENV);
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (!removed.has(key.toUpperCase())) out[key] = value;
  }
  return out;
}

/** The first non-empty line, cut to 300 characters (NFR8.5). */
export function oneLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  const trimmed = line.trim();
  return trimmed.length > MAX_PROBLEM_TEXT ? trimmed.slice(0, MAX_PROBLEM_TEXT) : trimmed;
}

export interface RunOptions {
  /** The program to start: `claude.exe` from the locator, or a test's `process.execPath`. */
  programPath: string;
  /** Arguments placed before Claude Code's own; tests use them to name a fake script. */
  programArgs?: readonly string[];
  systemPrompt: string;
  /** Written to the program's input (the checked, re-serialised request). */
  requestText: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxOutputBytes?: number;
  env?: Record<string, string | undefined>;
  /** Where the empty working folder is made; the system temp folder by default. */
  tempRoot?: string;
  platform?: NodeJS.Platform;
}

export type RunResult = { ok: true; resultText: string } | { ok: false; problem: string };

type Ending = 'exit' | 'timeout' | 'cancelled' | 'too-large' | 'spawn-error';

/** SD6: stops the program and every process it started. */
function stopTree(child: ChildProcess, platform: NodeJS.Platform): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (platform === 'win32') {
    const root = process.env.SystemRoot ?? process.env.SYSTEMROOT ?? 'C:\\Windows';
    const killer = spawn(
      join(root, 'System32', 'taskkill.exe'),
      ['/PID', String(pid), '/T', '/F'],
      {
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    killer.on('error', () => child.kill('SIGKILL'));
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL'); // the whole process group (the program was started detached)
  } catch {
    child.kill('SIGKILL');
  }
}

/** Reads Claude Code's JSON result: `result` text, or a problem for `is_error` or bad output. */
function readOutput(stdout: string): RunResult {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return { ok: false, problem: UNREADABLE_PROBLEM };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, problem: UNREADABLE_PROBLEM };
  }
  const d = data as Record<string, unknown>;
  if (d.is_error === true) {
    const text = typeof d.result === 'string' ? oneLine(d.result) : '';
    return { ok: false, problem: text === '' ? 'Claude Code reported an error.' : text };
  }
  if (typeof d.result !== 'string') return { ok: false, problem: UNREADABLE_PROBLEM };
  return { ok: true, resultText: d.result };
}

function errorText(stdout: string, stderr: string, code: number | null): string {
  try {
    const data = JSON.parse(stdout) as Record<string, unknown>;
    if (typeof data.result === 'string' && oneLine(data.result) !== '') return oneLine(data.result);
  } catch {
    // not JSON: use the error output instead
  }
  const fromError = oneLine(stderr);
  if (fromError !== '') return fromError;
  return `Claude Code stopped with exit code ${code ?? 'unknown'}.`;
}

/** Runs Claude Code once (R4). Never throws; always removes its working folder. */
export async function runClaude(options: RunOptions): Promise<RunResult> {
  const platform = options.platform ?? process.platform;
  const limit = options.maxOutputBytes ?? MAX_CLAUDE_OUTPUT_BYTES;
  if (options.signal?.aborted === true) return { ok: false, problem: CANCELLED_PROBLEM };

  let folder: string;
  try {
    folder = await mkdtemp(join(options.tempRoot ?? tmpdir(), 'prebis-claude-'));
  } catch {
    return { ok: false, problem: 'An empty working folder for Claude Code could not be made.' };
  }

  try {
    const outcome = await new Promise<{
      ending: Ending;
      code: number | null;
      stdout: string;
      stderr: string;
    }>((resolveRun) => {
      let child: ChildProcess;
      try {
        child = spawn(
          options.programPath,
          [...(options.programArgs ?? []), ...claudeArgs(options.systemPrompt)],
          {
            cwd: folder,
            env: claudeEnv(options.env ?? process.env),
            stdio: ['pipe', 'pipe', 'pipe'],
            shell: false,
            windowsHide: true,
            detached: platform !== 'win32',
          },
        );
      } catch {
        resolveRun({ ending: 'spawn-error', code: null, stdout: '', stderr: '' });
        return;
      }

      const out: Buffer[] = [];
      const err: Buffer[] = [];
      let outSize = 0;
      let errSize = 0;
      let ending: Ending | undefined;

      const stop = (why: Ending): void => {
        if (ending !== undefined) return;
        ending = why;
        stopTree(child, platform);
      };
      const timer = setTimeout(() => stop('timeout'), options.timeoutMs ?? CLAUDE_RUN_LIMIT_MS);
      const onAbort = (): void => stop('cancelled');
      options.signal?.addEventListener('abort', onAbort, { once: true });

      child.stdout?.on('data', (chunk: Buffer) => {
        if (ending !== undefined) return;
        outSize += chunk.length;
        if (outSize > limit) stop('too-large');
        else out.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (errSize >= MAX_ERROR_BYTES) return;
        errSize += chunk.length;
        err.push(chunk);
      });
      // The program may close its input early; that is not a failure of its own.
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(options.requestText, 'utf8');

      let settled = false;
      const finish = (code: number | null, spawnFailed: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', onAbort);
        resolveRun({
          ending: spawnFailed ? 'spawn-error' : (ending ?? 'exit'),
          code,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        });
      };
      child.on('error', () => finish(null, true));
      child.on('close', (code) => finish(code, false));
    });

    switch (outcome.ending) {
      case 'timeout':
        return { ok: false, problem: TIMEOUT_PROBLEM };
      case 'cancelled':
        return { ok: false, problem: CANCELLED_PROBLEM };
      case 'too-large':
        return { ok: false, problem: TOO_LARGE_PROBLEM };
      case 'spawn-error':
        return { ok: false, problem: NOT_STARTED_PROBLEM };
      default:
        if (outcome.code !== 0) {
          return { ok: false, problem: errorText(outcome.stdout, outcome.stderr, outcome.code) };
        }
        return readOutput(outcome.stdout);
    }
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      () => undefined,
    );
  }
}
