// The runner and locator against small fake Node programs. No test runs the real Claude Code.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { findClaude } from '../../src/server/claudeLocator.js';
import {
  CANCELLED_PROBLEM,
  NOT_STARTED_PROBLEM,
  REMOVED_ENV,
  TIMEOUT_PROBLEM,
  TOO_LARGE_PROBLEM,
  UNREADABLE_PROBLEM,
  claudeArgs,
  oneLine,
  runClaude,
} from '../../src/server/claudeRunner.js';
import type { RunOptions } from '../../src/server/claudeRunner.js';

const FAKE = fileURLToPath(new URL('../fixtures/claude/fake-claude.mjs', import.meta.url));
const PROMPT = 'Fixed instruction with "quotes" and\na second line';
const REQUEST = '{"version":1,"slots":[],"items":[],"plainStops":["Deadmines & <b>"]}';

const folders: string[] = [];
function tempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), 'prebis-u7-test-'));
  folders.push(folder);
  return folder;
}
afterEach(() => {
  for (const f of folders.splice(0)) rmSync(f, { recursive: true, force: true });
});

function run(mode: string, extra: Partial<RunOptions> = {}, more: string[] = []) {
  return runClaude({
    programPath: process.execPath,
    programArgs: [FAKE, mode, ...more],
    systemPrompt: PROMPT,
    requestText: REQUEST,
    tempRoot: tempFolder(),
    ...extra,
  });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function goneWithin(pids: number[], ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pids.every((p) => !alive(p))) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pids.every((p) => !alive(p));
}

describe('U7 runner: answers (SD5)', () => {
  it('gives back the result text of a good answer', async () => {
    expect(await run('good')).toEqual({ ok: true, resultText: '{"stops":[]}' });
  });

  it('gives the first line of an is_error answer', async () => {
    expect(await run('is-error')).toEqual({
      ok: false,
      problem: 'Not logged in. Please run /login',
    });
  });

  it('gives the first error line for a non-zero exit', async () => {
    expect(await run('exit')).toEqual({ ok: false, problem: 'Something broke in the fake' });
  });

  it('refuses output that is not JSON', async () => {
    expect(await run('garbage')).toEqual({ ok: false, problem: UNREADABLE_PROBLEM });
  });

  it('stops an answer over 256 KB', async () => {
    expect(await run('big')).toEqual({ ok: false, problem: TOO_LARGE_PROBLEM });
  });

  it('cuts a problem to one line of 300 characters, and reports a program that cannot start', async () => {
    expect(oneLine(`\n  ${'a'.repeat(400)}\nb`)).toHaveLength(300);
    const missing = await runClaude({
      programPath: join(tempFolder(), 'no-such-claude.exe'),
      systemPrompt: PROMPT,
      requestText: REQUEST,
      tempRoot: tempFolder(),
    });
    expect(missing).toEqual({ ok: false, problem: NOT_STARTED_PROBLEM });
  });
});

describe('U7 runner: stopping (SD6, NFR10.2)', () => {
  it('stops a hanging program and its child at the time-out, both gone within 2 seconds', async () => {
    const pidFile = join(tempFolder(), 'pids.json');
    const result = await run('hang', { timeoutMs: 1500 }, [pidFile]);
    expect(result).toEqual({ ok: false, problem: TIMEOUT_PROBLEM });
    const pids = JSON.parse(readFileSync(pidFile, 'utf8')) as { parent: number; child: number };
    expect(await goneWithin([pids.parent, pids.child], 2000)).toBe(true);
  }, 15_000);

  it('stops a hanging program and its child on abort, both gone within 2 seconds', async () => {
    const pidFile = join(tempFolder(), 'pids.json');
    const controller = new AbortController();
    const pending = run('hang', { signal: controller.signal }, [pidFile]);
    const end = Date.now() + 5000;
    while (!existsSync(pidFile) && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    const pids = JSON.parse(readFileSync(pidFile, 'utf8')) as { parent: number; child: number };
    expect(alive(pids.child)).toBe(true);
    const started = Date.now();
    controller.abort();
    expect(await pending).toEqual({ ok: false, problem: CANCELLED_PROBLEM });
    expect(await goneWithin([pids.parent, pids.child], 2000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000 + 1000);
  }, 15_000);

  it('does not start at all when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await run('good', { signal: controller.signal })).toEqual({
      ok: false,
      problem: CANCELLED_PROBLEM,
    });
  });
});

describe('U7 runner: what the program is given (SD2, SD3)', () => {
  it('passes the exact arguments, the request on input only, no API key variables, and an empty folder it then removes', async () => {
    const root = tempFolder();
    const env: Record<string, string | undefined> = { ...process.env, PREBIS_MARK: 'kept' };
    for (const name of REMOVED_ENV) env[name] = 'secret';
    env.anthropic_api_key = 'secret';
    const result = await run('echo', { env, tempRoot: root });
    if (!result.ok) throw new Error(result.problem);
    const seen = JSON.parse(result.resultText) as {
      args: string[];
      input: string;
      cwd: string;
      env: string[];
    };
    expect(seen.args).toEqual(claudeArgs(PROMPT));
    expect(seen.args).toEqual([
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
      PROMPT,
    ]);
    expect(seen.args.join(' ')).not.toContain('Deadmines');
    expect(seen.input).toBe(REQUEST);
    expect(seen.env).toContain('PREBIS_MARK');
    for (const name of REMOVED_ENV) {
      expect(seen.env.map((k) => k.toUpperCase())).not.toContain(name);
    }
    expect(seen.cwd.toLowerCase()).toContain(root.toLowerCase());
    expect(seen.cwd).toMatch(/prebis-claude-/);
    expect(readdirSync(root)).toEqual([]); // the working folder was removed
  });
});

describe('U7 locator (SD1)', () => {
  it('finds claude.exe in a PATH folder and never a .cmd wrapper', () => {
    const wrappers = tempFolder();
    const real = tempFolder();
    writeFileSync(join(wrappers, 'claude.cmd'), '@echo off');
    writeFileSync(join(wrappers, 'claude.ps1'), '');
    const env = { Path: `"${wrappers}";;${real}` };
    expect(findClaude({ env, platform: 'win32' })).toBeNull();
    writeFileSync(join(real, 'claude.exe'), '');
    expect(findClaude({ env, platform: 'win32' })).toBe(join(real, 'claude.exe'));
  });

  it('looks for plain "claude" elsewhere, in PATH order, without running anything', () => {
    const asked: string[] = [];
    const found = findClaude({
      env: { PATH: '/one:/two' },
      platform: 'linux',
      isFile: (p) => {
        asked.push(p);
        return p.includes('two');
      },
    });
    expect(asked).toEqual([join('/one', 'claude'), join('/two', 'claude')]);
    expect(found).toBe(join('/two', 'claude'));
    expect(findClaude({ env: {}, platform: 'win32' })).toBeNull();
  });
});
