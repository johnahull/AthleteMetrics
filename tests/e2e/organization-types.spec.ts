import { test, expect } from '@playwright/test';
import { loginAsDefaultUser } from './helpers/auth';
import { connect, createOwnOrganization, deactivateOrganization } from './helpers/organization';
import { api } from './helpers/world';

/**
 * Organization types: the listing filter, changing the type on the settings page, and the metric
 * catalogue following the type. Type badges and labels are covered by the web unit tests.
 */

const TAG = Date.now().toString(36).toUpperCase();
const METRIC = `E2E_COLLEGE_${TAG}`;

test.describe('Organization types', () => {
  let org: { id: string; name: string };

  test.beforeAll(async () => {
    org = await createOwnOrganization(`Type Org ${TAG}`);
    const sql = connect();
    try {
      await sql`UPDATE organizations SET org_type = 'high_school' WHERE id = ${org.id}`;
      await sql`INSERT INTO site_metrics (code, label, category, unit, metric_type, available_org_types)
                VALUES (${METRIC}, ${`College only ${TAG}`}, 'strength', 'lbs', 'higher_is_better', ${['college']})`;
    } finally {
      await sql.end();
    }
  });

  test.afterAll(async () => {
    const sql = connect();
    try {
      await sql`DELETE FROM organization_metrics WHERE metric_code = ${METRIC}`;
      await sql`DELETE FROM site_metrics WHERE code = ${METRIC}`;
    } finally {
      await sql.end();
    }
    if (org) await deactivateOrganization(org.id);
  });

  test('site admin filters by type and changes an organization type', async ({ page }) => {
    await loginAsDefaultUser(page);
    const card = page.getByRole('heading', { name: org.name });
    const filterBy = async (label: string) => {
      await page.getByTestId('org-type-filter').click();
      await page.getByRole('option', { name: label }).click();
    };

    await page.goto('/organizations');
    await filterBy('High School Only');
    await expect(card).toBeVisible();
    await filterBy('College/University Only');
    await expect(card).toHaveCount(0);

    await page.goto(`/organizations/${org.id}/settings`);
    const selector = page.getByTestId('organization-type-selector');
    await expect(selector).toContainText('High School');
    await selector.click();
    await page.getByTestId('select-item-college').click();
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Settings updated', { exact: true })).toBeVisible();
    await page.reload();
    await expect(selector).toContainText('College/University');

    await page.goto('/organizations');
    await filterBy('College/University Only');
    await expect(card).toBeVisible();
  });

  test('a metric restricted to colleges is only offered to colleges', async ({ page }) => {
    await loginAsDefaultUser(page);
    const codes = async (type: string) =>
      (await api<Array<{ code: string }>>(page, 'get', `/api/site-metrics?orgType=${type}`)).map(metric => metric.code);

    expect(await codes('college')).toContain(METRIC);
    expect(await codes('high_school')).not.toContain(METRIC);
    // Unrestricted metrics stay available to every type
    expect(await codes('high_school')).toContain('FLY10_TIME');
  });
});
