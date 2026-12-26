/**
 * Find the athlete memberships that accepting a parent invitation used to create (AM-FEAT-038) and, with --apply,
 * remove them. Such a parent signs in as an athlete of the organization instead of as a parent.
 *
 * A membership is removed only when all of this holds; every other membership of a parent account is listed as
 * skipped, with the reasons:
 *   - its role is athlete, and it was created in the same moment as the account accepted a parent invitation of that
 *     organization (an older or newer membership came from something else);
 *   - the account has an active link to a child (without one, send a new parent invitation first, then run again);
 *   - the account holds no athlete data: no row in any table that refers to it, apart from the account-level tables
 *     in ACCOUNT_COLUMNS, no athlete profile fields, and a birth date that shows an adult.
 *
 * Applying also signs the account out everywhere and writes one audit_logs row (user_role_changed, source
 * repair-parent-memberships).
 * It also lists verified accounts that hold a parent link for an address that is not one of theirs. These are never
 * changed: check each one by hand (the parent may have changed address, or the account may not be the parent's).
 * Output has no names or emails.
 *
 * Usage, after the code change is deployed:
 *   1. DATABASE_URL="..." npx tsx scripts/repair-parent-memberships.ts            # dry run (default)
 *   2. Save the output and review both lists.
 *   3. DATABASE_URL="..." npx tsx scripts/repair-parent-memberships.ts --apply
 * Running it again is safe. A repaired parent whose email is not verified must verify it before seeing the child.
 */

import { pathToFileURL } from 'url';
import { eq, sql } from 'drizzle-orm';
import { deleteUserSessions, revokeAfterWrite } from '../packages/api/lib/session-helpers';
import { db } from '../packages/api/db';
import { auditLogs, userOrganizations, users } from '../packages/shared/schema';
import { isMinorAge } from '../packages/shared/coppa-utils';

export interface ParentMembership {
  membershipId: string;
  userId: string;
  organizationId: string;
  createdAt: string;
  /** Why it stays; empty when it is to be removed */
  skip: string[];
}

type Executor = Pick<typeof db, 'execute' | 'select'>;

/** Columns that refer to a user but say nothing about athlete activity. Any other reference keeps the membership. */
const ACCOUNT_COLUMNS = [
  'user_organizations.user_id', 'session.user_id', 'invitations.accepted_by',
  'parent_athlete_links.parent_user_id', 'parent_link_requests.parent_user_id',
  'audit_logs.user_id', 'security_events.user_id', 'coppa_audit_log.actor_user_id',
  'email_verification_tokens.user_id', 'password_reset_tokens.user_id', 'account_linking_tokens.user_id',
  'api_tokens.user_id', 'notification_preferences.user_id', 'notification_history.user_id', 'push_subscriptions.user_id',
];

/** Every column that refers to a user: by foreign key, or by name (measurements and others have no foreign key). */
async function userColumns(executor: Executor): Promise<Array<{ table: string; column: string }>> {
  const rows = await executor.execute(sql`
    SELECT c.relname AS "table", a.attname AS "column"
    FROM pg_class c
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND (
      a.attname ~ '(^|_)(user_id|athlete_id|player_id|author_id|submitted_by|created_by)$'
      OR EXISTS (
        SELECT 1 FROM pg_constraint k
        WHERE k.contype = 'f' AND k.conrelid = c.oid AND k.confrelid = 'public.users'::regclass AND a.attnum = ANY(k.conkey)
      ))
    ORDER BY 1, 2`) as unknown as Array<{ table: string; column: string }>;
  return [...rows].filter((r) => !ACCOUNT_COLUMNS.includes(`${r.table}.${r.column}`));
}

async function dataReasons(executor: Executor, userId: string, columns: Array<{ table: string; column: string }>): Promise<string[]> {
  const reasons: string[] = [];
  const [user] = await executor.select().from(users).where(eq(users.id, userId));
  if (!user.birthDate) reasons.push('birth date is unknown, may be a minor');
  try {
    if (user.birthDate && isMinorAge(user.birthDate)) reasons.push('birth date of a minor');
  } catch {
    reasons.push('unreadable birth date, may be a minor');
  }
  if (user.sports?.length || user.positions?.length || user.school || user.graduationYear || user.height || user.weight || user.parentEmail) {
    reasons.push('athlete profile fields are filled');
  }
  const checks = columns.map(({ table, column }) => sql`
    SELECT ${`${table}.${column}`}::text AS name
    WHERE EXISTS (SELECT 1 FROM ${sql.identifier(table)} WHERE ${sql.identifier(column)}::text = ${userId})`);
  const found = await executor.execute(sql.join(checks, sql` UNION ALL `)) as unknown as Array<{ name: string }>;
  for (const { name } of found) reasons.push(`has data in ${name}`);
  return reasons;
}

/** Memberships of every account that is linked as a parent or accepted a parent invitation (optionally only one). */
export async function findParentMemberships(executor: Executor = db, membershipId?: string): Promise<ParentMembership[]> {
  const rows = await executor.execute(sql`
    SELECT m.id AS "membershipId", m.user_id AS "userId", m.organization_id AS "organizationId", m.role,
      m.created_at::text AS "createdAt",
      EXISTS (
        SELECT 1 FROM invitations i
        WHERE i.role = 'parent' AND i.accepted_by = m.user_id AND i.organization_id = m.organization_id
          -- The membership was written in the acceptance's transaction, which started just before accepted_at
          AND m.created_at BETWEEN i.accepted_at - interval '60 seconds' AND i.accepted_at + interval '5 seconds'
      ) AS "fromInvitation",
      EXISTS (SELECT 1 FROM parent_athlete_links l WHERE l.parent_user_id = m.user_id AND l.is_active) AS "hasLink"
    FROM user_organizations m
    WHERE (EXISTS (SELECT 1 FROM parent_athlete_links l WHERE l.parent_user_id = m.user_id)
        OR EXISTS (SELECT 1 FROM invitations i WHERE i.role = 'parent' AND i.accepted_by = m.user_id))
      ${membershipId ? sql`AND m.id = ${membershipId}` : sql``}
    ORDER BY m.created_at, m.id`) as unknown as Array<Omit<ParentMembership, 'skip'> & { role: string; fromInvitation: boolean; hasLink: boolean }>;

  const columns = rows.length > 0 ? await userColumns(executor) : [];
  const result: ParentMembership[] = [];
  for (const { role, fromInvitation, hasLink, ...membership } of rows) {
    const skip: string[] = [];
    if (role !== 'athlete') skip.push(`role is ${role}`);
    if (!fromInvitation) skip.push('not created by accepting a parent invitation');
    if (!hasLink) skip.push('no active link to a child');
    skip.push(...await dataReasons(executor, membership.userId, columns));
    result.push({ ...membership, skip });
  }
  return result;
}

/** Remove the listed memberships that have no skip reason, each checked again under a lock. Returns the number removed. */
export async function removeParentMemberships(memberships: ParentMembership[]): Promise<number> {
  let removed = 0;
  for (const m of memberships.filter((x) => x.skip.length === 0)) {
    const done = await db.transaction(async (tx) => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, m.userId)).for('update');
      const [current] = await findParentMemberships(tx, m.membershipId);
      if (!current || current.skip.length > 0) return false;
      await deleteUserSessions(m.userId, tx);
      await tx.delete(userOrganizations).where(eq(userOrganizations.id, m.membershipId));
      await tx.insert(auditLogs).values({
        userId: m.userId,
        action: 'user_role_changed', // one of the actions the audit_logs_action_valid constraint accepts
        resourceType: 'user',
        resourceId: m.userId,
        details: JSON.stringify({ source: 'repair-parent-memberships', organizationId: m.organizationId, removedRole: 'athlete', memberSince: m.createdAt }),
      });
      return true;
    });
    if (done) {
      // For a session saved between the first revoke and the commit
      await revokeAfterWrite(() => deleteUserSessions(m.userId));
      removed++;
      console.log(`[repair-parent-memberships] removed: user ${m.userId}, organization ${m.organizationId}`);
    } else {
      console.log(`[repair-parent-memberships] left alone, changed since the listing: user ${m.userId}, organization ${m.organizationId}`);
    }
  }
  return removed;
}

/** Links held by a verified account whose own addresses do not include the linked one. Listed only, never changed. */
export async function findForeignAddressLinks(): Promise<Array<{ linkId: string; userId: string; athleteId: string; isActive: boolean }>> {
  return [...await db.execute(sql`
    SELECT l.id AS "linkId", u.id AS "userId", l.athlete_user_id AS "athleteId", l.is_active AS "isActive"
    FROM parent_athlete_links l JOIN users u ON u.id = l.parent_user_id
    WHERE u.is_email_verified
      AND NOT EXISTS (SELECT 1 FROM unnest(u.emails) AS e WHERE lower(e) = lower(l.parent_email))
    ORDER BY l.id`) as unknown as Array<{ linkId: string; userId: string; athleteId: string; isActive: boolean }>];
}

async function main() {
  const apply = process.argv.includes('--apply');
  const memberships = await findParentMemberships();
  const row = (m: ParentMembership) => ({ user: m.userId, organization: m.organizationId, memberSince: m.createdAt });
  const toRemove = memberships.filter((m) => m.skip.length === 0);
  const skipped = memberships.filter((m) => m.skip.length > 0);

  console.log(`Parent accounts with a membership: ${new Set(memberships.map((m) => m.userId)).size}`);
  console.log(`Memberships to remove: ${toRemove.length}`);
  console.table(toRemove.map(row));
  console.log(`Memberships skipped: ${skipped.length}`);
  for (const m of skipped) console.log(`  user ${m.userId}, organization ${m.organizationId}: ${m.skip.join('; ')}`);

  const foreign = await findForeignAddressLinks();
  console.log(`Verified accounts holding a link for an address that is not theirs (listed only, check by hand): ${foreign.length}`);
  console.table(foreign);

  if (!apply) {
    console.log('Dry run: nothing changed. Re-run with --apply to remove the memberships and sign these accounts out.');
    return;
  }
  console.log(`Removed: ${await removeParentMemberships(memberships)} of ${toRemove.length}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(() => process.exit(0)).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
