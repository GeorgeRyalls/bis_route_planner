import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readGearSet, UNREADABLE_PROBLEM } from '../../src/shared/gearImporter.js';

const sample = readFileSync(new URL('../fixtures/gear/sample-gear.json', import.meta.url), 'utf8');

function make(items: unknown[], player: Record<string, unknown> = {}): string {
  return JSON.stringify({ player: { ...player, equipment: { items } } });
}

describe('GearImporter', () => {
  it('reads the sample gear set in order with race, class and first profession', () => {
    const result = readGearSet(sample);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gearSet.slots).toHaveLength(17);
    expect(result.gearSet.slots[0]).toEqual({
      slotKey: 'slot-0',
      slotPosition: 'Slot 1',
      itemId: 18490,
    });
    expect(result.gearSet.character).toEqual({
      race: 'Human',
      className: 'Paladin',
      firstProfession: 'Enchanting',
    });
    expect(result.gearSet.skippedEntries).toBe(0);
  });

  it('ignores enchants (BR1.3)', () => {
    const result = readGearSet(make([{ id: 5, enchant: 99 }]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gearSet.slots[0]).not.toHaveProperty('enchant');
    expect(JSON.stringify(result.gearSet)).not.toContain('99');
  });

  it('keeps entries with the same id as separate slots (BR1.4)', () => {
    const result = readGearSet(make([{ id: 7 }, { id: 8 }, { id: 7 }]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const keys = result.gearSet.slots.map((s) => s.slotKey);
    expect(keys).toEqual(['slot-0', 'slot-1', 'slot-2']);
    expect(result.gearSet.slots.filter((s) => s.itemId === 7)).toHaveLength(2);
  });

  it('skips entries with no usable id and counts them (BR1.5)', () => {
    const result = readGearSet(
      make([{ id: 4 }, {}, { id: 0 }, { id: 'x' }, { id: 2.5 }, null, { id: 9 }]),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gearSet.slots.map((s) => s.itemId)).toEqual([4, 9]);
    expect(result.gearSet.skippedEntries).toBe(5);
    // Position-based key survives the skipped entries.
    expect(result.gearSet.slots[1]?.slotKey).toBe('slot-6');
  });

  it('refuses text that is not JSON (BR1.6)', () => {
    const result = readGearSet('{ not json');
    expect(result).toEqual({ ok: false, problem: UNREADABLE_PROBLEM });
  });

  it('refuses JSON with no player.equipment.items list (BR1.6)', () => {
    expect(readGearSet('{"player":{"equipment":{}}}').ok).toBe(false);
    expect(readGearSet('{"player":{"equipment":{"items":"nope"}}}').ok).toBe(false);
    expect(readGearSet('[1,2]').ok).toBe(false);
    expect(readGearSet('null').ok).toBe(false);
  });

  it('refuses a list that gives no slots (BR1.6)', () => {
    expect(readGearSet(make([])).ok).toBe(false);
    expect(readGearSet(make([{}, { id: -3 }])).ok).toBe(false);
  });

  it('leaves the character out when race, class and profession are absent (BR1.2)', () => {
    const result = readGearSet(make([{ id: 3 }]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.gearSet.character).toBeUndefined();
  });

  it('shows only what is present in the character line', () => {
    const result = readGearSet(make([{ id: 3 }], { class: 'ClassMage' }));
    expect(result.ok && result.gearSet.character).toEqual({ className: 'Mage' });
  });
});
