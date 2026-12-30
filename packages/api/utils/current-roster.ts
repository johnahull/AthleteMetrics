import { and, eq, exists, gte, inArray, isNull, or } from 'drizzle-orm';
import { measurements, teams, userTeams } from '@shared/schema';
import { db } from '../db';

/**
 * The row's athlete is on one of these teams now, and that team is of the row's organization, so a team only ever
 * selects its own organization's results (and never a personal row).
 */
export function onCurrentRoster(teamIds: string[]) {
  return exists(
    db.select({ id: userTeams.id })
      .from(userTeams)
      .innerJoin(teams, eq(userTeams.teamId, teams.id))
      .where(and(
        eq(userTeams.userId, measurements.userId),
        inArray(userTeams.teamId, teamIds),
        eq(teams.organizationId, measurements.organizationId),
        eq(userTeams.isActive, true),
        or(isNull(userTeams.leftAt), gte(userTeams.leftAt, new Date()))
      ))
  );
}

/**
 * Team statistics and report team filters: a row recorded for a team counts for that team only. A row with no team
 * (an athlete on several teams, older device imports) counts for the athlete's current teams, once verified.
 */
export function countsForTeams(organizationId: string, teamIds: string[]) {
  return or(
    inArray(measurements.teamId, teamIds),
    // The organization lets the indexes skip every other organization's rows with no team
    and(
      isNull(measurements.teamId),
      eq(measurements.organizationId, organizationId),
      eq(measurements.isVerified, true),
      onCurrentRoster(teamIds)
    )
  )!;
}
