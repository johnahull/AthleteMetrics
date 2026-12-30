import { describe, it, expect, beforeEach, afterEach, beforeAll } from 'vitest';
import { storage } from '../storage';
import { db } from '../db';
import { siteBenchmarks, customBenchmarks, organizationBenchmarks, siteMetrics, organizations, users } from '@shared/schema';
import { eq } from 'drizzle-orm';

describe('Benchmark Storage', () => {
  let testOrgId: string;
  let siteAdminUserId: string;
  let testMetricCode: string;
  let createdBenchmarkIds: string[] = [];
  let uniqueSuffix: string;

  beforeAll(async () => {
    // Safety check: prevent running tests against production database
    const dbUrl = process.env.DATABASE_URL || '';
    const allowTestDb = process.env.ALLOW_TEST_DATABASE === 'true';

    if (!dbUrl.includes('test') && !dbUrl.includes('localhost') && !allowTestDb) {
      throw new Error('DATABASE_URL must include "test" or "localhost" for safety.');
    }
  });

  beforeEach(async () => {
    createdBenchmarkIds = [];

    // Create unique suffix to avoid race conditions
    uniqueSuffix = `${Date.now()}-${Math.random().toString(36).substring(7)}`;

    // Create test organization
    const [org] = await db.insert(organizations).values({
      name: `Test Org Benchmarks ${uniqueSuffix}`,
      description: 'Test organization for benchmark storage tests',
    }).returning();
    testOrgId = org.id;

    // Create site admin user
    const [siteAdmin] = await db.insert(users).values({
      username: `siteadmin${uniqueSuffix}`,
      emails: ['siteadmin@example.com'],
      password: 'hashedpassword',
      firstName: 'Site',
      lastName: 'Admin',
      fullName: 'Site Admin',
      isSiteAdmin: true,
    }).returning();
    siteAdminUserId = siteAdmin.id;

    // Create test metric FLY10_TIME (use unique name if it already exists)
    testMetricCode = 'FLY10_TIME';

    // Try to insert, or use existing if it already exists (e.g., from seed data)
    try {
      await db.insert(siteMetrics).values({
        code: testMetricCode,
        label: '10-Yard Fly Time',
        category: 'speed',
        unit: 's',
        lowerIsBetter: true,
        isSystemDefault: true,
        isActive: true,
      }).onConflictDoNothing();
    } catch (error) {
      // Metric already exists, which is fine
      console.log(`Metric ${testMetricCode} already exists, continuing...`);
    }
  });

  afterEach(async () => {
    // Clean up created benchmarks
    if (createdBenchmarkIds.length > 0) {
      await db.delete(siteBenchmarks).where(
        eq(siteBenchmarks.id, createdBenchmarkIds[0])
      );
    }

    // Clean up test organization and users (cascades)
    await db.delete(organizations).where(eq(organizations.id, testOrgId));
    await db.delete(users).where(eq(users.id, siteAdminUserId));
  });

  describe('Site Benchmarks CRUD', () => {
    // Cycle 1: createSiteBenchmark() inserts and returns benchmark
    it('should create a site benchmark and return it', async () => {
      const benchmarkData = {
        metricCode: testMetricCode,
        name: `Elite Speed Test ${uniqueSuffix}`,
        description: 'Test benchmark for elite speed',
        benchmarkValue: 1.00,
        comparisonOperator: 'lte' as const,
        gender: 'Male' as const,
        ageMin: 18,
        ageMax: 22,
        isActive: true,
        displayOrder: 1,
      };

      const created = await storage.createSiteBenchmark(benchmarkData, siteAdminUserId);

      expect(created).toBeDefined();
      expect(created.id).toBeDefined();
      expect(created.metricCode).toBe(testMetricCode);
      expect(created.name).toBe(`Elite Speed Test ${uniqueSuffix}`);
      expect(created.benchmarkValue).toBe('1.000'); // Decimal returned as string
      expect(created.comparisonOperator).toBe('lte');
      expect(created.createdBy).toBe(siteAdminUserId);

      createdBenchmarkIds.push(created.id);
    });

    // Cycle 2: getSiteBenchmark(id) returns benchmark or null
    it('should get a site benchmark by id', async () => {
      // Create a benchmark first
      const created = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Test Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.50,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created.id);

      const fetched = await storage.getSiteBenchmark(created.id);

      expect(fetched).toBeDefined();
      expect(fetched?.id).toBe(created.id);
      expect(fetched?.name).toBe(`Test Benchmark ${uniqueSuffix}`);
    });

    it('should return undefined for non-existent benchmark', async () => {
      const result = await storage.getSiteBenchmark('non-existent-id');
      expect(result).toBeUndefined();
    });

    // Cycle 3: getAllSiteBenchmarks() returns all active benchmarks
    it('should get all active site benchmarks', async () => {
      // Create multiple benchmarks
      const created1 = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Benchmark 1 ${uniqueSuffix}`,
        benchmarkValue: 1.00,
        isActive: true,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created1.id);

      const created2 = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Benchmark 2 ${uniqueSuffix}`,
        benchmarkValue: 1.50,
        isActive: false, // Inactive
      }, siteAdminUserId);
      createdBenchmarkIds.push(created2.id);

      const activeBenchmarks = await storage.getSiteBenchmarks();

      const ourBenchmarks = activeBenchmarks.filter(b =>
        b.id === created1.id || b.id === created2.id
      );

      expect(ourBenchmarks.length).toBe(1); // Only active one
      expect(ourBenchmarks[0].id).toBe(created1.id);
    });

    it('should get all site benchmarks including inactive when requested', async () => {
      const created1 = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Active Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.00,
        isActive: true,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created1.id);

      const created2 = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Inactive Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.50,
        isActive: false,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created2.id);

      const allBenchmarks = await storage.getSiteBenchmarks({ includeInactive: true });

      const ourBenchmarks = allBenchmarks.filter(b =>
        b.id === created1.id || b.id === created2.id
      );

      expect(ourBenchmarks.length).toBe(2); // Both active and inactive
    });

    // Cycle 4: updateSiteBenchmark() updates fields
    it('should update a site benchmark', async () => {
      const created = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Original Name ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created.id);

      const updated = await storage.updateSiteBenchmark(created.id, {
        name: `Updated Name ${uniqueSuffix}`,
        benchmarkValue: 2.00,
        description: 'Updated description',
      });

      expect(updated.name).toBe(`Updated Name ${uniqueSuffix}`);
      expect(updated.benchmarkValue).toBe('2.000');
      expect(updated.description).toBe('Updated description');
      expect(updated.updatedAt).toBeDefined();
    });

    // Cycle 5: deleteSiteBenchmark() deletes benchmark
    it('should delete a site benchmark', async () => {
      const created = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `To Be Deleted ${uniqueSuffix}`,
        benchmarkValue: 1.00,
        isSystemDefault: false,
      }, siteAdminUserId);

      await storage.deleteSiteBenchmark(created.id);

      const fetched = await storage.getSiteBenchmark(created.id);
      expect(fetched).toBeUndefined();
    });

    it('should not delete system default benchmarks', async () => {
      const created = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `System Default ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created.id);

      // Manually set as system default
      await db.update(siteBenchmarks)
        .set({ isSystemDefault: true })
        .where(eq(siteBenchmarks.id, created.id));

      await expect(storage.deleteSiteBenchmark(created.id))
        .rejects.toThrow('Cannot delete system default benchmark');
    });

    // Cycle 6: toggleSiteBenchmarkStatus() flips is_active
    it('should toggle site benchmark active status', async () => {
      const created = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Toggle Test ${uniqueSuffix}`,
        benchmarkValue: 1.00,
        isActive: true,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created.id);

      // Toggle to inactive
      const toggled = await storage.toggleSiteBenchmarkStatus(created.id, false);
      expect(toggled.isActive).toBe(false);

      // Toggle back to active
      const toggledAgain = await storage.toggleSiteBenchmarkStatus(created.id, true);
      expect(toggledAgain.isActive).toBe(true);
    });
  });

  describe('Custom Benchmarks CRUD', () => {
    // Cycle 7: createCustomBenchmark() inserts with organization_id
    it('should create a custom benchmark with organization_id', async () => {
      const benchmarkData = {
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: `Team Custom Benchmark ${uniqueSuffix}`,
        description: 'Custom benchmark for our team',
        benchmarkValue: 1.20,
        comparisonOperator: 'lte' as const,
      };

      const created = await storage.createCustomBenchmark(benchmarkData, siteAdminUserId);

      expect(created).toBeDefined();
      expect(created.id).toBeDefined();
      expect(created.organizationId).toBe(testOrgId);
      expect(created.metricCode).toBe(testMetricCode);
      expect(created.name).toBe(`Team Custom Benchmark ${uniqueSuffix}`);
      expect(created.benchmarkValue).toBe('1.200');

      createdBenchmarkIds.push(created.id);
    });

    // Cycle 8: getCustomBenchmarksForOrg() returns only that org's benchmarks
    it('should get custom benchmarks for specific organization', async () => {
      const created1 = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: `Org 1 Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created1.id);

      // Create another org and benchmark
      const [org2] = await db.insert(organizations).values({
        name: `Other Org ${Date.now()}`,
      }).returning();

      const created2 = await storage.createCustomBenchmark({
        organizationId: org2.id,
        metricCode: testMetricCode,
        name: `Org 2 Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.50,
      }, siteAdminUserId);

      const org1Benchmarks = await storage.getCustomBenchmarksForOrg(testOrgId);
      const org2Benchmarks = await storage.getCustomBenchmarksForOrg(org2.id);

      // Clean up
      await db.delete(customBenchmarks).where(eq(customBenchmarks.id, created2.id));
      await db.delete(organizations).where(eq(organizations.id, org2.id));

      expect(org1Benchmarks.some(b => b.id === created1.id)).toBe(true);
      expect(org1Benchmarks.some(b => b.id === created2.id)).toBe(false);
      expect(org2Benchmarks.some(b => b.id === created2.id)).toBe(true);
      expect(org2Benchmarks.some(b => b.id === created1.id)).toBe(false);
    });

    // Cycle 9: Verify isolation - org benchmarks don't leak to other orgs
    it('should NOT return other organization benchmarks', async () => {
      const created = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: `Private Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created.id);

      // Create another org
      const [otherOrg] = await db.insert(organizations).values({
        name: `Isolated Org ${Date.now()}`,
      }).returning();

      const otherOrgBenchmarks = await storage.getCustomBenchmarksForOrg(otherOrg.id);

      // Clean up
      await db.delete(organizations).where(eq(organizations.id, otherOrg.id));

      expect(otherOrgBenchmarks.some(b => b.id === created.id)).toBe(false);
    });

    // Cycle 10: updateCustomBenchmark() only updates if org_id matches
    it('should update custom benchmark for correct organization', async () => {
      const created = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: `Original Custom ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created.id);

      const updated = await storage.updateCustomBenchmark(testOrgId, created.id, {
        name: `Updated Custom ${uniqueSuffix}`,
        benchmarkValue: 2.00,
      });

      expect(updated.name).toBe(`Updated Custom ${uniqueSuffix}`);
      expect(updated.benchmarkValue).toBe('2.000');
    });

    it('should not update custom benchmark for wrong organization', async () => {
      const created = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: `Protected Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created.id);

      // Create another org
      const [otherOrg] = await db.insert(organizations).values({
        name: `Wrong Org ${Date.now()}`,
      }).returning();

      await expect(
        storage.updateCustomBenchmark(otherOrg.id, created.id, { name: 'Hacked' })
      ).rejects.toThrow('not found');

      // Clean up
      await db.delete(organizations).where(eq(organizations.id, otherOrg.id));
    });

    // Cycle 11: deleteCustomBenchmark() only deletes if org_id matches
    it('should delete custom benchmark for correct organization', async () => {
      const created = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: `To Be Deleted ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);

      await storage.deleteCustomBenchmark(testOrgId, created.id);

      const benchmarks = await storage.getCustomBenchmarksForOrg(testOrgId);
      expect(benchmarks.some(b => b.id === created.id)).toBe(false);
    });

    it('should not delete custom benchmark for wrong organization', async () => {
      const created = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: 'Protected from Deletion',
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(created.id);

      // Create another org
      const [otherOrg] = await db.insert(organizations).values({
        name: `Unauthorized Org ${Date.now()}`,
      }).returning();

      await expect(
        storage.deleteCustomBenchmark(otherOrg.id, created.id)
      ).rejects.toThrow('not found');

      // Clean up
      await db.delete(organizations).where(eq(organizations.id, otherOrg.id));

      // Verify it still exists
      const benchmarks = await storage.getCustomBenchmarksForOrg(testOrgId);
      expect(benchmarks.some(b => b.id === created.id)).toBe(true);
    });
  });

  describe('Organization Benchmarks Enablement', () => {
    // Cycle 12: getOrganizationBenchmarks() returns both site and custom benchmarks
    it('should get all enabled benchmarks for organization (site + custom)', async () => {
      // Create a site benchmark
      const siteBenchmark = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: 'Site Benchmark',
        benchmarkValue: 1.00,
        isActive: true,
      }, siteAdminUserId);
      createdBenchmarkIds.push(siteBenchmark.id);

      // Enable site benchmark for org
      await storage.enableBenchmarkForOrg(testOrgId, siteBenchmark.id, 'site');

      // Create a custom benchmark for org
      const customBenchmark = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: 'Custom Benchmark',
        benchmarkValue: 1.20,
      }, siteAdminUserId);
      createdBenchmarkIds.push(customBenchmark.id);

      // Enable custom benchmark for org
      await storage.enableBenchmarkForOrg(testOrgId, customBenchmark.id, 'custom');

      const orgBenchmarks = await storage.getOrganizationBenchmarks(testOrgId);

      expect(orgBenchmarks.length).toBeGreaterThanOrEqual(2);
      const siteBm = orgBenchmarks.find(b => b.benchmarkId === siteBenchmark.id && b.benchmarkType === 'site');
      const customBm = orgBenchmarks.find(b => b.benchmarkId === customBenchmark.id && b.benchmarkType === 'custom');

      expect(siteBm).toBeDefined();
      expect(siteBm?.isEnabled).toBe(true);
      expect(customBm).toBeDefined();
      expect(customBm?.isEnabled).toBe(true);
    });

    // Cycle 13: enableBenchmarkForOrg() creates organization_benchmarks record
    it('should enable a site benchmark for organization', async () => {
      const siteBenchmark = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: 'Elite Benchmark',
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(siteBenchmark.id);

      const enabled = await storage.enableBenchmarkForOrg(testOrgId, siteBenchmark.id, 'site');

      expect(enabled).toBeDefined();
      expect(enabled.organizationId).toBe(testOrgId);
      expect(enabled.benchmarkId).toBe(siteBenchmark.id);
      expect(enabled.benchmarkType).toBe('site');
      expect(enabled.isEnabled).toBe(true);
    });

    describe('enableBenchmarkForOrg ID validation', () => {
      it('should enable a site benchmark whose id is a text slug (seeded rows)', async () => {
        const slug = `test-slug-${uniqueSuffix}`;
        await db.insert(siteBenchmarks).values({
          id: slug,
          metricCode: testMetricCode,
          name: `Slug Benchmark ${uniqueSuffix}`,
          benchmarkValue: '1.000',
          comparisonOperator: 'lte',
        });

        try {
          const enabled = await storage.enableBenchmarkForOrg(testOrgId, slug, 'site');
          expect(enabled.benchmarkId).toBe(slug);
          expect(enabled.benchmarkType).toBe('site');
          expect(enabled.isEnabled).toBe(true);

          const orgBenchmarks = await storage.getOrganizationBenchmarks(testOrgId);
          expect(orgBenchmarks.find(b => b.benchmarkId === slug && b.benchmarkType === 'site')).toBeDefined();
        } finally {
          await db.delete(organizationBenchmarks).where(eq(organizationBenchmarks.benchmarkId, slug));
          await db.delete(siteBenchmarks).where(eq(siteBenchmarks.id, slug));
        }
      });

      it('should reject a malformed site benchmark id', async () => {
        await expect(
          storage.enableBenchmarkForOrg(testOrgId, 'a b!', 'site')
        ).rejects.toThrow('Invalid benchmark ID format');
      });

      it('should throw not found for a non-existent site benchmark slug', async () => {
        await expect(
          storage.enableBenchmarkForOrg(testOrgId, `no-such-slug-${uniqueSuffix}`, 'site')
        ).rejects.toThrow('Site benchmark not found');
      });

      it('should still reject a non-UUID id for a custom benchmark', async () => {
        await expect(
          storage.enableBenchmarkForOrg(testOrgId, 'not-a-uuid', 'custom')
        ).rejects.toThrow('Invalid benchmark ID format');
      });

      it('should still reject an invalid organization id', async () => {
        await expect(
          storage.enableBenchmarkForOrg('not-a-uuid', 'd1-soc-dash40-d1-avg', 'site')
        ).rejects.toThrow('Invalid organization ID format');
      });

      it('should still reject a custom benchmark that belongs to another organization', async () => {
        const [otherOrg] = await db.insert(organizations).values({
          name: `Other Org Benchmarks ${uniqueSuffix}`,
        }).returning();
        try {
          const custom = await storage.createCustomBenchmark({
            organizationId: otherOrg.id,
            metricCode: testMetricCode,
            name: 'Other Org Custom',
            benchmarkValue: 1.10,
          }, siteAdminUserId);
          await expect(
            storage.enableBenchmarkForOrg(testOrgId, custom.id, 'custom')
          ).rejects.toThrow('does not belong to organization');
        } finally {
          await db.delete(organizations).where(eq(organizations.id, otherOrg.id));
        }
      });
    });

    it('should enable a custom benchmark for organization', async () => {
      const customBenchmark = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: 'Team Custom',
        benchmarkValue: 1.10,
      }, siteAdminUserId);
      createdBenchmarkIds.push(customBenchmark.id);

      const enabled = await storage.enableBenchmarkForOrg(testOrgId, customBenchmark.id, 'custom');

      expect(enabled.benchmarkType).toBe('custom');
      expect(enabled.isEnabled).toBe(true);
    });

    // Cycle 14: disableBenchmarkForOrg() sets is_enabled to false
    it('should disable a benchmark for organization', async () => {
      const siteBenchmark = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `To Be Disabled ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(siteBenchmark.id);

      // Enable first
      await storage.enableBenchmarkForOrg(testOrgId, siteBenchmark.id, 'site');

      // Then disable
      const disabled = await storage.disableBenchmarkForOrg(testOrgId, siteBenchmark.id, 'site');

      expect(disabled.isEnabled).toBe(false);
      expect(disabled.benchmarkId).toBe(siteBenchmark.id);
    });

    it('should only return enabled benchmarks by default', async () => {
      const siteBenchmark1 = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Enabled Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(siteBenchmark1.id);

      const siteBenchmark2 = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Disabled Benchmark ${uniqueSuffix}`,
        benchmarkValue: 1.50,
      }, siteAdminUserId);
      createdBenchmarkIds.push(siteBenchmark2.id);

      await storage.enableBenchmarkForOrg(testOrgId, siteBenchmark1.id, 'site');
      const enabled2 = await storage.enableBenchmarkForOrg(testOrgId, siteBenchmark2.id, 'site');
      await storage.disableBenchmarkForOrg(testOrgId, siteBenchmark2.id, 'site');

      const orgBenchmarks = await storage.getOrganizationBenchmarks(testOrgId);
      const ourBenchmarks = orgBenchmarks.filter(b =>
        b.benchmarkId === siteBenchmark1.id || b.benchmarkId === siteBenchmark2.id
      );

      // Should only return enabled benchmark
      expect(ourBenchmarks.length).toBe(1);
      expect(ourBenchmarks[0].benchmarkId).toBe(siteBenchmark1.id);
      expect(ourBenchmarks[0].isEnabled).toBe(true);
    });

    // Cycle 15: disableBenchmarkForOrg() updates settings
    it('should update organization benchmark settings', async () => {
      const siteBenchmark = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Benchmark for Settings ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(siteBenchmark.id);

      const enabled = await storage.enableBenchmarkForOrg(testOrgId, siteBenchmark.id, 'site');

      const updated = await storage.disableBenchmarkForOrg(testOrgId, siteBenchmark.id, 'site');

      expect(updated.isEnabled).toBe(false);
      expect(updated.benchmarkId).toBe(siteBenchmark.id);
    });

    it('should not update benchmark settings for wrong organization', async () => {
      const siteBenchmark = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: `Protected Settings ${uniqueSuffix}`,
        benchmarkValue: 1.00,
      }, siteAdminUserId);
      createdBenchmarkIds.push(siteBenchmark.id);

      await storage.enableBenchmarkForOrg(testOrgId, siteBenchmark.id, 'site');

      // Create another org
      const [otherOrg] = await db.insert(organizations).values({
        name: `Other Org ${Date.now()}`,
      }).returning();

      await expect(
        storage.disableBenchmarkForOrg(otherOrg.id, siteBenchmark.id, 'site')
      ).rejects.toThrow('not found');

      // Clean up
      await db.delete(organizations).where(eq(organizations.id, otherOrg.id));
    });
  });

  // Cascade Delete Tests
  describe('Cascade Deletes', () => {
    // These tests verify PostgreSQL triggers from migration 0024_add_benchmarks_system.sql
    // Triggers are applied via scripts/apply-cascade-triggers.sh in CI and locally
    test('deleting site benchmark should cascade to organization_benchmarks via trigger', async () => {
      // Create a site benchmark
      const benchmark = await storage.createSiteBenchmark({
        metricCode: testMetricCode,
        name: 'Test Cascade Delete',
        benchmarkValue: 1.5,
      }, siteAdminUserId);
      createdBenchmarkIds.push(benchmark.id);

      // Enable it for an organization
      await storage.enableBenchmarkForOrg(testOrgId, benchmark.id, 'site');

      // Verify enablement exists
      const beforeDelete = await storage.getOrganizationBenchmarks(testOrgId);
      expect(beforeDelete.some(b => b.benchmarkId === benchmark.id)).toBe(true);

      // Delete the site benchmark
      await storage.deleteSiteBenchmark(benchmark.id);

      // Verify the organization_benchmarks record was also deleted via trigger
      const afterDelete = await storage.getOrganizationBenchmarks(testOrgId);
      expect(afterDelete.some(b => b.benchmarkId === benchmark.id)).toBe(false);
    });

    test('deleting custom benchmark should cascade to organization_benchmarks via trigger', async () => {
      // Create a custom benchmark
      const benchmark = await storage.createCustomBenchmark({
        organizationId: testOrgId,
        metricCode: testMetricCode,
        name: 'Test Cascade Delete Custom',
        benchmarkValue: 2.0,
      }, siteAdminUserId);

      // Enable it for the organization
      await storage.enableBenchmarkForOrg(testOrgId, benchmark.id, 'custom');

      // Verify enablement exists
      const beforeDelete = await storage.getOrganizationBenchmarks(testOrgId);
      expect(beforeDelete.some(b => b.benchmarkId === benchmark.id)).toBe(true);

      // Delete the custom benchmark
      await storage.deleteCustomBenchmark(testOrgId, benchmark.id);

      // Verify the organization_benchmarks record was also deleted via trigger
      const afterDelete = await storage.getOrganizationBenchmarks(testOrgId);
      expect(afterDelete.some(b => b.benchmarkId === benchmark.id)).toBe(false);
    });
  });
});
