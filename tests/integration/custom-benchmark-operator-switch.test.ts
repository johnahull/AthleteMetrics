/** A benchmark holds a single value or a range, never both: switching the operator clears the other one */
import { describe, it, expect, afterAll } from 'vitest';
import { storage } from '../../packages/api/storage';
import { purgeTestRows } from '../helpers/purge-test-rows';

describe('benchmark operator switch', () => {
  let orgId: string;
  let userId: string;

  afterAll(async () => {
    await purgeTestRows({ userIds: [userId], orgIds: [orgId] });
  });

  it('clears the single value when becoming a range, and the range when becoming a value', async () => {
    const org = await storage.createOrganization({ name: `Switch ${Date.now()}`, description: 'x' });
    orgId = org.id;
    const user = await storage.createUser({
      birthDate: '1990-01-01', username: `switch${Date.now()}`, password: 'TestPass123!',
      emails: [`switch${Date.now()}@test.com`], firstName: 'S', lastName: 'W',
    });
    userId = user.id;
    const bench = await storage.createCustomBenchmark({
      organizationId: orgId, createdBy: userId, name: 'Window', metricCode: 'DASH_40YD',
      comparisonOperator: 'lte', benchmarkValue: 5,
    } as any);

    const range = await storage.updateCustomBenchmark(orgId, bench.id, { comparisonOperator: 'range', minValue: 4, maxValue: 5 });
    expect(range.benchmarkValue).toBeNull();

    const single = await storage.updateCustomBenchmark(orgId, bench.id, { comparisonOperator: 'lte', benchmarkValue: 4.8 });
    expect([single.minValue, single.maxValue]).toEqual([null, null]);
  });

  it('does the same for a site benchmark', async () => {
    const bench = await storage.createSiteBenchmark({
      name: `Site window ${Date.now()}`, metricCode: 'DASH_40YD', comparisonOperator: 'lte', benchmarkValue: 5,
    } as any, userId);
    try {
      const range = await storage.updateSiteBenchmark(bench.id, { comparisonOperator: 'range', minValue: 4, maxValue: 5 });
      expect(range.benchmarkValue).toBeNull();

      const single = await storage.updateSiteBenchmark(bench.id, { comparisonOperator: 'lte', benchmarkValue: 4.8 });
      expect([single.minValue, single.maxValue]).toEqual([null, null]);
    } finally {
      await storage.deleteSiteBenchmark(bench.id);
    }
  });
});
