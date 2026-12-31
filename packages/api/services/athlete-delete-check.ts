/**
 * Who may delete an athlete account. storage.deleteAthlete removes the records of every organization, former ones included, so a
 * caller who is not a site admin must manage every organization that has a record it removes. A result that somebody else entered
 * without an organization or team can be of any organization, so it needs a site admin too.
 */

import { and, eq, getTableColumns, is, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { getTableConfig, PgTable, type PgColumn } from 'drizzle-orm/pg-core';
import type { db } from '../db';
import * as schema from '@shared/schema';
import { getAthleteAuthority, isAthleteOnlyAccount, managesWholeAccount } from '../middleware/athlete-permissions';
import { evalReportsOf, individualReportsOf, invitationsOf, teamSnapshotsOf } from './athlete-identity-data';

const { eventInvitations, eventRegistrations, events, invitations, measurements, reports, reportSnapshots, sprintFvProfiles, teams, users, userTeams, wellnessResponses } = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class AthleteDeleteRefused extends Error {
  constructor(message: string, readonly needsSiteAdmin = false) { super(message); }
}

/**
 * Every column whose rows go with the user. Those with a foreign key are found in the schema, so a new table counts without a
 * change here ("set null" only says who did something, or the row stays). The last four have no foreign key.
 */
const personColumns: PgColumn[] = [
  ...Object.values(schema as Record<string, unknown>)
    .filter((table): table is PgTable => is(table, PgTable))
    .flatMap((table) => getTableConfig(table).foreignKeys)
    .filter((key) => key.reference().foreignTable === users && key.onDelete !== 'set null')
    .map((key) => key.reference().columns[0]),
  measurements.userId, sprintFvProfiles.userId, wellnessResponses.userId, eventRegistrations.userId,
];
const organizationOf = (table: PgTable) => (getTableColumns(table) as Record<string, PgColumn>).organizationId;

/** Tables that name the organization through another row. A registration snapshot is the organization of the athlete, not of the event. */
const THROUGH: [PgColumn, (id: string) => SQL][] = [
  [userTeams.userId, (id) => sql`SELECT ${teams.organizationId} FROM ${userTeams} JOIN ${teams} ON ${eq(teams.id, userTeams.teamId)} WHERE ${eq(userTeams.userId, id)}`],
  [eventInvitations.userId, (id) => sql`SELECT ${events.organizationId} FROM ${eventInvitations} JOIN ${events} ON ${eq(events.id, eventInvitations.eventId)} WHERE ${eq(eventInvitations.userId, id)}`],
  [eventRegistrations.userId, (id) => sql`SELECT unnest(ARRAY[${events.organizationId}, ${eventRegistrations.organizationIdSnapshot}]) FROM ${eventRegistrations} JOIN ${events} ON ${eq(events.id, eventRegistrations.eventId)} WHERE ${eq(eventRegistrations.userId, id)}`],
];

/** Rows that belong to the athlete only. A test holds the list, so a new table needs a decision. */
export const WITHOUT_ORGANIZATION = personColumns.filter((column) => !organizationOf(column.table as PgTable) && !THROUGH.some(([known]) => known === column));

/** The organizations of the rows that deleteAthlete removes. Not the evaluation requests found by address: they are of a current organization. */
const organizationsOfRows = (id: string): SQL => sql.join([
  ...personColumns.filter((column) => organizationOf(column.table as PgTable))
    .map((column) => sql`SELECT ${organizationOf(column.table as PgTable)} FROM ${column.table} WHERE ${eq(column, id)}`),
  ...THROUGH.map(([, query]) => query(id)),
  // Older results can have a team and no organization
  sql`SELECT ${teams.organizationId} FROM ${measurements} JOIN ${teams} ON ${eq(teams.id, measurements.teamId)} WHERE ${eq(measurements.userId, id)}`,
  sql`SELECT ${invitations.organizationId} FROM ${invitations} WHERE ${invitationsOf([id])} OR ${eq(invitations.invitedBy, id)}`,
  sql`SELECT ${reports.organizationId} FROM ${reports} WHERE ${individualReportsOf([id])} OR ${evalReportsOf([id])}`,
  sql`SELECT ${reports.organizationId} FROM ${reportSnapshots} JOIN ${reports} ON ${eq(reports.id, reportSnapshots.reportId)} WHERE ${teamSnapshotsOf([id])}`,
], sql` UNION ALL `);

/** For the check of storage.deleteAthlete, so it runs in the transaction of the delete. Throws AthleteDeleteRefused, with a message for the caller. */
export async function checkAthleteDelete(tx: Tx, caller: Parameters<typeof getAthleteAuthority>[0], athleteId: string): Promise<true> {
  // The lock the delete itself takes at the end: no row with a foreign key to the athlete can be added after the check
  await tx.select({ id: users.id }).from(users).where(eq(users.id, athleteId)).for('update');
  if (!(await isAthleteOnlyAccount(athleteId, tx))) throw new AthleteDeleteRefused('Only athlete accounts can be deleted here');
  if (caller.isSiteAdmin) return true;

  const authority = await getAthleteAuthority(caller, athleteId, tx);
  if (!managesWholeAccount(authority)) throw new AthleteDeleteRefused('Access denied - you do not manage this athlete in every organization they belong to');
  const [{ found }] = await tx.execute<{ found: boolean }>(sql`SELECT EXISTS (
    SELECT 1 FROM (${organizationsOfRows(athleteId)}) AS removed(organization_id) WHERE organization_id NOT IN ${authority.managedOrgIds}
  ) OR EXISTS (
    SELECT 1 FROM ${measurements} WHERE ${and(eq(measurements.userId, athleteId), isNull(measurements.organizationId), isNull(measurements.teamId), ne(measurements.submittedBy, athleteId))}
  ) AS found`);
  if (found) throw new AthleteDeleteRefused('This athlete has records that are not in an organization you manage. Only a site admin can delete this athlete.', true);
  return true;
}
