/**
 * Data about an athlete outside the session tables that no other step of the COPPA deletion covers: identity, invitations,
 * sign-in tokens, sprint profiles and public team links. The session tables are in athlete-session-data.ts.
 */

import { and, eq, exists, getTableName, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db';
import {
  accountLinkingTokens, apiTokens, emailVerificationTokens, globalAthleteAuditLog, globalAthleteClaims, globalAthletes, invitations, measurements, parentLinkRequests,
  passwordResetTokens, reports, reportSnapshots, sprintFvProfiles, userGlobalAthleteLinks, users,
} from '@shared/schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The global athletes that may describe this athlete: linked, made for them, or named on their results (a profile merge drops
 * the link of the merged profile, not its global athlete). Call it before the results and the link are deleted.
 * Not one of somebody else: made for another account, which is linked to it, while the athlete's own link was never confirmed
 * (a sibling with the same address gets such a link). It must not carry the athlete's name: an earlier deletion can have rebuilt
 * it from the athlete, and created_by does not say so. Locks the global athletes, so a deletion at the same time has finished.
 */
export async function globalAthleteIdsOf(tx: Tx, athleteId: string): Promise<string[]> {
  const linked = await tx.select({ id: userGlobalAthleteLinks.globalAthleteId }).from(userGlobalAthleteLinks).where(eq(userGlobalAthleteLinks.userId, athleteId));
  const made = await tx.select({ id: globalAthletes.id }).from(globalAthletes).where(eq(globalAthletes.createdBy, athleteId));
  const onResults = await tx.selectDistinct({ id: sql<string>`${measurements.globalAthleteId}` }).from(measurements)
    .where(and(eq(measurements.userId, athleteId), isNotNull(measurements.globalAthleteId)));
  const ids = [...new Set([...linked, ...made, ...onResults].map((row) => row.id))];
  if (ids.length === 0) return [];
  await tx.select({ id: globalAthletes.id }).from(globalAthletes).where(inArray(globalAthletes.id, ids)).orderBy(globalAthletes.id).for('update');
  const otherLink = alias(userGlobalAthleteLinks, 'other_link');
  const ofSomebodyElse = await tx.select({ id: globalAthletes.id }).from(userGlobalAthleteLinks)
    .innerJoin(globalAthletes, eq(globalAthletes.id, userGlobalAthleteLinks.globalAthleteId))
    .where(and(
      eq(userGlobalAthleteLinks.userId, athleteId), inArray(userGlobalAthleteLinks.linkStatus, ['pending', 'rejected']), isNull(userGlobalAthleteLinks.confirmedAt),
      sql`${globalAthletes.createdBy} IS DISTINCT FROM ${athleteId}`,
      sql`${globalAthletes.canonicalFullName} IS DISTINCT FROM (SELECT a.full_name FROM users a WHERE a.id = ${athleteId})`,
      exists(tx.select({ id: otherLink.id }).from(otherLink).innerJoin(users, eq(users.id, otherLink.userId)).where(and(
        eq(otherLink.globalAthleteId, globalAthletes.id), ne(otherLink.userId, athleteId), eq(otherLink.linkStatus, 'confirmed'), isNull(users.deletedAt),
      ))),
    ));
  const skip = new Set(ofSomebodyElse.map((row) => row.id));
  return ids.filter((id) => !skip.has(id));
}

const normal = (email: string) => email.trim().toLowerCase();

/**
 * Emptied, never deleted: the audit log would go with the row. If another account is still linked, the row describes that
 * account from now on and keeps only the addresses that account has or proved by a claim. A claim does not say who made it, the audit
 * log does: a claim that the athlete also made, or that nobody linked made, goes.
 */
async function clearGlobalAthletes(tx: Tx, athleteId: string, ids: string[]): Promise<number> {
  const rows = await tx.select().from(globalAthletes).where(inArray(globalAthletes.id, ids)).orderBy(globalAthletes.id).for('update');
  for (const row of rows) {
    const others = await tx.select({ id: users.id, firstName: users.firstName, lastName: users.lastName, fullName: users.fullName, birthDate: users.birthDate, emails: users.emails })
      .from(userGlobalAthleteLinks)
      .innerJoin(users, eq(users.id, userGlobalAthleteLinks.userId))
      .where(and(
        eq(userGlobalAthleteLinks.globalAthleteId, row.id), ne(users.id, athleteId), isNull(users.deletedAt),
        inArray(userGlobalAthleteLinks.linkStatus, ['confirmed', 'pending']),
      ))
      .orderBy(sql`${userGlobalAthleteLinks.linkStatus} <> 'confirmed'`, userGlobalAthleteLinks.proposedAt, users.id);
    const claimed = await tx.select({ by: globalAthleteAuditLog.actorId, email: sql<string>`${globalAthleteAuditLog.details}->>'claimedEmail'` })
      .from(globalAthleteAuditLog)
      .where(and(
        eq(globalAthleteAuditLog.globalAthleteId, row.id), eq(globalAthleteAuditLog.action, 'claim_initiated'),
        inArray(globalAthleteAuditLog.actorId, [athleteId, ...others.map((other) => other.id)]),
      ));
    const byAthlete = new Set(claimed.filter((c) => c.by === athleteId).map((c) => normal(c.email)));
    const byOthers = new Set(claimed.map((c) => normal(c.email)).filter((email) => !byAthlete.has(email)));
    const claims = await tx.select({ id: globalAthleteClaims.id, email: globalAthleteClaims.claimedEmail, status: globalAthleteClaims.status })
      .from(globalAthleteClaims).where(eq(globalAthleteClaims.globalAthleteId, row.id));
    const proven = claims.filter((c) => c.status === 'verified').map((c) => normal(c.email)).filter((email) => byOthers.has(email));
    const theirs = new Set([...others.flatMap((other) => other.emails.map(normal)), ...proven]);
    const stays = (email: string) => theirs.has(normal(email));
    const [other] = others;
    await tx.update(globalAthletes).set({
      canonicalFirstName: other?.firstName ?? '[Deleted]',
      canonicalLastName: other?.lastName ?? '[Deleted]',
      canonicalFullName: other?.fullName ?? '[Deleted]',
      birthDate: other?.birthDate ?? null,
      primaryEmail: row.primaryEmail && stays(row.primaryEmail) ? row.primaryEmail : null,
      verifiedEmails: row.verifiedEmails.filter(stays),
      updatedAt: new Date(),
    }).where(eq(globalAthletes.id, row.id));
    const gone = claims.filter((c) => !byOthers.has(normal(c.email))).map((c) => c.id);
    if (gone.length > 0) await tx.delete(globalAthleteClaims).where(inArray(globalAthleteClaims.id, gone));
  }
  return rows.length;
}

/**
 * Call it after deleteAthleteSessionData: the verification tokens prove which evaluation requests are the athlete's.
 * Returns the deleted categories for the audit log.
 */
export async function deleteAthleteIdentityData(tx: Tx, athleteId: string, globalAthleteIds: string[]): Promise<string[]> {
  const categories: string[] = [];
  const record = (name: string, count: number) => { if (count > 0) categories.push(`${name} (${count})`); };

  for (const table of [sprintFvProfiles, emailVerificationTokens, accountLinkingTokens, passwordResetTokens, apiTokens]) {
    record(getTableName(table), (await tx.delete(table).where(eq(table.userId, athleteId)).returning({ id: table.id })).length);
  }
  record('parent_link_requests', (await tx.delete(parentLinkRequests).where(eq(parentLinkRequests.athleteUserId, athleteId)).returning({ id: parentLinkRequests.id })).length);

  // Only invitations for the athlete: not one they sent, and not one they accepted as staff
  record('invitations', (await tx.delete(invitations).where(or(
    eq(invitations.playerId, athleteId),
    and(eq(invitations.acceptedBy, athleteId), eq(invitations.role, 'athlete')),
  )).returning({ id: invitations.id })).length);

  if (globalAthleteIds.length > 0) record('global_athlete_identities_cleared', await clearGlobalAthletes(tx, athleteId, globalAthleteIds));

  // A public link serves a frozen copy, which is never edited. The report itself is computed from live data and stays.
  // The id anywhere in the copy counts, on purpose: it is in the rankings and in the best result of a metric, and the shape can change.
  record('team_report_public_links', (await tx.delete(reportSnapshots).where(and(
    inArray(reportSnapshots.reportId, tx.select({ id: reports.id }).from(reports).where(eq(reports.reportType, 'team'))),
    sql`strpos(${reportSnapshots.snapshotData}::text, ${athleteId}) > 0`,
  )).returning({ id: reportSnapshots.id })).length);

  return categories;
}
