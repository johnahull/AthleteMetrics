/**
 * A row staff write for an athlete of their organization must carry that organization, also when no single team
 * gives it (no team, or several teams). Only an organization the writer is authorized for and the athlete belongs to
 * is used; otherwise, and for the submitter's own row without a named organization, the row stays without one.
 */
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import crypto from 'crypto';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../../packages/api/db';
import { MeasurementService } from '../../packages/api/services/measurement-service';
import { measurements, organizations, teams, userOrganizations, userTeams, users } from '@shared/schema';
import { purgeTestRows } from '../helpers/purge-test-rows';

const PREFIX = 'orgfallback_';
const DATE = '2026-06-15';
const id = () => crypto.randomBytes(5).toString('hex');

describe('organization of a measurement no single team decides', () => {
  const service = new MeasurementService();
  let orgA: string, orgB: string;
  let teamA1: string, teamA2: string, teamB: string;
  let coachA: string, siteAdmin: string;
  let athlete: string;

  const makeUser = async (extra: Partial<typeof users.$inferInsert> = {}) => {
    const name = `${PREFIX}${id()}`;
    const [user] = await db.insert(users).values({
      username: name, emails: [`${name}@test.com`], password: 'x', firstName: 'O', lastName: 'F', fullName: 'O F',
      birthDate: '2008-01-01', ...extra,
    }).returning();
    return user.id;
  };
  const member = (userId: string, organizationId: string, role = 'athlete', createdAt = new Date('2025-01-01T00:00:00Z')) =>
    db.insert(userOrganizations).values({ userId, organizationId, role, createdAt });
  const onTeam = (teamId: string, joinedAt = new Date('2025-01-01T00:00:00Z')) =>
    db.insert(userTeams).values({ userId: athlete, teamId, joinedAt, isActive: true });
  const row = (userId = athlete) => ({ userId, metric: 'VERTICAL_JUMP', value: 30, date: DATE } as any);
  const saved = async (userId = athlete) => db.select().from(measurements).where(eq(measurements.userId, userId));

  beforeAll(async () => {
    const orgs = await db.insert(organizations).values([{ name: `${PREFIX}A${id()}` }, { name: `${PREFIX}B${id()}` }]).returning();
    [orgA, orgB] = orgs.map((o) => o.id);
    const made = await db.insert(teams).values([
      { name: 'A1', organizationId: orgA, level: 'College' },
      { name: 'A2', organizationId: orgA, level: 'College' },
      { name: 'B1', organizationId: orgB, level: 'College' },
    ]).returning();
    [teamA1, teamA2, teamB] = made.map((t) => t.id);
    coachA = await makeUser();
    await member(coachA, orgA, 'coach');
    siteAdmin = await makeUser({ isSiteAdmin: true });
  });

  beforeEach(async () => {
    athlete = await makeUser();
  });

  afterAll(async () => {
    await purgeTestRows({ usernameLike: [`${PREFIX}%`], orgIds: [orgA, orgB] });
  });

  describe('imported rows (CSV and photo)', () => {
    const importInto = (organizationId: string, data = row()) =>
      service.createMeasurement(data, coachA, 'coach', undefined, {
        imported: true, suppressSideEffects: true, authorizedOrganizationId: organizationId,
      });

    it('uses the import organization for a member without a team', async () => {
      await member(athlete, orgA);
      expect(await importInto(orgA)).toMatchObject({ organizationId: orgA, teamId: null, isVerified: true });
    });

    it('uses it for a member on several teams, without choosing a team', async () => {
      await member(athlete, orgA);
      await onTeam(teamA1);
      await onTeam(teamA2);
      expect(await importInto(orgA)).toMatchObject({ organizationId: orgA, teamId: null });
    });

    it('does not use it for an athlete who is not a member', async () => {
      await member(athlete, orgB);
      expect((await importInto(orgA)).organizationId).toBeNull();
    });

    it("keeps the writer's own row personal", async () => {
      const own = await importInto(orgA, row(coachA));
      expect(own.organizationId).toBeNull();
    });

    it('refuses a named team of another organization', async () => {
      await member(athlete, orgA);
      await expect(importInto(orgA, { ...row(), teamId: teamB })).rejects.toThrow(/different organization/);
      expect(await saved()).toHaveLength(0);
    });
  });

  describe('createMeasurementsBatch', () => {
    const batchAsCoach = () => service.createMeasurementsBatch([row()], { id: coachA, role: 'coach', primaryOrganizationId: orgA });

    it("uses the coach's organization for an athlete on several teams", async () => {
      await onTeam(teamA1);
      await onTeam(teamA2);
      expect(await batchAsCoach()).toMatchObject({ created: 1, failed: 0 });
      expect(await saved()).toMatchObject([{ organizationId: orgA, teamId: null, isVerified: true }]);
    });

    it('never gives the row to another organization whose team was the only one on that date', async () => {
      await onTeam(teamB);
      await onTeam(teamA1, new Date('2026-12-01T00:00:00Z'));
      expect(await batchAsCoach()).toMatchObject({ created: 1, failed: 0 });
      expect(await saved()).toMatchObject([{ organizationId: orgA, teamId: null }]);
    });

    it("keeps the coach's own row personal", async () => {
      await service.createMeasurementsBatch([row(coachA)], { id: coachA, role: 'coach', primaryOrganizationId: orgA });
      expect((await saved(coachA)).map((m) => m.organizationId)).not.toContain(orgA);
    });
  });

  describe('createMeasurement by a site admin', () => {
    const create = (userId = athlete) => service.createMeasurement(row(userId), siteAdmin, 'site_admin');

    it("uses the athlete's only organization", async () => {
      await member(athlete, orgA);
      await onTeam(teamA1);
      await onTeam(teamA2);
      expect((await create()).organizationId).toBe(orgA);
    });

    it('leaves it empty for an athlete of two organizations', async () => {
      await member(athlete, orgA);
      await member(athlete, orgB);
      expect((await create()).organizationId).toBeNull();
    });

    it('leaves it empty for an athlete of none', async () => {
      expect((await create()).organizationId).toBeNull();
    });

    it('ignores a membership that started after the measurement date', async () => {
      await member(athlete, orgA, 'athlete', new Date('2026-12-01T00:00:00Z'));
      expect((await create()).organizationId).toBeNull();
    });

    it('ignores a team joined after the measurement date', async () => {
      await onTeam(teamA1, new Date('2026-12-01T00:00:00Z'));
      expect((await create()).organizationId).toBeNull();
    });

    // Removing and re-adding restarts the start date, so a later one does not prove the tie was absent
    it('leaves it empty when another organization is recorded as starting later', async () => {
      await member(athlete, orgA);
      await member(athlete, orgB, 'athlete', new Date('2026-12-01T00:00:00Z'));
      expect((await create()).organizationId).toBeNull();
    });

    it('leaves it empty when a team of another organization was left after the measurement date', async () => {
      await member(athlete, orgA);
      await onTeam(teamB);
      await db.update(userTeams).set({ isActive: false, leftAt: new Date('2026-08-01T00:00:00Z') }).where(eq(userTeams.userId, athlete));
      expect((await create()).organizationId).toBeNull();
    });

    it('ignores a team left before the measurement date', async () => {
      await member(athlete, orgA);
      await onTeam(teamB);
      await db.update(userTeams).set({ isActive: false, leftAt: new Date('2026-02-01T00:00:00Z') }).where(eq(userTeams.userId, athlete));
      expect((await create()).organizationId).toBe(orgA);
    });

    it('uses the organization of a team the athlete left after the measurement date', async () => {
      await onTeam(teamA1);
      await db.update(userTeams).set({ isActive: false, leftAt: new Date('2026-08-01T00:00:00Z') }).where(eq(userTeams.userId, athlete));
      expect((await create()).organizationId).toBe(orgA);
    });

    it("keeps the site admin's own row personal", async () => {
      await member(siteAdmin, orgA);
      expect((await create(siteAdmin)).organizationId).toBeNull();
      await db.delete(userOrganizations).where(inArray(userOrganizations.userId, [siteAdmin]));
    });
  });

  it("keeps an athlete's own row personal", async () => {
    await member(athlete, orgA);
    expect((await service.createMeasurement(row(), athlete, 'athlete')).organizationId).toBeNull();
  });
});
