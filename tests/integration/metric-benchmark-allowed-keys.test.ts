/**
 * auxiliaryInputConfig (site metrics) and coachingNote (site benchmarks) pass the
 * request schema and reach the database. Both routes are site admin only.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { MetricService } from '../../packages/api/services/metric-service';
import {
  insertSiteBenchmarkSchema,
  insertSiteMetricSchema,
  siteBenchmarks,
  siteMetrics,
  updateSiteBenchmarkSchema,
  updateSiteMetricSchema,
  users,
} from '@shared/schema';

const code = `ALLOWKEY_${Date.now()}`;
const config = {
  label: 'Reps', unit: 'reps', required: true, computeFormula: 'load * (1 + reps / 30)',
  primaryInputLabel: 'Weight', primaryInputUnit: 'lbs', validationMin: 1, validationMax: 20,
};
let adminId: string;

afterAll(async () => {
  await db.delete(siteBenchmarks).where(eq(siteBenchmarks.metricCode, code));
  await db.delete(siteMetrics).where(eq(siteMetrics.code, code));
  if (adminId) await db.delete(users).where(eq(users.id, adminId));
});

describe('allowed metric and benchmark keys', () => {
  it('stores auxiliaryInputConfig on create and update, and clears it with null', async () => {
    [{ id: adminId }] = await db.insert(users).values({
      username: code.toLowerCase(), password: 'x', firstName: 'A', lastName: 'B', fullName: 'A B', isSiteAdmin: true,
    }).returning({ id: users.id });

    const created = await storage.createSiteMetric(
      insertSiteMetricSchema.parse({ code, label: 'Allowed keys', auxiliaryInputConfig: config }), adminId);
    expect(created.auxiliaryInputConfig).toEqual(config);

    const next = { ...config, validationMax: 30 };
    const updated = await storage.updateSiteMetric(code, updateSiteMetricSchema.parse({ auxiliaryInputConfig: next }));
    expect(updated.auxiliaryInputConfig).toEqual(next);

    const cleared = await storage.updateSiteMetric(code, updateSiteMetricSchema.parse({ auxiliaryInputConfig: null }));
    expect(cleared.auxiliaryInputConfig).toBeNull();
  });

  it('rejects a malformed auxiliaryInputConfig and one on a derived metric', () => {
    expect(updateSiteMetricSchema.safeParse({ auxiliaryInputConfig: { label: 'Reps' } }).success).toBe(false);
    expect(insertSiteMetricSchema.safeParse({
      code, label: 'x', isDerived: true, formula: 'a / b',
      calculationConfig: { dateMatchStrategy: 'same_date', missingSourceBehavior: 'skip' },
      auxiliaryInputConfig: config,
    }).success).toBe(false);
  });

  it('refuses a paired-input config on a stored derived metric', async () => {
    await storage.updateSiteMetric(code, { isDerived: true, formula: 'a / b', calculationConfig: { dateMatchStrategy: 'same_date', missingSourceBehavior: 'skip' } });
    await expect(new MetricService().updateSiteMetric(code, { auxiliaryInputConfig: config }, adminId))
      .rejects.toThrow(/paired-input/);
    await storage.updateSiteMetric(code, { isDerived: false, formula: null, calculationConfig: null } as any);
  });

  it('stores coachingNote on create and update', async () => {
    const created = await storage.createSiteBenchmark(
      insertSiteBenchmarkSchema.parse({ metricCode: code, name: code, benchmarkValue: 1, coachingNote: 'Push' }), adminId);
    expect(created.coachingNote).toBe('Push');

    const updated = await storage.updateSiteBenchmark(created.id, updateSiteBenchmarkSchema.parse({ coachingNote: 'Hold' }));
    expect(updated.coachingNote).toBe('Hold');
    const cleared = await storage.updateSiteBenchmark(created.id, updateSiteBenchmarkSchema.parse({ coachingNote: null }));
    expect(cleared.coachingNote).toBeNull();
  });
});
