/**
 * Integration tests for analytics endpoints
 * Tests actual API endpoints with real Express app and PostgreSQL database
 *
 * NOTE: Requires DATABASE_URL environment variable to be set to a PostgreSQL connection string
 */

// Set environment variables before any imports (DATABASE_URL must be provided externally)
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'test-secret-key-for-integration-tests-only';
process.env.ADMIN_USER = process.env.ADMIN_USER || 'admin';
process.env.ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@test.com';
process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import request from 'supertest';
import express from 'express';
import session from 'express-session';
import type { Express } from 'express';
import type { AnalyticsRequest } from '@shared/analytics-types';

// Mock vite module before importing registerRoutes to prevent build directory errors
vi.mock('../../packages/api/vite.js', () => ({
  setupVite: vi.fn().mockResolvedValue(undefined),
  serveStatic: vi.fn()
}));

import { registerRoutes } from '../../packages/api/routes';
import { db } from '../../packages/api/db';
import { users } from '@shared/schema';
import { eq } from 'drizzle-orm';

// In-memory database for testing
let app: Express;
let testOrgId: string;
let testAthleteId: string;
let adminSession: any;
let activeAgents: Set<request.SuperAgentTest> = new Set();
let testAdminUserId: string;

// Test data setup
const setupTestData = async () => {
  // Admin user is already created by initializeDefaultUser() in registerRoutes()
  // Just get the user ID for cleanup
  const adminUser = await db.select().from(users).where(eq(users.username, process.env.ADMIN_USER || 'admin')).limit(1);
  if (adminUser.length > 0) {
    testAdminUserId = adminUser[0].id;
  }

  // Set up mock test data
  testOrgId = randomUUID();
  testAthleteId = 'test-athlete-' + Date.now();
};

const createAuthenticatedSession = async (userType: 'admin' | 'athlete' = 'admin') => {
  const agent = request.agent(app);
  activeAgents.add(agent);

  // Login with test credentials
  // Use ADMIN_USER for username (matches initializeDefaultUser in server/routes.ts)
  const loginResponse = await agent
    .post('/api/auth/login')
    .send({
      username: process.env.ADMIN_USER || 'admin',
      password: process.env.ADMIN_PASSWORD || 'TestPassword123!'
    });

  expect(loginResponse.status).toBe(200);
  return agent;
};

const cleanupAgent = (agent: request.SuperAgentTest) => {
  // Supertest agents are lightweight wrappers - just remove from tracking
  // Note: Supertest automatically manages HTTP connections
  activeAgents.delete(agent);
};

describe('Analytics Endpoints Integration Tests', () => {
  beforeAll(async () => {
    // Validate DATABASE_URL is set
    if (!process.env.DATABASE_URL) {
      throw new Error(
        'DATABASE_URL must be set to run integration tests. ' +
        'See README.md for PostgreSQL setup instructions.'
      );
    }

    // Create test app (environment already set at top of file)
    app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: false }));

    // Register routes
    await registerRoutes(app);

    await setupTestData();
  });

  afterEach(() => {
    // Clean up any active agents after each test
    activeAgents.forEach(agent => {
      cleanupAgent(agent);
    });
    activeAgents.clear();
  });

  afterAll(async () => {
    // Cleanup test data
    try {
      if (testAdminUserId) {
        await db.delete(users).where(eq(users.id, testAdminUserId));
      }
    } catch (error) {
      console.error('Error cleaning up test admin user:', error);
    }

    // Ensure all agents are cleaned up
    activeAgents.forEach(agent => {
      cleanupAgent(agent);
    });
    activeAgents.clear();
  });

  describe('GET /api/analytics/dashboard', () => {
    it('should require authentication', async () => {
      const response = await request(app)
        .get('/api/analytics/dashboard')
        .query({ organizationId: testOrgId });

      expect(response.status).toBe(401);
      expect(response.body.message.toLowerCase()).toContain('authenticated');
    });

    it('should return dashboard analytics for authenticated admin', async () => {
      const agent = await createAuthenticatedSession('admin');

      const response = await agent
        .get('/api/analytics/dashboard')
        .query({ organizationId: testOrgId });

      expect(response.status).toBe(200);
      // API returns dashboard stats with athlete and team counts
      expect(response.body).toHaveProperty('totalAthletes');
      expect(response.body).toHaveProperty('activeAthletes');
      expect(response.body).toHaveProperty('totalTeams');
    });
  });

  describe('POST /api/analytics/dashboard', () => {
    const validAnalyticsRequest: AnalyticsRequest = {
      analysisType: 'individual',
      athleteId: randomUUID(),
      filters: {
        get organizationId() { return testOrgId; }
      },
      metrics: {
        primary: 'FLY10_TIME',
        additional: []
      },
      timeframe: {
        type: 'best',
        period: 'all_time'
      }
    };

    it('should require authentication', async () => {
      const response = await request(app)
        .post('/api/analytics/dashboard')
        .send(validAnalyticsRequest);

      expect(response.status).toBe(401);
    });

    it('should validate request body', async () => {
      const agent = await createAuthenticatedSession('admin');

      const invalidRequest = {
        analysisType: 'individual'
        // Missing required fields
      };

      const response = await agent
        .post('/api/analytics/dashboard')
        .send(invalidRequest);

      expect(response.status).toBe(400);
      expect(response.body.errors.join()).toContain('Required');
    });

    it('should validate timeframe parameters', async () => {
      const agent = await createAuthenticatedSession('admin');

      const requestWithInvalidTimeframe = {
        ...validAnalyticsRequest,
        timeframe: {
          type: 'invalid_type' as any,
          period: 'all_time'
        }
      };

      const response = await agent
        .post('/api/analytics/dashboard')
        .send(requestWithInvalidTimeframe);

      expect(response.status).toBe(400);
      expect(response.body.errors.join().toLowerCase()).toContain('timeframe');
    });

    it('should process valid analytics request', async () => {
      const agent = await createAuthenticatedSession('admin');

      const response = await agent
        .post('/api/analytics/dashboard')
        .send(validAnalyticsRequest);

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('data');
      expect(response.body).toHaveProperty('statistics');
      expect(Array.isArray(response.body.data)).toBe(true);
    });

    it('should handle large dataset requests efficiently', async () => {
      const agent = await createAuthenticatedSession('admin');

      const largeDataRequest = {
        ...validAnalyticsRequest,
        timeframe: {
          type: 'best' as const,
          period: 'all_time' as const
        }
      };

      const startTime = Date.now();
      const response = await agent
        .post('/api/analytics/dashboard')
        .send(largeDataRequest);
      const endTime = Date.now();

      const responseTime = endTime - startTime;

      // Should complete within reasonable time
      expect(responseTime).toBeLessThan(10000); // 10 seconds
      expect(response.status).toBe(200);
    });

    it('should sanitize input to prevent SQL injection', async () => {
      const agent = await createAuthenticatedSession('admin');

      const maliciousRequest = {
        ...validAnalyticsRequest,
        filters: {
          organizationId: "test-org'; DROP TABLE measurements; --",
          additionalFilter: "1=1 OR '1'='1"
        }
      };

      const response = await agent
        .post('/api/analytics/dashboard')
        .send(maliciousRequest);

      // The non-UUID organization id is refused by validation, so it never reaches the database
      expect(response.status).toBe(400);
    });
  });

  describe('GET /api/analytics/teams/stats', () => {
    it('should require authentication', async () => {
      const response = await request(app)
        .get('/api/analytics/teams/stats')
        .query({ organizationId: testOrgId });

      expect(response.status).toBe(401);
    });

    it('should return team analytics data', async () => {
      const agent = await createAuthenticatedSession('admin');

      const response = await agent
        .get('/api/analytics/teams/stats')
        .query({ organizationId: testOrgId });

      expect(response.status).toBe(200);
      expect(response.body).toEqual([]);
    });

    it('should validate organizationId parameter', async () => {
      const agent = await createAuthenticatedSession('admin');

      const response = await agent
        .get('/api/analytics/teams/stats')
        .query({ organizationId: '' });

      expect(response.status).toBe(400);
      expect(response.body.message).toContain('organizationId');
    });
  });

  describe('Error Handling & Security', () => {
    it('should handle an unknown organization id', async () => {
      const agent = await createAuthenticatedSession('admin');

      // An unknown organization id gives a site admin empty stats
      const response = await agent
        .get('/api/analytics/dashboard')
        .query({ organizationId: 'non-existent-org' });

      expect(response.status).toBe(200);
    });

    it('should not expose sensitive information in error responses', async () => {
      const agent = await createAuthenticatedSession('admin');

      const response = await agent
        .post('/api/analytics/dashboard')
        .send({ invalid: 'data' });

      expect(response.status).toBe(400);
      expect(response.body.message).not.toMatch(/password|token|secret|key|admin/i);
    });
  });

  describe('Performance & Monitoring', () => {
    it('should handle concurrent requests efficiently', async () => {
      const agent = await createAuthenticatedSession('admin');

      try {
        const concurrentRequests = Array.from({ length: 10 }, () =>
          agent
            .get('/api/analytics/dashboard')
            .query({ organizationId: testOrgId })
        );

        const startTime = Date.now();
        const responses = await Promise.all(concurrentRequests);
        const endTime = Date.now();

        const totalTime = endTime - startTime;

        // All requests should complete successfully
        responses.forEach(response => {
          expect(response.status).toBe(200);
        });

        // Should handle concurrent load efficiently
        expect(totalTime).toBeLessThan(15000); // Within 15 seconds
      } finally {
        cleanupAgent(agent);
      }
    });

    it('should return appropriate HTTP status codes', async () => {
      const agent = await createAuthenticatedSession('admin');

      for (const path of ['/api/analytics/dashboard', '/api/analytics/teams/stats']) {
        const response = await agent.get(path).query({ organizationId: testOrgId });

        expect(response.status).toBe(200);
      }
    });
  });
});