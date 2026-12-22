// U7 ClaudeLocator (SD1, PD2, NFR8.2, R16): finds the stand-alone Claude Code program on PATH
// without running anything. Only `claude.exe` (Windows) or `claude` (elsewhere) is used: a
// `.cmd`, `.bat` or `.ps1` wrapper would need a shell, so it is never picked.

import { statSync } from 'node:fs';
import { join } from 'node:path';

export interface LocateOptions {
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  /** True when `path` is a file; tests may pass their own. */
  isFile?: (path: string) => boolean;
}

function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** PATH as Windows spells it (any case) or as other systems do. */
function pathValue(env: Record<string, string | undefined>, platform: NodeJS.Platform): string {
  if (platform !== 'win32') return env.PATH ?? '';
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  return key === undefined ? '' : (env[key] ?? '');
}

/** The first `claude.exe` (or `claude`) in the PATH folders, in order, or null. */
export function findClaude(options: LocateOptions = {}): string | null {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const isFile = options.isFile ?? fileExists;
  const name = platform === 'win32' ? 'claude.exe' : 'claude';
  const delimiter = platform === 'win32' ? ';' : ':';
  for (const raw of pathValue(env, platform).split(delimiter)) {
    const folder = raw.trim().replace(/^"(.*)"$/, '$1');
    if (folder === '') continue;
    const candidate = join(folder, name);
    if (isFile(candidate)) return candidate;
  }
  return null;
}
