/**
 * The 10/5 backfill links a day's results only when there is no doubt which belong together, and writes nothing
 * without --apply.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, afterAll } from 'vitest';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import { inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { measurements } from '@shared/schema';
import { findHopGroups, linkHopSets } from '../../scripts/backfill-rsi105-sets';

const made: string[] = [];
const coach = `hopfill_coach_${crypto.randomUUID().slice(0, 8)}`;

/** One athlete-day with the given rows; returns the athlete and row ids */
async function day(rows: Array<[metric: string, extra?: Partial<typeof measurements.$inferInsert>]>) {
  const userId = crypto.randomUUID();
  const saved = await db.insert(measurements).values(rows.map(([metric, extra]) => ({
    userId, submittedBy: coach, date: '2026-03-10', age: 16, metric, value: '1', units: 'x', ...extra,
  }))).returning();
  const ids = saved.map((r) => r.id);
  made.push(...ids);
  return { userId, ids };
}
const runIds = async (ids: string[]) =>
  (await db.select().from(measurements).where(inArray(measurements.id, ids)))
    .map((r) => (r.calculationMetadata as { runId?: string } | null)?.runId ?? null);
const reasonFor = async (userId: string) => (await findHopGroups()).find((g) => g.userId === userId)?.reason;

afterAll(async () => {
  await db.delete(measurements).where(inArray(measurements.id, made));
});

describe('10/5 backfill script', () => {
  it('links one clear set and keeps existing metadata', async () => {
    const full = await day([['RSI_105', { value: '1.74' }], ['RSI_105_HEIGHT', { value: '15.4' }], ['RSI_105_GCT', { value: '0.22' }]]);
    const partial = await day([
      ['RSI_105', { calculationMetadata: { formula: 'keep', sourceValues: {}, calculatedAt: 'x' } }],
      ['RSI_105_GCT'],
    ]);
    await linkHopSets();
    const a = await runIds(full.ids);
    const b = await runIds(partial.ids);
    expect(new Set(a).size).toBe(1);
    expect(new Set(b).size).toBe(1);
    expect(a[0]).toBeTruthy();
    expect(a[0]).not.toBe(b[0]);
    const rows = await db.select().from(measurements).where(inArray(measurements.id, partial.ids));
    expect(rows.map((r) => (r.calculationMetadata as any).formula).sort()).toEqual(['keep', 'linked_backfill']);
  });

  it('leaves every doubtful group alone, with the reason', async () => {
    const cases = [
      [await day([['RSI_105', { value: '1.2' }], ['RSI_105_HEIGHT', { value: '17' }], ['RSI_105_GCT', { value: '0.2' }]]), 'values do not agree'],
      [await day([['RSI_105'], ['RSI_105'], ['RSI_105_HEIGHT']]), 'several RSI results'],
      [await day([['RSI_105'], ['RSI_105_HEIGHT'], ['RSI_105_HEIGHT']]), 'several heights'],
      [await day([['RSI_105'], ['RSI_105_GCT'], ['RSI_105_GCT']]), 'several contact times'],
      [await day([['RSI_105_HEIGHT'], ['RSI_105_GCT']]), 'no RSI'],
      [await day([['RSI_105'], ['RSI_105_HEIGHT', { submittedBy: 'someone-else' }]]), 'entered by different people'],
      [await day([['RSI_105', { calculationMetadata: { runId: 'old' } as any }], ['RSI_105_HEIGHT']]), 'some rows are already linked'],
    ] as const;
    for (const [d, reason] of cases) expect(await reasonFor(d.userId)).toBe(reason);
    await linkHopSets();
    for (const [d] of cases) expect((await runIds(d.ids)).filter((r) => r && r !== 'old')).toEqual([]);
  });

  it('does not link across days', async () => {
    const d = await day([['RSI_105'], ['RSI_105_HEIGHT', { date: '2026-03-11' }]]);
    await linkHopSets();
    expect(await runIds(d.ids)).toEqual([null, null]);
  });

  it('writes only with --apply', async () => {
    const d = await day([['RSI_105'], ['RSI_105_HEIGHT']]);
    const run = (...args: string[]) =>
      execFileSync('npx', ['tsx', 'scripts/backfill-rsi105-sets.ts', ...args], { encoding: 'utf8', env: process.env });
    const dry = run();
    expect(dry).toContain('Dry run');
    expect(dry).toContain(d.ids[0]);
    expect(await runIds(d.ids)).toEqual([null, null]);
    run('--apply');
    expect((await runIds(d.ids)).every(Boolean)).toBe(true);
    expect(await linkHopSets()).toEqual([]);
  }, 60_000);
});
