import { expect, type Page } from '@playwright/test';
import bcrypt from 'bcrypt';
import { loginWithCredentials } from './auth';
import { connect, createOwnOrganization, deactivateOrganization } from './organization';

export type WorldRole = 'org_admin' | 'coach' | 'athlete';

export const WORLD_PASSWORD = 'WorldPass-4821!';
const PASSWORD = WORLD_PASSWORD;

/**
 * An organization of its own with a team, one account per role and some athletes on the team, written straight to the
 * database. Use it when a test needs a real role (in CI every E2E_*_USERNAME is the same site admin), or data that no
 * other spec changes. The onboarding tour, which would cover the page, counts as seen. Create it in beforeAll and call `remove` in afterAll.
 */
export async function createWorld(label: string, options: { athletes?: number; measurements?: boolean } = {}) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const org = await createOwnOrganization(`${label} ${tag}`);
  const password = await bcrypt.hash(PASSWORD, 4);
  const username = (who: string) => `e2e_${who}_${tag}`;
  const sql = connect();

  const addUser = async (who: string, role: WorldRole, firstName: string) => {
    const lastName = `W${tag}`;
    const [user] = await sql<Array<{ id: string }>>`
      INSERT INTO users (username, password, first_name, last_name, full_name, emails, birth_date, gender, has_completed_onboarding)
      VALUES (${username(who)}, ${password}, ${firstName}, ${lastName}, ${`${firstName} ${lastName}`},
              ${[`${username(who)}@example.com`]}, '1995-01-01', 'Female', true)
      RETURNING id`;
    await sql`INSERT INTO user_organizations (user_id, organization_id, role) VALUES (${user.id}, ${org.id}, ${role})`;
    return { id: user.id, name: `${firstName} ${lastName}`, username: username(who) };
  };

  try {
    const [team] = await sql<Array<{ id: string; name: string }>>`
      INSERT INTO teams (organization_id, name, level) VALUES (${org.id}, ${`Team ${tag}`}, 'HS') RETURNING id, name`;
    const users = {
      org_admin: await addUser('org_admin', 'org_admin', 'Olga'),
      coach: await addUser('coach', 'coach', 'Carl'),
      athlete: await addUser('athlete', 'athlete', 'Ada'),
    };
    // The athlete account is the first of `athletes`
    const athletes = [users.athlete];
    const names = ['Bea', 'Cleo', 'Dana', 'Eve', 'Fay', 'Gia'];
    for (let i = 1; i < (options.athletes ?? 2); i++) athletes.push(await addUser(`athlete${i}`, 'athlete', names[i - 1]));
    for (const { id } of athletes) await sql`INSERT INTO user_teams (user_id, team_id) VALUES (${id}, ${team.id})`;

    if (options.measurements !== false) {
      for (const [i, { id }] of athletes.entries()) {
        for (const [metric, value, step, units] of [['FLY10_TIME', 1.1, 0.02, 's'], ['VERTICAL_JUMP', 30, -1, 'in']] as const) {
          for (const [n, days] of [5, 40, 100].entries()) {
            await sql`
              INSERT INTO measurements (user_id, submitted_by, verified_by, is_verified, date, age, metric, value, units, organization_id, team_id, team_name_snapshot)
              VALUES (${id}, ${users.coach.id}, ${users.coach.id}, true, CURRENT_DATE - ${days}::int, 30, ${metric}, ${value + step * (n + i)}, ${units}, ${org.id}, ${team.id}, ${team.name})`;
          }
        }
      }
    }

    return {
      tag, org, team, users, athletes,
      signIn: (page: Page, role: WorldRole) => loginWithCredentials(page, users[role].username, PASSWORD),
      // Every account a world or its spec creates is named e2e_<who>_<tag>, also those outside the organization
      remove: async () => {
        await deactivateOrganization(org.id);
        const db = connect();
        try {
          await db`UPDATE users SET is_active = false WHERE username LIKE ${`e2e%${tag}`}`;
        } finally {
          await db.end();
        }
      },
    };
  } finally {
    await sql.end();
  }
}

export type World = Awaited<ReturnType<typeof createWorld>>;

/** Calls the API as the signed-in user of the page and fails with the server's answer when it refuses. */
export async function api<T = any>(page: Page, method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, data?: object): Promise<T> {
  const response = await page.request[method](path, data ? { data } : undefined);
  const text = await response.text();
  expect(response.ok(), `${method} ${path}: ${response.status()} ${text}`).toBeTruthy();
  return text ? JSON.parse(text) : undefined;
}
