import { describe, expect, it } from 'vitest';
import { DEFAULT_PORT, readPort } from '../../src/server/config.js';
import { formatLookupLine, logLookup } from '../../src/server/logger.js';
import type { LookupResult } from '../../src/server/logger.js';

describe('config', () => {
  it('uses the default port when PREBIS_PORT is not set', () => {
    expect(readPort({})).toEqual({ ok: true, port: DEFAULT_PORT });
    expect(readPort({ PREBIS_PORT: '  ' })).toEqual({ ok: true, port: DEFAULT_PORT });
  });

  it('uses PREBIS_PORT when it is a valid port', () => {
    expect(readPort({ PREBIS_PORT: '9000' })).toEqual({ ok: true, port: 9000 });
  });

  it('gives one plain line for an invalid value', () => {
    for (const bad of ['abc', '0', '70000', '12.5', '-1', '8080x']) {
      const result = readPort({ PREBIS_PORT: bad });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.message).toContain('PREBIS_PORT');
        expect(result.message).not.toContain('\n');
      }
    }
  });
});

describe('logger', () => {
  it('writes the plain line format for each result word (OD1)', () => {
    const words: LookupResult[] = [
      'ok',
      'not-found',
      'slow-down',
      'unreachable',
      'timeout',
      'refused',
      'error',
    ];
    for (const word of words) {
      expect(formatLookupLine(19019, word, 340)).toBe(`lookup 19019 ${word} 340ms`);
    }
  });

  it('adds a short reason after an error result and rounds the time', () => {
    expect(formatLookupLine(22691, 'timeout', 8000.4, 'stopped waiting for Wowhead')).toBe(
      'lookup 22691 timeout 8000ms stopped waiting for Wowhead',
    );
  });

  it('keeps the line to one short line with fixed fields only (OD2)', () => {
    const line = formatLookupLine('12\nINJECT', 'refused', -5, 'a\nb\r\n' + 'x'.repeat(500));
    expect(line).not.toMatch(/[\r\n]/);
    expect(line.startsWith('lookup 12?INJECT refused 0ms')).toBe(true);
    expect(line.length).toBeLessThan(200);
  });

  it('sends the line to the sink', () => {
    const lines: string[] = [];
    logLookup(5, 'ok', 12, undefined, (l) => lines.push(l));
    expect(lines).toEqual(['lookup 5 ok 12ms']);
  });
});
