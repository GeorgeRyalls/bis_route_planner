// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseItemAnswer } from '../../src/server/wowheadReader.js';
import { readGearSet } from '../../src/shared/gearImporter.js';
import type { GearSet, ItemFacts } from '../../src/shared/types.js';
import { createGearSheet, headerText } from '../../src/web/gearSheet.js';
import { createItemTooltip } from '../../src/web/itemTooltip.js';

const facts = parseItemAnswer(
  18723,
  readFileSync(join(process.cwd(), 'tests/fixtures/wowhead/item-18723-drop.json'), 'utf8'),
) as ItemFacts;

const sample = readFileSync(join(process.cwd(), 'tests/fixtures/gear/sample-gear.json'), 'utf8');

function gear(count: number, character?: GearSet['character']): GearSet {
  const slots = Array.from({ length: count }, (_, i) => ({
    slotKey: `slot-${i}`,
    slotPosition: `Slot ${i + 1}`,
    itemId: 100 + i,
  }));
  const set: GearSet = { slots, skippedEntries: 0 };
  if (character !== undefined) set.character = character;
  return set;
}

let container: HTMLElement;
function makeSheet() {
  const tooltip = createItemTooltip(document);
  return createGearSheet(document, container, tooltip);
}
const slot = (key: string) => container.querySelector(`[data-slot-key="${key}"]`) as HTMLElement;

beforeEach(() => {
  document.body.replaceChildren();
  container = document.createElement('div');
  document.body.appendChild(container);
});

describe('U2 GearSheet', () => {
  it('shows the empty prompt before any gear is read', () => {
    makeSheet().clear();
    expect(container.textContent).toBe('Paste a gear set');
  });

  it('places slots like the in-game sheet and an unknown position at the bottom (AC2.1.1)', () => {
    makeSheet().show(gear(19), 19);
    const order = [...container.querySelectorAll('.slot')].map(
      (n) => (n as HTMLElement).dataset.slotKey,
    );
    expect(order.slice(0, 3)).toEqual(['slot-0', 'slot-1', 'slot-2']);
    expect(order.slice(-2)).toEqual(['slot-17', 'slot-18']);
    expect(slot('slot-18').parentElement?.className).toContain('sheet-extra');
    expect(slot('slot-0').parentElement?.className).toContain('sheet-left');
    expect(slot('slot-14').parentElement?.className).toContain('sheet-bottom');
  });

  it('shows a grey placeholder while loading, then icon and quality-coloured name (AC2.1.2)', () => {
    const sheet = makeSheet();
    sheet.show(gear(2), 2);
    expect(slot('slot-0').classList.contains('loading')).toBe(true);
    expect(slot('slot-0').querySelector('.slot-icon.placeholder')).not.toBeNull();
    sheet.update('slot-0', facts);
    expect(slot('slot-0').classList.contains('loading')).toBe(false);
    expect(slot('slot-0').querySelector('img')?.getAttribute('src')).toBe(facts.iconUrl);
    expect(slot('slot-0').querySelector('.slot-name')?.textContent).toBe(facts.name);
    expect(slot('slot-0').querySelector('.slot-name')?.className).toContain(
      `quality-${facts.quality}`,
    );
  });

  it('shows the id with a placeholder icon when nothing was found (AC2.3.1)', () => {
    const sheet = makeSheet();
    sheet.show(gear(1), 1);
    sheet.update('slot-0', undefined);
    expect(slot('slot-0').textContent).toContain('Item 100');
    expect(slot('slot-0').querySelector('img')).toBeNull();
    expect(slot('slot-0').classList.contains('not-found')).toBe(true);
  });

  it('falls back to plain colour for an odd quality and a placeholder for an odd icon address', () => {
    const sheet = makeSheet();
    sheet.show(gear(1), 1);
    sheet.update('slot-0', {
      ...facts,
      quality: 'x" onclick="y',
      iconUrl: 'https://evil.example/a.jpg',
    });
    expect(slot('slot-0').querySelector('.slot-name')?.className).toBe('slot-name quality-common');
    expect(slot('slot-0').querySelector('img')).toBeNull();
    expect(slot('slot-0').querySelector('.slot-icon.placeholder')).not.toBeNull();
  });

  it('shows tags and symbols in a name literally (AC2.2.2)', () => {
    const sheet = makeSheet();
    sheet.show(gear(1), 1);
    sheet.update('slot-0', { ...facts, name: '<b>Edge</b> & "co"' });
    expect(slot('slot-0').querySelector('.slot-name')?.textContent).toBe('<b>Edge</b> & "co"');
    expect(slot('slot-0').querySelector('b')).toBeNull();
  });

  it('shows only the header parts that are present, and the owned count (AC1.1.2, AC2.1.3)', () => {
    const sheet = makeSheet();
    sheet.show(gear(1, { className: 'Mage', firstProfession: 'Mining' }), 14);
    expect(container.querySelector('.sheet-character')?.textContent).toBe('Mage - Mining');
    expect(container.querySelector('.sheet-owned')?.textContent).toBe('Owned 0/14');
    sheet.setOwned(3, 14);
    expect(container.querySelector('.sheet-owned')?.textContent).toBe('Owned 3/14');
    expect(headerText(undefined)).toBe('');
  });

  it('opens the tooltip when a slot is hovered', () => {
    const sheet = makeSheet();
    sheet.show(gear(1), 1);
    sheet.update('slot-0', facts);
    slot('slot-0').dispatchEvent(new MouseEvent('mouseenter'));
    expect(document.querySelector('.item-tooltip')?.textContent).toContain(facts.name);
  });

  it('draws the 17-item sample in under a second', () => {
    const read = readGearSet(sample);
    if (!read.ok) throw new Error('sample unreadable');
    const sheet = makeSheet();
    const started = performance.now();
    sheet.show(read.gearSet, 17);
    for (const s of read.gearSet.slots) sheet.update(s.slotKey, { ...facts, itemId: s.itemId });
    expect(performance.now() - started).toBeLessThan(1000);
    expect(container.querySelectorAll('.slot')).toHaveLength(17);
  });
});
