/**
 * A join request can be linked only to an account without a sign-in (no password, Google or Apple id). A migrated database does
 * not allow such an account (migration 0074), so tests that link one run only on a database without that constraint, as in CI.
 */
import { sql } from 'drizzle-orm';
import { db } from '../../packages/api/db';

const found: any = await db.execute(sql`SELECT 1 FROM pg_constraint WHERE conname = 'users_must_have_auth_method'`);
export const allowsUnlinkedAccounts = (found.rows ?? found).length === 0;
