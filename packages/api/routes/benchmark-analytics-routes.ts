/**
 * Benchmark Analytics Routes
 * Provides aggregation and analytics endpoints for benchmark tracking
 */

import type { Express } from 'express';
import rateLimit from 'express-rate-limit';
import { BenchmarkAnalyticsService } from '../services/benchmark-analytics-service';
import { requireAuth } from '../middleware';
import { isSiteAdmin } from '../utils/auth-helpers';
import { hasOrganizationAccess } from '../helpers/org-access';
import { hasOrgRole } from "../permissions/index";
import { getAuthorizationError } from '../helpers/auth-errors';
import { RATE_LIMITS, RATE_LIMIT_WINDOW_MS } from '../constants/rate-limits';
import { db } from '../db';
import { organizationBenchmarks, customBenchmarks } from '@shared/schema';
import { eq, and } from 'drizzle-orm';
import { isValidBenchmarkId } from '@shared/benchmark-utils';
import { MAX_FILTER_IDS, birthYearFilter, cohortFilter, idList, requestedOrganizationId } from './analytics-filters';

// Metric code format used across the API (see measurement and metric routes). The format is the only check:
// a well-formed code with no benchmarks yields an empty result, so chart overlays degrade instead of erroring.
const METRIC_CODE_PATTERN = /^[A-Z0-9_]{1,64}$/;

/**
 * Validates the format of a metric code (not that it has benchmarks)
 * @param code Metric code to validate
 * @returns True if the code is well-formed
 */
function isValidMetricCode(code: string): boolean {
  return METRIC_CODE_PATTERN.test(code);
}

/**
 * Validates benchmark ownership for the organization
 * @param benchmarkId Benchmark ID to validate
 * @param organizationId Organization ID to check against
 * @returns True if benchmark belongs to organization or is a site benchmark, false otherwise
 */
async function validateBenchmarkOwnership(benchmarkId: string, organizationId: string): Promise<boolean> {
  // Check if benchmark is in organization's enabled benchmarks
  const orgBenchmark = await db
    .select({ id: organizationBenchmarks.id })
    .from(organizationBenchmarks)
    .where(and(
      eq(organizationBenchmarks.benchmarkId, benchmarkId),
      eq(organizationBenchmarks.organizationId, organizationId),
      eq(organizationBenchmarks.isEnabled, true)
    ))
    .limit(1);

  if (orgBenchmark.length > 0) {
    return true;
  }

  // Check if it's a custom benchmark owned by the organization
  const customBenchmark = await db
    .select({ id: customBenchmarks.id })
    .from(customBenchmarks)
    .where(and(
      eq(customBenchmarks.id, benchmarkId),
      eq(customBenchmarks.organizationId, organizationId)
    ))
    .limit(1);

  return customBenchmark.length > 0;
}

// Rate limiting for analytics endpoints
const analyticsLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMITS.ANALYTICS,
  message: {
    message: process.env.ANALYTICS_RATE_LIMIT_MESSAGE || 'Too many analytics requests, please try again later.',
  },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => {
    const isProduction =
      process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT === 'production';
    if (isProduction) {
      return false;
    }
    if (process.env.BYPASS_ANALYTICS_RATE_LIMIT === 'true') {
      return req.session?.user?.isSiteAdmin === true;
    }
    return false;
  },
});

export function registerBenchmarkAnalyticsRoutes(app: Express) {
  const service = new BenchmarkAnalyticsService();

  /**
   * GET /api/analytics/benchmarks/aggregation
   * Returns achievement rates for all enabled benchmarks in an organization
   * Query params:
   *   - organizationId (required)
   *   - teamIds (optional, comma-separated)
   *   - genders (optional, comma-separated)
   *   - birthYearFrom (optional, number)
   *   - birthYearTo (optional, number)
   *   - benchmarkIds (optional, comma-separated)
   */
  app.get(
    '/api/analytics/benchmarks/aggregation',
    analyticsLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: 'User not authenticated' });
        }

        const organizationId = await requestedOrganizationId(req, res, user);
        if (!organizationId) return;

        // SECURITY: Validate user has access to requested organization via database membership
        const hasAccess = await hasOrgRole(user, organizationId, 'coach');
        if (!hasAccess) {
          return res.status(403).json({
            message: getAuthorizationError('Organization access denied: user does not belong to requested organization')
          });
        }

        const cohort = await cohortFilter(req, res, user, organizationId);
        if (!cohort) return;

        const benchmarkIds = idList(req.query.benchmarkIds);

        // Validate benchmarkIds array
        if (benchmarkIds && benchmarkIds.length > 0) {
          if (benchmarkIds.length > MAX_FILTER_IDS) {
            return res.status(400).json({ message: `Too many benchmark IDs. Maximum allowed is ${MAX_FILTER_IDS}.` });
          }
          if (!benchmarkIds.every(isValidBenchmarkId)) {
            return res.status(400).json({ message: 'Invalid benchmark IDs format.' });
          }
        }

        const birthYears = birthYearFilter(req, res);
        if (!birthYears) return;

        const result = await service.getTeamBenchmarkAggregation(organizationId, {
          ...cohort,
          ...birthYears,
          benchmarkIds,
        });

        res.json(result);
      } catch (error) {
        console.error('Get benchmark aggregation error:', error);
        const message =
          error instanceof Error ? error.message : 'Failed to fetch benchmark aggregation';
        res.status(500).json({ message });
      }
    }
  );

  /**
   * GET /api/analytics/benchmarks/for-metric/:metricCode
   * Returns all enabled benchmarks for a specific metric
   * Query params:
   *   - organizationId (required)
   */
  app.get(
    '/api/analytics/benchmarks/for-metric/:metricCode',
    analyticsLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: 'User not authenticated' });
        }

        const metricCode = req.params.metricCode;
        if (!metricCode) {
          return res.status(400).json({ message: 'metricCode is required' });
        }

        // Validate metricCode format only; a code without benchmarks returns an empty result
        if (!isValidMetricCode(metricCode)) {
          return res.status(400).json({
            message: 'Invalid metric code. Use upper-case letters, digits and underscores (max 64 characters)'
          });
        }

        const organizationId = await requestedOrganizationId(req, res, user);
        if (!organizationId) return;

        // SECURITY: Validate user has access to requested organization via database membership
        const hasAccess = await hasOrganizationAccess(user, organizationId);
        if (!hasAccess) {
          return res.status(403).json({
            message: getAuthorizationError('Organization access denied: user does not belong to requested organization')
          });
        }

        const result = await service.getBenchmarksForMetric(organizationId, metricCode);

        res.json(result);
      } catch (error) {
        console.error('Get benchmarks for metric error:', error);
        const message =
          error instanceof Error ? error.message : 'Failed to fetch benchmarks for metric';
        res.status(500).json({ message });
      }
    }
  );

  /**
   * GET /api/analytics/benchmarks/:benchmarkId/progress
   * Returns time-series snapshots of benchmark achievement rates
   * Query params:
   *   - organizationId (required)
   *   - startDate (optional, ISO string)
   *   - endDate (optional, ISO string)
   *   - interval (optional): 'day' | 'week' | 'month'
   *   - teamIds (optional, comma-separated)
   *   - genders (optional, comma-separated)
   */
  app.get(
    '/api/analytics/benchmarks/:benchmarkId/progress',
    analyticsLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: 'User not authenticated' });
        }

        const benchmarkId = req.params.benchmarkId;
        if (!benchmarkId) {
          return res.status(400).json({ message: 'benchmarkId is required' });
        }

        // Validate benchmarkId format
        if (!isValidBenchmarkId(benchmarkId)) {
          return res.status(400).json({ message: 'benchmarkId has an invalid format' });
        }

        const organizationId = await requestedOrganizationId(req, res, user);
        if (!organizationId) return;

        // SECURITY: Validate user has access to requested organization via database membership
        const hasAccess = await hasOrgRole(user, organizationId, 'coach');
        if (!hasAccess) {
          return res.status(403).json({
            message: getAuthorizationError('Organization access denied: user does not belong to requested organization')
          });
        }

        // Validate benchmark ownership (non-admin users only)
        if (!isSiteAdmin(user)) {
          const hasAccess = await validateBenchmarkOwnership(benchmarkId, organizationId);
          if (!hasAccess) {
            return res.status(403).json({
              message: 'Access denied'
            });
          }
        }

        // Parse optional parameters
        const startDateStr = req.query.startDate as string | undefined;
        const startDate = startDateStr ? new Date(startDateStr) : undefined;

        const endDateStr = req.query.endDate as string | undefined;
        const endDate = endDateStr ? new Date(endDateStr) : undefined;

        const interval = req.query.interval as 'day' | 'week' | 'month' | undefined;

        const cohort = await cohortFilter(req, res, user, organizationId);
        if (!cohort) return;

        // Validate dates
        if (startDate && isNaN(startDate.getTime())) {
          return res.status(400).json({ message: 'startDate must be a valid ISO date string' });
        }
        if (endDate && isNaN(endDate.getTime())) {
          return res.status(400).json({ message: 'endDate must be a valid ISO date string' });
        }
        if (startDate && endDate && startDate > endDate) {
          return res.status(400).json({ message: 'startDate must be before endDate' });
        }

        // Validate interval
        if (interval && !['day', 'week', 'month'].includes(interval)) {
          return res.status(400).json({ message: 'interval must be one of: day, week, month' });
        }

        const result = await service.getBenchmarkProgressOverTime(organizationId, benchmarkId, {
          startDate,
          endDate,
          interval,
          ...cohort,
        });

        res.json(result);
      } catch (error) {
        console.error('Get benchmark progress over time error:', error);
        const message =
          error instanceof Error ? error.message : 'Failed to fetch benchmark progress over time';
        res.status(500).json({ message });
      }
    }
  );

  /**
   * GET /api/analytics/benchmarks/:benchmarkId/athletes
   * Returns array of athlete IDs filtered by benchmark status
   * Query params:
   *   - organizationId (required)
   *   - status (required): 'met' | 'unmet' | 'no_data'
   *   - teamIds (optional, comma-separated)
   *   - genders (optional, comma-separated)
   *   - birthYearFrom (optional, number)
   *   - birthYearTo (optional, number)
   */
  app.get(
    '/api/analytics/benchmarks/:benchmarkId/athletes',
    analyticsLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: 'User not authenticated' });
        }

        const benchmarkId = req.params.benchmarkId;
        if (!benchmarkId) {
          return res.status(400).json({ message: 'benchmarkId is required' });
        }

        // Validate benchmarkId format
        if (!isValidBenchmarkId(benchmarkId)) {
          return res.status(400).json({ message: 'benchmarkId has an invalid format' });
        }

        const organizationId = await requestedOrganizationId(req, res, user);
        if (!organizationId) return;

        // SECURITY: Validate user has access to requested organization via database membership
        const hasAccess = await hasOrgRole(user, organizationId, 'coach');
        if (!hasAccess) {
          return res.status(403).json({
            message: getAuthorizationError('Organization access denied: user does not belong to requested organization')
          });
        }

        // Validate benchmark ownership (non-admin users only)
        if (!isSiteAdmin(user)) {
          const hasAccess = await validateBenchmarkOwnership(benchmarkId, organizationId);
          if (!hasAccess) {
            return res.status(403).json({
              message: 'Access denied'
            });
          }
        }

        // Validate status parameter
        const status = req.query.status as string | undefined;
        if (!status) {
          return res.status(400).json({ message: 'status query parameter is required' });
        }
        if (!['met', 'unmet', 'no_data'].includes(status)) {
          return res
            .status(400)
            .json({ message: 'status must be one of: met, unmet, no_data' });
        }

        const cohort = await cohortFilter(req, res, user, organizationId);
        if (!cohort) return;

        const birthYears = birthYearFilter(req, res);
        if (!birthYears) return;

        const result = await service.getAthletesByBenchmarkStatus(
          organizationId,
          benchmarkId,
          status as 'met' | 'unmet' | 'no_data',
          { ...cohort, ...birthYears }
        );

        res.json(result);
      } catch (error) {
        console.error('Get athletes by benchmark status error:', error);
        const message =
          error instanceof Error ? error.message : 'Failed to fetch athletes by benchmark status';
        res.status(500).json({ message });
      }
    }
  );
}
