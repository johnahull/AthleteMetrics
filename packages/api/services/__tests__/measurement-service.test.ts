import { describe, it, expect, beforeEach, afterEach, beforeAll } from 'vitest';
import { MeasurementService } from '../measurement-service';
import { db } from '../../db';
import { getPgErrorCode } from '../../lib/pg-error';
import { measurements, teams, organizations, users, userOrganizations, userTeams, siteMetrics } from '@shared/schema';
import { eq, and } from 'drizzle-orm';

describe('MeasurementService', () => {
  let measurementService: MeasurementService;
  let testOrgId: string;
  let testTeamId: string;
  let testUserId: string;
  let testSubmitterId: string;

  beforeAll(async () => {
    // Safety check: prevent running tests against production database
    const dbUrl = process.env.DATABASE_URL || '';
    if (!dbUrl.includes('test') && !dbUrl.includes('localhost')) {
      throw new Error('DATABASE_URL must include "test" or "localhost" for safety. Running tests against production is forbidden.');
    }
  });

  beforeEach(async () => {
    measurementService = new MeasurementService();

    // Create test organization with unique name to avoid race conditions
    const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).substring(7)}`;
    const [org] = await db.insert(organizations).values({
      name: `Test Org ${uniqueSuffix}`,
      description: 'Test organization for measurement tests',
    }).returning();
    testOrgId = org.id;

    // Create test team
    const [team] = await db.insert(teams).values({
      name: 'Test Team',
      organizationId: testOrgId,
      level: 'College',
    }).returning();
    testTeamId = team.id;

    // Create test athlete
    const [athlete] = await db.insert(users).values({
      username: `athlete${uniqueSuffix}`,
      emails: ['athlete@test.com'],
      password: 'hashedpassword',
      firstName: 'Test',
      lastName: 'Athlete',
      fullName: 'Test Athlete',
      birthDate: new Date('2000-01-01').toISOString(),
      birthYear: 2000,
      sports: ['Soccer'],
    }).returning();
    testUserId = athlete.id;

    // Create test submitter (coach)
    const [submitter] = await db.insert(users).values({
      username: `coach${uniqueSuffix}`,
      emails: ['coach@test.com'],
      password: 'hashedpassword',
      firstName: 'Test',
      lastName: 'Coach',
      fullName: 'Test Coach',
    }).returning();
    testSubmitterId = submitter.id;

    // Add athlete to team with joinedAt in the past to avoid race conditions
    // (measurement date needs to be >= joinedAt for auto-assignment to work)
    const pastDate = new Date();
    pastDate.setDate(pastDate.getDate() - 30); // 30 days ago
    await db.insert(userTeams).values({
      userId: testUserId,
      teamId: testTeamId,
      joinedAt: pastDate,
      isActive: true,
    });
  });

  afterEach(async () => {
    // Cleanup in reverse dependency order
    if (testOrgId) {
      await db.delete(measurements).where(eq(measurements.userId, testUserId));
      await db.delete(userTeams).where(eq(userTeams.userId, testUserId));
      await db.delete(teams).where(eq(teams.organizationId, testOrgId));
      await db.delete(userOrganizations).where(eq(userOrganizations.organizationId, testOrgId));
      await db.delete(users).where(eq(users.id, testUserId));
      await db.delete(users).where(eq(users.id, testSubmitterId));
      await db.delete(organizations).where(eq(organizations.id, testOrgId));
    }
  });

  describe('getMeasurement', () => {
    it('should get a measurement by ID', async () => {
      const [measurement] = await db.insert(measurements).values({
        userId: testUserId,
        submittedBy: testSubmitterId,
        date: new Date('2024-01-15').toISOString(),
        metric: 'FLY10_TIME',
        value: '1.45',
        units: 's',
        age: 24,
        organizationId: testOrgId,
      }).returning();

      const result = await measurementService.getMeasurement(measurement.id);

      expect(result).toBeDefined();
      expect(result!.id).toBe(measurement.id);
      expect(result!.metric).toBe('FLY10_TIME');
      expect(result!.value).toBe('1.450'); // Database returns with precision
    });

    it('should return undefined for non-existent measurement', async () => {
      const result = await measurementService.getMeasurement('non-existent-id');
      expect(result).toBeUndefined();
    });
  });

  describe('createMeasurement', () => {
    it('should create a measurement with calculated age', async () => {
      const measurementData = {
        userId: testUserId,
        date: new Date('2024-01-15').toISOString(),
        metric: 'FLY10_TIME',
        value: '1.45',
      };

      const result = await measurementService.createMeasurement(
        measurementData,
        testSubmitterId,
        undefined,
        undefined,
        { authorizedOrganizationId: testOrgId }
      );

      expect(result).toBeDefined();
      expect(result.userId).toBe(testUserId);
      expect(result.metric).toBe('FLY10_TIME');
      expect(result.value).toBe('1.450'); // Database returns with precision
      expect(result.units).toBe('s'); // Auto-calculated for FLY10_TIME
      expect(result.age).toBe(24); // 2024 - 2000
      expect(result.submittedBy).toBe(testSubmitterId);
      expect(result.isVerified).toBe(false);
    });

    it('should keep the database error as the cause when it wraps it', async () => {
      const error = await measurementService.createMeasurement(
        // PostgreSQL text cannot hold a NUL byte (22021)
        { userId: testUserId, date: '2024-01-15', metric: 'FLY10_TIME', value: '1.45', notes: 'a\u0000b' },
        testSubmitterId,
        undefined,
        undefined,
        { authorizedOrganizationId: testOrgId }
      ).catch((e: unknown) => e);

      expect((error as Error).message).toMatch(/^Failed to create measurement: /);
      expect(getPgErrorCode(error)).toBe('22021');
    });

    it('should auto-assign units based on metric', async () => {
      const testMetrics = ['FLY10_TIME', 'DASH_40YD', 'T_TEST', 'VERTICAL_JUMP', 'RSI'];

      for (const metric of testMetrics) {
        // Query database for the expected unit for this metric
        const [metricConfig] = await db
          .select({ unit: siteMetrics.unit })
          .from(siteMetrics)
          .where(eq(siteMetrics.code, metric));

        const expectedUnits = metricConfig?.unit ?? ''; // Empty string when the metric has no unit

        const result = await measurementService.createMeasurement(
          {
            userId: testUserId,
            date: new Date('2024-01-15').toISOString(),
            metric,
            value: '10.0',
          },
          testSubmitterId,
          undefined,
          undefined,
          { authorizedOrganizationId: testOrgId }
        );

        expect(result.units).toBe(expectedUnits);

        // Cleanup
        await db.delete(measurements).where(eq(measurements.id, result.id));
      }
    });

    it('should auto-assign team if athlete is on exactly one team', async () => {
      const result = await measurementService.createMeasurement(
        {
          userId: testUserId,
          date: new Date().toISOString(),
          metric: 'FLY10_TIME',
          value: '1.50',
        },
        testSubmitterId
      );

      expect(result.teamId).toBe(testTeamId);
      expect(result.teamNameSnapshot).toBe('Test Team');
      expect(result.organizationId).toBe(testOrgId);
      expect(result.teamContextAuto).toBe(true);
    });

    it('should NOT auto-assign team if athlete is on multiple teams', async () => {
      // Create second team
      const [team2] = await db.insert(teams).values({
        name: 'Second Team',
        organizationId: testOrgId,
      }).returning();

      // Add athlete to second team with joinedAt in the past
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 30);
      await db.insert(userTeams).values({
        userId: testUserId,
        teamId: team2.id,
        joinedAt: pastDate,
        isActive: true,
      });

      const result = await measurementService.createMeasurement(
        {
          userId: testUserId,
          date: new Date().toISOString(),
          metric: 'FLY10_TIME',
          value: '1.50',
        },
        testSubmitterId
      );

      expect(result.teamId).toBeNull();
      expect(result.teamContextAuto).toBe(false);

      // Cleanup
      await db.delete(userTeams).where(
        and(eq(userTeams.userId, testUserId), eq(userTeams.teamId, team2.id))
      );
      await db.delete(teams).where(eq(teams.id, team2.id));
    });

    it('should use explicitly provided teamId over auto-assignment', async () => {
      // Create second team
      const [team2] = await db.insert(teams).values({
        name: 'Explicit Team',
        organizationId: testOrgId,
      }).returning();

      const result = await measurementService.createMeasurement(
        {
          userId: testUserId,
          date: new Date().toISOString(),
          metric: 'FLY10_TIME',
          value: '1.50',
          teamId: team2.id,
        },
        testSubmitterId
      );

      expect(result.teamId).toBe(team2.id);
      expect(result.teamNameSnapshot).toBe('Explicit Team');
      expect(result.teamContextAuto).toBe(false);

      // Cleanup
      await db.delete(teams).where(eq(teams.id, team2.id));
    });

    it('should throw error if user not found', async () => {
      await expect(
        measurementService.createMeasurement(
          {
            userId: 'non-existent-user',
            date: new Date().toISOString(),
            metric: 'FLY10_TIME',
            value: '1.50',
          },
          testSubmitterId
        )
      ).rejects.toThrow('User not found');
    });

    it('should handle measurements without team context', async () => {
      // Remove athlete from team
      await db.delete(userTeams).where(
        and(eq(userTeams.userId, testUserId), eq(userTeams.teamId, testTeamId))
      );

      const create = (authorizedOrganizationId?: string) => measurementService.createMeasurement(
        {
          userId: testUserId,
          date: new Date().toISOString(),
          metric: 'FLY10_TIME',
          value: '1.50',
        },
        testSubmitterId,
        undefined,
        undefined,
        { authorizedOrganizationId }
      );

      // Nothing gives the row an organization
      await expect(create()).rejects.toThrow('needs an organization');

      await db.insert(userOrganizations).values({ userId: testUserId, organizationId: testOrgId, role: 'athlete' });
      const result = await create(testOrgId);

      expect(result.organizationId).toBe(testOrgId);
      expect(result.teamId).toBeNull();
      expect(result.teamNameSnapshot).toBeNull();
      expect(result.teamContextAuto).toBe(false);

      // Re-add athlete to team for other tests with joinedAt in the past
      const pastDate = new Date();
      pastDate.setDate(pastDate.getDate() - 30);
      await db.insert(userTeams).values({
        userId: testUserId,
        teamId: testTeamId,
        joinedAt: pastDate,
        isActive: true,
      });
    });
  });

  describe('updateMeasurement', () => {
    it('should update measurement fields', async () => {
      const [measurement] = await db.insert(measurements).values({
        userId: testUserId,
        submittedBy: testSubmitterId,
        date: new Date('2024-01-15').toISOString(),
        metric: 'FLY10_TIME',
        value: '1.45',
        units: 's',
        age: 24,
        notes: 'Original notes',
        organizationId: testOrgId,
      }).returning();

      const result = await measurementService.updateMeasurement(measurement.id, {
        value: '1.40',
        notes: 'Updated notes',
      }, testOrgId);

      expect(result.value).toBe('1.400'); // Database returns with precision
      expect(result.notes).toBe('Updated notes');
      expect(result.metric).toBe('FLY10_TIME'); // Unchanged
    });

    it('should throw error when trying to update only submittedBy', async () => {
      const [measurement] = await db.insert(measurements).values({
        userId: testUserId,
        submittedBy: testSubmitterId,
        date: new Date('2024-01-15').toISOString(),
        metric: 'FLY10_TIME',
        value: '1.45',
        units: 's',
        age: 24,
        organizationId: testOrgId,
      }).returning();

      // Attempting to update only submittedBy should throw because it's not a valid field
      await expect(
        measurementService.updateMeasurement(measurement.id, {
          submittedBy: 'different-user',
        } as any, testOrgId)
      ).rejects.toThrow('No valid fields to update');
    });

    it('should handle null notes', async () => {
      const [measurement] = await db.insert(measurements).values({
        userId: testUserId,
        submittedBy: testSubmitterId,
        date: new Date('2024-01-15').toISOString(),
        metric: 'FLY10_TIME',
        value: '1.45',
        units: 's',
        age: 24,
        notes: 'Original notes',
        organizationId: testOrgId,
      }).returning();

      const result = await measurementService.updateMeasurement(measurement.id, {
        notes: null,
      }, testOrgId);

      expect(result.notes).toBeNull();
    });

    it('should prevent updating submittedBy to maintain audit trail', async () => {
      // Create a measurement with coach as submitter
      const [measurement] = await db.insert(measurements).values({
        userId: testUserId,
        submittedBy: testSubmitterId, // Original submitter (coach)
        date: new Date('2024-01-15').toISOString(),
        metric: 'FLY10_TIME',
        value: '1.45',
        units: 's',
        age: 24,
        organizationId: testOrgId,
      }).returning();

      // Attempt to update the measurement with a different submittedBy value
      // This should be silently ignored since submittedBy is excluded from updateData
      const result = await measurementService.updateMeasurement(measurement.id, {
        value: '1.40',
        notes: 'Updated notes',
        submittedBy: 'attacker-id', // This should be ignored
      } as any, testOrgId);

      // Verify submittedBy was NOT changed (audit trail preserved)
      expect(result.submittedBy).toBe(testSubmitterId); // Still the original submitter
      expect(result.value).toBe('1.400'); // But other fields were updated
      expect(result.notes).toBe('Updated notes');
    });
  });

  describe('deleteMeasurement', () => {
    it('should delete a measurement', async () => {
      const [measurement] = await db.insert(measurements).values({
        userId: testUserId,
        submittedBy: testSubmitterId,
        date: new Date('2024-01-15').toISOString(),
        metric: 'FLY10_TIME',
        value: '1.45',
        units: 's',
        age: 24,
        organizationId: testOrgId,
      }).returning();

      await measurementService.deleteMeasurement(measurement.id, testOrgId);

      const result = await db.select().from(measurements)
        .where(eq(measurements.id, measurement.id));

      expect(result).toHaveLength(0);
    });
  });

  describe('verifyMeasurement', () => {
    it('should mark measurement as verified', async () => {
      const [measurement] = await db.insert(measurements).values({
        userId: testUserId,
        submittedBy: testSubmitterId,
        date: new Date('2024-01-15').toISOString(),
        metric: 'FLY10_TIME',
        value: '1.45',
        units: 's',
        age: 24,
        isVerified: false,
        organizationId: testOrgId,
      }).returning();

      const result = await measurementService.verifyMeasurement(
        measurement.id,
        testSubmitterId
      );

      expect(result.isVerified).toBe(true);
      expect(result.verifiedBy).toBe(testSubmitterId);
    });
  });

  describe('getAthleteActiveTeamsAtDate', () => {
    it('should return active teams at measurement date', async () => {
      const measurementDate = new Date('2024-06-15');

      // Ensure athlete is active on team at that date
      await db.update(userTeams)
        .set({ joinedAt: new Date('2024-01-01') })
        .where(and(
          eq(userTeams.userId, testUserId),
          eq(userTeams.teamId, testTeamId)
        ));

      const result = await measurementService.getAthleteActiveTeamsAtDate(
        testUserId,
        measurementDate
      );

      expect(result).toHaveLength(1);
      expect(result[0].teamId).toBe(testTeamId);
      expect(result[0].teamName).toBe('Test Team');
      expect(result[0].organizationId).toBe(testOrgId);
    });

    it('should not return teams joined after measurement date', async () => {
      const measurementDate = new Date('2024-01-01');

      // Set join date after measurement
      await db.update(userTeams)
        .set({ joinedAt: new Date('2024-06-01') })
        .where(and(
          eq(userTeams.userId, testUserId),
          eq(userTeams.teamId, testTeamId)
        ));

      const result = await measurementService.getAthleteActiveTeamsAtDate(
        testUserId,
        measurementDate
      );

      expect(result).toHaveLength(0);
    });

    it('should not return teams left before measurement date', async () => {
      const measurementDate = new Date('2024-06-15');

      // Set left date before measurement
      await db.update(userTeams)
        .set({
          joinedAt: new Date('2024-01-01'),
          leftAt: new Date('2024-03-01'),
          isActive: false,
        })
        .where(and(
          eq(userTeams.userId, testUserId),
          eq(userTeams.teamId, testTeamId)
        ));

      const result = await measurementService.getAthleteActiveTeamsAtDate(
        testUserId,
        measurementDate
      );

      expect(result).toHaveLength(0);

      // Restore active status for other tests
      await db.update(userTeams)
        .set({ leftAt: null, isActive: true })
        .where(and(
          eq(userTeams.userId, testUserId),
          eq(userTeams.teamId, testTeamId)
        ));
    });

    it('should not return archived teams', async () => {
      const measurementDate = new Date('2024-06-15');

      // Archive the team
      await db.update(teams)
        .set({ isArchived: true, archivedAt: new Date('2024-05-01') })
        .where(eq(teams.id, testTeamId));

      const result = await measurementService.getAthleteActiveTeamsAtDate(
        testUserId,
        measurementDate
      );

      expect(result).toHaveLength(0);

      // Restore for other tests
      await db.update(teams)
        .set({ isArchived: false, archivedAt: null })
        .where(eq(teams.id, testTeamId));
    });
  });

  describe('getMeasurements', () => {
    beforeEach(async () => {
      // Create test measurements
      await db.insert(measurements).values([
        {
          userId: testUserId,
          submittedBy: testSubmitterId,
          date: new Date('2024-01-15').toISOString(),
          metric: 'FLY10_TIME',
          value: '1.45',
          units: 's',
          age: 24,
          isVerified: true,
          organizationId: testOrgId,
        },
        {
          userId: testUserId,
          submittedBy: testSubmitterId,
          date: new Date('2024-02-15').toISOString(),
          metric: 'VERTICAL_JUMP',
          value: '32.5',
          units: 'in',
          age: 24,
          isVerified: false,
          organizationId: testOrgId,
        },
      ]);
    });

    it('should filter by userId', async () => {
      const result = await measurementService.getMeasurements({
        userId: testUserId,
        includeUnverified: true, // Include both verified and unverified
      }, true); // Allow cross-organization (site admin context)

      expect(result.measurements.length).toBeGreaterThanOrEqual(2);
      expect(result.measurements.every(m => m.userId === testUserId)).toBe(true);
    });

    it('should filter by metric', async () => {
      const result = await measurementService.getMeasurements({
        userId: testUserId,
        metric: 'FLY10_TIME',
      }, true); // Allow cross-organization (site admin context)

      expect(result.measurements.length).toBeGreaterThanOrEqual(1);
      expect(result.measurements.every(m => m.metric === 'FLY10_TIME')).toBe(true);
    });

    it('should exclude unverified by default', async () => {
      const result = await measurementService.getMeasurements({
        userId: testUserId,
        includeUnverified: false,
      }, true); // Allow cross-organization (site admin context)

      expect(result.measurements.every(m => m.isVerified === true)).toBe(true);
    });

    it('should include unverified when requested', async () => {
      const result = await measurementService.getMeasurements({
        userId: testUserId,
        includeUnverified: true,
      }, true); // Allow cross-organization (site admin context)

      const hasUnverified = result.measurements.some(m => m.isVerified === false);
      expect(hasUnverified).toBe(true);
    });

    it('should filter by date range', async () => {
      const result = await measurementService.getMeasurements({
        userId: testUserId,
        dateFrom: '2024-02-01',
        dateTo: '2024-02-28',
        includeUnverified: true,
      }, true); // Allow cross-organization (site admin context)

      expect(result.measurements.length).toBeGreaterThanOrEqual(1);
      expect(result.measurements.every(m => {
        const date = new Date(m.date);
        return date >= new Date('2024-02-01') && date <= new Date('2024-02-28');
      })).toBe(true);
    });

    describe('Birth Year Filtering', () => {
      let user1995Id: string;
      let user2005Id: string;
      let userNoBirthYearId: string;

      beforeEach(async () => {
        const uniqueSuffix = `${Date.now()}-${Math.random().toString(36).substring(7)}`;

        // Create user born in 1995
        const [user1995] = await db.insert(users).values({
          username: `athlete1995${uniqueSuffix}`,
          emails: ['athlete1995@test.com'],
          password: 'hashedpassword',
          firstName: 'Athlete',
          lastName: '1995',
          fullName: 'Athlete 1995',
          birthDate: new Date('1995-06-15').toISOString(),
          birthYear: 1995,
          sports: ['Soccer'],
        }).returning();
        user1995Id = user1995.id;

        // Create user born in 2005
        const [user2005] = await db.insert(users).values({
          username: `athlete2005${uniqueSuffix}`,
          emails: ['athlete2005@test.com'],
          password: 'hashedpassword',
          firstName: 'Athlete',
          lastName: '2005',
          fullName: 'Athlete 2005',
          birthDate: new Date('2005-03-20').toISOString(),
          birthYear: 2005,
          sports: ['Soccer'],
        }).returning();
        user2005Id = user2005.id;

        // Create user without birth year (NULL birthDate)
        const [userNoBirthYear] = await db.insert(users).values({
          username: `athleteNoBY${uniqueSuffix}`,
          emails: ['athletenoby@test.com'],
          password: 'hashedpassword',
          firstName: 'Athlete',
          lastName: 'NoBY',
          fullName: 'Athlete NoBY',
          birthDate: null,
          birthYear: null,
          sports: ['Soccer'],
        }).returning();
        userNoBirthYearId = userNoBirthYear.id;

        // Create measurements for each user
        await db.insert(measurements).values([
          {
            userId: user1995Id,
            submittedBy: testSubmitterId,
            date: new Date('2024-01-15').toISOString(),
            metric: 'FLY10_TIME',
            value: '1.35',
            units: 's',
            age: 29,
            isVerified: true,
            organizationId: testOrgId,
          },
          {
            userId: user2005Id,
            submittedBy: testSubmitterId,
            date: new Date('2024-01-15').toISOString(),
            metric: 'FLY10_TIME',
            value: '1.50',
            units: 's',
            age: 19,
            isVerified: true,
            organizationId: testOrgId,
          },
          {
            userId: userNoBirthYearId,
            submittedBy: testSubmitterId,
            date: new Date('2024-01-15').toISOString(),
            metric: 'FLY10_TIME',
            value: '1.45',
            units: 's',
            age: 0, // Age is 0 when birth year is NULL (cannot be calculated)
            isVerified: true,
            organizationId: testOrgId,
          },
        ]);
      });

      afterEach(async () => {
        // Cleanup test users and measurements
        // Use try-catch to prevent test suite failures if cleanup fails
        try {
          // Delete measurements first (foreign key constraint)
          await db.delete(measurements).where(eq(measurements.userId, user1995Id));
          await db.delete(measurements).where(eq(measurements.userId, user2005Id));
          await db.delete(measurements).where(eq(measurements.userId, userNoBirthYearId));
          // Then delete users
          await db.delete(users).where(eq(users.id, user1995Id));
          await db.delete(users).where(eq(users.id, user2005Id));
          await db.delete(users).where(eq(users.id, userNoBirthYearId));
        } catch (error) {
          console.error('Test cleanup failed:', error);
        }
      });

      it('should filter measurements by birthYearFrom', async () => {
        const result = await measurementService.getMeasurements({
          metric: 'FLY10_TIME',
          birthYearFrom: 2000,
          includeUnknownBirthYear: true,
          organizationId: testOrgId,
        }, true);

        // Should include user2005 (2005 >= 2000) and userNoBirthYear (NULL included)
        // Should exclude user1995 (1995 < 2000)
        const userIds = result.measurements.map(m => m.userId);
        expect(userIds).toContain(user2005Id);
        expect(userIds).toContain(userNoBirthYearId);
        expect(userIds).not.toContain(user1995Id);
      });

      it('should filter measurements by birthYearTo', async () => {
        const result = await measurementService.getMeasurements({
          metric: 'FLY10_TIME',
          birthYearTo: 2000,
          includeUnknownBirthYear: true,
          organizationId: testOrgId,
        }, true);

        // Should include user1995 (1995 <= 2000) and userNoBirthYear (NULL included)
        // Should exclude user2005 (2005 > 2000)
        const userIds = result.measurements.map(m => m.userId);
        expect(userIds).toContain(user1995Id);
        expect(userIds).toContain(userNoBirthYearId);
        expect(userIds).not.toContain(user2005Id);
      });

      it('should filter measurements by birth year range', async () => {
        const result = await measurementService.getMeasurements({
          metric: 'FLY10_TIME',
          birthYearFrom: 2000,
          birthYearTo: 2010,
          includeUnknownBirthYear: true,
          organizationId: testOrgId,
        }, true);

        // Should include user2005 (2000 <= 2005 <= 2010) and userNoBirthYear (NULL included)
        // Should exclude user1995 (1995 < 2000)
        const userIds = result.measurements.map(m => m.userId);
        expect(userIds).toContain(user2005Id);
        expect(userIds).toContain(userNoBirthYearId);
        expect(userIds).not.toContain(user1995Id);
      });

      it('should include users with NULL birthYear when filtering', async () => {
        const result = await measurementService.getMeasurements({
          metric: 'FLY10_TIME',
          birthYearFrom: 2020, // Very restrictive filter
          includeUnknownBirthYear: true,
          organizationId: testOrgId,
        }, true);

        // Should still include userNoBirthYear (NULL included when includeUnknownBirthYear is true)
        const userIds = result.measurements.map(m => m.userId);
        expect(userIds).toContain(userNoBirthYearId);

        // Should exclude all others
        expect(userIds).not.toContain(user1995Id);
        expect(userIds).not.toContain(user2005Id);
      });

      it('should return correct count with birth year filters', async () => {
        const result = await measurementService.getMeasurements({
          metric: 'FLY10_TIME',
          birthYearFrom: 2000,
          birthYearTo: 2010,
          includeUnknownBirthYear: true,
          organizationId: testOrgId,
        }, true);

        // Should include: user2005 (2005 in range), userNoBirthYear (NULL included),
        // and testUserId (2000 in range from parent beforeEach)
        const userIds = result.measurements.map(m => m.userId);
        expect(userIds).toContain(user2005Id);
        expect(userIds).toContain(userNoBirthYearId);
        expect(userIds).toContain(testUserId); // Parent test user born 2000

        // Should have 3 measurements total
        expect(result.total).toBeGreaterThanOrEqual(3);
        expect(result.measurements.length).toBeGreaterThanOrEqual(3);
      });

      it('should exclude users with NULL birthYear when includeUnknownBirthYear is false', async () => {
        const result = await measurementService.getMeasurements({
          metric: 'FLY10_TIME',
          birthYearFrom: 2000,
          birthYearTo: 2010,
          includeUnknownBirthYear: false,
          organizationId: testOrgId,
        }, true);

        // Should include users in range (user2005, testUserId) but NOT userNoBirthYear
        const userIds = result.measurements.map(m => m.userId);
        expect(userIds).toContain(user2005Id);
        expect(userIds).toContain(testUserId); // Parent test user born 2000
        expect(userIds).not.toContain(userNoBirthYearId); // NULL excluded when false

        // Should exclude user1995 (out of range)
        expect(userIds).not.toContain(user1995Id);
      });

      it('should exclude users with NULL birthYear when includeUnknownBirthYear is undefined', async () => {
        const result = await measurementService.getMeasurements({
          metric: 'FLY10_TIME',
          birthYearFrom: 2000,
          birthYearTo: 2010,
          // includeUnknownBirthYear is undefined (default behavior)
        }, true);

        // Should include users in range but NOT userNoBirthYear (default excludes NULL)
        const userIds = result.measurements.map(m => m.userId);
        expect(userIds).toContain(user2005Id);
        expect(userIds).toContain(testUserId); // Parent test user born 2000
        expect(userIds).not.toContain(userNoBirthYearId); // NULL excluded by default

        // Should exclude user1995 (out of range)
        expect(userIds).not.toContain(user1995Id);
      });
    });
  });
});
