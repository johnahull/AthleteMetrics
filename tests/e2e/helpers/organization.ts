import { test } from '@playwright/test';
import postgres from 'postgres';

/** A connection to the test database. Close it with `await sql.end()`. */
export const connect = () => {
  const url = process.env.DATABASE_URL!;
  return postgres(url, { max: 1, ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? false : 'require' });
};

/**
 * A new organization, so specs that run at the same time do not change each other's settings. Straight into the database:
 * the API allows 5 new organizations per 15 minutes, for the whole suite.
 */
export async function createOwnOrganization(name: string): Promise<{ id: string; name: string }> {
  test.skip(!process.env.DATABASE_URL, 'DATABASE_URL is required to create an organization');
  const sql = connect();
  try {
    const [org] = await sql<Array<{ id: string; name: string }>>`INSERT INTO organizations (name) VALUES (${name}) RETURNING id, name`;
    // The app gives a new organization every active metric
    await sql`INSERT INTO organization_metrics (organization_id, metric_code) SELECT ${org.id}, code FROM site_metrics WHERE is_active`;
    return org;
  } finally {
    await sql.end();
  }
}

export async function deactivateOrganization(id: string): Promise<void> {
  const sql = connect();
  try {
    await sql`UPDATE organizations SET is_active = false WHERE id = ${id}`;
  } finally {
    await sql.end();
  }
}
