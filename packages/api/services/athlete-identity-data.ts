/**
 * Which accounts belong to one athlete (accountCluster), and the data about an athlete outside the session tables that no other
 * step of the COPPA deletion covers: identity, invitations, sign-in tokens, sprint profiles and public team links. The session
 * tables are in athlete-session-data.ts. storage.deleteAthlete uses the deletion part too.
 */

import { isDeepStrictEqual } from 'util';
import { and, eq, exists, getTableName, inArray, isNotNull, isNull, ne, notExists, notInArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { db } from '../db';
import { COPPA_ACTIONS } from '@shared/coppa-utils';
import { EVAL_REPORT_TYPE } from '@shared/eval-report-config';
import {
  accountLinkingTokens, apiTokens, auditLogs, coppaAuditLog, emailVerificationTokens, globalAthleteAuditLog, globalAthleteClaims, globalAthletes, invitations, measurements,
  parentAthleteLinks, parentLinkRequests, passwordResetTokens, reports, reportSnapshots, sprintFvProfiles, userGlobalAthleteLinks, userOrganizations, users,
} from '@shared/schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The password of an account that a privacy deletion emptied: no hash, so no login. It tells such an account from one that staff deleted. */
export const PRIVACY_DELETED_PASSWORD = '$2b$10$DELETED_COPPA_ACCOUNT_NO_LOGIN_POSSIBLE';

/** The audit records of two accounts becoming one, read as [account left behind, surviving account] */
const id = z.string().min(1);
const JOINS = {
  profile_merge: z.object({ sourceUserId: id, targetUserId: id }).transform((d) => [d.sourceUserId, d.targetUserId]),
  // Most approvals link no athlete
  membership_request_approved: z.object({ requesterId: id, linkedAthleteId: id.nullish() }).transform((d) => [d.linkedAthleteId, d.requesterId]),
  // scripts/merge-duplicate-users.ts
  user_deleted: z.object({ operation: z.literal('user_merged'), mergedFrom: id, mergedTo: id }).transform((d) => [d.mergedFrom, d.mergedTo]),
};

/** A person must look at the accounts first. The message names them, so it is for site admins only. */
export class AccountReviewError extends Error {}
const GUIDE = 'See "Privacy deletion of an athlete with several accounts" in docs/DEPLOYMENT.md.';

const readJoin = (row: { id: string; action: string; details: string | null }) => {
  try {
    return JOINS[row.action as keyof typeof JOINS].parse(JSON.parse(row.details ?? ''));
  } catch {
    throw new AccountReviewError(`The audit record ${row.id} of a merge cannot be read. ${GUIDE}`);
  }
};

/**
 * Every account of the athlete, in id order: a merge or a linked join request leaves the old account behind, with whatever it did not
 * move. The audit log is the only record of it, so code that joins two accounts must write one of JOINS in the same transaction.
 * An account that was permanently deleted is in the list as missing: not every table has a foreign key, so its data can still be there.
 */
export async function accountCluster(executor: Pick<typeof db, 'select'>, athleteId: string) {
  const found = new Set([athleteId]);
  const leftBehind = new Set<string>();
  for (const accountId of found) { // also visits what is added on the way
    const rows = await executor.select({ id: auditLogs.id, action: auditLogs.action, details: auditLogs.details }).from(auditLogs).where(and(
      inArray(auditLogs.action, Object.keys(JOINS)),
      or(eq(auditLogs.resourceId, accountId), sql`strpos(${auditLogs.details}, ${accountId}) > 0`),
      or(ne(auditLogs.action, 'user_deleted'), sql`strpos(${auditLogs.details}, '"operation":"user_merged"') > 0`), // the others are plain deletions
    ));
    for (const [from, to] of rows.map(readJoin)) {
      if (!from || !to || (from !== accountId && to !== accountId)) continue;
      found.add(from).add(to);
      leftBehind.add(from);
    }
  }
  const rows = await executor.select({
    id: users.id, firstName: users.firstName, lastName: users.lastName, fullName: users.fullName, birthDate: users.birthDate,
    isMinor: users.isMinor, isActive: users.isActive, deletedAt: users.deletedAt,
    coppaStatus: users.coppaStatus, parentEmail: users.parentEmail, isSiteAdmin: users.isSiteAdmin,
    staffRoles: sql<string[]>`ARRAY(SELECT DISTINCT uo.role FROM ${userOrganizations} uo WHERE uo.user_id = users.id AND uo.role <> 'athlete' ORDER BY 1)`,
    parentOf: sql<number>`(SELECT count(*)::int FROM ${parentAthleteLinks} pl WHERE pl.parent_user_id = users.id AND pl.is_active)`,
    alreadyDeleted: sql<boolean>`${users.deletedAt} IS NOT NULL AND ${users.password} IS NOT DISTINCT FROM ${PRIVACY_DELETED_PASSWORD}`,
  }).from(users).where(inArray(users.id, [...found]));
  const activeAgain = rows.find((account) => leftBehind.has(account.id) && account.isActive && !account.deletedAt);
  if (activeAgain) throw new AccountReviewError(`Account ${activeAgain.id} was merged into another account, but it is active again. ${GUIDE}`);
  const missingIds = [...found].filter((accountId) => !rows.some((row) => row.id === accountId));
  const cleared = missingIds.length === 0 ? [] : await executor.select({ id: coppaAuditLog.athleteUserId }).from(coppaAuditLog)
    .where(and(inArray(coppaAuditLog.athleteUserId, missingIds), eq(coppaAuditLog.action, COPPA_ACTIONS.DATA_DELETION_COMPLETED)));
  const missing = missingIds.map((accountId) => ({
    id: accountId, firstName: null, lastName: null, fullName: null, birthDate: null, isMinor: null, isActive: false, deletedAt: null,
    coppaStatus: null, parentEmail: null, isSiteAdmin: false, staffRoles: [], parentOf: 0,
    alreadyDeleted: cleared.some((entry) => entry.id === accountId), missing: true,
  }));
  return [...rows.map((row) => ({ ...row, missing: false })), ...missing].sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Why these joined accounts may not be one person, for site admins only. A join is made by hand, so it can be wrong. */
export function joinProblem(accounts: Awaited<ReturnType<typeof accountCluster>>): string | undefined {
  if (accounts.length < 2) return undefined;
  const other = accounts.find((account) => account.isSiteAdmin || account.staffRoles.length > 0 || account.parentOf > 0);
  return other && `Account ${other.id} is staff, a site admin or a parent, so it may not be the same person as the athlete. ${GUIDE}`;
}

/** The accounts that a new privacy request for this athlete covers, or why there can be none. The error is safe to show to the requester. */
export async function accountsForRequest(athleteId: string | null): Promise<
  { accounts: Awaited<ReturnType<typeof accountCluster>>; error?: undefined } | { error: string; statusCode: number }
> {
  try {
    const accounts = athleteId ? await accountCluster(db, athleteId) : [];
    if (!accounts.some((account) => account.id === athleteId && !account.missing)) return { error: 'Athlete not found', statusCode: 404 };
    if (accounts.every((account) => account.alreadyDeleted)) return { error: 'The data of this athlete has already been deleted.', statusCode: 404 };
    return { accounts };
  } catch (error) {
    if (!(error instanceof AccountReviewError)) throw error;
    console.error(`[COPPA] Request for athlete ${athleteId} needs a review:`, error.message);
    return { error: 'This account needs a review before the request can be made. Please contact support.', statusCode: 409 };
  }
}

/**
 * The global athletes that may describe this athlete, on any of the athlete's accounts: linked, made for them, or named on
 * their results (a profile merge drops the link of the merged profile, not its global athlete). Call it before the results and the link are deleted.
 * Not one of somebody else: made for another person's account, which is linked to it, while no own link was ever confirmed
 * (a sibling with the same address gets such a link). It must not carry the athlete's name: an earlier deletion can have rebuilt
 * it from the athlete, and created_by does not say so. An ordinary delete passes keepSameName: there, wiping another person who
 * has the same name is the worse mistake. Locks the global athletes, so a deletion at the same time has finished.
 */
export async function globalAthleteIdsOf(tx: Tx, athleteIds: string[], { keepSameName = false } = {}): Promise<string[]> {
  const linked = await tx.select({ id: userGlobalAthleteLinks.globalAthleteId }).from(userGlobalAthleteLinks).where(inArray(userGlobalAthleteLinks.userId, athleteIds));
  const made = await tx.select({ id: globalAthletes.id }).from(globalAthletes).where(inArray(globalAthletes.createdBy, athleteIds));
  const onResults = await tx.selectDistinct({ id: sql<string>`${measurements.globalAthleteId}` }).from(measurements)
    .where(and(inArray(measurements.userId, athleteIds), isNotNull(measurements.globalAthleteId)));
  const ids = [...new Set([...linked, ...made, ...onResults].map((row) => row.id))];
  if (ids.length === 0) return [];
  await tx.select({ id: globalAthletes.id }).from(globalAthletes).where(inArray(globalAthletes.id, ids)).orderBy(globalAthletes.id).for('update');
  const otherLink = alias(userGlobalAthleteLinks, 'other_link');
  const neverConfirmed = (link: typeof userGlobalAthleteLinks | typeof otherLink) => and(inArray(link.linkStatus, ['pending', 'rejected']), isNull(link.confirmedAt));
  const ofSomebodyElse = await tx.select({ id: globalAthletes.id }).from(userGlobalAthleteLinks)
    .innerJoin(globalAthletes, eq(globalAthletes.id, userGlobalAthleteLinks.globalAthleteId))
    .where(and(
      inArray(userGlobalAthleteLinks.userId, athleteIds), neverConfirmed(userGlobalAthleteLinks),
      notExists(tx.select({ id: otherLink.id }).from(otherLink)
        .where(and(eq(otherLink.globalAthleteId, globalAthletes.id), inArray(otherLink.userId, athleteIds), sql`NOT (${neverConfirmed(otherLink)})`))),
      or(isNull(globalAthletes.createdBy), notInArray(globalAthletes.createdBy, athleteIds)),
      keepSameName ? undefined : sql`NOT EXISTS (SELECT 1 FROM users a WHERE a.id IN ${athleteIds} AND a.full_name = ${globalAthletes.canonicalFullName})`,
      exists(tx.select({ id: otherLink.id }).from(otherLink).innerJoin(users, eq(users.id, otherLink.userId)).where(and(
        eq(otherLink.globalAthleteId, globalAthletes.id), notInArray(otherLink.userId, athleteIds), eq(otherLink.linkStatus, 'confirmed'), isNull(users.deletedAt),
      ))),
    ));
  const skip = new Set(ofSomebodyElse.map((row) => row.id));
  return ids.filter((id) => !skip.has(id));
}

/**
 * The individual reports of the athlete. The athlete is named only in the config: athleteId, or in older rows the only entry
 * of athleteIds (or only accounts of this athlete). Shares and public links cascade from reports.id.
 */
export const individualReportsOf = (athleteIds: string[]) => and(
  eq(reports.reportType, 'individual'),
  sql`(${reports.config}->>'athleteId' IN ${athleteIds} OR (${reports.config}->>'athleteId' IS NULL
    AND ${reports.config}->'athleteIds' <@ ${JSON.stringify(athleteIds)}::jsonb AND ${reports.config}->'athleteIds' <> '[]'::jsonb))`,
);

export const evalReportsOf = (athleteIds: string[]) => and(eq(reports.reportType, EVAL_REPORT_TYPE), sql`${reports.config}->>'athleteId' IN ${athleteIds}`);

/** Invitations for the athlete: not one they sent, and not one they accepted as staff */
export const invitationsOf = (athleteIds: string[]) => or(
  inArray(invitations.playerId, athleteIds),
  and(inArray(invitations.acceptedBy, athleteIds), eq(invitations.role, 'athlete')),
);

/**
 * Public links of team reports that show the athlete. The id anywhere in the frozen copy counts, on purpose: it is in the
 * rankings and in the best result of a metric, and the shape can change.
 */
export const teamSnapshotsOf = (athleteIds: string[]) => and(
  inArray(reportSnapshots.reportId, db.select({ id: reports.id }).from(reports).where(eq(reports.reportType, 'team'))),
  or(...athleteIds.map((athleteId) => sql`strpos(${reportSnapshots.snapshotData}::text, ${athleteId}) > 0`)),
);

const normal = (email: string) => email.trim().toLowerCase();

/**
 * Emptied, never deleted: the audit log would go with the row. If another account is still linked, the row describes that
 * account from now on and keeps only the addresses that account has or proved by a claim. A claim does not say who made it, the audit
 * log does: a claim that the athlete also made, or that nobody linked made, goes. Returns how many rows changed.
 */
async function clearGlobalAthletes(tx: Tx, athleteIds: string[], ids: string[]): Promise<number> {
  const rows = await tx.select().from(globalAthletes).where(inArray(globalAthletes.id, ids)).orderBy(globalAthletes.id).for('update');
  let changed = 0;
  for (const row of rows) {
    const others = await tx.select({ id: users.id, firstName: users.firstName, lastName: users.lastName, fullName: users.fullName, birthDate: users.birthDate, emails: users.emails })
      .from(userGlobalAthleteLinks)
      .innerJoin(users, eq(users.id, userGlobalAthleteLinks.userId))
      .where(and(
        eq(userGlobalAthleteLinks.globalAthleteId, row.id), notInArray(users.id, athleteIds), isNull(users.deletedAt),
        inArray(userGlobalAthleteLinks.linkStatus, ['confirmed', 'pending']),
      ))
      .orderBy(sql`${userGlobalAthleteLinks.linkStatus} <> 'confirmed'`, userGlobalAthleteLinks.proposedAt, users.id);
    const claimed = await tx.select({ by: globalAthleteAuditLog.actorId, email: sql<string>`${globalAthleteAuditLog.details}->>'claimedEmail'` })
      .from(globalAthleteAuditLog)
      .where(and(
        eq(globalAthleteAuditLog.globalAthleteId, row.id), eq(globalAthleteAuditLog.action, 'claim_initiated'),
        inArray(globalAthleteAuditLog.actorId, [...athleteIds, ...others.map((other) => other.id)]),
      ));
    const byAthlete = new Set(claimed.filter((c) => c.by !== null && athleteIds.includes(c.by)).map((c) => normal(c.email)));
    const byOthers = new Set(claimed.map((c) => normal(c.email)).filter((email) => !byAthlete.has(email)));
    const claims = await tx.select({ id: globalAthleteClaims.id, email: globalAthleteClaims.claimedEmail, status: globalAthleteClaims.status })
      .from(globalAthleteClaims).where(eq(globalAthleteClaims.globalAthleteId, row.id));
    const proven = claims.filter((c) => c.status === 'verified').map((c) => normal(c.email)).filter((email) => byOthers.has(email));
    const theirs = new Set([...others.flatMap((other) => other.emails.map(normal)), ...proven]);
    const stays = (email: string) => theirs.has(normal(email));
    const [other] = others;
    const next = {
      canonicalFirstName: other?.firstName ?? '[Deleted]',
      canonicalLastName: other?.lastName ?? '[Deleted]',
      canonicalFullName: other?.fullName ?? '[Deleted]',
      birthDate: other?.birthDate ?? null,
      primaryEmail: row.primaryEmail && stays(row.primaryEmail) ? row.primaryEmail : null,
      verifiedEmails: row.verifiedEmails.filter(stays),
    };
    const gone = claims.filter((c) => !byOthers.has(normal(c.email))).map((c) => c.id);
    if (gone.length === 0 && isDeepStrictEqual({ ...row, ...next }, row)) continue; // emptied before
    await tx.update(globalAthletes).set({ ...next, updatedAt: new Date() }).where(eq(globalAthletes.id, row.id));
    if (gone.length > 0) await tx.delete(globalAthleteClaims).where(inArray(globalAthleteClaims.id, gone));
    changed++;
  }
  return changed;
}

/**
 * Call it after deleteAthleteSessionData: the verification tokens prove which evaluation requests are the athlete's.
 * Returns the deleted categories for the audit log.
 */
export async function deleteAthleteIdentityData(tx: Tx, athleteIds: string[], globalAthleteIds: string[]): Promise<string[]> {
  const categories: string[] = [];
  const record = (name: string, count: number) => { if (count > 0) categories.push(`${name} (${count})`); };

  for (const table of [sprintFvProfiles, emailVerificationTokens, accountLinkingTokens, passwordResetTokens, apiTokens]) {
    record(getTableName(table), (await tx.delete(table).where(inArray(table.userId, athleteIds)).returning({ id: table.id })).length);
  }
  record('parent_link_requests', (await tx.delete(parentLinkRequests).where(inArray(parentLinkRequests.athleteUserId, athleteIds)).returning({ id: parentLinkRequests.id })).length);

  record('invitations', (await tx.delete(invitations).where(invitationsOf(athleteIds)).returning({ id: invitations.id })).length);

  if (globalAthleteIds.length > 0) record('global_athlete_identities_cleared', await clearGlobalAthletes(tx, athleteIds, globalAthleteIds));

  // A public link serves a frozen copy, which is never edited. The report itself is computed from live data and stays.
  record('team_report_public_links', (await tx.delete(reportSnapshots).where(teamSnapshotsOf(athleteIds)).returning({ id: reportSnapshots.id })).length);

  return categories;
}
