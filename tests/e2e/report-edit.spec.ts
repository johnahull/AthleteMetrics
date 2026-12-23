import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';

/**
 * Editing a saved report: remove a benchmark after the report was generated.
 * Run locally (E2E suite baseline is red, #490).
 */
const BASE_URL = process.env.STAGING_URL || 'http://localhost:5000';
const unique = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

test('removes a benchmark from a saved report', async ({ page }) => {
  await loginAsDefaultUser(page);
  const post = async (path: string, data?: object) => {
    const res = await page.request.post(`${BASE_URL}${path}`, { data });
    expect(res.ok(), `${path}: ${res.status()}`).toBeTruthy();
    return res.json();
  };

  const org = await post('/api/organizations', { name: `E2E report edit ${unique()}`, allowCustomBenchmarks: true });
  await post(`/api/organizations/${org.id}/metrics/FLY10_TIME/enable`);
  const benchmark = (name: string, benchmarkValue: number) =>
    post(`/api/organizations/${org.id}/benchmarks/custom`, { name, metricCode: 'FLY10_TIME', benchmarkValue, comparisonOperator: 'lte' });
  const keep = await benchmark('Keep me', 1.1);
  const drop = await benchmark('Drop me', 1.2);
  const report = await post('/api/reports', {
    organizationId: org.id,
    name: 'Edit me',
    reportType: 'team',
    config: { timeframe: { type: 'preset', preset: 'all_time' }, metrics: ['FLY10_TIME'], benchmarks: { custom: [keep.id, drop.id] } },
  });

  await page.goto(`${BASE_URL}/reports/${report.id}`);
  await page.getByRole('button', { name: 'Edit report' }).click();
  await page.getByRole('button', { name: 'Selected only' }).click();
  await page.getByRole('checkbox', { name: 'Drop me' }).click();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(new RegExp(`/reports/${report.id}$`));

  const saved = await (await page.request.get(`${BASE_URL}/api/reports/${report.id}`)).json();
  expect(saved.config.benchmarks.custom).toEqual([keep.id]);
  await page.request.delete(`${BASE_URL}/api/reports/${report.id}`);
});
