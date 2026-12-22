// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseItemAnswer } from '../../src/server/wowheadReader.js';
import type { ItemFacts } from '../../src/shared/types.js';
import { createItemTooltip } from '../../src/web/itemTooltip.js';

const body = readFileSync(
  join(process.cwd(), 'tests/fixtures/wowhead/item-18723-drop.json'),
  'utf8',
);
const facts = parseItemAnswer(18723, body) as ItemFacts;

let target: HTMLElement;

beforeEach(() => {
  document.body.replaceChildren();
  target = document.createElement('div');
  document.body.appendChild(target);
});

describe('U2 ItemTooltip', () => {
  it('starts hidden and opens on mouse hover with name, quality and source (AC2.2.1)', () => {
    const tip = createItemTooltip(document);
    tip.bind(target, 18723, () => facts);
    expect(tip.element.hidden).toBe(true);
    target.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tip.element.hidden).toBe(false);
    expect(tip.element.textContent).toContain(facts.name);
    expect(tip.element.textContent).toContain('drop chance');
    expect(tip.element.querySelector('.tip-quality')?.textContent).toBe(facts.quality);
  });

  it('closes when the mouse leaves', () => {
    const tip = createItemTooltip(document);
    tip.bind(target, 1, () => facts);
    target.dispatchEvent(new MouseEvent('mouseenter'));
    target.dispatchEvent(new MouseEvent('mouseleave'));
    expect(tip.element.hidden).toBe(true);
  });

  it('is not opened by the keyboard (NFR12)', () => {
    const tip = createItemTooltip(document);
    tip.bind(target, 1, () => facts);
    target.dispatchEvent(new FocusEvent('focus'));
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(tip.element.hidden).toBe(true);
  });

  it('says no information was found when there is no result', () => {
    const tip = createItemTooltip(document);
    tip.bind(target, 555, () => undefined);
    target.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tip.element.textContent).toContain('Item 555');
    expect(tip.element.textContent).toContain('No information was found');
  });

  it('shows tags and symbols as plain text (AC2.2.2)', () => {
    const evil: ItemFacts = {
      ...facts,
      name: '<img src=x onerror=alert(1)>',
      detailsText: '<b>bold</b> & "quoted"',
    };
    const tip = createItemTooltip(document);
    tip.bind(target, 1, () => evil);
    target.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tip.element.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(tip.element.textContent).toContain('<b>bold</b> & "quoted"');
    expect(tip.element.querySelector('img')).toBeNull();
    expect(tip.element.querySelector('b')).toBeNull();
  });

  it('shows an unknown quality plainly and notes an item with no source', () => {
    const odd: ItemFacts = { ...facts, quality: 'mythic<script>', sources: [] };
    const tip = createItemTooltip(document);
    tip.bind(target, 1, () => odd);
    target.dispatchEvent(new MouseEvent('mouseenter'));
    expect(tip.element.querySelector('.tip-name')?.className).toBe('tip-name quality-common');
    expect(tip.element.textContent).toContain('No known source');
  });
});
