import { describe, expect, it } from 'vitest';
import { EMPTY_PROBLEM, readGearSet, UNREADABLE_PROBLEM } from '../../src/shared/gearImporter.js';

function make(items: unknown[], player: Record<string, unknown> = {}): string {
  return JSON.stringify({ player: { ...player, equipment: { items } } });
}

describe('U2 GearImporter', () => {
  it('says the gear set holds no items for an empty list (AC1.2.2)', () => {
    expect(readGearSet(make([]))).toEqual({ ok: false, problem: EMPTY_PROBLEM });
  });

  it('skips entries with no id, names them by place and uses the rest (AC1.2.3)', () => {
    const result = readGearSet(make([{ id: 1 }, { id: 2 }, {}, { id: 4 }]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gearSet.slots.map((s) => s.itemId)).toEqual([1, 2, 4]);
    expect(result.notice).toContain('entry 3');
    expect(result.notice).toContain('1 entry has');
  });

  it('gives the skipped-entries message when every entry lacks an id', () => {
    const result = readGearSet(make([{}, { enchant: 5 }]));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problem).not.toBe(EMPTY_PROBLEM);
    expect(result.problem).toContain('entry 1, entry 2');
  });

  it('says what was expected and where when the text is not JSON (AC1.2.1)', () => {
    const result = readGearSet('hello');
    expect(result).toEqual({ ok: false, problem: UNREADABLE_PROBLEM });
    expect(UNREADABLE_PROBLEM).toContain('player > equipment > items');
  });

  it('refuses JSON without the items list', () => {
    expect(readGearSet('{"player":{}}').ok).toBe(false);
  });

  it('ignores enchants and keeps duplicate ids as two slots (AC1.1.3, AC1.1.4)', () => {
    const result = readGearSet(make([{ id: 7, enchant: 12345 }, { id: 7 }]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gearSet.slots).toHaveLength(2);
    expect(JSON.stringify(result.gearSet)).not.toContain('12345');
    expect(result.notice).toBeUndefined();
  });

  it('keeps the place number of each slot, even after a skipped entry', () => {
    const result = readGearSet(make([{}, { id: 9 }]));
    expect(result.ok && result.gearSet.slots[0]?.slotPosition).toBe('Slot 2');
  });

  it('reads race, class and profession when all are present, some or none (AC1.1.2)', () => {
    const all = readGearSet(
      make([{ id: 1 }], { race: 'RaceOrc', class: 'ClassWarrior', profession1: 'Mining' }),
    );
    expect(all.ok && all.gearSet.character).toEqual({
      race: 'Orc',
      className: 'Warrior',
      firstProfession: 'Mining',
    });
    const some = readGearSet(make([{ id: 1 }], { profession1: 'Mining' }));
    expect(some.ok && some.gearSet.character).toEqual({ firstProfession: 'Mining' });
    const none = readGearSet(make([{ id: 1 }]));
    expect(none.ok && none.gearSet.character).toBeUndefined();
  });
});
