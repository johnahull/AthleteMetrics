/**
 * The teamIds filter follows the current roster, not the team stamped on the measurement.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { MeasurementService } from '../../packages/api/services/measurement-service';
import { users, organizations, teams, userTeams, measurements } from '@shared/schema';

describe('measurement teamIds filter', () => {
  const stamp = Date.now();
  let orgId: string;
  let teamId: string;
  let otherTeamId: string;
  let unrequestedTeamId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    [{ id: orgId }] = await db.insert(organizations).values({ name: `Roster filter ${stamp}` }).returning();
    [{ id: teamId }, { id: otherTeamId }] = await db.insert(teams).values([
      { name: `Pro ${stamp}`, organizationId: orgId },
      { name: `Other ${stamp}`, organizationId: orgId },
    ]).returning();

    [{ id: unrequestedTeamId }] = await db.insert(teams).values({ name: `Unrequested ${stamp}`, organizationId: orgId }).returning();

    // who, membership of the filtered team, team stamped on the result
    const cases = [
      ['unstamped', {}, () => null],
      ['otherStamp', {}, () => unrequestedTeamId],
      ['left', { leftAt: new Date('2020-01-01') }, () => teamId],
      ['inactive', { isActive: false }, () => teamId],
      ['leavesLater', { leftAt: new Date('2999-01-01') }, () => null],
      // null = no membership row: the stamp alone must not match
      ['neverMember', null, () => teamId],
    ] as const;
    for (const [name, membership, stampedTeam] of cases) {
      const [user] = await db.insert(users).values({
        username: `${name}-${stamp}`, firstName: name, lastName: 'T', fullName: `${name} T`, password: 'x',
      }).returning();
      ids[name] = user.id;
      if (membership) await db.insert(userTeams).values({ userId: user.id, teamId, ...membership });
      // On both requested teams: the result must still come back once
      if (name === 'unstamped') await db.insert(userTeams).values({ userId: user.id, teamId: otherTeamId });
      await db.insert(measurements).values({
        userId: user.id, submittedBy: user.id, organizationId: orgId, teamId: stampedTeam(),
        date: '2025-01-15', age: 20, metric: 'DASH_10', value: '1.700', units: 's', isVerified: true,
      });
    }
  });

  afterAll(async () => {
    const userIds = Object.values(ids);
    await db.delete(measurements).where(inArray(measurements.userId, userIds));
    await db.delete(userTeams).where(inArray(userTeams.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
    await db.delete(teams).where(eq(teams.organizationId, orgId));
    await db.delete(organizations).where(eq(organizations.id, orgId));
  });

  it('returns results of current members only, whatever team the result carries', async () => {
    const result = await new MeasurementService().getMeasurements({ organizationId: orgId, teamIds: [teamId, otherTeamId] });

    expect(result.measurements.map((m) => m.userId).sort()).toEqual([ids.unstamped, ids.otherStamp, ids.leavesLater].sort());
    expect(result.total).toBe(3);
  });

  it('ignores a team of another organization, even for athletes on it', async () => {
    const [other] = await db.insert(organizations).values({ name: `Roster filter other ${stamp}` }).returning();
    const [foreign] = await db.insert(teams).values({ name: `Foreign ${stamp}`, organizationId: other.id }).returning();
    await db.insert(userTeams).values({ userId: ids.unstamped, teamId: foreign.id });

    const result = await new MeasurementService().getMeasurements({ organizationId: orgId, teamIds: [foreign.id] });

    await db.delete(userTeams).where(eq(userTeams.teamId, foreign.id));
    await db.delete(teams).where(eq(teams.id, foreign.id));
    await db.delete(organizations).where(eq(organizations.id, other.id));
    expect(result.total).toBe(0);
  });
});
