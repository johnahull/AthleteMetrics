/**
 * user_teams keeps every stint: leaving and rejoining, editing an athlete, deleting and merging must not
 * overwrite or remove closed memberships, and closed ones never show as current teams.
 */
process.env.NODE_ENV = 'test';

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { storage } from '../../packages/api/storage';
import { TeamService } from '../../packages/api/services/team-service';
import { MeasurementService } from '../../packages/api/services/measurement-service';
import { ProfileMergeService } from '../../packages/api/services/profile-merge-service';
import { measurements, organizations, teams, users, userTeams } from '@shared/schema';
import { PushNotificationService } from '../../packages/api/services/push-notification-service';
import { PeerComparisonService } from '../../packages/api/services/peer-comparison-service';
import { purgeTestRows } from '../helpers/purge-test-rows';
import { allowsUnlinkedAccounts } from '../helpers/unlinked-account';

const PREFIX = `tmh_${Date.now()}_`;
const OLD_JOIN = new Date('2023-01-01T12:00:00Z');
const OLD_LEFT = new Date('2023-06-01T12:00:00Z');

describe('team membership history', () => {
  const teamService = new TeamService();
  const userIds: string[] = [];
  const orgIds: string[] = [];
  let orgId: string;
  let otherOrgId: string;
  let adminId: string;
  let n = 0;

  const mkOrg = async (name: string) => {
    const [org] = await db.insert(organizations).values({ name: `${PREFIX}${name}`, allowMembershipRequests: true }).returning();
    orgIds.push(org.id);
    return org.id;
  };
  const mkTeam = async (organizationId = orgId) => {
    const [team] = await db.insert(teams).values({ name: `${PREFIX}team${n++}`, organizationId }).returning();
    return team.id;
  };
  const mkUser = async (extra: Partial<typeof users.$inferInsert> = {}) => {
    const name = `${PREFIX}u${n++}`;
    const [user] = await db.insert(users).values({
      username: name, emails: [`${name}@test.com`], password: 'x', firstName: 'Hist', lastName: name, fullName: `Hist ${name}`, ...extra,
    }).returning();
    userIds.push(user.id);
    return user.id;
  };
  const mkAthlete = async () => {
    const id = await mkUser();
    await storage.addUserToOrganization(id, orgId, 'athlete');
    return id;
  };
  const closedStint = (userId: string, teamId: string) =>
    db.insert(userTeams).values({ userId, teamId, joinedAt: OLD_JOIN, leftAt: OLD_LEFT, isActive: false, season: '2023' }).returning();
  const rows = (userId: string, teamId?: string) =>
    db.select().from(userTeams)
      .where(teamId ? and(eq(userTeams.userId, userId), eq(userTeams.teamId, teamId)) : eq(userTeams.userId, userId))
      .orderBy(userTeams.joinedAt);

  beforeAll(async () => {
    orgId = await mkOrg('org');
    otherOrgId = await mkOrg('other');
    adminId = await mkUser({ isSiteAdmin: true });
  });

  afterAll(async () => {
    await purgeTestRows({ userIds, orgIds });
  });

  const adders = {
    storage: (userId: string, teamId: string) => storage.addUserToTeam(userId, teamId),
    teamService: (userId: string, teamId: string) => teamService.addUserToTeam(userId, teamId),
  };

  for (const [name, add] of Object.entries(adders)) {
    it(`${name}: a rejoin adds a row and leaves the old stint alone`, async () => {
      const userId = await mkAthlete();
      const teamId = await mkTeam();
      const [old] = await closedStint(userId, teamId);

      await add(userId, teamId);

      const after = await rows(userId, teamId);
      expect(after).toHaveLength(2);
      expect(after[0]).toEqual(old);
      expect(after[1].isActive).toBe(true);
      expect((await storage.getUserTeams(userId)).map((t) => t.teamId)).toEqual([teamId]);
      expect((await storage.getAthleteTeams(userId)).map((t) => t.id)).toEqual([teamId]);
      // One active team, so a coach's entry without a team still resolves
      const target = await new MeasurementService().resolveMeasurementOrganization({ userId, date: '2999-01-01' } as any);
      expect(target.organizationId).toBe(orgId);
    });

    it(`${name}: parallel adds leave one active row`, async () => {
      const userId = await mkAthlete();
      const teamId = await mkTeam();
      await closedStint(userId, teamId);

      await Promise.all(Array.from({ length: 5 }, () => add(userId, teamId)));

      expect((await rows(userId, teamId)).filter((r) => r.isActive)).toHaveLength(1);
    });
  }

  it('editing teams keeps unchanged rows, closes removed ones and leaves other organizations alone', async () => {
    const userId = await mkAthlete();
    const [kept, removed, added, foreign] = [await mkTeam(), await mkTeam(), await mkTeam(), await mkTeam(otherOrgId)];
    for (const teamId of [kept, removed, foreign]) await db.insert(userTeams).values({ userId, teamId, joinedAt: OLD_JOIN });
    const [keptBefore] = await rows(userId, kept);

    await storage.setAthleteTeams(userId, [kept, added, added], [orgId]);

    expect(await rows(userId, kept)).toEqual([keptBefore]);
    const [gone] = await rows(userId, removed);
    expect(gone).toMatchObject({ isActive: false, joinedAt: OLD_JOIN });
    expect(gone.leftAt).not.toBeNull();
    expect(await rows(userId, added)).toHaveLength(1);
    expect((await rows(userId, foreign))[0].isActive).toBe(true);
    expect((await storage.getUserTeams(userId)).map((t) => t.teamId).sort()).toEqual([kept, added, foreign].sort());
  });

  it('a failed team edit keeps the old teams', async () => {
    const userId = await mkAthlete();
    const teamId = await mkTeam();
    await db.insert(userTeams).values({ userId, teamId });

    await expect(storage.setAthleteTeams(userId, ['00000000-0000-0000-0000-000000000000'])).rejects.toThrow();

    expect((await rows(userId))[0].isActive).toBe(true);
  });

  it('athletes with only closed memberships are listed under "No team"; deleted ones are not', async () => {
    const userId = await mkAthlete();
    const deletedId = await mkAthlete();
    await closedStint(userId, await mkTeam());
    await db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, deletedId));

    const ids = (await storage.getAthletes({ teamId: 'none', organizationId: orgId })).map((a: any) => a.id);

    expect(ids).toContain(userId);
    expect(ids).not.toContain(deletedId);
  });

  it('a season edit after a rejoin does not touch the old stint; a closed row is never reopened', async () => {
    const userId = await mkAthlete();
    const teamId = await mkTeam();
    const [old] = await closedStint(userId, teamId);
    await teamService.addUserToTeam(userId, teamId);

    await teamService.updateTeamMembership(teamId, userId, { season: '2026' });
    let after = await rows(userId, teamId);
    expect(after[0]).toEqual(old);
    expect(after[1]).toMatchObject({ season: '2026', isActive: true, leftAt: null });

    await teamService.removeUserFromTeam(userId, teamId);
    const closed = (await rows(userId, teamId))[1];
    await teamService.updateTeamMembership(teamId, userId, {});
    await teamService.updateTeamMembership(teamId, userId, { season: '2027' });
    after = await rows(userId, teamId);
    expect(after[0]).toEqual(old);
    expect(after[1]).toEqual({ ...closed, season: '2027' });
  });

  it('deleting a user keeps the leave date of old stints', async () => {
    const userId = await mkAthlete();
    const teamId = await mkTeam();
    const [old] = await closedStint(userId, teamId);
    await teamService.addUserToTeam(userId, teamId);

    await storage.deleteUser(userId);

    const after = await rows(userId, teamId);
    expect(after[0]).toEqual(old);
    expect(after[1].isActive).toBe(false);
  });

  it('PATCH with leftAt closes only the active stint', async () => {
    const userId = await mkAthlete();
    const teamId = await mkTeam();
    const [old] = await closedStint(userId, teamId);
    await teamService.addUserToTeam(userId, teamId);
    const leftAt = new Date('2999-01-01T00:00:00Z');

    await teamService.updateTeamMembership(teamId, userId, { leftAt });

    const after = await rows(userId, teamId);
    expect(after[0]).toEqual(old);
    expect(after[1]).toMatchObject({ isActive: false, leftAt });
  });

  it('team edits: an empty scope closes nothing, no scope closes every organization, a rejoin adds a row', async () => {
    const userId = await mkAthlete();
    const [home, foreign] = [await mkTeam(), await mkTeam(otherOrgId)];
    await closedStint(userId, home);

    await storage.setAthleteTeams(userId, [home, foreign]);
    expect(await rows(userId, home)).toHaveLength(2);
    await storage.setAthleteTeams(userId, [], []);
    expect((await rows(userId)).filter((r) => r.isActive)).toHaveLength(2);
    await storage.setAthleteTeams(userId, []);
    expect((await rows(userId)).filter((r) => r.isActive)).toHaveLength(0);
    expect(await rows(userId)).toHaveLength(3);
  });

  it('team notifications and peer comparison skip former members', async () => {
    const [current, former] = [await mkAthlete(), await mkAthlete()];
    const teamId = await mkTeam();
    await db.insert(userTeams).values({ userId: current, teamId });
    await closedStint(former, teamId);

    const sent = await new PushNotificationService(db as any).sendToTeam(teamId, { title: 't', body: 'b' });
    expect(sent.totalMembers).toBe(1);

    for (const userId of [current, former]) {
      await db.insert(measurements).values({ userId, submittedBy: adminId, date: '2026-01-01', age: 17, metric: 'FLY10_TIME', value: '1.200', units: 's', isVerified: true, organizationId: orgId });
    }
    const pool = await (new PeerComparisonService() as any).getGlobalPeerPool('FLY10_TIME', { teamIds: [teamId] }, { lowerIsBetter: true });
    expect(pool.map((p: any) => p.userId)).toEqual([current]);
  });

  const merges = {
    profile: (sourceId: string, targetId: string) =>
      new ProfileMergeService().mergeProfiles(orgId, sourceId, targetId, adminId),
    'membership request': async (sourceId: string, targetId: string) => {
      // The request's requester survives; the linked athlete is the one merged away
      await storage.removeUserFromOrganization(targetId, orgId);
      const request = await storage.createMembershipRequest({ userId: targetId, organizationId: orgId });
      await db.update(users).set({ password: null }).where(eq(users.id, sourceId));
      await storage.approveMembershipRequest(request.id, adminId, sourceId);
    },
  };

  for (const [name, merge] of Object.entries(merges)) {
    if (name === 'membership request' && !allowsUnlinkedAccounts) continue;
    it(`${name} merge keeps closed stints and the earlier join date`, async () => {
      const sourceId = await mkAthlete();
      const targetId = await mkAthlete();
      const teamId = await mkTeam();
      await closedStint(sourceId, teamId);
      await db.insert(userTeams).values({ userId: sourceId, teamId, joinedAt: new Date('2024-01-01T12:00:00Z'), season: '2024' });
      await db.insert(userTeams).values({ userId: targetId, teamId, joinedAt: new Date('2026-01-01T12:00:00Z') });

      await merge(sourceId, targetId);

      const after = await rows(targetId, teamId);
      expect(after).toHaveLength(2);
      expect(after[0]).toMatchObject({ joinedAt: OLD_JOIN, leftAt: OLD_LEFT, isActive: false });
      expect(after[1]).toMatchObject({ joinedAt: new Date('2024-01-01T12:00:00Z'), season: '2024', isActive: true });
      expect(await rows(sourceId)).toHaveLength(0);
    });

    it(`${name} merge keeps the source's active stint when the target's is closed`, async () => {
      const sourceId = await mkAthlete();
      const targetId = await mkAthlete();
      const teamId = await mkTeam();
      await db.insert(userTeams).values({ userId: sourceId, teamId });
      // Duplicate active rows from before the lock existed must not survive the merge
      await db.insert(userTeams).values({ userId: sourceId, teamId });
      await closedStint(targetId, teamId);

      await merge(sourceId, targetId);

      const after = await rows(targetId, teamId);
      expect(after.map((r) => r.isActive)).toEqual([false, true]);
    });
  }
});
