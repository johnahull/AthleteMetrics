/**
 * Data about an athlete outside the session tables that no other step of the COPPA deletion covers: identity, invitations,
 * sign-in tokens, sprint profiles and public team links. The session tables are in athlete-session-data.ts.
 */

import { and, eq, getTableName, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  accountLinkingTokens, apiTokens, emailVerificationTokens, globalAthleteClaims, globalAthletes, invitations, measurements, parentLinkRequests,
  passwordResetTokens, reports, reportSnapshots, sprintFvProfiles, userGlobalAthleteLinks, users,
} from '@shared/schema';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * The global athletes that may describe this athlete: linked, made for them, or named on their results (a profile merge drops
 * the link of the merged profile, not its global athlete). Call it before the results and the link are deleted.
 */
export async function globalAthleteIdsOf(tx: Tx, athleteId: string): Promise<string[]> {
  const linked = await tx.select({ id: userGlobalAthleteLinks.globalAthleteId }).from(userGlobalAthleteLinks).where(eq(userGlobalAthleteLinks.userId, athleteId));
  const made = await tx.select({ id: globalAthletes.id }).from(globalAthletes).where(eq(globalAthletes.createdBy, athleteId));
  const onResults = await tx.selectDistinct({ id: sql<string>`${measurements.globalAthleteId}` }).from(measurements)
    .where(and(eq(measurements.userId, athleteId), isNotNull(measurements.globalAthleteId)));
  return [...new Set([...linked, ...made, ...onResults].map((row) => row.id))];
}

/**
 * Emptied, never deleted: the audit log would go with the row. If another account is still linked, the row describes that
 * account from now on and keeps only the addresses that account has. The claims go in both cases: they do not say who made them.
 */
async function clearGlobalAthletes(tx: Tx, athleteId: string, ids: string[]): Promise<number> {
  const rows = await tx.select().from(globalAthletes).where(inArray(globalAthletes.id, ids)).orderBy(globalAthletes.id).for('update');
  for (const row of rows) {
    const others = await tx.select({ firstName: users.firstName, lastName: users.lastName, fullName: users.fullName, birthDate: users.birthDate, emails: users.emails })
      .from(userGlobalAthleteLinks)
      .innerJoin(users, eq(users.id, userGlobalAthleteLinks.userId))
      .where(and(
        eq(userGlobalAthleteLinks.globalAthleteId, row.id), ne(users.id, athleteId), isNull(users.deletedAt),
        inArray(userGlobalAthleteLinks.linkStatus, ['confirmed', 'pending']),
      ))
      .orderBy(sql`${userGlobalAthleteLinks.linkStatus} <> 'confirmed'`, userGlobalAthleteLinks.proposedAt, users.id);
    const theirs = new Set(others.flatMap((other) => other.emails.map((email) => email.trim().toLowerCase())));
    const stays = (email: string) => theirs.has(email.trim().toLowerCase());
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
  }
  await tx.delete(globalAthleteClaims).where(inArray(globalAthleteClaims.globalAthleteId, ids));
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
  record('team_report_public_links', (await tx.delete(reportSnapshots).where(and(
    inArray(reportSnapshots.reportId, tx.select({ id: reports.id }).from(reports).where(eq(reports.reportType, 'team'))),
    sql`strpos(${reportSnapshots.snapshotData}::text, ${athleteId}) > 0`,
  )).returning({ id: reportSnapshots.id })).length);

  return categories;
}
