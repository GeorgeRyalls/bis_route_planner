import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { searchFewestStops } from '../../src/shared/planner/stopSearch.js';
import { planRoute } from '../../src/shared/routePlanner.js';
import type { ItemSource } from '../../src/shared/types.js';
import { EK, fresh, slotsFor, src } from '../fixtures/planner/items.js';
import { randomItems, rng } from '../helpers/plannerGen.js';

// Limits come from the first measured run, with a margin of about 5 times.
// MEASURED (first run, all 203 shapes): worst branches 446, worst sets found 204, slowest 1 ms.
// Limits: 2,500 branches (5.6 times 446) and 1,000 sets (4.9 times 204). They are test limits,
// not code limits: the search itself stays exact with no size limit. Wall time is a warning.
export const BRANCH_LIMIT = 2_500;
export const SET_LIMIT = 1_000;
const WALL_WARN_MS = 1000;

type Item = { itemId: number; sources: ItemSource[] };

function place(i: number): ItemSource {
  return src('dungeon', `Dungeon ${String(i).padStart(2, '0')}`, {
    zone: `Zone ${i % 4}`,
    continent: i % 2 === 0 ? EK : 'Kalimdor',
    dropChance: (i * 7) % 50,
  });
}

/** 20 items, each with 6 distinct sources among 12 places, chosen from a seed. */
function sixOfTwelve(seed: number): Item[] {
  const rand = rng(seed);
  return Array.from({ length: 20 }, (_, i) => {
    const pool = Array.from({ length: 12 }, (_, p) => p);
    const picked: number[] = [];
    while (picked.length < 6) {
      const at = Math.floor(rand() * pool.length);
      picked.push(pool.splice(at, 1)[0] as number);
    }
    return { itemId: i + 1, sources: picked.map(place) };
  });
}

/** 20 items, item i in places i and i+1: a long chain. */
function chain(): Item[] {
  return Array.from({ length: 20 }, (_, i) => ({
    itemId: i + 1,
    sources: [place(i), place(i + 1)],
  }));
}

function measure(items: Item[]): { branches: number; sets: number; ms: number } {
  const started = performance.now();
  const result = searchFewestStops(items);
  return { branches: result.branches, sets: result.setsFound, ms: performance.now() - started };
}

describe('worst case (NFR1.1)', () => {
  it('stays under the branch and set limits on the fixed worst shapes and 200 seeded gear sets', () => {
    const shapes: Array<[string, Item[]]> = [
      ['20 items x 6 sources over 12 places (seed 1)', sixOfTwelve(1)],
      ['20 items x 6 sources over 12 places (seed 2)', sixOfTwelve(2)],
      ['20 items in 2 places each, chained', chain()],
    ];
    for (let seed = 1; seed <= 200; seed += 1) {
      shapes.push([`gear set ${seed}`, randomItems(seed, 12 + (seed % 9), 12, 4)]);
    }
    let worstBranches = 0;
    let worstSets = 0;
    let slowest = 0;
    for (const [name, items] of shapes) {
      const m = measure(items);
      worstBranches = Math.max(worstBranches, m.branches);
      worstSets = Math.max(worstSets, m.sets);
      slowest = Math.max(slowest, m.ms);
      expect(m.branches, `${name} branches`).toBeLessThanOrEqual(BRANCH_LIMIT);
      expect(m.sets, `${name} sets`).toBeLessThanOrEqual(SET_LIMIT);
      if (!name.startsWith('gear set'))
        console.info(`${name}: ${m.branches} branches, ${m.sets} sets`);
      if (m.ms > WALL_WARN_MS) console.warn(`WARNING: ${name} took ${Math.round(m.ms)} ms`);
    }
    console.info(
      `worst branches ${worstBranches}, worst sets ${worstSets}, slowest ${Math.round(slowest)} ms`,
    );
  });

  it('plans a full 20-slot gear set with every route rule in well under the limits', () => {
    const items = sixOfTwelve(3);
    const outcomes = items.map((i) => fresh(i.itemId, i.sources));
    const route = planRoute({
      gearSlots: slotsFor(items.map((i) => i.itemId)),
      outcomes,
      owned: { itemIds: [] },
    });
    expect(route.counts.inStops).toBe(20);
    expect(route.stops.length).toBeGreaterThan(0);
  });
});

describe('planner files (SD1)', () => {
  const dir = new URL('../../src/shared/planner/', import.meta.url);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ name: `planner/${f}`, text: readFileSync(new URL(f, dir), 'utf8') }));
  files.push({
    name: 'routePlanner.ts',
    text: readFileSync(new URL('../routePlanner.ts', dir), 'utf8'),
  });

  it('imports only types and each other', () => {
    expect(files.map((f) => f.name)).toEqual(
      expect.arrayContaining([
        'planner/classify.ts',
        'planner/stopSearch.ts',
        'planner/assign.ts',
        'planner/order.ts',
        'planner/owned.ts',
        'planner/checkRoute.ts',
      ]),
    );
    for (const file of files) {
      const specs = [...file.text.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
      for (const spec of specs) {
        expect(spec, `${file.name} imports ${spec}`).toMatch(
          /^(\.\.\/types\.js|\.\/types\.js|\.\/planner\/[a-zA-Z]+\.js|\.\/[a-zA-Z]+\.js)$/,
        );
      }
      expect(file.text, file.name).not.toMatch(
        /\bfetch\s*\(|\bdocument\.|['"]node:|Date\.now|Math\.random|new Date/,
      );
    }
  });
});

describe('plain text (SD2)', () => {
  it('carries names with tags and symbols through unchanged', () => {
    const odd = '<img src=x onerror=alert(1)> & "Boss" \\ ${x}';
    const route = planRoute({
      gearSlots: slotsFor([1, 2]),
      outcomes: [
        fresh(1, [
          src('dungeon', odd, { zone: '<b>Zone</b>', continent: EK, lockout: '<i>1h</i>' }),
        ]),
        fresh(2, [
          src('quest', odd, { zone: '<b>Zone</b>', continent: EK, prerequisite: '<script>' }),
        ]),
      ],
      owned: { itemIds: [] },
    });
    expect(route.stops).toHaveLength(1);
    expect(route.stops[0]).toMatchObject({
      placeName: odd,
      zone: '<b>Zone</b>',
      lockout: '<i>1h</i>',
    });
    expect(route.steps.find((s) => s.itemId === 2)?.prerequisite).toBe('<script>');
    expect(route.stops[0]?.stopId).toMatch(/^stop-[a-z0-9-]+$/);
  });
});
