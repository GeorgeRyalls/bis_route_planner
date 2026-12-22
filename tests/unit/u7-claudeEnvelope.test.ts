import { describe, expect, it } from 'vitest';
import { readClaudeEnvelope } from '../../src/shared/claude/claudeEnvelope.js';
import { fencedAnswer, goodAnswer, goodEnvelope, proseAnswer } from '../fixtures/claude/answers.js';

const problemsOf = (text: string): string => {
  const result = readClaudeEnvelope(text);
  expect(result.ok).toBe(false);
  return result.ok ? '' : result.problems.join(' ');
};
const stop = {
  placeName: 'Deadmines',
  zone: 'Westfall',
  continent: 'EK',
  slotPositions: ['Slot 1'],
};

describe('U7 envelope reader (R7, R14, SD5)', () => {
  it('reads a plain JSON answer into the envelope', () => {
    const result = readClaudeEnvelope(goodAnswer);
    expect(result).toEqual({ ok: true, envelope: goodEnvelope });
  });

  it('allows one surrounding ```json fence, but not two or a fence inside text', () => {
    expect(readClaudeEnvelope(fencedAnswer)).toEqual({ ok: true, envelope: goodEnvelope });
    expect(readClaudeEnvelope('```\n' + goodAnswer + '\n```').ok).toBe(true);
    expect(problemsOf('```json\n```json\n' + goodAnswer + '\n```\n```')).toMatch(/JSON envelope/);
    expect(problemsOf('Route:\n' + fencedAnswer)).toMatch(/JSON envelope/);
  });

  it('refuses extra prose around the JSON', () => {
    expect(problemsOf(proseAnswer)).toMatch(/JSON envelope alone/);
    expect(problemsOf(goodAnswer + '\nHope this helps!')).toMatch(/JSON envelope alone/);
  });

  it('refuses wrong types and missing fields', () => {
    expect(problemsOf('[]')).toMatch(/not a JSON object/);
    expect(problemsOf('{"stops":{}}')).toMatch(/no stops list/);
    expect(problemsOf(JSON.stringify({ stops: [{ ...stop, zone: 5 }] }))).toMatch(
      /zone that is not text/,
    );
    expect(problemsOf(JSON.stringify({ stops: [{ ...stop, slotPositions: [] }] }))).toMatch(
      /slot positions/,
    );
    const missing: Record<string, unknown> = { ...stop };
    delete missing.continent;
    expect(problemsOf(JSON.stringify({ stops: [missing, 'x'] }))).toMatch(
      /missing continent.*Stop 2 is not an object/,
    );
  });

  it('refuses an unknown field in a stop and at the top', () => {
    expect(problemsOf(JSON.stringify({ stops: [{ ...stop, kind: 'raid' }] }))).toMatch(
      /not allowed: kind/,
    );
    expect(problemsOf(JSON.stringify({ stops: [stop], note: 'hi' }))).toMatch(/not allowed: note/);
  });

  it('refuses text over 100 characters and more than 100 stops', () => {
    const long = { ...stop, placeName: '<b>'.repeat(34) };
    expect(problemsOf(JSON.stringify({ stops: [long] }))).toMatch(/longer than 100/);
    expect(readClaudeEnvelope(JSON.stringify({ stops: Array(100).fill(stop) })).ok).toBe(true);
    expect(problemsOf(JSON.stringify({ stops: Array(101).fill(stop) }))).toMatch(
      /more than 100 stops/,
    );
  });
});
