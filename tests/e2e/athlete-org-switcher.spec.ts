import { test, expect } from '@playwright/test';
import { createWorld, type World } from './helpers/world';
import { connect } from './helpers/organization';

/** The organization filter in an athlete's sidebar. Its options and labels are covered by OrgSwitcher.test.tsx. */
test.describe('Athlete organization filter', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  let world: World;
  test.beforeAll(async () => {
    world = await createWorld('Switcher');
    // One result the athlete entered without an organization
    const sql = connect();
    await sql`
      INSERT INTO measurements (user_id, submitted_by, is_verified, date, age, metric, value, units)
      VALUES (${world.users.athlete.id}, ${world.users.athlete.id}, false, CURRENT_DATE, 30, 'VERTICAL_JUMP', 21.5, 'in')`;
    await sql.end();
  });
  test.afterAll(async () => { await world?.remove(); });

  test('filters the measurements and keeps the choice after a reload', async ({ page }) => {
    await world.signIn(page, 'athlete');
    await page.goto('/my-measurements');
    const trigger = page.getByTestId('org-switcher-trigger');
    await expect(trigger).toContainText('All Organizations');
    const choose = async (option: string) => {
      await trigger.click();
      await page.getByTestId(option).click();
      await expect(page.getByTestId('org-switcher-content')).toBeHidden();
    };
    const own = page.locator('main').getByText('21.5');
    const club = page.locator('main').getByText(world.org.name);
    await expect(own.first()).toBeVisible();
    await expect(club.first()).toBeVisible();

    await choose(`org-option-${world.org.id}`);
    await expect(trigger).toContainText(world.org.name);
    await expect(own).toHaveCount(0);

    await choose('org-option-personal');
    await expect(own.first()).toBeVisible();
    await expect(club).toHaveCount(0);

    await page.reload();
    await expect(trigger).toContainText('Self-entered');
    await expect(own.first()).toBeVisible();
    await expect(club).toHaveCount(0);
  });
});
