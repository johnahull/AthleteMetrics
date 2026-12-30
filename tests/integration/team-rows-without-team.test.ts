/**
 * Results with no team (an athlete on two teams, older device imports) still count for the athlete's current teams
 * in team statistics and the report team filter.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { eq, inArray } from 'drizzle-orm';
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { db } from '../../packages/api/db';
import { AnalyticsService } from '../../packages/api/services/analytics-service';
import { ReportService } from '../../packages/api/services/report-service';
import { measurements, organizations, teams, userOrganizations, userTeams, users } from '@shared/schema';
import { purgeTestRows } from '../helpers/purge-test-rows';

describe('team filters and results without a team', () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let orgId: string;
  let otherOrgId: string;
  let teamA: string;
  let teamB: string;
  let foreignTeam: string;
  let athleteId: string;

  const addResult = async (extra: object = {}) =>
    db.insert(measurements).values({
      userId: athleteId, submittedBy: athleteId, metric: 'FLY10_TIME', value: '1.100', date: '2024-03-01',
      age: 16, units: 's', organizationId: orgId, isVerified: true, ...extra,
    } as any);
  const join = (teamId: string, extra: object = {}) =>
    db.insert(userTeams).values({ userId: athleteId, teamId, joinedAt: new Date('2024-01-01'), isActive: true, ...extra });

  const counts = async () => {
    const stats = await new AnalyticsService().getTeamStats(orgId);
    const of = (id: string) => (stats.find((s) => s.teamId === id) as any).bestFly10;
    return [of(teamA), of(teamB)];
  };
  const reportRows = async (teamIds: string[]) =>
    (await (new ReportService() as any).getFilteredMeasurements(orgId, ['FLY10_TIME'], { teamIds }, '2024-01-01', '2024-12-31')).length;

  beforeAll(async () => {
    const orgs = await db.insert(organizations).values([{ name: `NoTeam A ${suffix}` }, { name: `NoTeam B ${suffix}` }]).returning();
    [orgId, otherOrgId] = orgs.map((o) => o.id);
    const made = await db.insert(teams).values([
      { name: 'One', organizationId: orgId }, { name: 'Two', organizationId: orgId }, { name: 'Foreign', organizationId: otherOrgId },
    ] as any).returning();
    [teamA, teamB, foreignTeam] = made.map((t) => t.id);
    [{ id: athleteId }] = await db.insert(users).values({
      username: `noteam-${suffix}`, emails: [`noteam-${suffix}@test.com`], password: 'x', firstName: 'No', lastName: 'Team', fullName: 'No Team',
    } as any).returning();
    await db.insert(userOrganizations).values({ userId: athleteId, organizationId: orgId, role: 'athlete' });
  });

  afterEach(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
    await db.delete(userTeams).where(eq(userTeams.userId, athleteId));
  });

  afterAll(async () => {
    await db.delete(teams).where(inArray(teams.id, [teamA, teamB, foreignTeam]));
    await purgeTestRows({ userIds: [athleteId], orgIds: [orgId, otherOrgId] });
  });

  it('counts for each current team, and once when both are selected', async () => {
    await join(teamA);
    await join(teamB);
    await addResult();
    expect(await counts()).toEqual([1.1, 1.1]);
    expect(await reportRows([teamA])).toBe(1);
    expect(await reportRows([teamA, teamB])).toBe(1);
  });

  it('does not count for a team the athlete has left, even if the row is still marked active', async () => {
    await join(teamA);
    await join(teamB, { leftAt: new Date('2024-02-01') });
    await addResult();
    expect(await counts()).toEqual([1.1, undefined]);
    expect(await reportRows([teamB])).toBe(0);
  });

  it('leaves out unverified, personal and other-organization results', async () => {
    await join(teamA);
    await join(foreignTeam);
    await addResult({ isVerified: false });
    await addResult({ organizationId: null });
    await addResult({ organizationId: otherOrgId });
    expect((await counts())[0]).toBeUndefined();
    expect(await reportRows([teamA])).toBe(0);
    expect(await reportRows([foreignTeam])).toBe(0);
    const foreign = await new AnalyticsService().getTeamStats(otherOrgId);
    expect((foreign[0] as any).bestFly10).toBe(1.1); // Only its own organization's verified result
    await db.delete(measurements).where(eq(measurements.organizationId, otherOrgId));
    expect((await new AnalyticsService().getTeamStats(otherOrgId) as any)[0].bestFly10).toBeUndefined();
  });

  it('leaves a result that has a team with that team only', async () => {
    await join(teamA);
    await join(teamB);
    await addResult({ teamId: teamA });
    expect(await counts()).toEqual([1.1, undefined]);
    expect(await reportRows([teamB])).toBe(0);
  });
});
