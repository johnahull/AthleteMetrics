/**
 * Global search must only return measurements of the searched organization.
 * Joining the athlete's org membership alone leaked a teammate's personal
 * (organization_id IS NULL) and other-organization rows to any org member.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { GlobalSearchService } from '../../packages/api/services/global-search-service';
import { measurements, organizations, teams, userOrganizations, userTeams, users } from '@shared/schema';

describe('GlobalSearchService measurement scope', () => {
  const service = new GlobalSearchService();
  const suffix = `${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  const athleteName = `Gsearch Scope${suffix}`;
  let orgA: string;
  let orgB: string;
  let athleteId: string;
  const rowIds: Record<string, string> = {};

  beforeAll(async () => {
    [{ id: orgA }] = await db.insert(organizations).values({ name: `GS A ${suffix}` }).returning();
    [{ id: orgB }] = await db.insert(organizations).values({ name: `GS B ${suffix}` }).returning();
    [{ id: athleteId }] = await db
      .insert(users)
      .values({
        username: `gs-${suffix}`,
        emails: [`gs-${suffix}@test.com`],
        password: 'x',
        firstName: 'Gsearch',
        lastName: `Scope${suffix}`,
        fullName: athleteName,
      } as any)
      .returning();
    await db.insert(userOrganizations).values([
      { userId: athleteId, organizationId: orgA, role: 'athlete' },
      { userId: athleteId, organizationId: orgB, role: 'athlete' },
    ] as any);
    for (const [key, organizationId] of [['a', orgA], ['b', orgB], ['personal', null]] as const) {
      const [row] = await db
        .insert(measurements)
        .values({
          userId: athleteId,
          submittedBy: athleteId,
          date: '2026-02-01',
          metric: 'VERTICAL_JUMP',
          value: '30',
          units: 'in',
          age: 18,
          isVerified: true,
          organizationId,
        } as any)
        .returning();
      rowIds[key] = row.id;
    }
  });

  afterAll(async () => {
    await db.delete(measurements).where(eq(measurements.userId, athleteId));
    await db.delete(userOrganizations).where(eq(userOrganizations.userId, athleteId));
    await db.delete(users).where(eq(users.id, athleteId));
    await db.delete(organizations).where(inArray(organizations.id, [orgA, orgB]));
  });

  it("returns only the searched organization's measurements", async () => {
    const result = await service.globalSearch(athleteName, { id: athleteId }, orgA, {
      includeAthletes: false,
      includeTeams: false,
    });
    expect(result.results.measurements.map((m) => m.id)).toEqual([rowIds.a]);
  });
});

/** Organization-wide results are for coaches / org admins of the searched organization; others get their own rows. */
describe('GlobalSearchService read scope by role', () => {
  const service = new GlobalSearchService();
  const tag = `Rscope${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
  let org: string;
  let otherOrg: string;
  const ids: Record<'me' | 'mate' | 'coach' | 'admin', string> = {} as any;
  const teamIds: Record<'mine' | 'theirs' | 'foreign', string> = {} as any;
  const rows: Record<'me' | 'mate', string> = {} as any;

  beforeAll(async () => {
    [{ id: org }] = await db.insert(organizations).values({ name: `RS A ${tag}` }).returning();
    [{ id: otherOrg }] = await db.insert(organizations).values({ name: `RS B ${tag}` }).returning();
    for (const [key, role] of [['me', 'athlete'], ['mate', 'athlete'], ['coach', 'coach'], ['admin', 'org_admin']] as const) {
      [{ id: ids[key] }] = await db
        .insert(users)
        .values({
          username: `${key}-${tag}`,
          emails: [`${key}-${tag}@test.com`],
          password: 'x',
          firstName: key,
          lastName: tag,
          fullName: `${key} ${tag}`,
        } as any)
        .returning();
      await db.insert(userOrganizations).values({ userId: ids[key], organizationId: org, role } as any);
    }
    for (const [key, organizationId, member] of [
      ['mine', org, 'me'],
      ['theirs', org, 'mate'],
      ['foreign', otherOrg, 'mate'],
    ] as const) {
      [{ id: teamIds[key] }] = await db
        .insert(teams)
        .values({ name: `${key} ${tag}`, organizationId })
        .returning();
      await db.insert(userTeams).values({ userId: ids[member], teamId: teamIds[key] } as any);
    }
    for (const key of ['me', 'mate'] as const) {
      const [row] = await db
        .insert(measurements)
        .values({
          userId: ids[key],
          submittedBy: ids[key],
          date: '2026-02-01',
          metric: 'VERTICAL_JUMP',
          value: '30',
          units: 'in',
          age: 18,
          isVerified: false,
          organizationId: org,
        } as any)
        .returning();
      rows[key] = row.id;
    }
  });

  afterAll(async () => {
    const userIds = Object.values(ids);
    await db.delete(measurements).where(inArray(measurements.userId, userIds));
    await db.delete(userTeams).where(inArray(userTeams.userId, userIds));
    await db.delete(teams).where(inArray(teams.id, Object.values(teamIds)));
    await db.delete(userOrganizations).where(inArray(userOrganizations.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
    await db.delete(organizations).where(inArray(organizations.id, [org, otherOrg]));
  });

  const search = async (user: { id: string; isSiteAdmin?: boolean; role?: string }) => {
    const { results } = await service.globalSearch(tag, user, org, { limit: 30 });
    return {
      athletes: results.athletes.map((a) => a.id).sort(),
      teams: results.teams.map((t) => t.id).sort(),
      measurements: results.measurements.map((m) => m.id).sort(),
    };
  };
  const everything = () => ({
    athletes: Object.values(ids).sort(),
    teams: [teamIds.mine, teamIds.theirs].sort(),
    measurements: Object.values(rows).sort(),
  });

  // The session role is the role in the user's first organization, so it must not widen the result
  it('gives an athlete only their own rows and teams, whatever the session role says', async () => {
    expect(await search({ id: ids.me, role: 'coach' })).toEqual({
      athletes: [ids.me],
      teams: [teamIds.mine],
      measurements: [rows.me],
    });
  });

  it('gives a coach and an org admin of the organization everything in it', async () => {
    expect(await search({ id: ids.coach, role: 'athlete' })).toEqual(everything());
    expect(await search({ id: ids.admin })).toEqual(everything());
  });

  it('gives a site admin everything', async () => {
    expect(await search({ id: ids.me, isSiteAdmin: true })).toEqual(everything());
  });

  it("does not show another organization's team on an athlete result", async () => {
    const { results } = await service.globalSearch(`mate ${tag}`, { id: ids.coach }, org);
    expect(results.athletes.map((a) => a.team)).toEqual([`theirs ${tag}`]);
  });
});
