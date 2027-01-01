import { test, expect } from '@playwright/test';
import { createWorld, type World } from './helpers/world';
import { connect, createOwnOrganization, deactivateOrganization } from './helpers/organization';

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

  test.describe('athlete in two organizations', () => {
    let second: { id: string; name: string };
    let definitionId: string;
    let achievement: string;
    test.beforeAll(async () => {
      achievement = `Second club badge ${world.tag}`;
      second = await createOwnOrganization(`Second ${world.tag}`);
      const sql = connect();
      const { athlete, coach } = world.users;
      await sql`INSERT INTO user_organizations (user_id, organization_id, role) VALUES (${athlete.id}, ${second.id}, 'athlete')`;
      await sql`
        INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id)
        VALUES (${athlete.id}, ${coach.id}, ${coach.id}, true, CURRENT_DATE, 30, 'VERTICAL_JUMP', 25.5, 'in', ${second.id})`;
      [{ id: definitionId }] = await sql<Array<{ id: string }>>`
        INSERT INTO achievement_definitions (code, name, category) VALUES (${`E2E_${world.tag}`}, ${achievement}, 'performance') RETURNING id`;
      await sql`INSERT INTO user_achievements (organization_id, user_id, achievement_id) VALUES (${second.id}, ${athlete.id}, ${definitionId})`;
      await sql.end();
    });
    test.afterAll(async () => {
      if (!second) return;
      const sql = connect();
      if (definitionId) {
        await sql`DELETE FROM user_achievements WHERE achievement_id = ${definitionId}`;
        await sql`DELETE FROM achievement_definitions WHERE id = ${definitionId}`;
      }
      await sql`DELETE FROM user_organizations WHERE organization_id = ${second.id}`;
      await sql.end();
      await deactivateOrganization(second.id);
    });

    test('the dashboard shows the achievements of the chosen organization, also after a reload', async ({ page }) => {
      await world.signIn(page, 'athlete');
      await page.goto('/my-dashboard');
      const trigger = page.getByTestId('org-switcher-trigger');
      const main = page.locator('main');
      const card = main.getByText(/^Achievements \(1\//);
      await expect(trigger).toContainText('All Organizations');
      await expect(main.getByText(/Choose an organization/)).toBeVisible();
      await expect(main.getByText(/^Achievements/)).toHaveCount(0);

      await trigger.click();
      await page.getByTestId(`org-option-${second.id}`).click();
      await expect(card).toBeVisible();
      await expect(main.getByText(`Contact ${second.name} to book`)).toBeVisible();

      await page.reload();
      await expect(trigger).toContainText(second.name);
      await expect(card).toBeVisible();
      await expect(main.getByText(/Choose an organization/)).toHaveCount(0);
    });
  });
});
