// GearImporter: reads pasted JSON text into a GearSet (BR1.2 to BR1.6).
// Pure code: no network, nothing saved.
//
// JSON keys come from the person's real example (feasibility-questions.md, Q1):
//   player.equipment.items[]   -> { id, enchant? }
//   player.race                -> "RaceHuman"      (shown as "Human")
//   player.class               -> "ClassPaladin"   (shown as "Paladin")
//   player.profession1         -> "Enchanting"     (the first profession)
// The example has no second-profession list, so only profession1 is read.

import type { CharacterInfo, GearSet, GearSlot } from './types.js';

export type ReadGearResult =
  | {
      ok: true;
      gearSet: GearSet;
      /** Says which entries were skipped, when any were. */ notice?: string;
    }
  | { ok: false; problem: string };

export const UNREADABLE_PROBLEM =
  'The gear set could not be read. Paste the full JSON that has player > equipment > items, each with an "id".';

export const EMPTY_PROBLEM = 'The gear set holds no items.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function plainText(value: unknown, prefix: string): string | undefined {
  if (typeof value !== 'string') return undefined;
  let text = value.trim();
  if (text.startsWith(prefix) && text.length > prefix.length) text = text.slice(prefix.length);
  return text.length > 0 ? text : undefined;
}

function readCharacter(player: Record<string, unknown>): CharacterInfo | undefined {
  const race = plainText(player.race, 'Race');
  const className = plainText(player.class, 'Class');
  const firstProfession = plainText(player.profession1, '');
  if (race === undefined && className === undefined && firstProfession === undefined) {
    return undefined;
  }
  const character: CharacterInfo = {};
  if (race !== undefined) character.race = race;
  if (className !== undefined) character.className = className;
  if (firstProfession !== undefined) character.firstProfession = firstProfession;
  return character;
}

/** Reads the pasted text. Never throws; an unusable text gives `ok: false` (BR1.6). */
export function readGearSet(text: string): ReadGearResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, problem: UNREADABLE_PROBLEM };
  }
  const player = isRecord(parsed) ? parsed.player : undefined;
  const equipment = isRecord(player) ? player.equipment : undefined;
  const items = isRecord(equipment) ? equipment.items : undefined;
  if (!isRecord(player) || !Array.isArray(items)) {
    return { ok: false, problem: UNREADABLE_PROBLEM };
  }

  if (items.length === 0) {
    return { ok: false, problem: EMPTY_PROBLEM };
  }

  const slots: GearSlot[] = [];
  const skippedNames: string[] = [];
  items.forEach((entry: unknown, index) => {
    const id = isRecord(entry) ? entry.id : undefined;
    if (typeof id !== 'number' || !Number.isInteger(id) || id < 1) {
      skippedNames.push(`entry ${index + 1}`);
      return;
    }
    // The enchant is deliberately not read (BR1.3).
    // The place in the list is the slot position number, as in the in-game order.
    slots.push({ slotKey: `slot-${index}`, slotPosition: `Slot ${index + 1}`, itemId: id });
  });

  if (slots.length === 0) {
    return {
      ok: false,
      problem: `None of the ${items.length} entries has an "id", so all were skipped (${skippedNames.join(', ')}).`,
    };
  }
  const gearSet: GearSet = { slots, skippedEntries: skippedNames.length };
  const character = readCharacter(player);
  if (character !== undefined) gearSet.character = character;
  const result: ReadGearResult = { ok: true, gearSet };
  if (skippedNames.length > 0) {
    result.notice = `${skippedNames.length} ${skippedNames.length === 1 ? 'entry has' : 'entries have'} no "id" and ${skippedNames.length === 1 ? 'was' : 'were'} skipped (${skippedNames.join(', ')}). The rest were used.`;
  }
  return result;
}
