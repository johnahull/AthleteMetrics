/**
 * Report routes for coach and individual reports
 * Includes report CRUD, generation, snapshots, and PDF export
 */

import express, { type Express } from "express";
import { DEFAULT_AI_MODEL_KEY } from "@shared/ai-models";
import rateLimit from "express-rate-limit";
import { sortCodesByGroups, isGenericReport } from "@shared/metric-order";
import { reportGrowthLine } from "@shared/result-note-copy";
import { buildMeasurementRows, buildBenchmarkRows, buildStatsRows, buildAchievementRows, groupLabelFor } from "./pdf-metric-rows";
import { ReportService } from "../services/report-service";
import { BIGGEST_CHANGE_PREFIX } from "../services/ai-insights-service";
import { aboveAverageResults, belowAverageResults } from "../services/ai-insights-meaning";
import { isBelowAverageComparison } from "../services/benchmark-standing";
import { RELATIONSHIP_CODES, firedRelationships, sameRunSplits, splitFacts, standingOf, type RelationshipInput } from "../services/ai-metric-relationships";
import { createReportsFromInput, ReportCreateError } from "../services/report-create";
import { planChartPageBreaks, chartGroupHeadings, addHeadingHeights } from "./pdf-chart-layout";
import { requireAuth, requireAIEnabled, type AuthenticatedRequest } from "../middleware";
import { storage } from "../storage";
import {
  insertReportSchema,
  updateReportSchema,
  reports,
  reportSnapshots,
  reportBenchmarks,
  reportShares,
  insertReportBenchmarkSchema,
  insertReportSnapshotSchema,
  users,
  organizations,
  teams,
  auditLogs,
  userOrganizations,
  MAX_INSIGHTS_LENGTH,
  type Report,
} from "@shared/schema";
import { ZodError, z } from "zod";
import { db } from "../db";
import { eq, and, desc, asc, sql, inArray, isNull, type SQL } from "drizzle-orm";
import { isSiteAdmin } from "../utils/auth-helpers";
import { coppaService } from "../services/coppa-service";
import { parentalConsents, parentAthleteLinks } from "@shared/schema/tables/coppa";
import { COPPA_ACTIONS, isUnder13OrUnknownDob } from "@shared/coppa-utils";
import { isGroupComparisonOn, resolveChartSelection, resolveTeamChartSelection } from "@shared/report-charts";
import { formatMeasurement } from "@shared/duration-format";
import { resolveTierTint } from "@shared/tier-colors";
import type { MetricExplanation } from "@shared/metric-explanations";
import { RATE_LIMITS, RATE_LIMIT_WINDOW_MS } from "../constants/rate-limits";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import { isLowerBetter, sortAthletesByMetric, getBenchmarkLabel, tierLegendRows, formatReportDate } from "../utils/report-utils";
import { getMetricTypes } from "../utils/metric-type";
import { getPgErrorCode, PG_UNIQUE_VIOLATION } from "../lib/pg-error";
import { calculateTierDistributions } from "@shared/benchmark-utils";
import { emailService } from "../services/email-service";
import { getPushNotificationService, type NotificationPayload } from "../services/push-notification-service";
import { notificationPreferences } from "@shared/schema";
import { hexToRgb, isSafeLogoUrl, fetchLogoBase64, sanitizeFilename } from "./report-branding-utils";
import { renderEvalReportPdf } from "../utils/eval-report-pdf";
import { withLiveResultNotes, resolveResultNotes } from "../services/result-note";
import { resultNotesPatchSchema, type StoredResultNotes } from "@shared/result-notes";
import { canAccessEvalRow, hasInaccessibleEval } from "./eval-report-access";
import { EVAL_REPORT_TYPE, frozenModelSchema } from "@shared/eval-report-config";
import { coachNotesSchema, type CoachNotes } from "@shared/coach-notes";
import { memberNamesIn } from "../services/ai-style-example";
import { omitCoachNotes, writerOrgIds, forViewer } from "./report-coach-notes-access";
import { getOrgRole, isMeasurementWriterRole } from "../permissions/measurement-helpers";
import { configuredAthlete, isOrgWriter, isOwnSelfReport, resolveReportAccess, shareAthleteIsMember } from "./report-write-access";
import { linkedChildAmong } from "../permissions/parent-middleware";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";
import { formatCalendarDate, formatEventReportTimeframe } from "../utils/calendar-date";
import { isValidTimezone } from "../lib/wellness-schedule-utils";
import type { BenchmarkComparison } from "@shared/benchmark-types";
import { mergePromptOverrides } from "../services/ai-prompt-overrides-service";

const REPORT_NOT_FOUND = { message: "Report not found" };

/** Organization branding fields used for PDF generation */
type ReportOrg = Pick<
  typeof organizations.$inferSelect,
  'name' | 'brandLogoUrl' | 'brandPrimaryColor' | 'brandSecondaryColor' | 'brandTagline'
>;

// Type guards for report configs
interface IndividualReportConfig {
  athleteId?: string;
  athleteIds?: string[];
  timeframe: {
    type: 'preset' | 'custom';
    preset?: 'season' | 'year' | 'all_time';
    customStart?: string;
    customEnd?: string;
  };
  metrics: string[];
  groupComparison?: boolean;
  audience?: 'coach' | 'athlete' | 'parent';
  benchmarks?: {
    site?: string[];
    custom?: string[];
    userDefined?: Array<{
      metricCode: string;
      value: number;
      label: string;
    }>;
  };
}

interface TeamReportConfig {
  timeframe: {
    type: 'preset' | 'custom';
    preset?: 'season' | 'year' | 'all_time';
    customStart?: string;
    customEnd?: string;
  };
  metrics: string[];
  filters?: {
    teamIds?: string[];
    gender?: string;
    positions?: string[];
  };
  includeCompositeIndex?: boolean;
  benchmarks?: {
    site?: string[];
    custom?: string[];
    userDefined?: Array<{
      metricCode: string;
      value: number;
      label: string;
    }>;
  };
  compositeIndex?: {
    enabled: boolean;
    weights?: Record<string, number>;
  };
}

function isIndividualReportConfig(config: unknown): config is IndividualReportConfig {
  return (
    typeof config === 'object' &&
    config !== null &&
    ('athleteId' in config || 'athleteIds' in config)
  );
}

function isTeamReportConfig(config: unknown): config is TeamReportConfig {
  return (
    typeof config === 'object' &&
    config !== null &&
    'timeframe' in config &&
    !('athleteId' in config) &&
    !('athleteIds' in config)
  );
}

// Zod validation schemas for report sharing
const shareReportSchema = z.object({
  athleteId: z.string().uuid(),
  message: z.string().max(1000, "Message cannot exceed 1000 characters").optional(),
});

const bulkShareReportSchema = z.object({
  athleteIds: z.array(z.string().uuid()).optional(),
  message: z.string().max(1000, "Message cannot exceed 1000 characters").optional(),
});

// Schema for bulk distributing individual reports to their respective athletes
const bulkDistributeReportsSchema = z.object({
  reportIds: z.array(z.string().uuid()).min(1, "At least one report ID is required").max(100, "Cannot distribute more than 100 reports at once"),
  message: z.string().max(1000, "Message cannot exceed 1000 characters").optional(),
});

// Share-to-athlete (account, email, push) is blocked for under-13 athletes and athletes with no valid
// date of birth (AM-FEAT-019 P4). Links sent to a parent are not share-to-athlete and are unaffected.
const UNDER_13_SHARE_BLOCKED_CODE = 'UNDER_13_SHARE_BLOCKED';

// Maximum athletes that can be shared with in a single bulk request
const MAX_BULK_SHARE = 100;

// Maximum reports that can be distributed in a single bulk request
const MAX_BULK_DISTRIBUTE = 100;


// PDF Generation Constants
const PDF_LIMITS = {
  MAX_ATHLETES_PER_METRIC: 50,
  MAX_COMPOSITE_RANKINGS: 20,
  PAGE_BREAK_THRESHOLD: 200, // y-position threshold for adding new page
} as const;

// Rate limiting for report endpoints
const reportLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMITS.STANDARD,
  message: { message: "Too many report requests, please try again later." },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, 'general'),
  handler: (req, res) => {
    console.warn(`Rate limit exceeded for report endpoints - IP: ${req.ip}, User: ${req.session.user?.id || 'unauthenticated'}`);
    res.status(429).json({ message: "Too many report requests, please try again later." });
  },
});

// Stricter rate limiting for report generation and PDF export (expensive operations)
const reportGenerationLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: 20, // Lower limit for expensive operations
  message: {
    message: "Too many report generation requests, please try again later.",
  },
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

// Very strict rate limiting for public endpoints (prevents token enumeration)
const publicSnapshotLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: 10, // Very low limit for unauthenticated public access
  message: {
    message: "Too many public snapshot requests, please try again later.",
  },
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

// Dedicated rate limiting for AI endpoints (very expensive API calls)
const aiGenerationLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: 10, // Very low limit for expensive AI API calls
  message: {
    message: "Too many AI insight generation requests, please try again later.",
  },
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

// Stricter rate limiting for bulk operations (sharing/distributing to many athletes)
const bulkOperationLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: 15, // Stricter limit to prevent notification spam and resource exhaustion
  message: {
    message: "Too many bulk operation requests, please try again later.",
  },
  standardHeaders: "draft-7",
  legacyHeaders: false,
  handler: (req, res) => {
    console.warn(`Rate limit exceeded for bulk operations - IP: ${req.ip}, User: ${req.session.user?.id || 'unauthenticated'}`);
    res.status(429).json({ message: "Too many bulk operation requests, please try again later." });
  },
});

const reportService = new ReportService();

/** Writer (coach / org_admin / site admin) of the report's own organization. */
async function isReportWriter(user: Parameters<typeof getOrgRole>[0], report: { organizationId: string }): Promise<boolean> {
  return isMeasurementWriterRole(await getOrgRole(user, report.organizationId));
}

export function registerReportRoutes(app: Express) {
  /**
   * Create a new report
   * POST /api/reports
   *
   * For individual reports with multiple athleteIds, creates one report per athlete
   */
  app.post("/api/reports", reportLimiter, requireAuth, async (req, res) => {
    try {
      const user = req.session.user;
      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Validate request body
      const { createdBy, id, createdAt, updatedAt, ...bodyData } = req.body;

      const validatedData = insertReportSchema.parse({
        ...bodyData,
        createdBy: user.id,
      });

      // Validate organization access
      const hasAccess = await reportService["validateOrganizationAccess"](
        user.id,
        validatedData.organizationId
      );
      if (!hasAccess) {
        return res
          .status(403)
          .json({ message: "Access denied to this organization" });
      }

      // A non-writer of the organization may create only an individual report about themselves
      if (!(await isOrgWriter(user, validatedData.organizationId))) {
        const { athleteIds, athleteId } = validatedData.config as IndividualReportConfig;
        const targets = new Set(athleteIds?.length ? athleteIds : athleteId ? [athleteId] : []);
        if (validatedData.reportType !== "individual" || targets.size !== 1 || !targets.has(user.id)) {
          return res.status(403).json({ message: "Only coaches and administrators can create this report" });
        }
      }

      const result = await createReportsFromInput(user.id, validatedData);
      return result.kind === "batch"
        ? res.status(201).json({ reports: result.reports })
        : res.status(201).json(result.report);
    } catch (error) {
      if (error instanceof ReportCreateError) {
        return res.status(error.status).json(error.body);
      }
      if (error instanceof ZodError) {
        return res.status(400).json({
          message: "Validation error",
          errors: error.issues,
        });
      }
      console.error("Error creating report:", error);
      res.status(500).json({ message: "Failed to create report" });
    }
  });

  /**
   * Get all reports for user's organizations with filtering, sorting, and pagination
   * GET /api/reports
   *
   * Query Parameters:
   * - organizationId: Filter by organization
   * - search: Search in name and description
   * - reportType: Filter by 'team' or 'individual'
   * - dateFrom: Filter by creation date (ISO string)
   * - dateTo: Filter by creation date (ISO string)
   * - metrics: Comma-separated metric codes to filter by
   * - teamIds: Comma-separated team IDs to filter by
   * - pinned: Filter by pinned status (true/false)
   * - sortBy: Field to sort by (name, createdAt, reportType)
   * - sortOrder: Sort order (asc/desc), default: desc
   * - limit: Number of results to return (default: 25, max: 100)
   * - offset: Number of results to skip (default: 0)
   */
  app.get("/api/reports", reportLimiter, requireAuth, async (req, res) => {
    try {
      const user = req.session.user;
      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Parse query parameters
      const {
        organizationId,
        search,
        reportType,
        dateFrom,
        dateTo,
        metrics,
        teamIds,
        pinned,
        includeArchived, // New: set to 'true' to include archived reports
        sortBy = 'createdAt',
        sortOrder = 'desc',
        limit: limitParam = '25',
        offset: offsetParam = '0',
      } = req.query;

      const limit = Math.min(parseInt(limitParam as string) || 25, 100);
      const offset = parseInt(offsetParam as string) || 0;

      // Get user's organizations
      const userOrgs = await reportService["getUserOrganizations"](user.id);
      const orgIds = userOrgs.map((org) => org.organizationId);

      // Build WHERE conditions
      const conditions: SQL<unknown>[] = [];

      // Organization filter (access control)
      if (isSiteAdmin(user)) {
        if (organizationId) {
          conditions.push(eq(reports.organizationId, organizationId as string));
        }
        // Site admins can see all if no org specified
      } else {
        if (organizationId) {
          // Verify user has access to this organization
          if (!orgIds.includes(organizationId as string)) {
            return res
              .status(403)
              .json({ message: "Access denied to this organization" });
          }
          conditions.push(eq(reports.organizationId, organizationId as string));
        } else {
          // Get reports for all user's organizations
          conditions.push(inArray(reports.organizationId, orgIds));
        }
      }

      // Search filter (name or description)
      if (search && typeof search === 'string' && search.trim()) {
        // Escape LIKE special characters (%, _) to prevent SQL injection
        const escapedSearch = search.trim().replace(/[%_]/g, '\\$&');
        conditions.push(
          sql`(${reports.name} ILIKE ${`%${escapedSearch}%`} OR ${reports.description} ILIKE ${`%${escapedSearch}%`})`
        );
      }

      // Report type filter
      if (reportType === 'team' || reportType === 'individual' || reportType === EVAL_REPORT_TYPE) {
        conditions.push(eq(reports.reportType, reportType));
      }

      // AM-FEAT-019: eval rows are listed only to coach / org_admin / site admin of the row's own org
      if (!isSiteAdmin(user)) {
        const writerOrgIds = userOrgs
          .filter((org) => isMeasurementWriterRole(org.role))
          .map((org) => org.organizationId);
        conditions.push(
          writerOrgIds.length > 0
            ? sql`(${reports.reportType} <> ${EVAL_REPORT_TYPE} OR ${inArray(reports.organizationId, writerOrgIds)})`
            : sql`${reports.reportType} <> ${EVAL_REPORT_TYPE}`
        );
        // Where the caller is not a writer they see only individual reports they created about themselves, as
        // resolveReportAccess allows (shared ones are under /api/my/reports)
        const ownSelfReport = sql`(${reports.createdBy} = ${user.id} AND ${reports.reportType} = 'individual' AND coalesce(
          ${reports.config}::jsonb->>'athleteId',
          CASE WHEN jsonb_typeof(${reports.config}::jsonb->'athleteIds') = 'array'
               THEN CASE WHEN jsonb_array_length(${reports.config}::jsonb->'athleteIds') = 1
                         THEN ${reports.config}::jsonb->'athleteIds'->>0 END END
        ) = ${user.id})`;
        conditions.push(
          writerOrgIds.length > 0
            ? sql`(${inArray(reports.organizationId, writerOrgIds)} OR ${ownSelfReport})`
            : ownSelfReport
        );
      }

      // Date range filters
      if (dateFrom && typeof dateFrom === 'string') {
        conditions.push(sql`${reports.createdAt} >= ${dateFrom}`);
      }
      if (dateTo && typeof dateTo === 'string') {
        conditions.push(sql`${reports.createdAt} <= ${dateTo}`);
      }

      // Metrics filter (check if config.metrics contains any of the specified metrics)
      if (metrics && typeof metrics === 'string') {
        // Regex validation for metrics to prevent SQL injection while allowing any valid metric code
        // Valid metric codes are uppercase letters, numbers, and underscores (e.g., FLY10_TIME, TOP_SPEED_CALC)
        const metricCodePattern = /^[A-Z0-9_]+$/;
        const metricCodes = metrics.split(',')
          .map(m => m.trim())
          .filter(m => metricCodePattern.test(m));
        if (metricCodes.length > 0) {
          conditions.push(
            sql`${reports.config}::jsonb->'metrics' ?| array[${sql.join(metricCodes.map(m => sql`${m}`), sql`, `)}]`
          );
        }
      }

      // Team filter (check if config.filters.teamIds contains any of the specified teams)
      if (teamIds && typeof teamIds === 'string') {
        // UUID format validation to prevent SQL injection
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const teamIdList = teamIds.split(',')
          .map(t => t.trim())
          .filter(t => uuidRegex.test(t));
        if (teamIdList.length > 0) {
          conditions.push(
            sql`${reports.config}::jsonb->'filters'->'teamIds' ?| array[${sql.join(teamIdList.map(t => sql`${t}`), sql`, `)}]`
          );
        }
      }

      // Pinned filter
      if (pinned === 'true') {
        conditions.push(eq(reports.isPinned, true));
      } else if (pinned === 'false') {
        conditions.push(eq(reports.isPinned, false));
      }

      // Archived filter: exclude archived reports by default
      // Only include archived reports when explicitly requested with includeArchived=true
      if (includeArchived !== 'true') {
        conditions.push(isNull(reports.archivedAt));
      }

      // Build the WHERE clause
      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      // Determine sort column and order
      let orderByClause;
      const sortDirection = sortOrder === 'asc' ? asc : desc;

      switch (sortBy) {
        case 'name':
          orderByClause = sortDirection(reports.name);
          break;
        case 'reportType':
          orderByClause = sortDirection(reports.reportType);
          break;
        case 'createdAt':
        default:
          orderByClause = sortDirection(reports.createdAt);
          break;
      }

      // Execute query with pagination
      const reportsList = await db
        .select()
        .from(reports)
        .where(whereClause)
        .orderBy(orderByClause)
        .limit(limit)
        .offset(offset);

      // Get total count for pagination
      const totalCountResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(reports)
        .where(whereClause);

      const totalCount = Number(totalCountResult[0]?.count || 0);

      // For individual reports, add sentToAthlete status and targetAthlete name
      // This tells the UI which reports have already been sent to their target athlete
      // OPTIMIZATION: Batch query all shares and athlete names in bulk instead of N+1

      // Step 1: Collect all individual report IDs and their target athlete IDs
      const individualReportIds: string[] = [];
      const reportAthleteMap = new Map<string, string>(); // reportId -> athleteId
      const allAthleteIds = new Set<string>(); // All unique athlete IDs

      for (const report of reportsList) {
        if (report.reportType === 'individual') {
          const config = report.config as IndividualReportConfig;
          if (config?.athleteId) {
            individualReportIds.push(report.id);
            reportAthleteMap.set(report.id, config.athleteId);
            allAthleteIds.add(config.athleteId);
          }
        }
      }

      // Step 2: Batch query all athlete names for individual reports
      const athleteNameMap = new Map<string, string>(); // athleteId -> fullName

      if (allAthleteIds.size > 0) {
        const athleteRecords = await db
          .select({
            id: users.id,
            firstName: users.firstName,
            lastName: users.lastName,
          })
          .from(users)
          .where(inArray(users.id, [...allAthleteIds]));

        for (const athlete of athleteRecords) {
          athleteNameMap.set(athlete.id, `${athlete.firstName} ${athlete.lastName}`);
        }
      }

      // Step 3: Batch query all shares for these reports
      const sharesMap = new Map<string, { sentAt: Date; athleteName: string }>();

      if (individualReportIds.length > 0) {
        const shareRecords = await db
          .select({
            reportId: reportShares.reportId,
            athleteId: reportShares.athleteId,
            sentAt: reportShares.createdAt,
          })
          .from(reportShares)
          .where(inArray(reportShares.reportId, individualReportIds));

        // Build a map of reportId -> share info (only if athleteId matches config)
        for (const share of shareRecords) {
          const expectedAthleteId = reportAthleteMap.get(share.reportId);
          if (expectedAthleteId === share.athleteId) {
            const athleteName = athleteNameMap.get(share.athleteId) || 'Unknown Athlete';
            sharesMap.set(share.reportId, {
              sentAt: share.sentAt,
              athleteName,
            });
          }
        }
      }

      // Step 4: Enrich reports with sentToAthlete status and targetAthlete name
      const coachNoteWriterOrgs = await writerOrgIds(user, reportsList.map((r) => r.organizationId));
      const reportsWithSentStatus = reportsList.map((row) => {
        const report = coachNoteWriterOrgs.has(row.organizationId) ? row : omitCoachNotes(row);
        if (report.reportType !== 'individual') {
          return stripEvalModel(report);
        }

        const config = report.config as IndividualReportConfig;
        const athleteId = config?.athleteId;
        const targetAthleteName = athleteId ? athleteNameMap.get(athleteId) : undefined;
        const shareInfo = sharesMap.get(report.id);

        return {
          ...report,
          targetAthleteName: targetAthleteName || undefined,
          sentToAthlete: shareInfo || null,
        };
      });

      res.json({
        reports: reportsWithSentStatus,
        pagination: {
          total: totalCount,
          limit,
          offset,
          hasMore: offset + reportsList.length < totalCount,
        },
      });
    } catch (error) {
      console.error("Error fetching reports:", error);
      res.status(500).json({ message: "Failed to fetch reports" });
    }
  });

  /**
   * Get a specific report
   * GET /api/reports/:id
   */
  app.get("/api/reports/:id", reportLimiter, requireAuth, async (req, res) => {
    try {
      const user = req.session.user;
      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const reportId = req.params.id;

      const report = await db
        .select()
        .from(reports)
        .where(eq(reports.id, reportId))
        .limit(1)
        .then((rows) => rows[0]);

      if (!report) {
        return res.status(404).json({ message: "Report not found" });
      }

      // Writers of the report's org, its creator, or a share recipient (or their parent); eval rows writer-only
      if (!(await resolveReportAccess(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

      res.json(await forViewer(user, report));
    } catch (error) {
      console.error("Error fetching report:", error);
      res.status(500).json({ message: "Failed to fetch report" });
    }
  });

  /**
   * Update a report
   * PUT /api/reports/:id
   */
  app.put("/api/reports/:id", reportLimiter, requireAuth, async (req, res) => {
    try {
      const user = req.session.user;
      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const reportId = req.params.id;

      const report = await db
        .select()
        .from(reports)
        .where(eq(reports.id, reportId))
        .limit(1)
        .then((rows) => rows[0]);

      if (!report) {
        return res.status(404).json({ message: "Report not found" });
      }

      // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
      if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

      // Validate organization access
      const hasAccess = await reportService["validateOrganizationAccess"](
        user.id,
        report.organizationId
      );
      if (!hasAccess) {
        return res.status(403).json({ message: "Access denied to this report" });
      }

      // Changing a report needs a writer role in the report's own organization (requireRole only sees the
      // primary one), or being the creator of an individual report about themselves (the POST create rule)
      const writer = await isReportWriter(user, report);
      if (!writer && !isOwnSelfReport(user.id, report)) {
        return res.status(403).json({ message: "Only coaches and administrators can change this report" });
      }

      // Whitelist of writable fields (name, description, config, isTemplate). Unknown TOP-LEVEL keys
      // such as coachingInsights* or organizationId are rejected; nested config keys are not checked.
      // A submitted config must satisfy the full create-time config schema. An eval keeps its frozen
      // config and type: only name and description can change.
      const validatedData = report.reportType === EVAL_REPORT_TYPE
        ? evalReportUpdateSchema.parse(req.body)
        : reportPutSchema.parse(req.body);
      // A non-writer's own report stays about themselves
      if (!writer && "config" in validatedData && validatedData.config && configuredAthlete(validatedData.config) !== user.id) {
        return res.status(403).json({ message: "Only coaches and administrators can change this report" });
      }

      const changes: Record<string, unknown> = { ...validatedData };
      const conditions = [eq(reports.id, reportId)];
      // Only the non-eval schema can carry a config
      const nextConfig = (validatedData as z.infer<typeof reportPutSchema>).config;
      if (nextConfig) {
        const { timeframe } = nextConfig;
        // generate and PDF throw on a custom range with a missing or unreadable date
        const start = Date.parse(timeframe.customStart ?? "");
        const end = Date.parse(timeframe.customEnd ?? "");
        // An event with no end date can leave start after end; that renders, so it stays savable
        if (timeframe.type === "custom" && (Number.isNaN(start) || Number.isNaN(end) || (start > end && !nextConfig.eventId))) {
          return res.status(400).json({ message: "A custom timeframe needs a start date on or before the end date" });
        }
        // An individual report keeps its athlete: create checks membership, and resolveReportAccess trusts the
        // configured athlete, so retargeting would expose any user's details
        if (report.reportType === "individual") {
          const target = configuredAthlete(report.config);
          if (!target || configuredAthlete(nextConfig) !== target) {
            return res.status(400).json({ message: "The athlete of a report cannot be changed" });
          }
          const { athleteIds, ...config } = nextConfig;
          changes.config = { ...config, athleteId: target };
          // A profile merge rewrites athleteId; don't write the old one back over it
          const storedId = (report.config as IndividualReportConfig).athleteId ?? null;
          conditions.push(sql`(${reports.config}::jsonb->>'athleteId') is not distinct from ${storedId}`);
        }
      }

      // Update report
      const [updated] = await db
        .update(reports)
        .set({
          ...changes,
          updatedAt: new Date(),
        })
        .where(and(...conditions))
        .returning();

      if (!updated) {
        // No row: either the report was deleted, or the athlete guard above no longer matches
        const [still] = await db.select({ id: reports.id }).from(reports).where(eq(reports.id, reportId)).limit(1);
        if (!still) return res.status(404).json(REPORT_NOT_FOUND);
        return res.status(409).json({ message: "This report changed while you were editing it. Reload and try again." });
      }
      res.json(await forViewer(user, updated));
    } catch (error) {
      if (error instanceof ZodError) {
        return res.status(400).json({
          message: "Validation error",
          errors: error.issues,
        });
      }
      console.error("Error updating report:", error);
      res.status(500).json({ message: "Failed to update report" });
    }
  });

  /**
   * Delete a report
   * DELETE /api/reports/:id
   */
  app.delete(
    "/api/reports/:id",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

        // Validate organization access
        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Changing a report needs a writer role in the report's own organization (requireRole only sees the
        // primary one), or being the creator of an individual report about themselves (the POST create rule)
        if (!(await isReportWriter(user, report)) && !isOwnSelfReport(user.id, report)) {
          return res.status(403).json({ message: "Only coaches and administrators can change this report" });
        }

        // Delete report (cascades to snapshots and benchmarks)
        await db.delete(reports).where(eq(reports.id, reportId));

        res.json({ message: "Report deleted successfully" });
      } catch (error) {
        console.error("Error deleting report:", error);
        res.status(500).json({ message: "Failed to delete report" });
      }
    }
  );

  /**
   * Pin a report for quick access
   * PATCH /api/reports/:id/pin
   */
  app.patch(
    "/api/reports/:id/pin",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        // Check if report exists and user has access
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

        // Validate organization access
        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Writer role in the report's own organization (requireRole only sees the primary one)
        if (!(await isReportWriter(user, report))) {
          return res.status(403).json({ message: "Only coaches and administrators can change this report" });
        }

        // Check pinned reports count (limit to 10)
        const pinnedCount = await db
          .select({ count: sql<number>`count(*)` })
          .from(reports)
          .where(
            and(
              eq(reports.organizationId, report.organizationId),
              eq(reports.isPinned, true)
            )
          )
          .then((rows) => Number(rows[0]?.count || 0));

        if (pinnedCount >= 10 && !report.isPinned) {
          return res.status(400).json({
            message: "Maximum of 10 pinned reports reached. Unpin another report first.",
          });
        }

        // Pin the report
        await db
          .update(reports)
          .set({ isPinned: true })
          .where(eq(reports.id, reportId));

        res.json({ message: "Report pinned successfully", isPinned: true });
      } catch (error) {
        console.error("Error pinning report:", error);
        res.status(500).json({ message: "Failed to pin report" });
      }
    }
  );

  /**
   * Unpin a report
   * PATCH /api/reports/:id/unpin
   */
  app.patch(
    "/api/reports/:id/unpin",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        // Check if report exists and user has access
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

        // Validate organization access
        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Writer role in the report's own organization (requireRole only sees the primary one)
        if (!(await isReportWriter(user, report))) {
          return res.status(403).json({ message: "Only coaches and administrators can change this report" });
        }

        // Unpin the report
        await db
          .update(reports)
          .set({ isPinned: false })
          .where(eq(reports.id, reportId));

        res.json({ message: "Report unpinned successfully", isPinned: false });
      } catch (error) {
        console.error("Error unpinning report:", error);
        res.status(500).json({ message: "Failed to unpin report" });
      }
    }
  );

  /**
   * Archive a report (soft-hide from coach view, athletes still see shared reports)
   * PATCH /api/reports/:id/archive
   */
  app.patch(
    "/api/reports/:id/archive",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        // Check if report exists and user has access
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

        // Validate organization access
        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Writer role in the report's own organization (requireRole only sees the primary one)
        if (!(await isReportWriter(user, report))) {
          return res.status(403).json({ message: "Only coaches and administrators can change this report" });
        }

        // Archive the report
        await db
          .update(reports)
          .set({ archivedAt: new Date() })
          .where(eq(reports.id, reportId));

        res.json({ message: "Report archived successfully", archivedAt: new Date() });
      } catch (error) {
        console.error("Error archiving report:", error);
        res.status(500).json({ message: "Failed to archive report" });
      }
    }
  );

  /**
   * Unarchive a report (restore to active view)
   * PATCH /api/reports/:id/unarchive
   */
  app.patch(
    "/api/reports/:id/unarchive",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        // Check if report exists and user has access
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

        // Validate organization access
        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Writer role in the report's own organization (requireRole only sees the primary one)
        if (!(await isReportWriter(user, report))) {
          return res.status(403).json({ message: "Only coaches and administrators can change this report" });
        }

        // Unarchive the report
        await db
          .update(reports)
          .set({ archivedAt: null })
          .where(eq(reports.id, reportId));

        res.json({ message: "Report unarchived successfully", archivedAt: null });
      } catch (error) {
        console.error("Error unarchiving report:", error);
        res.status(500).json({ message: "Failed to unarchive report" });
      }
    }
  );

  /**
   * Generate report with live data
   * POST /api/reports/:id/generate
   */
  app.post(
    "/api/reports/:id/generate",
    reportGenerationLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // Writers of the report's org, its creator, or a share recipient (or their parent); eval rows writer-only
        const access = await resolveReportAccess(user, report, req.body.athleteId);
        if (!access) return res.status(404).json(REPORT_NOT_FOUND);
        if ("error" in access) return res.status(400).json({ message: access.error });
        const { athleteId } = access; // For individual reports; pinned to self or child for non-writers

        // Generate report based on type
        let reportData;
        if (report.reportType === 'team') {
          reportData = await reportService.generateTeamReport(reportId, user.id, true);
        } else if (report.reportType === "individual") {
          if (!athleteId) {
            return res
              .status(400)
              .json({ message: "Athlete ID required for individual reports" });
          }
          reportData = await reportService.generateIndividualReport(
            reportId,
            user.id,
            athleteId,
            true
          );
        } else {
          return res.status(400).json({ message: "Invalid report type" });
        }

        res.json(await reportService.orderForResponse(reportData, report.organizationId));
      } catch (error) {
        console.error("Error generating report:", error);
        res.status(500).json({
          message:
            error instanceof Error ? error.message : "Failed to generate report",
        });
      }
    }
  );

  /**
   * Create a public snapshot
   * POST /api/reports/:id/snapshots
   */
  app.post(
    "/api/reports/:id/snapshots",
    reportGenerationLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;
        const expirationDays = req.body.expirationDays || 30;

        // AM-FEAT-019: only coach / org_admin / site admin of the eval's org may snapshot an eval (same 404 as its PDF)
        const [target] = await db.select({ reportType: reports.reportType, organizationId: reports.organizationId }).from(reports).where(eq(reports.id, reportId)).limit(1);
        if (!target || !(await canAccessEvalRow(user, target))) {
          return res.status(404).json(REPORT_NOT_FOUND);
        }

        // A snapshot mints a link served without login: writers of the report's own organization only
        if (!(await isOrgWriter(user, target.organizationId))) {
          return res.status(403).json({ message: "Only coaches and administrators can create a public link" });
        }

        const snapshot = await reportService.createSnapshot(
          reportId,
          user.id,
          expirationDays
        );

        res.status(201).json(snapshot);
      } catch (error) {
        console.error("Error creating snapshot:", error);
        res.status(500).json({
          message:
            error instanceof Error ? error.message : "Failed to create snapshot",
        });
      }
    }
  );

  /**
   * Get all snapshots for a report
   * GET /api/reports/:id/snapshots
   */
  app.get(
    "/api/reports/:id/snapshots",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        // Validate report access
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Writer role in the report's own organization (requireRole only sees the primary one)
        if (!(await isOrgWriter(user, report.organizationId))) {
          return res.status(403).json({ message: "Only coaches and administrators can do this for a report" });
        }

        // Get snapshots
        const snapshots = await db
          .select()
          .from(reportSnapshots)
          .where(eq(reportSnapshots.reportId, reportId))
          .orderBy(desc(reportSnapshots.createdAt));

        const ordered = await reportService.orderManyForResponse(snapshots.map((s) => s.snapshotData), report.organizationId);
        res.json(snapshots.map((s, i) => ({ ...s, snapshotData: ordered[i] })));
      } catch (error) {
        console.error("Error fetching snapshots:", error);
        res.status(500).json({ message: "Failed to fetch snapshots" });
      }
    }
  );

  /**
   * Revoke a snapshot
   * DELETE /api/reports/:id/snapshots/:snapshotId
   */
  app.delete(
    "/api/reports/:id/snapshots/:snapshotId",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const snapshotId = req.params.snapshotId;

        // AM-FEAT-019: revoking an eval's public link is a writer-only action
        const [owner] = await db
          .select({ reportType: reports.reportType, organizationId: reports.organizationId })
          .from(reportSnapshots)
          .innerJoin(reports, eq(reportSnapshots.reportId, reports.id))
          .where(eq(reportSnapshots.id, snapshotId))
          .limit(1);
        // An unknown id and a hidden eval answer the same 404 (no existence oracle)
        if (!owner || !(await canAccessEvalRow(user, owner))) return res.status(404).json(REPORT_NOT_FOUND);
        if (!(await isOrgWriter(user, owner.organizationId))) {
          return res.status(403).json({ message: "Only coaches and administrators can revoke a public link" });
        }

        await reportService.revokeSnapshot(snapshotId, user.id);

        res.json({ message: "Snapshot revoked successfully" });
      } catch (error) {
        console.error("Error revoking snapshot:", error);
        res.status(500).json({
          message:
            error instanceof Error ? error.message : "Failed to revoke snapshot",
        });
      }
    }
  );

  /**
   * Get public snapshot (NO AUTH REQUIRED)
   * GET /api/public/reports/:token
   */
  app.get("/api/public/reports/:token", publicSnapshotLimiter, async (req, res) => {
    try {
      const token = req.params.token;

      const snapshot = await reportService.getPublicSnapshot(token);

      if (!snapshot) {
        return res.status(404).json({ message: "Snapshot not found" });
      }

      // COPPA: if the snapshot is flagged publicAccessRestricted (contains minor
      // data from a COPPA-enabled org), enforce the shared access gate. Same
      // helper guards the public PDF-export routes so they cannot diverge.
      if (!(await enforcePublicSnapshotAccess(req, res, snapshot))) return;

      // Eval snapshots are not re-ordered and carry no insights, so skip the owner lookup for them
      const [owner] = isGenericReport(snapshot.snapshotData)
        ? await db
            .select({
              organizationId: reports.organizationId,
              coachingInsights: reports.coachingInsights,
              coachingInsightsGeneratedAt: reports.coachingInsightsGeneratedAt,
              resultNotes: reports.resultNotes,
            })
            .from(reports)
            .where(eq(reports.id, snapshot.reportId))
            .limit(1)
        : [];
      const ordered = withLiveResultNotes(
        await reportService.orderForResponse(snapshot.snapshotData, owner?.organizationId),
        owner?.resultNotes,
      );
      res.json({
        ...snapshot,
        // The coach's insights are read live (a coach edit reaches every link). Never the model key or coach notes.
        snapshotData: owner
          ? { ...(ordered as Record<string, unknown>), coachingInsights: owner.coachingInsights, coachingInsightsGeneratedAt: owner.coachingInsightsGeneratedAt }
          : ordered,
      });
    } catch (error) {
      console.error("Error fetching public snapshot:", error);
      res.status(500).json({
        message:
          error instanceof Error ? error.message : "Failed to fetch snapshot",
      });
    }
  });

  /**
   * Generate PDF for a report
   * GET /api/reports/:id/pdf
   */
  app.get(
    "/api/reports/:id/pdf",
    reportGenerationLimiter,
    requireAuth,
    async (req, res) => {
      const reportId = req.params.id;
      const athleteId = req.query.athleteId as string | undefined;
      const format = (req.query.format as string) || 'simplified';
      let report: Report | undefined;

      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports render from their frozen model, after their own org + role check
        if (report.reportType === EVAL_REPORT_TYPE) return await sendEvalReportPdf(user, report, res);

        // Same access and athlete pinning as /generate
        const access = await resolveReportAccess(user, report, athleteId);
        if (!access) return res.status(404).json(REPORT_NOT_FOUND);
        if ("error" in access) return res.status(400).json({ message: access.error });

        // Generate report data
        let reportData: unknown;
        if (report.reportType === 'team') {
          reportData = await reportService.generateTeamReport(reportId, user.id, true);
        } else {
          if (!access.athleteId) {
            return res
              .status(400)
              .json({ message: "Athlete ID required for individual reports" });
          }
          reportData = await reportService.generateIndividualReport(
            reportId,
            user.id,
            access.athleteId,
            true
          );
        }

        // Fetch organization branding
        const org = await fetchOrgForBranding(report.organizationId);

        // Generate PDF
        const pdf = await generatePDF(report, reportData, (format === 'visual' ? 'visual' : 'simplified'), org);

        // Send PDF
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${sanitizeFilename(report.name)}.pdf"`
        );
        res.send(Buffer.from(pdf.output("arraybuffer")));
      } catch (error) {
        console.error("Error generating PDF:", {
          reportId,
          reportType: report?.reportType || 'unknown',
          athleteId,
          format,
          error: error instanceof Error ? error.message : error,
        });
        res.status(500).json({
          message:
            error instanceof Error ? error.message : "Failed to generate PDF",
        });
      }
    }
  );

  /**
   * Generate PDF for public snapshot (NO AUTH REQUIRED)
   * GET /api/public/reports/:token/pdf
   */
  app.get(
    "/api/public/reports/:token/pdf",
    publicSnapshotLimiter,
    async (req, res) => {
      try {
        const token = req.params.token;
        const format = (req.query.format as string) || 'simplified';

        const snapshot = await reportService.getPublicSnapshot(token);

        if (!snapshot) {
          return res.status(404).json({ message: "Snapshot not found" });
        }

        // COPPA: PDF export must honor the same restriction as the snapshot
        // route — a token alone cannot unlock minor data via the PDF path.
        if (!(await enforcePublicSnapshotAccess(req, res, snapshot))) return;

        // Get report details
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, snapshot.reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // Fetch organization branding
        const org = await fetchOrgForBranding(report.organizationId);

        // AM-FEAT-019: a corrupt frozen eval model is a server fault
        if ((snapshot.snapshotData as any)?.reportType === EVAL_REPORT_TYPE && !isRenderableEvalModel((snapshot.snapshotData as any).model)) {
          return sendEvalModelUnavailable(res, report.id);
        }

        // Generate PDF from snapshot data
        const pdf = await generatePDF(report, withLiveResultNotes(snapshot.snapshotData, report.resultNotes), (format === 'visual' ? 'visual' : 'simplified'), org);

        // Send PDF
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${sanitizeFilename(report.name)}.pdf"`
        );
        res.send(Buffer.from(pdf.output("arraybuffer")));
      } catch (error) {
        console.error("Error generating public PDF:", error);
        res.status(500).json({
          message:
            error instanceof Error ? error.message : "Failed to generate PDF",
        });
      }
    }
  );

  /**
   * Generate PDF for a report with client-captured trend charts
   * POST /api/reports/:id/pdf
   */
  app.post(
    "/api/reports/:id/pdf",
    // Rate-limit and authenticate BEFORE parsing the (up to 15 MB) body, so an
    // unauthenticated or over-quota caller is rejected on headers alone and the
    // large chart-image payload is never buffered into memory.
    reportGenerationLimiter,
    requireAuth,
    express.json({ limit: '15mb' }),
    async (req, res) => {
      const reportId = req.params.id;
      const { athleteId, format = 'simplified' } = req.body || {};
      const chartImages = normalizeChartImages(req.body?.chartImages);
      const timeZone = pdfTimeZone(req.body?.timeZone);
      let report: Report | undefined;

      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports render from their frozen model, after their own org + role check
        if (report.reportType === EVAL_REPORT_TYPE) return await sendEvalReportPdf(user, report, res);

        // Same access and athlete pinning as /generate
        const access = await resolveReportAccess(user, report, athleteId);
        if (!access) return res.status(404).json(REPORT_NOT_FOUND);
        if ("error" in access) return res.status(400).json({ message: access.error });

        // Generate report data
        let reportData: unknown;
        if (report.reportType === 'team') {
          reportData = await reportService.generateTeamReport(reportId, user.id, true);
        } else {
          if (!access.athleteId) {
            return res
              .status(400)
              .json({ message: "Athlete ID required for individual reports" });
          }
          reportData = await reportService.generateIndividualReport(
            reportId,
            user.id,
            access.athleteId,
            true
          );
        }

        // Fetch organization branding
        const org = await fetchOrgForBranding(report.organizationId);

        // Generate PDF
        const pdf = await generatePDF(report, reportData, (format === 'visual' ? 'visual' : 'simplified'), org, chartImages, timeZone);

        // Send PDF
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${sanitizeFilename(report.name)}.pdf"`
        );
        res.send(Buffer.from(pdf.output("arraybuffer")));
      } catch (error) {
        console.error("Error generating PDF:", {
          reportId,
          reportType: report?.reportType || 'unknown',
          athleteId,
          format,
          error: error instanceof Error ? error.message : error,
        });
        res.status(500).json({
          message:
            error instanceof Error ? error.message : "Failed to generate PDF",
        });
      }
    }
  );

  /**
   * Generate PDF for public snapshot with client-captured trend charts (NO AUTH REQUIRED)
   * POST /api/public/reports/:token/pdf
   */
  app.post(
    "/api/public/reports/:token/pdf",
    // Rate-limit before parsing the (up to 15 MB) body so large payloads cannot
    // bypass the per-IP counter or exhaust memory ahead of the limiter.
    publicSnapshotLimiter,
    express.json({ limit: '15mb' }),
    async (req, res) => {
      try {
        const token = req.params.token;
        const { format = 'simplified' } = req.body || {};
        const chartImages = normalizeChartImages(req.body?.chartImages);
        const timeZone = pdfTimeZone(req.body?.timeZone);

        const snapshot = await reportService.getPublicSnapshot(token);

        if (!snapshot) {
          return res.status(404).json({ message: "Snapshot not found" });
        }

        // COPPA: PDF export must honor the same restriction as the snapshot
        // route — a token alone cannot unlock minor data via the PDF path.
        if (!(await enforcePublicSnapshotAccess(req, res, snapshot))) return;

        // Get report details
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, snapshot.reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // Fetch organization branding
        const org = await fetchOrgForBranding(report.organizationId);

        // AM-FEAT-019: a corrupt frozen eval model is a server fault
        if ((snapshot.snapshotData as any)?.reportType === EVAL_REPORT_TYPE && !isRenderableEvalModel((snapshot.snapshotData as any).model)) {
          return sendEvalModelUnavailable(res, report.id);
        }

        // Generate PDF from snapshot data
        const pdf = await generatePDF(report, withLiveResultNotes(snapshot.snapshotData, report.resultNotes), (format === 'visual' ? 'visual' : 'simplified'), org, chartImages, timeZone);

        // Send PDF
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${sanitizeFilename(report.name)}.pdf"`
        );
        res.send(Buffer.from(pdf.output("arraybuffer")));
      } catch (error) {
        console.error("Error generating public PDF:", error);
        res.status(500).json({
          message:
            error instanceof Error ? error.message : "Failed to generate PDF",
        });
      }
    }
  );

  /**
   * Generate AI coaching insights for a report
   * POST /api/reports/:id/generate-insights
   *
   * Requires: Coach or above role, AI enabled for organization (both flags)
   */
  app.post("/api/reports/:id/generate-insights", aiGenerationLimiter, requireAuth, requireAIEnabled, async (req: AuthenticatedRequest, res) => {
    try {
      const reportId = req.params.id;
      const user = req.session?.user || req.user;

      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Get report
      const report = await storage.getReport(reportId);
      if (!report) {
        return res.status(404).json({ message: "Report not found" });
      }

      // AM-FEAT-019: eval reports have no AI insights; a non-writer must not learn that this id is an eval
      if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);
      if (report.reportType === EVAL_REPORT_TYPE) {
        return res.status(400).json({ message: "Insights are not available for eval reports" });
      }

      // SECURITY: Verify user has access to this report's organization
      const hasAccess = await reportService["validateOrganizationAccess"](
        user.id,
        report.organizationId
      );
      if (!hasAccess) {
        return res.status(403).json({
          message: "Access denied to this report"
        });
      }

      // Writer role in the report's own organization (requireRole only sees the primary one): spends AI quota and
      // overwrites the stored insights
      if (!(await isOrgWriter(user, report.organizationId))) {
        return res.status(403).json({ message: "Only coaches and administrators can generate insights" });
      }

      // COPPA: one rule for every athlete the report covers (CoppaService.getAthletesBlockedFromAI, fail closed).
      let coveredAthleteIds: string[];
      if (report.reportType === 'individual') {
        const config = report.config as any;
        // buildReportDataForAI reads config.athleteId only; gate every distinct id so the two fields cannot disagree
        const configIds = [config?.filters?.athleteId, config?.athleteId].filter((v): v is string => typeof v === 'string' && v !== '');
        if (configIds.length === 0) {
          // A missing athleteId could mean the report covers a child whose consent cannot be verified.
          console.warn(`[COPPA] Individual report ${report.id} has no athleteId in config — blocking AI access (fail closed)`);
          return res.status(403).json({
            code: 'ai_consent_required',
            message: "AI coaching insights are unavailable: unable to verify consent status for this report.",
            featureDisabled: true,
            reason: 'individual_report_missing_athlete',
          });
        }
        coveredAthleteIds = [...new Set<string>(configIds)];
      } else if (report.reportType === 'team') {
        coveredAthleteIds = await reportService.getTeamReportAthleteIds(report);
      } else {
        // Never fail open on a type this gate does not know (eval rows were rejected above)
        return res.status(400).json({ message: "Insights are not available for this report type" });
      }
      const blocked = await coppaService.getAthletesBlockedFromAI(coveredAthleteIds);
      if (blocked.length > 0) {
        const names = (reason: string) => {
          const list = blocked.filter(b => b.reason === reason).map(b => b.name);
          return list.length > 5 ? `${list.slice(0, 5).join(", ")} and ${list.length - 5} more` : list.join(", ");
        };
        const parts = [
          blocked.some(b => b.reason === 'age_unknown') && `Add birth dates for: ${names('age_unknown')}`,
          blocked.some(b => b.reason === 'consent_required') && `Parental AI consent needed for: ${names('consent_required')}`,
          blocked.some(b => b.reason === 'not_found') && `Athlete not found: ${blocked.filter(b => b.reason === 'not_found').length}`,
        ].filter(Boolean);
        // Fixed priority, not report order. consent_required keeps its old wire name; not_found was 'athlete_not_found'.
        const reason = blocked.some(b => b.reason === 'not_found') ? 'not_found'
          : blocked.some(b => b.reason === 'consent_required') ? 'minor_without_ai_consent' : 'age_unknown';
        return res.status(403).json({
          code: 'ai_consent_required',
          message: `AI coaching insights blocked. ${parts.join(". ")}.`,
          featureDisabled: true,
          reason,
          blocked,
        });
      }

      // Get organization to check AI flags
      const org = await storage.getOrganization(report.organizationId);
      if (!org) {
        return res.status(404).json({ message: "Organization not found" });
      }

      // Get site settings to determine which AI model to use
      const siteSettings = await storage.getSiteSettings();
      const { AI_MODELS, generateCoachingInsights, isModelAvailable } = await import("../services/ai-insights-service");
      type AIModelKey = keyof typeof AI_MODELS;

      let modelKey = (siteSettings?.aiModel || DEFAULT_AI_MODEL_KEY) as string;

      // A stored model that is no longer selectable (retired/replaced) falls back to the default
      if (!Object.prototype.hasOwnProperty.call(AI_MODELS, modelKey)) {
        console.warn(`Stored AI model "${modelKey}" is no longer selectable; using ${DEFAULT_AI_MODEL_KEY}`);
        modelKey = DEFAULT_AI_MODEL_KEY;
      }

      // Validate API key is available for the selected model's provider using shared utility
      const modelAvailability = isModelAvailable(modelKey);
      if (!modelAvailability.available) {
        console.error(`AI generation failed: Missing API key for provider ${modelAvailability.provider}`);
        return res.status(503).json({
          message: "AI service is not available. Please contact your administrator to configure the AI provider."
        });
      }

      // Build report data for AI
      const includeCoachNotes = isMeasurementWriterRole(await getOrgRole(user, report.organizationId));
      const reportData = await buildReportDataForAI(report, user.id, reportService, { includeCoachNotes });

      // Site-admin prompt wording. A stored value that no longer parses must not fail generation for every
      // organization: use the code defaults and say so in the log.
      // The organization layer (philosophy and tones) sits on top. It is sent to the provider, so a member who joined
      // after it was saved and now matches drops the whole org layer for this generation, not the request.
      let orgRaw: unknown = org.aiPromptOverrides;
      // Only a plain object is name-checked; anything else is left for the schema check below to reject
      if (orgRaw !== null && typeof orgRaw === 'object' && !Array.isArray(orgRaw)) {
        try {
          const names = await storage.getOrganizationMemberNames(report.organizationId);
          if (memberNamesIn(Object.values(orgRaw as Record<string, unknown>).filter((v) => typeof v === 'string').join('\n'), names).length > 0) {
            console.warn(`[AI] Organization wording dropped for organization ${report.organizationId}: it now names a member`);
            orgRaw = undefined;
          }
        } catch {
          console.warn(`[AI] Organization wording dropped for organization ${report.organizationId}: member name check failed`);
          orgRaw = undefined;
        }
      }
      const { site: promptOverrides, org: orgPromptOverrides, hash: overridesHash, siteInvalid: overridesInvalid, orgInvalid } =
        mergePromptOverrides(siteSettings?.aiPromptOverrides, orgRaw);
      if (overridesInvalid) console.warn(`Invalid AI prompt overrides in site settings; using the code defaults (report ${reportId})`);
      if (orgInvalid) console.warn(`Schema-invalid AI prompt overrides in organization ${report.organizationId}; using the site wording (report ${reportId})`);
      console.log(`[AI insights] report ${reportId}: AI prompt overrides ${overridesHash ?? 'none'}`);

      // Generate insights using AI service
      const insights = await generateCoachingInsights(modelKey as AIModelKey, reportData, promptOverrides, orgPromptOverrides);

      // Validate insights length
      if (insights.length > MAX_INSIGHTS_LENGTH) {
        return res.status(400).json({
          message: `Generated insights exceed maximum length of ${MAX_INSIGHTS_LENGTH} characters. Please try regenerating.`
        });
      }

      // Use transaction to ensure atomic update of report and audit log
      const result = await db.transaction(async (tx) => {
        // Update report with generated insights
        const [updatedReport] = await tx
          .update(reports)
          .set({
            coachingInsights: insights,
            coachingInsightsGeneratedAt: new Date(),
            coachingInsightsModel: modelKey,
            updatedAt: new Date(),
          })
          .where(eq(reports.id, reportId))
          .returning();

        // Audit log for AI insight generation
        await tx.insert(auditLogs).values({
          userId: user.id,
          action: 'report_ai_insights_generated',
          resourceType: 'report',
          resourceId: reportId,
          details: JSON.stringify({
            reportName: report.name,
            organizationId: report.organizationId,
            model: modelKey,
            insightsLength: insights.length
          }),
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        });

        return updatedReport;
      });

      res.json({
        insights,
        generatedAt: result.coachingInsightsGeneratedAt,
        model: modelKey,
      });
    } catch (error) {
      console.error("Error generating coaching insights:", error);

      // Audit log for failed AI generation
      const user = req.session?.user || req.user;
      if (user?.id) {
        try {
          await storage.createAuditLog({
            userId: user.id,
            action: 'report_ai_insights_generation_failed',
            resourceType: 'report',
            resourceId: req.params.id,
            details: JSON.stringify({
              error: error instanceof Error ? error.message : 'Unknown error'
            }),
            ipAddress: req.ip || null,
            userAgent: req.get('user-agent') || null,
          });
        } catch (auditError) {
          // Log with full context for debugging - audit trail is critical for compliance
          console.error("CRITICAL: Failed to create audit log for failed AI generation:", {
            userId: user.id,
            reportId: req.params.id,
            originalError: error instanceof Error ? error.message : 'Unknown error',
            auditError: auditError instanceof Error ? auditError.message : auditError,
          });
        }
      }

      res.status(500).json({
        message: "Failed to generate coaching insights. Please try again or contact support."
      });
    }
  });

  /**
   * Update coaching insights for a report (manual edit)
   * PATCH /api/reports/:id/insights
   *
   * Requires: coach or above in the report's own organization; no AI needed (manual text)
   */
  app.patch("/api/reports/:id/insights", reportLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user;
      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      const reportId = req.params.id;
      const { coachingInsights } = req.body;

      // Validate insights
      const { updateReportInsightsSchema } = await import("@shared/schema");
      updateReportInsightsSchema.parse({ coachingInsights });

      // Get report
      const report = await storage.getReport(reportId);
      if (!report) {
        return res.status(404).json({ message: "Report not found" });
      }

      // AM-FEAT-019: eval reports have no AI insights; a non-writer must not learn that this id is an eval
      if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);
      if (report.reportType === EVAL_REPORT_TYPE) {
        return res.status(400).json({ message: "Insights are not available for eval reports" });
      }

      // SECURITY: Verify user has access to this organization
      const hasAccess = await reportService["validateOrganizationAccess"](
        user.id,
        report.organizationId
      );
      if (!hasAccess) {
        return res.status(403).json({
          message: "Access denied to this report"
        });
      }

      // The role in the report's own organization decides (requireRole would check the primary org only)
      if (!isMeasurementWriterRole(await getOrgRole(user, report.organizationId))) {
        return res.status(403).json({ message: "Access denied to this report" });
      }

      // Use transaction to ensure atomic update of report and audit log
      const result = await db.transaction(async (tx) => {
        // Update report insights
        // Set model to null to indicate manual edit (not AI-generated)
        const [updatedReport] = await tx
          .update(reports)
          .set({
            coachingInsights,
            coachingInsightsGeneratedAt: new Date(),
            coachingInsightsModel: null, // Clear model to indicate manual edit
            updatedAt: new Date(),
          })
          .where(eq(reports.id, reportId))
          .returning();

        // Audit log for manual insight update
        await tx.insert(auditLogs).values({
          userId: user.id,
          action: 'report_ai_insights_updated',
          resourceType: 'report',
          resourceId: reportId,
          details: JSON.stringify({
            reportName: report.name,
            organizationId: report.organizationId,
            insightsLength: coachingInsights.length
          }),
          ipAddress: req.ip || null,
          userAgent: req.get('user-agent') || null,
        });

        return updatedReport;
      });

      res.json({
        insights: result.coachingInsights,
        generatedAt: result.coachingInsightsGeneratedAt,
        model: result.coachingInsightsModel,
      });
    } catch (error) {
      console.error("Error updating coaching insights:", error);

      if (error instanceof ZodError) {
        return res.status(400).json({
          message: "Validation error",
          errors: error.issues,
        });
      }

      res.status(500).json({
        message: "Failed to update coaching insights"
      });
    }
  });

  /**
   * Save the coach notes the AI insights read. An empty object `{}` clears them (express.json strict mode
   * rejects a literal `null` body, so null cannot be sent).
   * PATCH /api/reports/:id/coach-notes
   */
  app.patch("/api/reports/:id/coach-notes", reportLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user;
      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // `{}` clears the notes; a missing body must not (it would silently erase them)
      // (express.json leaves req.body = {} when nothing was sent, so test the content type instead)
      if (!req.is('application/json')) {
        return res.status(400).json({ message: "Request body is required" });
      }
      const notes = coachNotesSchema.parse(req.body);
      const report = await storage.getReport(req.params.id);
      if (!report) {
        return res.status(404).json({ message: "Report not found" });
      }

      // A non-writer must not learn that this id is an eval
      if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);
      if (report.reportType === EVAL_REPORT_TYPE) {
        return res.status(400).json({ message: "Coach notes are not available for eval reports" });
      }
      if (report.reportType !== 'individual') {
        return res.status(400).json({ message: "Coach notes are only available for individual reports" });
      }

      // The role in the report's own organization decides (requireRole would check the primary org only)
      if (!isMeasurementWriterRole(await getOrgRole(user, report.organizationId))) {
        return res.status(403).json({ message: "Access denied to this report" });
      }

      const athleteId = (report.config as { athleteId?: string } | null)?.athleteId;
      if (!athleteId) return res.status(400).json({ message: "Report is missing its athlete configuration" });

      // Family sharing of "What I saw" is locked off for under-13 or unknown-DOB athletes: the switch is dropped,
      // the rest of the notes still save, and the response says so
      const { notes: toSave, locked: shareLocked } = await resolveShareWhatISaw(notes, athleteId);

      // Atomic with COPPA deletion: deletion takes FOR UPDATE on the athlete's user row first, so this either
      // finishes before deletion (which then clears the notes) or waits and sees the athlete deleted.
      // The update re-states the authorized organization, type and athlete, so a concurrent PUT that moved the
      // report cannot be written through the old authorization.
      const updated = await db.transaction(async (tx) => {
        const [athlete] = await tx
          .select({ deletedAt: users.deletedAt })
          .from(users)
          .where(eq(users.id, athleteId))
          .for('share');
        if (!athlete || athlete.deletedAt) return undefined;
        const [row] = await tx
          .update(reports)
          .set({ coachNotes: Object.keys(toSave).length ? toSave : null, updatedAt: new Date() })
          .where(and(
            eq(reports.id, report.id),
            eq(reports.organizationId, report.organizationId),
            eq(reports.reportType, 'individual'),
            sql`${reports.config}->>'athleteId' = ${athleteId}`,
          ))
          .returning({ coachNotes: reports.coachNotes });
        return row;
      });

      if (!updated) return res.status(404).json({ message: "Report not found" });
      res.json({ coachNotes: updated.coachNotes, ...(shareLocked ? { shareLocked: true } : {}) });
    } catch (error) {
      if (error instanceof ZodError) {
        return res.status(400).json({ message: "Validation error", errors: error.issues });
      }
      console.error("Error updating coach notes:", error);
      res.status(500).json({ message: "Failed to update coach notes" });
    }
  });

  /**
   * Coach notes on the results of an individual report (AM-FEAT-033): any metric with a result, with or without a
   * status. Body: a partial map { metricCode: { text?, hidden?, band? } | null }; null resets that metric to the
   * automatic note (or to no note). band is the status the coach saw: 409 when it is not the current one. Readers see
   * the result like insights; only a writer in the report's own organization may change it.
   * PATCH /api/reports/:id/result-notes
   */
  app.patch("/api/reports/:id/result-notes", reportLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user;
      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }
      const report = await storage.getReport(req.params.id);
      if (!report) return res.status(404).json(REPORT_NOT_FOUND);

      // A non-writer must not learn that this id is an eval
      if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);
      if (report.reportType === EVAL_REPORT_TYPE) {
        return res.status(400).json({ message: "Result notes of an eval report are edited in the eval report" });
      }
      // The role in the report's own organization decides, never the session role
      if (!isMeasurementWriterRole(await getOrgRole(user, report.organizationId))) {
        return res.status(404).json(REPORT_NOT_FOUND);
      }
      const athleteId = (report.config as { athleteId?: string } | null)?.athleteId;
      if (report.reportType !== 'individual' || !athleteId) {
        return res.status(400).json({ message: "Result notes are only available for single-athlete individual reports" });
      }

      const patch = resultNotesPatchSchema.parse(req.body);

      // The metrics that currently have a result, with their current band
      // Access revoked between the role check above and this call: the same 404 as any non-writer
      const current = await reportService.getCurrentResultNotes(report.id, user.id, athleteId).catch((e) => {
        if (e instanceof Error && e.message === 'Access denied to this report') return null;
        throw e;
      });
      if (!current) return res.status(404).json(REPORT_NOT_FOUND);
      const unknownCodes = Object.keys(patch).filter((code) => !current.resultCodes.includes(code));
      if (unknownCodes.length > 0) {
        return res.status(400).json({ message: `No result in this report for: ${unknownCodes.join(', ')}` });
      }
      const bandOf = (code: string) => current.notes[code]?.band ?? null;
      if (Object.entries(patch).some(([code, change]) => change?.band !== undefined && change.band !== bandOf(code))) {
        return res.status(409).json({ message: "This result changed since you opened the report. Reload the page and try again." });
      }

      const now = new Date();
      const updated = await db.transaction(async (tx) => {
        // Atomic with COPPA deletion (see coach-notes): wait for it and see the athlete deleted
        const [athlete] = await tx.select({ deletedAt: users.deletedAt }).from(users).where(eq(users.id, athleteId)).for('share');
        if (!athlete || athlete.deletedAt) return undefined;
        // The FOR UPDATE below serializes this read-modify-write, so two coaches saving different metrics both land
        const [fresh] = await tx.select({ resultNotes: reports.resultNotes }).from(reports).where(eq(reports.id, report.id)).for('update');
        const next: StoredResultNotes = { ...(fresh?.resultNotes ?? {}) };
        for (const [code, change] of Object.entries(patch)) {
          if (change === null) { delete next[code]; continue; }
          const text = change.text ?? next[code]?.text ?? '';
          const hidden = change.hidden ?? next[code]?.hidden ?? false;
          if (!text && !hidden) { delete next[code]; continue; }
          // Only writing the text ties it to today's band: un-hiding an old note must not pass it off as current
          const status = change.text === undefined && next[code] ? next[code].status : bandOf(code);
          next[code] = { text, status, ...(hidden ? { hidden: true } : {}), editedBy: user.id, editedAt: now.toISOString() };
        }
        const [row] = await tx
          .update(reports)
          .set({ resultNotes: Object.keys(next).length ? next : null, updatedAt: now })
          .where(and(
            eq(reports.id, report.id),
            eq(reports.organizationId, report.organizationId),
            eq(reports.reportType, 'individual'),
          ))
          .returning({ resultNotes: reports.resultNotes });
        return row;
      });
      if (!updated) return res.status(404).json(REPORT_NOT_FOUND);

      res.json({ stored: updated.resultNotes, ...resolveResultNotes(current.notes, updated.resultNotes, current.resultCodes) });
    } catch (error) {
      if (error instanceof ZodError) {
        return res.status(400).json({ message: error.issues[0]?.message ?? "Validation error", errors: error.issues });
      }
      console.error("Error updating result notes:", error);
      res.status(500).json({ message: "Failed to update result notes" });
    }
  });

  /**
   * AI drafts of the result notes of an individual report (AM-FEAT-033). Returns { drafts: { code: sentence } } and
   * saves nothing: the coach reviews and saves through PATCH /result-notes. Same gates as generate-insights, except a
   * non-writer gets 404 (like the PATCH). Eval reports have no AI (ADR-002).
   * POST /api/reports/:id/result-notes/generate
   */
  app.post("/api/reports/:id/result-notes/generate", aiGenerationLimiter, requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session?.user || req.user;
      if (!user?.id) return res.status(401).json({ message: "User not authenticated" });
      const report = await storage.getReport(req.params.id);
      if (!report) return res.status(404).json(REPORT_NOT_FOUND);
      if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);
      if (report.reportType === EVAL_REPORT_TYPE) {
        return res.status(400).json({ message: "AI notes are not available for eval reports" });
      }
      // The role in the report's own organization decides, never the session role
      if (!(await isOrgWriter(user, report.organizationId))) return res.status(404).json(REPORT_NOT_FOUND);
      const athleteId = (report.config as { athleteId?: string } | null)?.athleteId;
      if (report.reportType !== 'individual' || !athleteId) {
        return res.status(400).json({ message: "Result notes are only available for single-athlete individual reports" });
      }

      const org = await storage.getOrganization(report.organizationId);
      if (!org) return res.status(404).json(REPORT_NOT_FOUND);
      if (!org.aiEnabledBySiteAdmin || !org.aiEnabled) {
        return res.status(403).json({ message: "AI coaching insights feature is not enabled for this organization" });
      }

      // COPPA: fail closed. canAccessAI is the whole decision: `isMinor` can be unset while consent is still unresolved.
      if (!(await coppaService.canAccessAI(athleteId))) {
        const athlete = await storage.getUser(athleteId);
        return res.status(403).json({
          code: 'ai_consent_required',
          message: "AI notes require parental consent for AI features for this athlete.",
          featureDisabled: true,
          reason: !athlete ? 'athlete_not_found' : 'minor_without_ai_consent',
        });
      }

      const siteSettings = await storage.getSiteSettings();
      const { AI_MODELS, generateResultNotes, isModelAvailable } = await import("../services/ai-insights-service");
      let modelKey = (siteSettings?.aiModel || DEFAULT_AI_MODEL_KEY) as string;
      if (!Object.prototype.hasOwnProperty.call(AI_MODELS, modelKey)) modelKey = DEFAULT_AI_MODEL_KEY;
      if (!isModelAvailable(modelKey).available) {
        return res.status(503).json({ message: "AI service is not available. Please contact your administrator to configure the AI provider." });
      }

      // Coach notes are never sent; the data builder only supplies labels and the audience
      const reportData = await buildReportDataForAI(report, user.id, reportService, { includeCoachNotes: false });
      const current = await reportService.getCurrentResultNotes(report.id, user.id, athleteId);
      const bands = Object.fromEntries(Object.entries(current.notes).map(([code, r]) => [code, r.band]));
      const drafts = await generateResultNotes(modelKey as keyof typeof AI_MODELS, reportData, bands);

      res.json({ drafts });
    } catch (error) {
      console.error("Error drafting result notes:", error);
      res.status(500).json({ message: "Failed to draft notes. Please try again or contact support." });
    }
  });

  /**
   * Share a report with a single athlete
   * POST /api/reports/:id/share
   */
  app.post(
    "/api/reports/:id/share",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        // Validate request body
        const validatedData = shareReportSchema.parse(req.body);
        const { athleteId, message } = validatedData;

        // Get report
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);
        if (report.reportType === EVAL_REPORT_TYPE && athleteId !== (report.config as { athleteId?: string })?.athleteId) {
          return res.status(400).json({ message: "An eval report can only be shared with its own athlete" });
        }

        // Validate organization access
        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Writer role in the report's own organization (requireRole only sees the primary one)
        if (!(await isOrgWriter(user, report.organizationId))) {
          return res.status(403).json({ message: "Only coaches and administrators can do this for a report" });
        }

        // Verify athlete exists and is in same organization
        const athleteOrgMemberships = await db
          .select()
          .from(userOrganizations)
          .where(
            and(
              eq(userOrganizations.userId, athleteId),
              eq(userOrganizations.organizationId, report.organizationId)
            )
          )
          .limit(1);

        if (athleteOrgMemberships.length === 0) {
          return res
            .status(400)
            .json({ message: "Athlete not found in this organization" });
        }

        // Verify that the user is actually an athlete (not a coach or admin)
        const userRoles = await storage.getUserRoles(athleteId, report.organizationId);
        if (!userRoles.includes('athlete')) {
          return res
            .status(400)
            .json({ message: "User must be an athlete to receive report shares" });
        }

        // Get athlete details (including email for notifications)
        const athlete = await db
          .select({
            firstName: users.firstName,
            lastName: users.lastName,
            fullName: users.fullName,
            emails: users.emails,
            birthDate: users.birthDate,
          })
          .from(users)
          .where(eq(users.id, athleteId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!athlete) {
          return res.status(400).json({ message: "Athlete not found" });
        }

        if (isUnder13OrUnknownDob(athlete.birthDate)) {
          return res.status(403).json({
            code: UNDER_13_SHARE_BLOCKED_CODE,
            message:
              "This athlete is under 13 or has no date of birth on file, so the report cannot be shared to their account. Send the PDF or a share link to their parent instead.",
          });
        }

        // Attempt to create share
        try {
          const [share] = await db
            .insert(reportShares)
            .values({
              reportId,
              athleteId,
              sharedBy: user.id,
              organizationId: report.organizationId,
              message: message || null,
            })
            .returning();

          // Send notifications (non-blocking - don't fail if notifications fail)
          let emailSent = false;
          let pushSent = false;

          try {
            // Get athlete's notification preferences
            const prefs = await db
              .select()
              .from(notificationPreferences)
              .where(eq(notificationPreferences.userId, athleteId))
              .limit(1)
              .then((rows) => rows[0]);

            // Use defaults if no preferences exist
            const pushEnabled = prefs?.pushEnabled ?? true;
            const emailEnabled = prefs?.emailEnabled ?? true;
            const pushReportShared = prefs?.pushReportShared ?? true;
            const emailReportShared = prefs?.emailReportShared ?? true;

            // Get coach and organization details for notification
            const coach = await db
              .select({ fullName: users.fullName })
              .from(users)
              .where(eq(users.id, user.id))
              .limit(1)
              .then((rows) => rows[0]);

            const organization = await db
              .select({ name: organizations.name })
              .from(organizations)
              .where(eq(organizations.id, report.organizationId))
              .limit(1)
              .then((rows) => rows[0]);

            // Send email notification if enabled
            if (emailEnabled && emailReportShared && athlete.emails && athlete.emails.length > 0) {
              try {
                const appUrl = process.env.APP_URL || 'https://athletemetrics.app';
                emailSent = await emailService.sendReportSharedNotification(athlete.emails[0], {
                  athleteName: athlete.fullName || `${athlete.firstName} ${athlete.lastName}`,
                  coachName: coach?.fullName || 'Your coach',
                  organizationName: organization?.name || 'Your organization',
                  reportName: report.name,
                  message: message || undefined,
                  viewUrl: `${appUrl}/my-reports`,
                });
              } catch (emailError) {
                console.error(
                  `Failed to send email notification - Coach: ${user.id}, Athlete: ${athlete.emails[0]}, Org: ${report.organizationId}`,
                  emailError
                );
              }
            }

            // Send push notification if enabled
            if (pushEnabled && pushReportShared) {
              try {
                const pushService = getPushNotificationService(db);
                const notificationPayload: NotificationPayload = {
                  type: 'report_shared',
                  title: 'New Performance Report',
                  body: `${coach?.fullName || 'Your coach'} shared "${report.name}" with you`,
                  url: '/my-reports',
                  data: {
                    shareId: share.id,
                    reportId: share.reportId,
                  },
                };
                const result = await pushService.sendToUser(athleteId, notificationPayload, report.organizationId);
                pushSent = result.successful > 0;
              } catch (pushError) {
                console.error(
                  `Failed to send push notification - Coach: ${user.id}, Athlete: ${athleteId}, Org: ${report.organizationId}`,
                  pushError
                );
              }
            }
          } catch (notificationError) {
            console.error(
              `Failed to send notifications - Coach: ${user.id}, Athlete: ${athleteId}, Org: ${report.organizationId}`,
              notificationError
            );
            // Don't fail the request if notifications fail
          }

          res.status(201).json({
            shareId: share.id,
            athleteName: athlete.fullName || `${athlete.firstName} ${athlete.lastName}`,
            notificationSent: emailSent || pushSent,
          });
        } catch (insertError: any) {
          // Check for unique constraint violation
          if (getPgErrorCode(insertError) === PG_UNIQUE_VIOLATION) {
            return res.status(409).json({
              message: "Report already shared with this athlete",
            });
          }
          throw insertError;
        }
      } catch (error) {
        if (error instanceof ZodError) {
          return res.status(400).json({
            message: "Validation error",
            errors: error.issues,
          });
        }
        console.error("Error sharing report:", error);
        res.status(500).json({ message: "Failed to share report" });
      }
    }
  );

  /**
   * Share a report with multiple athletes (bulk)
   * POST /api/reports/:id/share-bulk
   *
   * @description
   * Shares a SINGLE report with MULTIPLE athletes in a single transaction.
   * Duplicate shares are skipped using database unique constraints.
   * Notifications are sent asynchronously after successful database operations.
   *
   * @security
   * - Rate limited: 15 requests per 15 minutes (bulkOperationLimiter)
   * - Authentication: requireAuth
   * - Authorization: coach / org_admin / site admin of the report's own organization
   * - Organization access: Validates coach has access to report's organization
   * - Athlete access: Validates all athletes belong to the same organization as report
   *
   * @performance
   * - Batch queries used to prevent N+1 issues (athletes, preferences, notifications)
   * - Single transaction for all share inserts (ACID guarantees)
   * - Fire-and-forget notification sending to avoid blocking response
   * - For 100 athletes: ~200-400ms for DB operations, 5-30s for notifications (async)
   *
   * @input
   * - reportId (URL param): UUID of report to share
   * - athleteIds (body): Array of athlete UUIDs (max 100)
   * - message (body, optional): Custom message to include (max 1000 chars)
   *
   * @returns
   * {
   *   shared: number,           // Successfully shared count
   *   skipped: number,          // Already shared count (duplicates)
   *   alreadyShared: number     // Same as skipped for backwards compatibility
   *   blockedUnder13: number    // Athletes skipped because they are under 13 or have no date of birth
   * }
   *
   * @example
   * POST /api/reports/123e4567-e89b-12d3-a456-426614174000/share-bulk
   * {
   *   "athleteIds": ["uuid1", "uuid2", "uuid3"],
   *   "message": "Great job this week!"
   * }
   */
  app.post(
    "/api/reports/:id/share-bulk",
    bulkOperationLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        // Validate request body
        const validatedData = bulkShareReportSchema.parse(req.body);
        const { athleteIds, message } = validatedData;

        // Get report
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: eval reports need coach / org_admin / site admin of the report's own org; 404 otherwise
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);
        if (report.reportType === EVAL_REPORT_TYPE) {
          return res.status(400).json({ message: "Eval reports cannot be bulk shared" });
        }

        // Validate organization access
        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Writer role in the report's own organization (requireRole only sees the primary one)
        if (!(await isOrgWriter(user, report.organizationId))) {
          return res.status(403).json({ message: "Only coaches and administrators can do this for a report" });
        }

        // Determine target athletes
        let targetAthleteIds: string[];

        if (athleteIds && athleteIds.length > 0) {
          // Use provided athlete IDs
          targetAthleteIds = athleteIds;
        } else {
          // Get all athletes in the report's organization
          const orgAthletes = await db
            .select({ userId: userOrganizations.userId })
            .from(userOrganizations)
            .where(
              and(
                eq(userOrganizations.organizationId, report.organizationId),
                eq(userOrganizations.role, 'athlete')
              )
            );

          targetAthleteIds = orgAthletes.map((a) => a.userId);
        }

        if (targetAthleteIds.length === 0) {
          return res.status(400).json({
            message: "No athletes to share with",
          });
        }

        // Enforce bulk share limit
        if (targetAthleteIds.length > MAX_BULK_SHARE) {
          return res.status(400).json({
            message: `Cannot share with more than ${MAX_BULK_SHARE} athletes at once. Requested: ${targetAthleteIds.length}`,
          });
        }

        // Batch verify organization membership AND athlete role (fixes N+1 query)
        const orgMemberships = await db
          .select({ userId: userOrganizations.userId, role: userOrganizations.role })
          .from(userOrganizations)
          .where(
            and(
              inArray(userOrganizations.userId, targetAthleteIds),
              eq(userOrganizations.organizationId, report.organizationId),
              eq(userOrganizations.role, 'athlete')
            )
          );
        const validAthleteSet = new Set(orgMemberships.map((m) => m.userId));

        // Get athlete names and emails for notifications
        const athletes = await db
          .select({
            id: users.id,
            firstName: users.firstName,
            lastName: users.lastName,
            fullName: users.fullName,
            emails: users.emails,
            birthDate: users.birthDate,
          })
          .from(users)
          .where(inArray(users.id, targetAthleteIds));

        const athleteMap = new Map(
          athletes.map((a) => [
            a.id,
            a.fullName || `${a.firstName} ${a.lastName}`,
          ])
        );

        // Get existing shares to avoid duplicates
        const existingShares = await db
          .select({ athleteId: reportShares.athleteId })
          .from(reportShares)
          .where(
            and(
              eq(reportShares.reportId, reportId),
              inArray(reportShares.athleteId, targetAthleteIds)
            )
          );

        const alreadySharedSet = new Set(
          existingShares.map((s) => s.athleteId)
        );

        // Process shares - prepare data first, then insert in a transaction
        const results: Array<{
          athleteId: string;
          athleteName: string;
          status: 'shared' | 'skipped' | 'already_shared' | 'failed' | 'blocked_under_13';
          reason?: string;
        }> = [];

        let skipped = 0;
        let alreadyShared = 0;
        let blockedUnder13 = 0;
        const birthDateById = new Map(athletes.map((a) => [a.id, a.birthDate]));

        // Prepare list of shares to insert
        const sharesToInsert: Array<{
          reportId: string;
          athleteId: string;
          sharedBy: string;
          organizationId: string;
          message: string | null;
        }> = [];

        for (const athleteId of targetAthleteIds) {
          const athleteName = athleteMap.get(athleteId) || 'Unknown Athlete';

          // Skip if already shared
          if (alreadySharedSet.has(athleteId)) {
            results.push({
              athleteId,
              athleteName,
              status: 'already_shared',
            });
            alreadyShared++;
            continue;
          }

          // Verify athlete is in the organization (using pre-fetched set)
          if (!validAthleteSet.has(athleteId)) {
            results.push({
              athleteId,
              athleteName,
              status: 'skipped',
              reason: 'Not in organization',
            });
            skipped++;
            continue;
          }

          // Under-13 or unknown date of birth: no share, no notification (athleteId is already org-validated)
          if (isUnder13OrUnknownDob(birthDateById.get(athleteId))) {
            results.push({
              athleteId,
              athleteName,
              status: 'blocked_under_13',
              reason: 'Under 13 or no date of birth',
            });
            blockedUnder13++;
            continue;
          }

          // Add to batch insert
          sharesToInsert.push({
            reportId,
            athleteId,
            sharedBy: user.id,
            organizationId: report.organizationId,
            message: message || null,
          });
        }

        // Insert all shares in a single transaction for consistency
        let shared = 0;
        if (sharesToInsert.length > 0) {
          try {
            await db.transaction(async (tx) => {
              await tx.insert(reportShares).values(sharesToInsert);
            });

            // Mark all as shared in results
            for (const share of sharesToInsert) {
              const athleteName = athleteMap.get(share.athleteId) || 'Unknown Athlete';
              results.push({
                athleteId: share.athleteId,
                athleteName,
                status: 'shared',
              });
              shared++;
            }

            // Send notifications to all athletes (non-blocking)
            // Note: For large bulk shares (e.g., 100 athletes), this runs sequentially
            // but doesn't block the response. Consider moving to background job queue
            // for production if notification volume becomes an issue.
            if (sharesToInsert.length > 0) {
              // Get coach details once for all notifications
              const coach = await db
                .select({ fullName: users.fullName })
                .from(users)
                .where(eq(users.id, user.id))
                .limit(1)
                .then((rows) => rows[0]);

              const organization = await db
                .select({ name: organizations.name })
                .from(organizations)
                .where(eq(organizations.id, report.organizationId))
                .limit(1)
                .then((rows) => rows[0]);

              const appUrl = process.env.APP_URL || 'https://athletemetrics.app';

              // Batch fetch notification preferences for all athletes to avoid N+1 query
              const uniqueAthleteIds = sharesToInsert.map((s) => s.athleteId);
              const prefsRecords = await db
                .select()
                .from(notificationPreferences)
                .where(inArray(notificationPreferences.userId, uniqueAthleteIds));
              const prefsMap = new Map(prefsRecords.map((p) => [p.userId, p]));

              // Send notifications asynchronously (fire and forget)
              // Note: Notification failures are logged but don't block the response.
              // Athletes can still see shared reports in "My Reports" even if notifications fail.
              Promise.all(
                sharesToInsert.map(async (share) => {
                  try {
                    // Get athlete's notification preferences from the batch-fetched map
                    const prefs = prefsMap.get(share.athleteId);

                    const pushEnabled = prefs?.pushEnabled ?? true;
                    const emailEnabled = prefs?.emailEnabled ?? true;
                    const pushReportShared = prefs?.pushReportShared ?? true;
                    const emailReportShared = prefs?.emailReportShared ?? true;

                    // Get athlete details
                    const athlete = athletes.find((a) => a.id === share.athleteId);
                    if (!athlete) return;

                    // Send email notification
                    if (emailEnabled && emailReportShared && athlete.emails && athlete.emails.length > 0) {
                      try {
                        await emailService.sendReportSharedNotification(athlete.emails[0], {
                          athleteName: athlete.fullName || `${athlete.firstName} ${athlete.lastName}`,
                          coachName: coach?.fullName || 'Your coach',
                          organizationName: organization?.name || 'Your organization',
                          reportName: report.name,
                          message: share.message || undefined,
                          viewUrl: `${appUrl}/my-reports`,
                        });
                      } catch (emailError) {
                        console.error(
                          `Failed to send email notification - Coach: ${user.id}, Athlete: ${athlete.emails[0]}, Org: ${report.organizationId}`,
                          emailError
                        );
                      }
                    }

                    // Send push notification
                    if (pushEnabled && pushReportShared) {
                      try {
                        const pushService = getPushNotificationService(db);
                        const notificationPayload: NotificationPayload = {
                          type: 'report_shared',
                          title: 'New Performance Report',
                          body: `${coach?.fullName || 'Your coach'} shared "${report.name}" with you`,
                          url: '/my-reports',
                          data: {
                            reportId: share.reportId,
                          },
                        };
                        await pushService.sendToUser(share.athleteId, notificationPayload, report.organizationId);
                      } catch (pushError) {
                        console.error(
                          `Failed to send push notification - Coach: ${user.id}, Athlete: ${share.athleteId}, Org: ${report.organizationId}`,
                          pushError
                        );
                      }
                    }
                  } catch (notificationError) {
                    console.error(
                      `Failed to send notifications - Coach: ${user.id}, Athlete: ${share.athleteId}, Org: ${report.organizationId}`,
                      notificationError
                    );
                  }
                })
              ).catch((err) => {
                console.error('Error in bulk notification sending:', err);
              });
            }
          } catch (shareError: any) {
            console.error('Failed to bulk insert shares:', shareError);
            // If transaction fails, mark all as failed
            for (const share of sharesToInsert) {
              const athleteName = athleteMap.get(share.athleteId) || 'Unknown Athlete';
              results.push({
                athleteId: share.athleteId,
                athleteName,
                status: 'failed',
                reason: shareError.message || 'Database transaction failed',
              });
            }
          }
        }

        res.status(200).json({
          totalRequested: targetAthleteIds.length,
          shared,
          skipped,
          alreadyShared,
          blockedUnder13,
          results,
        });
      } catch (error) {
        if (error instanceof ZodError) {
          return res.status(400).json({
            message: "Validation error",
            errors: error.issues,
          });
        }
        console.error("Error bulk sharing report:", error);
        res.status(500).json({ message: "Failed to bulk share report" });
      }
    }
  );

  /**
   * Bulk distribute individual reports to their respective athletes
   * POST /api/reports/bulk-distribute
   *
   * @description
   * Distributes MULTIPLE individual reports to their RESPECTIVE athletes.
   * Unlike share-bulk (ONE report → MANY athletes), this endpoint handles
   * MANY reports → THEIR CONFIGURED athletes (each report has one athleteId).
   * Each report is only sent to its designated athlete.
   *
   * @use-case
   * - Coach generates 50 individual athlete reports from template
   * - Coach clicks "Send All" to distribute to each athlete
   * - Each athlete receives only their own personalized report
   *
   * @security
   * - Rate limited: 15 requests per 15 minutes (bulkOperationLimiter)
   * - Authentication: requireAuth
   * - Authorization: coach / org_admin / site admin of the report's own organization
   * - Organization access: Validates coach has access to all reports' organizations
   * - Report validation: Only sends reports with valid athleteId (IndividualReportConfig)
   *
   * @performance
   * - Batch queries for reports, athletes, preferences, organizations
   * - Single transaction for all share inserts (ACID guarantees)
   * - Fire-and-forget notification sending to avoid blocking response
   * - For 100 reports: ~300-500ms for DB operations, 7-30s for notifications (async)
   *
   * @input
   * - reportIds (body): Array of report UUIDs (max 100)
   * - message (body, optional): Custom message to include (max 1000 chars)
   *
   * @returns
   * {
   *   distributed: number,      // Successfully distributed count
   *   skipped: number,          // Already distributed count (duplicates)
   *   failed: number            // Failed count (invalid athleteId, access denied, etc.)
   *   blockedUnder13: number    // Under-13 or no-date-of-birth athletes skipped (summary.blockedUnder13)
   * }
   *
   * @example
   * POST /api/reports/bulk-distribute
   * {
   *   "reportIds": ["uuid1", "uuid2", "uuid3"],
   *   "message": "Here is your personalized report!"
   * }
   */
  app.post(
    "/api/reports/bulk-distribute",
    bulkOperationLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        // Validate request body
        const validatedData = bulkDistributeReportsSchema.parse(req.body);
        const { reportIds, message } = validatedData;

        // Fetch all requested reports in one query
        const targetReports = await db
          .select()
          .from(reports)
          .where(inArray(reports.id, reportIds));

        if (targetReports.length === 0) {
          return res.status(404).json({ message: "No reports found" });
        }

        // Get unique organization IDs from the reports to validate access
        const orgIds = [...new Set(targetReports.map((r) => r.organizationId))];

        // Validate user has access to all organizations
        for (const orgId of orgIds) {
          const hasAccess = await reportService["validateOrganizationAccess"](
            user.id,
            orgId
          );
          if (!hasAccess) {
            return res.status(403).json({
              message: "Access denied to one or more report organizations",
            });
          }
          // Writer role in every involved organization (requireRole only sees the primary one)
          if (!(await isOrgWriter(user, orgId))) {
            return res.status(403).json({
              message: "Only coaches and administrators can change reports in one or more organizations",
            });
          }
        }

        // Build a map of athleteId -> report for individual reports
        const reportAthleteMap: Map<string, { reportId: string; reportName: string; athleteId: string; organizationId: string }> = new Map();
        const skippedReports: Array<{ reportId: string; reportName: string; reason: string }> = [];

        for (const report of targetReports) {
          // Only process individual and eval reports (an eval is delivered only to its own config.athleteId)
          if (report.reportType !== 'individual' && report.reportType !== EVAL_REPORT_TYPE) {
            skippedReports.push({
              reportId: report.id,
              reportName: report.name,
              reason: 'Not an individual report',
            });
            continue;
          }

          // AM-FEAT-019: a non-writer must not learn that an eval exists
          if (!(await canAccessEvalRow(user, report))) {
            skippedReports.push({ reportId: report.id, reportName: '', reason: 'Report not found' });
            continue;
          }

          const config = report.config as IndividualReportConfig;
          const athleteId = config?.athleteId;

          if (!athleteId) {
            skippedReports.push({
              reportId: report.id,
              reportName: report.name,
              reason: 'No athlete ID configured',
            });
            continue;
          }

          reportAthleteMap.set(report.id, {
            reportId: report.id,
            reportName: report.name,
            athleteId,
            organizationId: report.organizationId,
          });
        }

        if (reportAthleteMap.size === 0) {
          return res.status(400).json({
            message: "No valid individual reports to distribute",
            skipped: skippedReports,
          });
        }

        // Get all unique athlete IDs and fetch their details
        const athleteIds = [...new Set([...reportAthleteMap.values()].map((r) => r.athleteId))];

        const athletes = await db
          .select({
            id: users.id,
            firstName: users.firstName,
            lastName: users.lastName,
            fullName: users.fullName,
            emails: users.emails,
            birthDate: users.birthDate,
          })
          .from(users)
          .where(inArray(users.id, athleteIds));

        const athleteMap = new Map(athletes.map((a) => [a.id, a]));

        // "athleteId:organizationId" of every current athlete membership
        const memberships = await db
          .select({ userId: userOrganizations.userId, organizationId: userOrganizations.organizationId })
          .from(userOrganizations)
          .where(and(inArray(userOrganizations.userId, athleteIds), eq(userOrganizations.role, 'athlete')));
        const athleteMemberSet = new Set(memberships.map((m) => `${m.userId}:${m.organizationId}`));

        // Check which report-athlete pairs already have shares
        const reportIdsToCheck = [...reportAthleteMap.keys()];
        const existingShares = await db
          .select({
            reportId: reportShares.reportId,
            athleteId: reportShares.athleteId,
          })
          .from(reportShares)
          .where(inArray(reportShares.reportId, reportIdsToCheck));

        // Create a set of "reportId:athleteId" for quick lookup
        const existingShareSet = new Set(
          existingShares.map((s) => `${s.reportId}:${s.athleteId}`)
        );

        // Prepare results and shares to insert
        const results: Array<{
          reportId: string;
          reportName: string;
          athleteId: string;
          athleteName: string;
          status: 'sent' | 'already_sent' | 'skipped' | 'blocked_under_13';
          reason?: string;
        }> = [];
        const sharesToInsert: Array<{
          reportId: string;
          athleteId: string;
          sharedBy: string;
          organizationId: string;
          message: string | null;
        }> = [];

        for (const [reportId, reportInfo] of reportAthleteMap) {
          const athlete = athleteMap.get(reportInfo.athleteId);
          const athleteName = athlete
            ? athlete.fullName || `${athlete.firstName} ${athlete.lastName}`
            : 'Unknown Athlete';

          // Check if already shared
          if (existingShareSet.has(`${reportId}:${reportInfo.athleteId}`)) {
            results.push({
              reportId,
              reportName: reportInfo.reportName,
              athleteId: reportInfo.athleteId,
              athleteName,
              status: 'already_sent',
            });
            continue;
          }

          // Verify athlete exists
          if (!athlete) {
            results.push({
              reportId,
              reportName: reportInfo.reportName,
              athleteId: reportInfo.athleteId,
              athleteName,
              status: 'skipped',
              reason: 'Athlete not found',
            });
            continue;
          }

          if (!athleteMemberSet.has(`${reportInfo.athleteId}:${reportInfo.organizationId}`)) {
            results.push({
              reportId,
              reportName: reportInfo.reportName,
              athleteId: reportInfo.athleteId,
              athleteName,
              status: 'skipped',
              reason: 'No longer an athlete of this organization',
            });
            continue;
          }

          // Under-13 or unknown date of birth (every report type, evals included): no share, no notification
          if (isUnder13OrUnknownDob(athlete.birthDate)) {
            results.push({
              reportId,
              reportName: reportInfo.reportName,
              athleteId: reportInfo.athleteId,
              athleteName,
              status: 'blocked_under_13',
              reason: 'Under 13 or no date of birth',
            });
            continue;
          }

          // Add to batch insert
          sharesToInsert.push({
            reportId,
            athleteId: reportInfo.athleteId,
            sharedBy: user.id,
            organizationId: reportInfo.organizationId,
            message: message || null,
          });
        }

        // Insert all shares in a single transaction
        let sent = 0;
        if (sharesToInsert.length > 0) {
          try {
            await db.transaction(async (tx) => {
              await tx.insert(reportShares).values(sharesToInsert);
            });

            // Mark all as sent in results
            for (const share of sharesToInsert) {
              const reportInfo = reportAthleteMap.get(share.reportId);
              const athlete = athleteMap.get(share.athleteId);
              const athleteName = athlete
                ? athlete.fullName || `${athlete.firstName} ${athlete.lastName}`
                : 'Unknown Athlete';

              results.push({
                reportId: share.reportId,
                reportName: reportInfo?.reportName || 'Unknown Report',
                athleteId: share.athleteId,
                athleteName,
                status: 'sent',
              });
              sent++;
            }

            // Send notifications asynchronously (fire and forget)
            // OPTIMIZATION: Batch query all organization names and notification preferences upfront
            const coach = await db
              .select({ fullName: users.fullName })
              .from(users)
              .where(eq(users.id, user.id))
              .limit(1)
              .then((rows) => rows[0]);

            // Batch query organization names
            const uniqueOrgIds = [...new Set(sharesToInsert.map(s => s.organizationId))];
            const orgRecords = await db
              .select({ id: organizations.id, name: organizations.name })
              .from(organizations)
              .where(inArray(organizations.id, uniqueOrgIds));
            const orgNameMap = new Map(orgRecords.map(o => [o.id, o.name]));

            // Batch query notification preferences
            const uniqueAthleteIds = [...new Set(sharesToInsert.map(s => s.athleteId))];
            const prefsRecords = await db
              .select()
              .from(notificationPreferences)
              .where(inArray(notificationPreferences.userId, uniqueAthleteIds));
            const prefsMap = new Map(prefsRecords.map(p => [p.userId, p]));

            const appUrl = process.env.APP_URL || 'https://athletemetrics.app';

            Promise.all(
              sharesToInsert.map(async (share) => {
                try {
                  const athlete = athleteMap.get(share.athleteId);
                  if (!athlete) return;

                  const reportInfo = reportAthleteMap.get(share.reportId);
                  if (!reportInfo) return;

                  const organizationName = orgNameMap.get(share.organizationId) || 'Your organization';
                  const prefs = prefsMap.get(share.athleteId);

                  const pushEnabled = prefs?.pushEnabled ?? true;
                  const emailEnabled = prefs?.emailEnabled ?? true;
                  const pushReportShared = prefs?.pushReportShared ?? true;
                  const emailReportShared = prefs?.emailReportShared ?? true;

                  // Send email notification
                  if (emailEnabled && emailReportShared && athlete.emails && athlete.emails.length > 0) {
                    try {
                      await emailService.sendReportSharedNotification(athlete.emails[0], {
                        athleteName: athlete.fullName || `${athlete.firstName} ${athlete.lastName}`,
                        coachName: coach?.fullName || 'Your coach',
                        organizationName,
                        reportName: reportInfo.reportName,
                        message: share.message || undefined,
                        viewUrl: `${appUrl}/my-reports`,
                      });
                    } catch (emailError) {
                      console.error(
                        `Failed to send email notification - Coach: ${user.id}, Athlete: ${athlete.emails[0]}, Report: ${share.reportId}, Org: ${share.organizationId}`,
                        emailError
                      );
                    }
                  }

                  // Send push notification
                  if (pushEnabled && pushReportShared) {
                    try {
                      const pushService = getPushNotificationService(db);
                      const notificationPayload: NotificationPayload = {
                        type: 'report_shared',
                        title: 'New Performance Report',
                        body: `${coach?.fullName || 'Your coach'} shared "${reportInfo.reportName}" with you`,
                        url: '/my-reports',
                        data: {
                          reportId: share.reportId,
                        },
                      };
                      await pushService.sendToUser(share.athleteId, notificationPayload, share.organizationId);
                    } catch (pushError) {
                      console.error(
                        `Failed to send push notification - Coach: ${user.id}, Athlete: ${share.athleteId}, Report: ${share.reportId}, Org: ${share.organizationId}`,
                        pushError
                      );
                    }
                  }
                } catch (notificationError) {
                  console.error(
                    `Failed to send notifications - Coach: ${user.id}, Athlete: ${share.athleteId}, Report: ${share.reportId}, Org: ${share.organizationId}`,
                    notificationError
                  );
                }
              })
            ).catch((err) => {
              console.error('Error in bulk distribute notification sending:', err);
            });
          } catch (insertError: any) {
            // Log detailed error server-side for debugging
            console.error('Failed to bulk insert shares for distribute:', insertError);
            // If transaction fails, mark all pending as failed with generic message
            // (avoid exposing internal error details to client)
            for (const share of sharesToInsert) {
              const reportInfo = reportAthleteMap.get(share.reportId);
              const athlete = athleteMap.get(share.athleteId);
              const athleteName = athlete
                ? athlete.fullName || `${athlete.firstName} ${athlete.lastName}`
                : 'Unknown Athlete';

              results.push({
                reportId: share.reportId,
                reportName: reportInfo?.reportName || 'Unknown Report',
                athleteId: share.athleteId,
                athleteName,
                status: 'skipped',
                reason: 'Failed to share report',
              });
            }
          }
        }

        // Calculate summary
        const alreadySent = results.filter((r) => r.status === 'already_sent').length;
        const blockedUnder13 = results.filter((r) => r.status === 'blocked_under_13').length;
        const skipped = results.filter((r) => r.status === 'skipped').length + skippedReports.length;

        res.status(200).json({
          summary: {
            sent,
            alreadySent,
            skipped,
            blockedUnder13,
          },
          results,
          skippedReports,
        });
      } catch (error) {
        if (error instanceof ZodError) {
          return res.status(400).json({
            message: "Validation error",
            errors: error.issues,
          });
        }
        console.error("Error bulk distributing reports:", error);
        res.status(500).json({ message: "Failed to bulk distribute reports" });
      }
    }
  );

  // Zod schema for bulk report operations
  const bulkReportIdsSchema = z.object({
    reportIds: z.array(z.string().uuid()).min(1, "At least one report ID is required").max(100, "Cannot process more than 100 reports at once"),
  });

  /**
   * Bulk archive multiple reports
   * POST /api/reports/bulk-archive
   *
   * @description
   * Archives multiple reports by setting their archivedAt timestamp.
   * Archived reports are hidden from default views but can be restored.
   * Returns 200 with count:0 if no reports match (not 404).
   *
   * @security
   * - Rate limited: 15 requests per 15 minutes (bulkOperationLimiter)
   * - Authentication: requireAuth
   * - Authorization: coach / org_admin / site admin of the report's own organization
   * - Organization access: Validates coach has access to all reports' organizations
   *
   * @input
   * - reportIds (body): Array of report UUIDs to archive
   *
   * @returns
   * {
   *   message: string,
   *   archived: number,
   *   archivedAt?: Date
   * }
   */
  app.post(
    "/api/reports/bulk-archive",
    bulkOperationLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        // Validate request body
        const validatedData = bulkReportIdsSchema.parse(req.body);
        const { reportIds } = validatedData;

        // Fetch all requested reports to validate access
        const targetReports = await db
          .select()
          .from(reports)
          .where(inArray(reports.id, reportIds));

        if (targetReports.length === 0) {
          return res.json({
            message: "No reports to archive",
            archived: 0
          });
        }

        // AM-FEAT-019: an eval the caller may not touch refuses the whole request, with the same body as "not found"
        if (await hasInaccessibleEval(user, targetReports)) return res.status(404).json(REPORT_NOT_FOUND);

        // Get unique organization IDs to validate access
        const orgIds = [...new Set(targetReports.map((r) => r.organizationId))];

        // Validate user has access to all organizations
        for (const orgId of orgIds) {
          const hasAccess = await reportService["validateOrganizationAccess"](
            user.id,
            orgId
          );
          if (!hasAccess) {
            return res.status(403).json({
              message: "Access denied to one or more report organizations",
            });
          }
          // Writer role in every involved organization (requireRole only sees the primary one)
          if (!(await isOrgWriter(user, orgId))) {
            return res.status(403).json({
              message: "Only coaches and administrators can change reports in one or more organizations",
            });
          }
        }

        // Archive all reports in a transaction for consistency
        const archivedAt = new Date();
        await db.transaction(async (tx) => {
          await tx
            .update(reports)
            .set({ archivedAt })
            .where(inArray(reports.id, reportIds));
        });

        res.json({
          message: "Reports archived successfully",
          archived: targetReports.length,
          archivedAt,
        });
      } catch (error) {
        if (error instanceof ZodError) {
          return res.status(400).json({
            message: "Validation error",
            errors: error.issues,
          });
        }
        console.error("Error bulk archiving reports:", error);
        res.status(500).json({ message: "Failed to bulk archive reports" });
      }
    }
  );

  /**
   * Bulk unarchive multiple reports
   * POST /api/reports/bulk-unarchive
   *
   * @description
   * Restores multiple archived reports by clearing their archivedAt timestamp.
   * Unarchived reports return to default views.
   * Returns 200 with count:0 if no reports match (not 404).
   *
   * @security
   * - Rate limited: 15 requests per 15 minutes (bulkOperationLimiter)
   * - Authentication: requireAuth
   * - Authorization: coach / org_admin / site admin of the report's own organization
   * - Organization access: Validates coach has access to all reports' organizations
   *
   * @input
   * - reportIds (body): Array of report UUIDs to unarchive
   *
   * @returns
   * {
   *   message: string,
   *   unarchived: number
   * }
   */
  app.post(
    "/api/reports/bulk-unarchive",
    bulkOperationLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        // Validate request body
        const validatedData = bulkReportIdsSchema.parse(req.body);
        const { reportIds } = validatedData;

        // Fetch all requested reports to validate access
        const targetReports = await db
          .select()
          .from(reports)
          .where(inArray(reports.id, reportIds));

        if (targetReports.length === 0) {
          return res.json({
            message: "No reports to unarchive",
            unarchived: 0
          });
        }

        // AM-FEAT-019: an eval the caller may not touch refuses the whole request, with the same body as "not found"
        if (await hasInaccessibleEval(user, targetReports)) return res.status(404).json(REPORT_NOT_FOUND);

        // Get unique organization IDs to validate access
        const orgIds = [...new Set(targetReports.map((r) => r.organizationId))];

        // Validate user has access to all organizations
        for (const orgId of orgIds) {
          const hasAccess = await reportService["validateOrganizationAccess"](
            user.id,
            orgId
          );
          if (!hasAccess) {
            return res.status(403).json({
              message: "Access denied to one or more report organizations",
            });
          }
          // Writer role in every involved organization (requireRole only sees the primary one)
          if (!(await isOrgWriter(user, orgId))) {
            return res.status(403).json({
              message: "Only coaches and administrators can change reports in one or more organizations",
            });
          }
        }

        // Unarchive all reports in a transaction for consistency
        await db.transaction(async (tx) => {
          await tx
            .update(reports)
            .set({ archivedAt: null })
            .where(inArray(reports.id, reportIds));
        });

        res.json({
          message: "Reports unarchived successfully",
          unarchived: targetReports.length,
        });
      } catch (error) {
        if (error instanceof ZodError) {
          return res.status(400).json({
            message: "Validation error",
            errors: error.issues,
          });
        }
        console.error("Error bulk unarchiving reports:", error);
        res.status(500).json({ message: "Failed to bulk unarchive reports" });
      }
    }
  );

  /**
   * Bulk delete multiple reports
   * POST /api/reports/bulk-delete
   */
  app.post(
    "/api/reports/bulk-delete",
    bulkOperationLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        // Validate request body
        const validatedData = bulkReportIdsSchema.parse(req.body);
        const { reportIds } = validatedData;

        // Fetch all requested reports to validate access
        const targetReports = await db
          .select()
          .from(reports)
          .where(inArray(reports.id, reportIds));

        if (targetReports.length === 0) {
          return res.status(404).json({ message: "No reports found" });
        }

        // AM-FEAT-019: an eval the caller may not touch refuses the whole request, with the same body as "not found"
        if (await hasInaccessibleEval(user, targetReports)) return res.status(404).json(REPORT_NOT_FOUND);

        // Get unique organization IDs to validate access
        const orgIds = [...new Set(targetReports.map((r) => r.organizationId))];

        // Validate user has access to all organizations
        for (const orgId of orgIds) {
          const hasAccess = await reportService["validateOrganizationAccess"](
            user.id,
            orgId
          );
          if (!hasAccess) {
            return res.status(403).json({
              message: "Access denied to one or more report organizations",
            });
          }
          // Writer role in every involved organization (requireRole only sees the primary one)
          if (!(await isOrgWriter(user, orgId))) {
            return res.status(403).json({
              message: "Only coaches and administrators can change reports in one or more organizations",
            });
          }
        }

        // Delete all reports (cascades to snapshots, benchmarks, and shares)
        await db.delete(reports).where(inArray(reports.id, reportIds));

        res.json({
          message: "Reports deleted successfully",
          deleted: targetReports.length,
        });
      } catch (error) {
        if (error instanceof ZodError) {
          return res.status(400).json({
            message: "Validation error",
            errors: error.issues,
          });
        }
        console.error("Error bulk deleting reports:", error);
        res.status(500).json({ message: "Failed to bulk delete reports" });
      }
    }
  );

  /**
   * Get reports shared with the authenticated athlete
   * GET /api/my/reports
   */
  app.get("/api/my/reports", reportLimiter, requireAuth, async (req, res) => {
    try {
      const user = req.session.user;
      if (!user?.id) {
        return res.status(401).json({ message: "User not authenticated" });
      }

      // Get all shares for this athlete with joined report and coach info
      // Filter out dismissed reports (dismissedAt IS NULL)
      const shares = await db
        .select({
          shareId: reportShares.id,
          reportId: reportShares.reportId,
          reportName: reports.name,
          reportType: reports.reportType,
          sharedById: reportShares.sharedBy,
          sharedByFirstName: users.firstName,
          sharedByLastName: users.lastName,
          sharedByFullName: users.fullName,
          message: reportShares.message,
          createdAt: reportShares.createdAt,
          viewedAt: reportShares.viewedAt,
        })
        .from(reportShares)
        .innerJoin(reports, eq(reportShares.reportId, reports.id))
        .leftJoin(users, eq(reportShares.sharedBy, users.id))
        .where(
          and(
            eq(reportShares.athleteId, user.id),
            isNull(reportShares.dismissedAt),
            // Only while the athlete is still a member of the report's organization (opening it needs that too)
            shareAthleteIsMember
          )
        )
        .orderBy(desc(reportShares.createdAt));

      // AM-FEAT-019: an eval share is never listed to an under-13 / no-DOB athlete, even if a row exists
      const visibleShares = await dropBlockedEvalShares(shares, user.id);

      // Format response
      const formattedReports = visibleShares.map((share) => ({
        shareId: share.shareId,
        reportId: share.reportId,
        reportName: share.reportName,
        reportType: share.reportType as 'team' | 'individual' | 'eval',
        sharedBy: share.sharedById
          ? {
              id: share.sharedById,
              firstName: share.sharedByFirstName || '',
              lastName: share.sharedByLastName || '',
            }
          : null,
        message: share.message,
        createdAt: share.createdAt.toISOString(),
        viewedAt: share.viewedAt ? share.viewedAt.toISOString() : null,
        isNew: share.viewedAt === null,
      }));

      res.json({ reports: formattedReports });
    } catch (error) {
      console.error("Error fetching shared reports:", error);
      res.status(500).json({ message: "Failed to fetch shared reports" });
    }
  });

  /**
   * Get unread report count for badge display
   * GET /api/my/reports/unread-count
   */
  app.get(
    "/api/my/reports/unread-count",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        // Unread, non-dismissed shares, under the same rules as /api/my/reports (membership, eval age gate)
        const unread = await db
          .select({ reportType: reports.reportType })
          .from(reportShares)
          .innerJoin(reports, eq(reportShares.reportId, reports.id))
          .where(
            and(
              eq(reportShares.athleteId, user.id),
              isNull(reportShares.viewedAt),
              isNull(reportShares.dismissedAt),
              shareAthleteIsMember
            )
          );

        const unreadCount = (await dropBlockedEvalShares(unread, user.id)).length;

        res.json({ unreadCount });
      } catch (error) {
        console.error("Error fetching unread report count:", error);
        res.status(500).json({ message: "Failed to fetch unread count" });
      }
    }
  );

  /**
   * Get a single shared report by share ID
   * GET /api/my/reports/:shareId
   */
  app.get(
    "/api/my/reports/:shareId",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const shareId = req.params.shareId;

        // Validate shareId is a valid UUID
        const uuidSchema = z.string().uuid();
        const parseResult = uuidSchema.safeParse(shareId);
        if (!parseResult.success) {
          return res.status(400).json({ message: "Invalid share ID format" });
        }

        // Get share with report and coach info
        const [share] = await db
          .select({
            shareId: reportShares.id,
            reportId: reportShares.reportId,
            reportName: reports.name,
            reportType: reports.reportType,
            reportConfig: reports.config,
            reportDescription: reports.description,
            reportCoachingInsights: reports.coachingInsights,
            reportCoachingInsightsGeneratedAt: reports.coachingInsightsGeneratedAt,
            reportCreatedBy: reports.createdBy,
            sharedById: reportShares.sharedBy,
            sharedByFirstName: users.firstName,
            sharedByLastName: users.lastName,
            sharedByFullName: users.fullName,
            message: reportShares.message,
            createdAt: reportShares.createdAt,
            viewedAt: reportShares.viewedAt,
            organizationId: reportShares.organizationId,
          })
          .from(reportShares)
          .innerJoin(reports, eq(reportShares.reportId, reports.id))
          .leftJoin(users, eq(reportShares.sharedBy, users.id))
          .where(
            and(
              eq(reportShares.id, shareId),
              eq(reportShares.athleteId, user.id)
            )
          );

        if (!share) {
          return res.status(404).json({ message: "Shared report not found" });
        }

        // AM-FEAT-019: never return an eval's config/model to an under-13 / no-DOB athlete
        if (share.reportType === EVAL_REPORT_TYPE && await isAgeGatedForFamilyContent(user.id)) {
          return res.status(404).json({ message: "Shared report not found" });
        }

        // Format response with nested report object (matches Report interface)
        const response = {
          shareId: share.shareId,
          report: {
            id: share.reportId,
            organizationId: share.organizationId,
            createdBy: share.reportCreatedBy,
            name: share.reportName,
            description: share.reportDescription,
            reportType: share.reportType as 'team' | 'individual' | 'eval',
            config: share.reportConfig,
            coachingInsights: share.reportCoachingInsights,
            coachingInsightsGeneratedAt: share.reportCoachingInsightsGeneratedAt?.toISOString() ?? null,
            // These fields are required by IndividualReportView/TeamReportView
            isTemplate: false,
            isPinned: false,
            createdAt: share.createdAt.toISOString(),
          },
          sharedBy: share.sharedById
            ? {
                id: share.sharedById,
                firstName: share.sharedByFirstName || '',
                lastName: share.sharedByLastName || '',
              }
            : null,
          message: share.message,
          createdAt: share.createdAt.toISOString(),
          viewedAt: share.viewedAt ? share.viewedAt.toISOString() : null,
          isNew: share.viewedAt === null,
        };

        res.json(response);
      } catch (error) {
        console.error("Error fetching shared report:", error);
        res.status(500).json({ message: "Failed to fetch shared report" });
      }
    }
  );

  /**
   * Mark a shared report as viewed
   * POST /api/my/reports/:shareId/viewed
   */
  app.post(
    "/api/my/reports/:shareId/viewed",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const shareId = req.params.shareId;

        // Validate shareId is a valid UUID
        const uuidSchema = z.string().uuid();
        const parseResult = uuidSchema.safeParse(shareId);
        if (!parseResult.success) {
          return res.status(400).json({ message: "Invalid share ID format" });
        }

        // Get share
        const [share] = await db
          .select()
          .from(reportShares)
          .where(eq(reportShares.id, shareId))
          .limit(1);

        if (!share) {
          return res.status(404).json({ message: "Share not found" });
        }

        // Verify this share belongs to the authenticated user
        if (share.athleteId !== user.id) {
          return res.status(403).json({
            message: "You can only mark your own reports as viewed",
          });
        }

        // If already viewed, return existing timestamp (idempotent)
        if (share.viewedAt) {
          return res.json({
            success: true,
            viewedAt: share.viewedAt.toISOString(),
          });
        }

        // Mark as viewed
        const viewedAt = new Date();
        await db
          .update(reportShares)
          .set({ viewedAt })
          .where(eq(reportShares.id, shareId));

        res.json({
          success: true,
          viewedAt: viewedAt.toISOString(),
        });
      } catch (error) {
        console.error("Error marking report as viewed:", error);
        res.status(500).json({ message: "Failed to mark report as viewed" });
      }
    }
  );

  /**
   * Dismiss a shared report (athlete soft-hide)
   * DELETE /api/my/reports/:shareId
   *
   * This removes the report from the athlete's view without affecting
   * the coach's ability to see the share or the original report.
   */
  app.delete(
    "/api/my/reports/:shareId",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const shareId = req.params.shareId;

        // Validate shareId is a valid UUID
        const uuidSchema = z.string().uuid();
        const parseResult = uuidSchema.safeParse(shareId);
        if (!parseResult.success) {
          return res.status(400).json({ message: "Invalid share ID format" });
        }

        // Get share
        const [share] = await db
          .select()
          .from(reportShares)
          .where(eq(reportShares.id, shareId))
          .limit(1);

        if (!share) {
          return res.status(404).json({ message: "Share not found" });
        }

        // Verify this share belongs to the authenticated user
        if (share.athleteId !== user.id) {
          return res.status(403).json({
            message: "You can only dismiss your own reports",
          });
        }

        // Dismiss the report (soft-hide)
        const dismissedAt = new Date();
        await db
          .update(reportShares)
          .set({ dismissedAt })
          .where(eq(reportShares.id, shareId));

        res.json({
          success: true,
          message: "Report dismissed successfully",
          dismissedAt: dismissedAt.toISOString(),
        });
      } catch (error) {
        console.error("Error dismissing report:", error);
        res.status(500).json({ message: "Failed to dismiss report" });
      }
    }
  );

  /**
   * Unshare a report from an athlete
   * DELETE /api/reports/:id/shares/:shareId
   */
  app.delete(
    "/api/reports/:id/shares/:shareId",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;
        const shareId = req.params.shareId;

        // Validate IDs are valid UUIDs
        const uuidSchema = z.string().uuid();
        const reportIdResult = uuidSchema.safeParse(reportId);
        const shareIdResult = uuidSchema.safeParse(shareId);
        if (!reportIdResult.success || !shareIdResult.success) {
          return res.status(400).json({ message: "Invalid ID format" });
        }

        // Get share
        const [share] = await db
          .select()
          .from(reportShares)
          .where(
            and(
              eq(reportShares.id, shareId),
              eq(reportShares.reportId, reportId)
            )
          )
          .limit(1);

        if (!share) {
          return res.status(404).json({ message: "Share not found" });
        }

        // AM-FEAT-019: unsharing an eval is writer-only (same 404 as every other eval route)
        const [shared] = await db.select({ reportType: reports.reportType, organizationId: reports.organizationId }).from(reports).where(eq(reports.id, reportId)).limit(1);
        if (shared && !(await canAccessEvalRow(user, shared))) return res.status(404).json(REPORT_NOT_FOUND);

        // Check permissions: must be coach who shared it or org_admin
        const userRoles = await storage.getUserRoles(user.id, share.organizationId);

        // Still a writer in that organization today (a coach later demoted to athlete may not unshare), and either
        // the one who shared it, an org admin, or a site admin
        const canUnshare =
          (await isOrgWriter(user, share.organizationId)) &&
          (share.sharedBy === user.id || // Coach who created the share
            userRoles.includes('org_admin') || // Org admin
            isSiteAdmin(user)); // Site admin

        if (!canUnshare) {
          return res.status(403).json({
            message: "You don't have permission to unshare this report",
          });
        }

        // Delete share
        await db.delete(reportShares).where(eq(reportShares.id, shareId));

        res.json({ success: true });
      } catch (error) {
        console.error("Error unsharing report:", error);
        res.status(500).json({ message: "Failed to unshare report" });
      }
    }
  );

  /**
   * Get list of who a report has been shared with
   * GET /api/reports/:id/shares
   */
  app.get(
    "/api/reports/:id/shares",
    reportLimiter,
    requireAuth,
    async (req, res) => {
      try {
        const user = req.session.user;
        if (!user?.id) {
          return res.status(401).json({ message: "User not authenticated" });
        }

        const reportId = req.params.id;

        // Get report
        const report = await db
          .select()
          .from(reports)
          .where(eq(reports.id, reportId))
          .limit(1)
          .then((rows) => rows[0]);

        if (!report) {
          return res.status(404).json({ message: "Report not found" });
        }

        // AM-FEAT-019: who an eval was shared with is writer-only
        if (!(await canAccessEvalRow(user, report))) return res.status(404).json(REPORT_NOT_FOUND);

        // Validate organization access
        const hasAccess = await reportService["validateOrganizationAccess"](
          user.id,
          report.organizationId
        );
        if (!hasAccess) {
          return res
            .status(403)
            .json({ message: "Access denied to this report" });
        }

        // Writer role in the report's own organization (requireRole only sees the primary one)
        if (!(await isOrgWriter(user, report.organizationId))) {
          return res.status(403).json({ message: "Only coaches and administrators can do this for a report" });
        }

        // Get shares with athlete and sharedBy info
        const shares = await db
          .select({
            shareId: reportShares.id,
            athleteId: reportShares.athleteId,
            athleteFirstName: sql<string>`athlete_user.first_name`,
            athleteLastName: sql<string>`athlete_user.last_name`,
            athleteFullName: sql<string>`athlete_user.full_name`,
            sharedById: reportShares.sharedBy,
            sharedByFirstName: sql<string>`coach_user.first_name`,
            sharedByLastName: sql<string>`coach_user.last_name`,
            sharedByFullName: sql<string>`coach_user.full_name`,
            message: reportShares.message,
            createdAt: reportShares.createdAt,
            viewedAt: reportShares.viewedAt,
          })
          .from(reportShares)
          .innerJoin(
            sql`users AS athlete_user`,
            sql`${reportShares.athleteId} = athlete_user.id`
          )
          .leftJoin(
            sql`users AS coach_user`,
            sql`${reportShares.sharedBy} = coach_user.id`
          )
          .where(eq(reportShares.reportId, reportId))
          .orderBy(desc(reportShares.createdAt));

        // Format response
        const formattedShares = shares.map((share: any) => ({
          shareId: share.shareId,
          athlete: {
            id: share.athleteId,
            firstName: share.athleteFirstName || '',
            lastName: share.athleteLastName || '',
          },
          sharedBy: share.sharedById
            ? {
                id: share.sharedById,
                firstName: share.sharedByFirstName || '',
                lastName: share.sharedByLastName || '',
              }
            : null,
          message: share.message,
          createdAt: share.createdAt.toISOString(),
          viewedAt: share.viewedAt ? share.viewedAt.toISOString() : null,
        }));

        res.json({ shares: formattedShares });
      } catch (error) {
        console.error("Error fetching report shares:", error);
        res.status(500).json({ message: "Failed to fetch report shares" });
      }
    }
  );
}

/**
 * Sanitize filename for safe PDF download
 * Prevents path traversal, null bytes, Unicode normalization attacks, and other security issues
 */
/** Fetch organization record for PDF branding */
async function fetchOrgForBranding(organizationId: string | undefined | null) {
  if (!organizationId) return undefined;
  return db.select().from(organizations).where(eq(organizations.id, organizationId)).limit(1).then((rows) => rows[0]);
}

/**
 * Add footer to all pages in the PDF
 */
function addFooterToAllPages(doc: jsPDF, orgName?: string, startPage = 1): void {
  const pageCount = doc.getNumberOfPages();

  for (let i = startPage; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setFontSize(8);
    doc.setTextColor(128, 128, 128);

    const pageWidth = doc.internal.pageSize.getWidth();

    // Left-aligned: org branding or default
    const footerText = orgName
      ? `${orgName} | Powered by AthleteMetrics`
      : 'athletemetrics.io';
    doc.text(footerText, 14, 287);

    // Right-aligned: page numbers
    const pageText = `Page ${i} of ${pageCount}`;
    const pageTextWidth = doc.getTextWidth(pageText);
    doc.text(pageText, pageWidth - 14 - pageTextWidth, 287);
  }
}

/**
 * Generate PDF document from report data
 */
/** AM-FEAT-019: who may open a restricted eval snapshot: org writer, the athlete themself, or a parent linked to that athlete. */
async function canOpenRestrictedEval(
  sessionUser: { id: string; isSiteAdmin?: boolean; role?: string },
  organizationId: string,
  athleteId: string | undefined
): Promise<boolean> {
  if (isMeasurementWriterRole(await getOrgRole(sessionUser, organizationId))) return true;
  if (!athleteId) return false;
  if (sessionUser.id === athleteId) return true;
  return !!(await linkedChildAmong(sessionUser, [athleteId]));
}

/**
 * COPPA gate for public snapshot access, shared by the public snapshot-data
 * route and the public PDF-export routes so they cannot diverge.
 *
 * If the snapshot is flagged `publicAccessRestricted` (contains minor data from
 * a COPPA-enabled org), public-link access is only permitted for an
 * authenticated site_admin, a member of the report's org, or a parent of an
 * athlete in that org. Writes the access-blocked audit log and the 403 response
 * itself; returns `false` when the caller must stop, `true` when allowed.
 */
async function enforcePublicSnapshotAccess(
  req: express.Request,
  res: express.Response,
  snapshot: { reportId: string; publicAccessRestricted?: boolean | null },
): Promise<boolean> {
  if (!snapshot.publicAccessRestricted) return true;

  // Audit the blocked attempt regardless of whether the user is authenticated.
  coppaService.writeCoppaAudit({
    action: COPPA_ACTIONS.SNAPSHOT_ACCESS_BLOCKED,
    ip: req.ip,
    userAgent: req.get('User-Agent'),
    details: { token: req.params.token, authenticated: !!req.session?.user },
  }).catch((err) => {
    console.error('[COPPA] Failed to write snapshot access blocked audit log:', err);
  });

  const sessionUser = req.session?.user;
  if (!sessionUser) {
    res.status(403).json({
      code: 'minor_data_restricted',
      message: 'This report contains data for minor athletes and cannot be shared via public link.',
    });
    return false;
  }

  // Site admins may always access restricted snapshots.
  if (!sessionUser.isSiteAdmin) {
    const [reportRow] = await db
      .select({ organizationId: reports.organizationId, reportType: reports.reportType, config: reports.config })
      .from(reports)
      .where(eq(reports.id, snapshot.reportId))
      .limit(1);

    if (!reportRow) {
      res.status(403).json({
        code: 'minor_data_restricted',
        message: 'This report contains data for minor athletes. Access is restricted.',
      });
      return false;
    }

    const orgId = reportRow.organizationId;

    // AM-FEAT-019: an eval holds one athlete's data. Only a writer of the report's org, the athlete, or a parent
    // actively linked to THAT athlete may open it; other members and parents of other athletes are refused.
    if (reportRow.reportType === EVAL_REPORT_TYPE) {
      if (await canOpenRestrictedEval(sessionUser, orgId, (reportRow.config as { athleteId?: string } | null)?.athleteId)) return true;
      res.status(403).json({
        code: 'minor_data_restricted',
        message: 'This report contains data for minor athletes. Access is restricted.',
      });
      return false;
    }

    const userOrgs = await storage.getUserOrganizations(sessionUser.id);
    const isMember = userOrgs.some((o) => o.organizationId === orgId);

    if (!isMember) {
      // Allow an authenticated parent of an athlete in this org.
      const [parentLink] = await db
        .select({ id: parentAthleteLinks.id })
        .from(parentAthleteLinks)
        .innerJoin(userOrganizations, eq(userOrganizations.userId, parentAthleteLinks.athleteUserId))
        .innerJoin(users, eq(users.id, parentAthleteLinks.parentUserId))
        .where(and(
          eq(parentAthleteLinks.parentUserId, sessionUser.id),
          eq(parentAthleteLinks.isActive, true),
          eq(users.isEmailVerified, true),
          eq(userOrganizations.organizationId, orgId),
        ))
        .limit(1);

      if (!parentLink) {
        res.status(403).json({
          code: 'minor_data_restricted',
          message: 'This report contains data for minor athletes. Access is restricted to organization members.',
        });
        return false;
      }
    }
  }

  return true;
}

// Upper bound on chart images embedded per PDF. An individual report plots
// one chart per selected metric (well under this). A team report with all
// six chart sections enabled plots up to ~4 images per metric (benchmark
// standing, trends, box+swarm, leaderboard) plus 2 report-wide charts (radar,
// tier distribution) — comfortably under this bound even at the app's full
// supported-metric count. The cap stops the unauthenticated public PDF
// endpoint from being driven to do an unbounded number of synchronous jsPDF
// getImageProperties/addImage calls per request.
const MAX_CHART_IMAGES = 60;

/**
 * Normalize the client-supplied chartImages payload into a safe, bounded array.
 * Destructuring defaults only guard `undefined`; a client sending `null`, a
 * string, or malformed items would otherwise reach jsPDF and throw a 500.
 * Coerce to [], cap the count at MAX_CHART_IMAGES, and keep only well-formed PNG
 * data-URL entries so a bad/oversized payload degrades gracefully instead of
 * crashing the export or pinning the event loop.
 */
export interface ChartImage { metricCode: string; dataUrl: string; title?: string; group?: string; groupLabel?: string; section?: string }
const MAX_GROUP_TEXT_LENGTH = 60;
const CHART_HEADING_HEIGHT = 8;

export function normalizeChartImages(raw: unknown): ChartImage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, MAX_CHART_IMAGES)
    .filter(
      (img): img is ChartImage =>
        !!img &&
        typeof img.metricCode === 'string' &&
        typeof img.dataUrl === 'string' &&
        // addTrendChartsToPdf draws PNG, or JPEG (kinogram photos, AM-FEAT-035, far smaller than PNG) by the
        // data URL prefix; anything else (WebP, …) is dropped so it can't be mis-decoded.
        (img.dataUrl.startsWith('data:image/png;base64,') || img.dataUrl.startsWith('data:image/jpeg;base64,')) &&
        // Validate title is a string if present
        (img.title === undefined || typeof img.title === 'string'),
    )
    .map((img) => {
      const bounded = (v: unknown) => (typeof v === 'string' && v.length > 0 ? v.slice(0, MAX_GROUP_TEXT_LENGTH) : undefined);
      return { ...img, group: bounded(img.group), groupLabel: bounded(img.groupLabel), section: bounded(img.section) };
    });
}

/** The caller's IANA time zone for PDF dates; anything else (or nothing) is UTC. */
export function pdfTimeZone(tz: unknown): string {
  return typeof tz === 'string' && isValidTimezone(tz) ? tz : 'UTC';
}

export function addTrendChartsToPdf(
  doc: jsPDF,
  chartImages: ChartImage[],
  metricLabels: Record<string, string> = {},
): void {
  if (!chartImages.length) return;
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const imgWidth = pageWidth - margin * 2;
  const startY = 20;
  const usableHeight = pageHeight - margin - startY;

  // Pass 1: measure each chart at full page width, skipping corrupt payloads. A
  // payload that passes the data:image/png;base64, prefix check but has truncated
  // bytes throws inside getImageProperties; isolating it here means one bad capture
  // is dropped rather than aborting the whole PDF with a 500.
  const measured: Array<{
    img: ChartImage;
    imgHeight: number;
    blockHeight: number;
  }> = [];
  for (const img of chartImages) {
    try {
      const props = doc.getImageProperties(img.dataUrl);
      const imgHeight = (props.height / props.width) * imgWidth;
      measured.push({ img, imgHeight, blockHeight: 6 + imgHeight + 10 }); // label + image + gap
    } catch (err) {
      console.error('[pdf] skipping corrupt chart for', img.metricCode, err);
    }
  }
  if (!measured.length) return;

  // Pass 2: pack as many charts per page as fit by vertical space (no fixed
  // per-page count), then flow them down the pages.
  const headings = chartGroupHeadings(measured.map((m) => m.img));
  const breaks = planChartPageBreaks(
    addHeadingHeights(measured.map((m) => m.blockHeight), headings, CHART_HEADING_HEIGHT),
    usableHeight,
  );
  doc.addPage();
  let yPos = startY;
  let prevTitle: string | undefined;
  measured.forEach(({ img, imgHeight }, i) => {
    if (breaks[i]) {
      doc.addPage();
      yPos = startY;
    }
    if (headings[i]) {
      doc.setFontSize(12);
      doc.setTextColor(100, 116, 139);
      doc.text(headings[i]!.toUpperCase(), margin, yPos);
      yPos += CHART_HEADING_HEIGHT;
    }
    const title = img.title || metricLabels[img.metricCode] || img.metricCode;
    // A run of charts with one title (e.g. sprint runs) prints it once per page / group
    if (title !== prevTitle || breaks[i] || headings[i]) {
      doc.setFontSize(14);
      doc.setTextColor(40, 40, 40);
      doc.text(title, margin, yPos);
      yPos += 6;
    }
    prevTitle = title;
    doc.addImage(img.dataUrl, img.dataUrl.startsWith('data:image/jpeg') ? 'JPEG' : 'PNG', margin, yPos, imgWidth, imgHeight, undefined, 'FAST');
    yPos += imgHeight + 10;
  });
}

/**
 * The notes with shareWhatISaw kept only when it can take effect: there is text to share and the athlete is 13 or
 * older with a known date of birth (a missing athleteId counts as locked). `locked` is true only when the age rule
 * dropped a switch the coach turned on.
 */
async function resolveShareWhatISaw(notes: CoachNotes, athleteId: string | undefined): Promise<{ notes: CoachNotes; locked: boolean }> {
  if (!notes.shareWhatISaw) return { notes, locked: false };
  const { shareWhatISaw: _drop, ...rest } = notes;
  if (!notes.whatISaw?.trim()) return { notes: rest, locked: false };
  if (!athleteId || (await isAgeGatedForFamilyContent(athleteId))) return { notes: rest, locked: true };
  return { notes, locked: false };
}

/**
 * The one age gate for family-facing content (eval shares, and "What I saw" shared into parent/athlete insights): defence
 * in depth for content already shared to an athlete account. Blocked when the athlete is under
 * 13 today or has no usable date of birth (the same isUnder13OrUnknownDob rule the /share, /share-bulk and
 * /bulk-distribute guards apply to every report type). Age today decides: neither isMinor nor the age at the
 * event date matters (isEvalSnapshotRestricted is a separate control for PUBLIC snapshots). Fails closed on error.
 */
async function isAgeGatedForFamilyContent(athleteId: string): Promise<boolean> {
  try {
    const [athlete] = await db.select({ birthDate: users.birthDate }).from(users).where(eq(users.id, athleteId)).limit(1);
    return isUnder13OrUnknownDob(athlete?.birthDate);
  } catch {
    return true;
  }
}

/** Remove eval shares the athlete may not be shown (see isAgeGatedForFamilyContent). Non-eval rows pass through. */
async function dropBlockedEvalShares<T extends { reportType: string }>(shares: T[], athleteId: string): Promise<T[]> {
  if (!shares.some((share) => share.reportType === EVAL_REPORT_TYPE)) return shares;
  // The decision depends only on the athlete, so look them up once for all their eval shares
  if (!(await isAgeGatedForFamilyContent(athleteId))) return shares;
  return shares.filter((share) => share.reportType !== EVAL_REPORT_TYPE);
}

/** Drop the heavy frozen model from an eval row for list payloads (keeps eventId, athleteId, metrics, ...). */
function stripEvalModel<T extends { reportType: string; config: unknown }>(report: T): T {
  if (report.reportType !== EVAL_REPORT_TYPE) return report;
  const { model, ...rest } = (report.config ?? {}) as Record<string, unknown> & { model?: { eventDate?: string } };
  return { ...report, config: { ...rest, eventDate: model?.eventDate } };
}

/** PUT body for an eval: name and description are the only editable fields. */
const reportPutSchema = updateReportSchema.extend({ config: insertReportSchema.shape.config.optional() }).strict();
const evalReportUpdateSchema = z.object({
  name: z.string().trim().min(1, "Report name is required").max(200).optional(),
  description: z.string().max(1000).nullable().optional(),
});

/** Structural check of a frozen eval model (top-level keys; same schema the save route validates against). */
function isRenderableEvalModel(model: unknown): boolean {
  return frozenModelSchema.safeParse(model).success;
}

/** 500 for a missing or corrupt frozen model. Logs the report id only (no PII). */
function sendEvalModelUnavailable(res: express.Response, reportId: string): void {
  console.error(`[eval-report] Frozen model missing or corrupt for report ${reportId}`);
  res.status(500).json({ message: "Report data is unavailable" });
}

/** AM-FEAT-019: PDF of a saved eval report. Coach / org_admin / site admin of the report's org only; 404 otherwise. */
async function sendEvalReportPdf(user: { id: string; isSiteAdmin?: boolean; role?: string }, report: Report, res: express.Response): Promise<void> {
  // Defense in depth: the callers' own guards already ran; the access rule itself lives in canAccessEvalRow
  if (!(await canAccessEvalRow(user, report))) {
    res.status(404).json(REPORT_NOT_FOUND);
    return;
  }
  const model = (report.config as any)?.model;
  // The frozen model is written by the save route; a missing or corrupt one is a server fault, not a 404
  if (!isRenderableEvalModel(model)) {
    sendEvalModelUnavailable(res, report.id);
    return;
  }
  const pdf = await renderEvalReportPdf(model, await fetchOrgForBranding(report.organizationId));
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${sanitizeFilename(report.name)}.pdf"`);
  res.send(Buffer.from(pdf.output("arraybuffer")));
}

export async function generatePDF(report: any, reportData: any, format: 'visual' | 'simplified' = 'simplified', org?: ReportOrg, chartImages: ChartImage[] = [], timeZone = 'UTC'): Promise<jsPDF> {
  // AM-FEAT-019: a public eval snapshot carries its frozen model
  if (reportData?.reportType === EVAL_REPORT_TYPE) {
    if (!isRenderableEvalModel(reportData.model)) throw new Error('Eval report model is unavailable');
    return renderEvalReportPdf(reportData.model, org);
  }
  reportData = await reportService.orderForResponse(reportData, report.organizationId);

  const doc = new jsPDF();
  const isVisual = format === 'visual';

  // Color schemes — use org branding colors if available
  const colors = {
    primary: (org?.brandPrimaryColor ? hexToRgb(org.brandPrimaryColor) : isVisual ? [41, 128, 185] : [70, 70, 70]) as [number, number, number],
    secondary: (org?.brandSecondaryColor ? hexToRgb(org.brandSecondaryColor) : isVisual ? [52, 152, 219] : [100, 100, 100]) as [number, number, number],
    accent: (isVisual ? [46, 204, 113] : [120, 120, 120]) as [number, number, number],
    text: [40, 40, 40] as [number, number, number],
  };

  const reportName = report.name || 'Performance Report';
  const pageWidth = doc.internal.pageSize.getWidth();
  // mm:ss for a duration metric; null for any other metric, which keeps its existing format
  const durationText = (code: string, value: number): string | null => {
    const f = reportData.metricFormats?.[code];
    return f ? formatMeasurement(value, f) : null;
  };

  // Coach's Coaching Insights. Drawn right after the athlete / summary block; never names the model (reader document).
  const drawInsights = (startY: number): number => {
    let yPos = startY;
    if (report.coachingInsights) {
      // Check if we need a new page
      if (yPos > 220) {
        doc.addPage();
        yPos = 20;
      }

      doc.setFontSize(16);
      if (isVisual) doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
      doc.text("Coaching Insights", 14, yPos);
      doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
      yPos += 10;

      // Render markdown with structure preserved (headers bold, bullets indented)
      const insightsPageWidth = doc.internal.pageSize.getWidth();
      const insightsContentWidth = insightsPageWidth - 28; // 14mm margins each side
      const lineHeight = 5;

      doc.setFontSize(8);
      const markdownLines = report.coachingInsights.split('\n');

      for (const rawLine of markdownLines) {
        const trimmed = rawLine.trim();
        if (!trimmed) {
          yPos += 3; // Blank line = paragraph spacing
          continue;
        }

        // Check for page break
        if (yPos > 280) {
          doc.addPage();
          yPos = 20;
        }

        // Headers (## Section Title)
        if (/^#{1,3}\s+/.test(trimmed)) {
          const headerText = trimmed.replace(/^#{1,6}\s+/, '').replace(/\*\*/g, '');
          yPos += 3; // Extra spacing before header
          doc.setFontSize(9);
          doc.setFont('helvetica', 'bold');
          doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
          doc.text(headerText, 14, yPos);
          doc.setFont('helvetica', 'normal');
          doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
          doc.setFontSize(8);
          yPos += lineHeight + 1;
          continue;
        }

        // Bullet points (- or * or •)
        const bulletMatch = trimmed.match(/^[-*•]\s+(.*)/);
        if (bulletMatch) {
          const bulletText = bulletMatch[1].replace(/\*\*(.*?)\*\*/g, '$1');
          const bulletLines = doc.splitTextToSize(bulletText, insightsContentWidth - 8);
          for (let i = 0; i < bulletLines.length; i++) {
            if (yPos > 280) { doc.addPage(); yPos = 20; }
            if (i === 0) {
              doc.text('•', 16, yPos);
              doc.text(bulletLines[i], 22, yPos);
            } else {
              doc.text(bulletLines[i], 22, yPos); // Continuation indented
            }
            yPos += lineHeight;
          }
          continue;
        }

        // Regular paragraph text — strip bold markers and wrap
        const plainText = trimmed.replace(/\*\*(.*?)\*\*/g, '$1');
        const wrappedLines = doc.splitTextToSize(plainText, insightsContentWidth);
        for (const wLine of wrappedLines) {
          if (yPos > 280) { doc.addPage(); yPos = 20; }
          doc.text(wLine, 14, yPos);
          yPos += lineHeight;
        }
      }

      yPos += 5;

      // Add generation metadata
      if (report.coachingInsightsGeneratedAt) {
        if (yPos > 280) { doc.addPage(); yPos = 20; }
        doc.setFontSize(8);
        doc.setTextColor(100, 100, 100);
        const generatedDate = formatReportDate(report.coachingInsightsGeneratedAt, timeZone, true);
        doc.text(`Written: ${generatedDate}`, 14, yPos);
        doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
        yPos += 10;
      }
      // The next section draws its heading at the returned yPos without its own page check
      if (yPos > 250) { doc.addPage(); yPos = 20; }
    }
    return yPos;
  };

  // What the verified-only rule left out. Older snapshots lack both fields: nothing is drawn.
  const drawMetricsWithoutResults = (startY: number): number => {
    const missing: string[] = reportData.metricsWithoutResults ?? [];
    const notes: string[] = [];
    if (missing.length > 0) {
      notes.push(`No verified results for: ${missing.map((code) => reportData.metricLabels?.[code] || code).join(', ')}`);
    }
    if (reportData.fvProfileUnverified) notes.push('No force-velocity profile from verified results');
    if (notes.length === 0) return startY;
    doc.setFontSize(9);
    doc.setTextColor(100, 116, 139);
    const lines = notes.flatMap((note) => doc.splitTextToSize(note, 182));
    const y = startY + lines.length * 4 > 280 ? (doc.addPage(), 20) : startY;
    doc.text(lines, 14, y);
    doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
    doc.setFontSize(10);
    return y + lines.length * 4 + 6;
  };

  // --- Cover page for individual reports ---
  if (reportData.reportType === 'individual') {
    const athlete = reportData.athlete;

    // Try to embed org logo if available
    let logoRendered = false;
    if (org?.brandLogoUrl) {
      const logoData = await fetchLogoBase64(org.brandLogoUrl);
      if (logoData) {
        doc.addImage(`data:${logoData.mimeType};base64,${logoData.base64}`, logoData.ext, (pageWidth - 60) / 2, 50, 60, 40, undefined, 'FAST');
        logoRendered = true;
      }
    }

    const coverY = logoRendered ? 110 : 80;

    if (org?.name) {
      doc.setFontSize(16);
      doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
      const orgNameWidth = doc.getTextWidth(org.name);
      doc.text(org.name, (pageWidth - orgNameWidth) / 2, coverY);
    }

    doc.setFontSize(24);
    doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
    const titleText = 'Performance Assessment Report';
    const titleWidth = doc.getTextWidth(titleText);
    doc.text(titleText, (pageWidth - titleWidth) / 2, coverY + 20);

    doc.setFontSize(20);
    doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
    const athleteName = athlete?.userName || 'Athlete';
    const nameWidth = doc.getTextWidth(athleteName);
    doc.text(athleteName, (pageWidth - nameWidth) / 2, coverY + 40);

    doc.setFontSize(14);
    doc.setTextColor(100, 100, 100);
    // Event and custom timeframe dates are calendar dates (UTC midnight); generatedAt is an instant
    const eventDate = reportData.eventContext?.eventDate;
    const timeframe = reportData.reportConfig?.timeframe;
    const dateStr = eventDate
      ? formatReportDate(eventDate, 'UTC')
      : timeframe?.type === 'custom' && timeframe.customEnd
        ? formatReportDate(timeframe.customEnd, 'UTC')
        : reportData.generatedAt ? formatReportDate(reportData.generatedAt, timeZone) : '';
    const dateWidth = doc.getTextWidth(dateStr);
    doc.text(dateStr, (pageWidth - dateWidth) / 2, coverY + 55);

    if (org?.brandTagline) {
      doc.setFontSize(12);
      doc.setTextColor(colors.secondary[0], colors.secondary[1], colors.secondary[2]);
      const maxTaglineWidth = pageWidth - 28;
      const taglineLines = doc.splitTextToSize(org.brandTagline, maxTaglineWidth);
      let tagY = coverY + 70;
      for (const line of taglineLines) {
        const lineWidth = doc.getTextWidth(line);
        doc.text(line, (pageWidth - lineWidth) / 2, tagY);
        tagY += 6;
      }
    }

    doc.addPage();
  }

  // --- Header with optional logo and branding ---
  let headerY = 26; // below the 20pt title baseline (y=20), so "Generated:" does not overlap it

  if (org?.brandLogoUrl && reportData.reportType === 'team') {
    const logoData = await fetchLogoBase64(org.brandLogoUrl);
    if (logoData) {
      doc.addImage(`data:${logoData.mimeType};base64,${logoData.base64}`, logoData.ext, 14, 10, 30, 20, undefined, 'FAST');
      doc.setFontSize(20);
      if (isVisual || org?.brandPrimaryColor) {
        doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
      }
      doc.text(reportName, 50, 20);
      doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);

      if (org?.brandTagline) {
        doc.setFontSize(10);
        doc.setTextColor(colors.secondary[0], colors.secondary[1], colors.secondary[2]);
        const tagLines = doc.splitTextToSize(org.brandTagline, pageWidth - 64); // 50mm left + 14mm right margin
        let tagY = 27;
        for (const tl of tagLines) { doc.text(tl, 50, tagY); tagY += 5; }
        doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
        headerY = tagY + 3;
      } else {
        headerY = 32;
      }
    } else {
      doc.setFontSize(20);
      if (isVisual || org?.brandPrimaryColor) {
        doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
      }
      doc.text(reportName, 14, 20);
      doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
    }
  } else {
    doc.setFontSize(20);
    if (isVisual || org?.brandPrimaryColor) {
      doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
    }
    doc.text(reportName, 14, 20);
    doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);

    if (org?.brandTagline && reportData.reportType === 'team') {
      doc.setFontSize(10);
      doc.setTextColor(colors.secondary[0], colors.secondary[1], colors.secondary[2]);
      const tagLines = doc.splitTextToSize(org.brandTagline, pageWidth - 28);
      let tagY = 27;
      for (const tl of tagLines) { doc.text(tl, 14, tagY); tagY += 5; }
      doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
      headerY = tagY + 3;
    }
  }

  // Add description
  if (report.description) {
    doc.setFontSize(12);
    doc.text(report.description, 14, headerY + 3);
    headerY += 10;
  }

  // Add generation timestamp
  doc.setFontSize(10);
  doc.text(
    `Generated: ${formatReportDate(reportData.generatedAt, timeZone, true)}`,
    14,
    headerY + 3
  );

  let yPos = headerY + 13;

  if (reportData.reportType === 'team') {
    // TEAM REPORT SECTIONS

    // 1. Report Summary
    doc.setFontSize(16);
    if (isVisual) doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
    doc.text("Report Summary", 14, yPos);
    doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
    yPos += 10;

    const summaryRows = [
      ["Athletes Tested", `${reportData.athleteCount || 0}`],
      ["Metrics", reportData.teamStatistics?.map((s: any) => reportData.metricLabels?.[s.metric] || s.metric).join(', ') || "N/A"],
    ];

    autoTable(doc, {
      startY: yPos,
      body: summaryRows,
      theme: isVisual ? "grid" : "plain",
      styles: { fontSize: 10 },
      columnStyles: { 0: { fontStyle: 'bold', cellWidth: 40 } },
    });

    yPos = (doc as any).lastAutoTable.finalY + 15;

    yPos = drawInsights(yPos);

    // 2. Performance Snapshot (Team Statistics)
    doc.setFontSize(16);
    if (isVisual) doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
    doc.text("Performance Snapshot", 14, yPos);
    doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
    yPos += 10;

    if (reportData.teamStatistics && reportData.teamStatistics.length > 0) {
      const statsRows = buildStatsRows({
        stats: reportData.teamStatistics,
        labels: reportData.metricLabels || {},
        durationText,
        metricGroups: reportData.metricGroups,
        unranked: reportData.unrankedMetrics,
      });

      autoTable(doc, {
        startY: yPos,
        head: [["Metric", "Average", "Median", "Min", "Max", "Top Performer"]],
        body: statsRows,
        theme: isVisual ? "striped" : "grid",
        headStyles: { fillColor: colors.primary },
        styles: { fontSize: 9 },
      });

      yPos = (doc as any).lastAutoTable.finalY + 15;
    }
    yPos = drawMetricsWithoutResults(yPos);

    // Check if we need a new page
    if (yPos > 250) {
      doc.addPage();
      yPos = 20;
    }

    // 3. Benchmark Achievement Summary
    if (reportData.athleteRankings && reportData.athleteRankings.length > 0) {
      const benchmarkAchievements = calculateBenchmarkAchievements(
        reportData.athleteRankings,
        reportData.teamStatistics
      );

      if (benchmarkAchievements.length > 0) {
        doc.setFontSize(16);
        if (isVisual) doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
        doc.text("Benchmark Achievement Summary", 14, yPos);
        doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
        yPos += 10;

        const benchmarkRows = buildAchievementRows({
          achievements: benchmarkAchievements,
          labels: reportData.metricLabels || {},
          durationText,
          metricGroups: reportData.metricGroups,
        });

        autoTable(doc, {
          startY: yPos,
          head: [["Metric", "Benchmark", "Value", "Athletes", "Percentage"]],
          body: benchmarkRows,
          theme: isVisual ? "striped" : "grid",
          headStyles: { fillColor: colors.secondary },
          styles: { fontSize: 9 },
        });

        yPos = (doc as any).lastAutoTable.finalY + 15;
      }

      // 3b. Tier Distribution Summary
      const tierDistributions = calculateTierDistributions(reportData.athleteRankings);
      if (tierDistributions.length > 0) {
        if (yPos > 230) {
          doc.addPage();
          yPos = 20;
        }

        doc.setFontSize(14);
        if (isVisual) doc.setTextColor(colors.secondary[0], colors.secondary[1], colors.secondary[2]);
        doc.text("Tier Distribution", 14, yPos);
        doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
        yPos += 8;

        for (const dist of tierDistributions) {
          if (yPos > 250) {
            doc.addPage();
            yPos = 20;
          }

          const tierNames = dist.tiers.map(t => t.tierName);
          const tierColors = dist.tiers.map(t => t.tierColor);
          const tierCounts = dist.tiers.map(t => t.count.toString());
          const metricLabel = reportData.metricLabels?.[dist.metricCode] || dist.metricCode;

          autoTable(doc, {
            startY: yPos,
            head: [["Metric", "Tier Group", ...tierNames]],
            body: [[metricLabel, dist.tierGroupName, ...tierCounts]],
            theme: isVisual ? "striped" : "grid",
            headStyles: { fillColor: colors.secondary },
            styles: { fontSize: 9 },
            didParseCell: (data: any) => {
              // Color tier name header cells with their tier color tint
              if (data.section === 'head' && data.column.index >= 2) {
                const tierIdx = data.column.index - 2;
                if (tierIdx < tierColors.length) {
                  data.cell.styles.fillColor = resolveTierTint(tierColors[tierIdx]);
                  data.cell.styles.textColor = [40, 40, 40];
                  data.cell.styles.fontStyle = 'bold';
                }
              }
              // Color tier count body cells with matching tint
              if (data.section === 'body' && data.column.index >= 2) {
                const tierIdx = data.column.index - 2;
                if (tierIdx < tierColors.length) {
                  data.cell.styles.fillColor = resolveTierTint(tierColors[tierIdx]);
                }
              }
            },
          });

          yPos = (doc as any).lastAutoTable.finalY + 8;
        }

        yPos += 7;
      }
    }

    // Check if we need a new page
    if (yPos > 250) {
      doc.addPage();
      yPos = 20;
    }

    // 4. Individual Performance by Metric
    if (reportData.teamStatistics && reportData.teamStatistics.length > 0 &&
        reportData.athleteRankings && reportData.athleteRankings.length > 0) {

      doc.setFontSize(16);
      if (isVisual) doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
      doc.text("Individual Performance by Metric", 14, yPos);
      doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
      yPos += 10;

      let lastGroupLabel: string | null = null;
      // Sort by group here rather than trusting the caller, so a group heading is never skipped or repeated
      const statByMetric = new Map<string, any>(reportData.teamStatistics.map((s: any) => [s.metric, s]));
      const orderedStats = sortCodesByGroups([...statByMetric.keys()], reportData.metricGroups).map((code) => statByMetric.get(code)).filter(Boolean);
      for (const stat of orderedStats) {
        // Check if we need a new page for each metric
        if (yPos > 200) {
          doc.addPage();
          yPos = 20;
          lastGroupLabel = null;
        }

        // Print a group heading when the group changes, and again at the top of a new page
        const groupLabel = groupLabelFor(stat.metric, reportData.metricGroups);
        if (groupLabel && groupLabel !== lastGroupLabel) {
          doc.setFontSize(12);
          doc.setTextColor(100, 100, 100);
          doc.text(groupLabel.toUpperCase(), 14, yPos);
          doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
          yPos += 6;
        }
        // An ungrouped metric must not make the next grouped one reprint its heading
        if (groupLabel) lastGroupLabel = groupLabel;

        doc.setFontSize(14);
        if (isVisual) doc.setTextColor(colors.secondary[0], colors.secondary[1], colors.secondary[2]);
        doc.text(reportData.metricLabels?.[stat.metric] || stat.metric, 14, yPos);
        doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
        yPos += 6;

        // Sort athletes by this metric; a tracking metric has no better direction, so by name, unranked (#805)
        const unranked: boolean = reportData.unrankedMetrics?.includes(stat.metric) ?? false;
        const sortedAthletes = unranked
          ? reportData.athleteRankings
            .filter((athlete: any) => athlete?.measurements?.[stat.metric] !== undefined)
            .sort((a: any, b: any) => String(a.userName ?? '').localeCompare(String(b.userName ?? '')))
          : await sortAthletesByMetric(reportData.athleteRankings, stat.metric, report.organizationId);
        const totalAthletes = sortedAthletes.length;
        const displayedAthletes = sortedAthletes.slice(0, PDF_LIMITS.MAX_ATHLETES_PER_METRIC);

        if (displayedAthletes.length > 0) {
          // Resolve the direction once per metric, not once per athlete
          const lowerIsBetter = await isLowerBetter(stat.metric, report.organizationId);
          const benchmarkLabels = await Promise.all(
            displayedAthletes.map((athlete: any) => getBenchmarkLabel(athlete, stat.metric, report.organizationId, lowerIsBetter)),
          );
          // Collect tier color for each row's benchmark column
          const rowTierColors: (string | null)[] = [];
          const metricRows = displayedAthletes.map((athlete: any, idx: number) => {
            const value = athlete.measurements[stat.metric];
            const percentile = athlete.percentiles?.[stat.metric];
            const benchmarkLabel = benchmarkLabels[idx];

            // Check if this athlete has a tier benchmark for coloring
            const comps = athlete.benchmarkComparisons?.[stat.metric];
            const tierComp = comps?.find((c: any) => c.tierName);
            rowTierColors.push(tierComp?.tierColor || null);

            const valueText = value !== null && value !== undefined ? (durationText(stat.metric, value) ?? `${value.toFixed(2)} ${stat.units || ''}`) : "N/A";
            if (unranked) return [athlete.userName, valueText, benchmarkLabel || "-"];
            return [
              (idx + 1).toString(),
              athlete.userName,
              valueText,
              percentile !== undefined ? `${percentile.toFixed(0)}th` : "N/A",
              benchmarkLabel || "-",
            ];
          });
          const benchmarkColumn = unranked ? 2 : 4;

          autoTable(doc, {
            startY: yPos,
            head: [unranked ? ["Athlete", "Value", "Benchmarks Met"] : ["Rank", "Athlete", "Value", "Percentile", "Benchmarks Met"]],
            body: metricRows,
            theme: isVisual ? "striped" : "grid",
            headStyles: { fillColor: colors.accent, fontSize: 9 },
            styles: { fontSize: 8 },
            margin: { left: 14 },
            didParseCell: (data: any) => {
              if (data.section !== 'body') return;
              // Color the "Benchmarks Met" column (the last one in either head above)
              if (data.column.index === benchmarkColumn && data.row.index < rowTierColors.length) {
                const colorName = rowTierColors[data.row.index];
                if (colorName) {
                  data.cell.styles.fillColor = resolveTierTint(colorName);
                  data.cell.styles.fontStyle = 'bold';
                }
              }
            },
          });

          yPos = (doc as any).lastAutoTable.finalY + 5;

          // Add truncation notice if more athletes than limit
          if (totalAthletes > PDF_LIMITS.MAX_ATHLETES_PER_METRIC) {
            doc.setFontSize(8);
            doc.setTextColor(100, 100, 100);
            doc.text(`Showing ${unranked ? 'first' : 'top'} ${PDF_LIMITS.MAX_ATHLETES_PER_METRIC} of ${totalAthletes} athletes`, 14, yPos);
            doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
            yPos += 5;
          }

          yPos += 5; // Add spacing before next metric
        }
      }
    }

    // 5. Composite Index Rankings (ONLY if enabled)
    const hasCompositeIndex = reportData.athleteRankings &&
                               reportData.athleteRankings.length > 0 &&
                               reportData.athleteRankings.some((a: any) => a.compositeIndex !== undefined);

    if (hasCompositeIndex) {
      // Check if we need a new page
      if (yPos > PDF_LIMITS.PAGE_BREAK_THRESHOLD) {
        doc.addPage();
        yPos = 20;
      }

      doc.setFontSize(16);
      if (isVisual) doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
      doc.text("Composite Index Rankings", 14, yPos);
      doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
      yPos += 10;

      const rankingRows = (reportData.athleteRankings || [])
        .filter((athlete: any) => athlete.compositeIndex !== undefined && athlete.compositeIndex !== null)
        .sort((a: any, b: any) => (b.compositeIndex || 0) - (a.compositeIndex || 0))
        .slice(0, PDF_LIMITS.MAX_COMPOSITE_RANKINGS)
        .map((athlete: any, index: number) => [
          (index + 1).toString(),
          athlete.userName,
          athlete.compositeIndex.toFixed(2),
        ]);

      autoTable(doc, {
        startY: yPos,
        head: [["Rank", "Athlete", "Composite Score"]],
        body: rankingRows,
        theme: isVisual ? "striped" : "grid",
        headStyles: { fillColor: colors.primary },
      });

      yPos = (doc as any).lastAutoTable.finalY + 15;
    }
  } else {
    // INDIVIDUAL REPORT
    const athlete = reportData.athlete;

    doc.setFontSize(14);
    doc.text(`Athlete: ${athlete.userName}`, 14, yPos);
    yPos += 7;

    // Add athlete demographics
    doc.setFontSize(10);
    if (athlete.age) {
      doc.text(`Age: ${athlete.age}`, 14, yPos);
      yPos += 5;
    }
    if (athlete.gender) {
      doc.text(`Gender: ${athlete.gender}`, 14, yPos);
      yPos += 5;
    }
    if (athlete.teams && athlete.teams.length > 0) {
      const teamLabel = athlete.teams.length > 1 ? 'Teams' : 'Team';
      doc.text(`${teamLabel}: ${athlete.teams.join(', ')}`, 14, yPos);
      yPos += 5;
    }
    if (reportData.eventContext) {
      doc.text(`Event: ${reportData.eventContext.eventName} (${formatReportDate(reportData.eventContext.eventDate, 'UTC')})`, 14, yPos);
      yPos += 5;
    }

    yPos = drawInsights(yPos);

    yPos += 5; // Add spacing before measurements table

    if (athlete.measurements) {
      const showPercentile = isGroupComparisonOn(reportData.reportConfig);
      const measurementRows = buildMeasurementRows({
        measurements: athlete.measurements,
        percentiles: athlete.percentiles,
        labels: reportData.metricLabels ?? {},
        units: reportData.metricUnits ?? {},
        showPercentile,
        durationText,
        metricGroups: reportData.metricGroups,
        unranked: reportData.unrankedMetrics,
        resultNotes: athlete.resultNotes,
        unratedNotes: athlete.unratedNotes,
      });

      autoTable(doc, {
        startY: yPos,
        head: [showPercentile ? ["Metric", "Value", "Percentile"] : ["Metric", "Value"]],
        body: measurementRows,
        theme: isVisual ? "striped" : "grid",
        headStyles: { fillColor: colors.primary },
      });

      yPos = (doc as any).lastAutoTable.finalY + 10;

      const growthLine = reportGrowthLine(athlete.resultNotesGrowthLine, athlete.resultNotes, athlete.unratedNotes);
      if (growthLine) {
        doc.setFontSize(9);
        doc.setTextColor(100, 116, 139);
        const lines = doc.splitTextToSize(growthLine, 182);
        if (yPos + lines.length * 4 > 280) { doc.addPage(); yPos = 20; }
        doc.text(lines, 14, yPos - 4);
        yPos += lines.length * 4;
        doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
        doc.setFontSize(10);
      }
    }
    yPos = drawMetricsWithoutResults(yPos);

    // Benchmark comparisons
    if (athlete.benchmarkComparisons) {
      // A code is in one map or the other, never both, so spread order does not matter
      const notes: Record<string, { hidden?: boolean }> = { ...athlete.resultNotes, ...athlete.unratedNotes };
      const { tierRows, tierColors, singleRows: singleValueRows } = buildBenchmarkRows({
        benchmarkComparisons: athlete.benchmarkComparisons,
        hidden: new Set(Object.keys(notes).filter((code) => notes[code].hidden)),
        labels: reportData.metricLabels ?? {},
        units: reportData.metricUnits ?? {},
        durationText,
        metricGroups: reportData.metricGroups,
      });

      // Render tier benchmarks table with color-coded tier cells
      // Keep a heading with its table header and first row (about 40 mm)
      const orphanLimit = doc.internal.pageSize.getHeight() - 40;
      if (tierRows.length > 0) {
        if (yPos > orphanLimit) {
          doc.addPage();
          yPos = 20;
        }
        doc.setFontSize(14);
        doc.text("Benchmark Tiers", 14, yPos);
        yPos += 10;

        autoTable(doc, {
          startY: yPos,
          head: [["Metric", "Tier Group", "Tier", "Actual"]],
          body: tierRows,
          theme: isVisual ? "striped" : "grid",
          headStyles: { fillColor: colors.primary },
          styles: { fontSize: 9 },
          // Wide enough for "19.13 ft" on one line
          columnStyles: { 3: { cellWidth: 24, halign: 'right' } },
          didParseCell: (data: any) => {
            if (data.section !== 'body') return;
            const rowIdx = data.row.index;
            const colIdx = data.column.index;
            // Color the "Tier" column (index 2) with the tier's color tint
            const colorName = tierColors[rowIdx];
            if (colIdx === 2 && colorName) {
              data.cell.styles.fillColor = resolveTierTint(colorName);
              data.cell.styles.fontStyle = 'bold';
            }
          },
        });

        yPos = (doc as any).lastAutoTable.finalY + 10;
      }

      // Render single-value benchmarks table with green/red Meets Target
      if (singleValueRows.length > 0) {
        if (yPos > orphanLimit) {
          doc.addPage();
          yPos = 20;
        }
        doc.setFontSize(14);
        doc.text("Benchmark Comparisons", 14, yPos);
        yPos += 10;

        autoTable(doc, {
          startY: yPos,
          head: [
            ["Metric", "Benchmark", "Target", "Actual", "Meets Target"],
          ],
          body: singleValueRows,
          theme: isVisual ? "striped" : "grid",
          headStyles: { fillColor: colors.primary },
          styles: { fontSize: 9 },
          didParseCell: (data: any) => {
            if (data.section !== 'body') return;
            // Color the "Meets Target" column (index 4 — matches head: [Metric, Benchmark, Target, Actual, Meets Target])
            if (data.column.index === 4) {
              const val = data.cell.raw;
              if (val === 'Yes') {
                data.cell.styles.fillColor = [34, 197, 94];  // green-500
                data.cell.styles.textColor = [255, 255, 255];
                data.cell.styles.fontStyle = 'bold';
              } else if (val === 'No') {
                data.cell.styles.fillColor = [239, 68, 68];  // red-500
                data.cell.styles.textColor = [255, 255, 255];
                data.cell.styles.fontStyle = 'bold';
              }
            }
          },
        });

        yPos = (doc as any).lastAutoTable.finalY + 10;
      }
    }
  }

  // Tier Legend — show all tiers for each tier group referenced in this report
  if (reportData.reportType === 'individual' || reportData.reportType === 'team') {
    // Collect unique tier groups from benchmark comparisons
    const tierLegendGroups = new Map<string, {
      metric: string;
      groupName: string;
      metricLabel: string;
      tiers: Array<{ tierName: string; tierColor: string; tierOrder: number; minValue: number | null; maxValue: number | null }>;
    }>();

    const athletes = reportData.reportType === 'individual'
      ? [reportData.athlete]
      : (reportData.athleteRankings || []);

    for (const ath of athletes) {
      if (!ath?.benchmarkComparisons) continue;
      for (const [metric, comparisons] of Object.entries(ath.benchmarkComparisons) as [string, any[]][]) {
        for (const comp of comparisons) {
          const legendKey = `${metric}:${comp.tierGroupName}`;
          if (comp.tierGroupName && comp.allTiers && !tierLegendGroups.has(legendKey)) {
            tierLegendGroups.set(legendKey, {
              metric,
              groupName: comp.tierGroupName,
              metricLabel: reportData.metricLabels?.[metric] || metric,
              tiers: [...comp.allTiers].sort((a: any, b: any) => a.tierOrder - b.tierOrder),
            });
          }
        }
      }
    }

    if (tierLegendGroups.size > 0) {
      if (yPos > 230) {
        doc.addPage();
        yPos = 20;
      }

      doc.setFontSize(14);
      doc.text("Benchmark Tier Reference", 14, yPos);
      yPos += 8;

      for (const group of tierLegendGroups.values()) {
        if (yPos > 250) {
          doc.addPage();
          yPos = 20;
        }

        doc.setFontSize(10);
        doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);
        doc.text(`${group.groupName}`, 14, yPos);
        yPos += 6;

        const legendRows = tierLegendRows(group.tiers, reportData.metricUnits?.[group.metric], reportData.metricFormats?.[group.metric]);

        autoTable(doc, {
          startY: yPos,
          head: [["Rank", "Tier", "Range"]],
          body: legendRows,
          theme: "grid",
          headStyles: { fillColor: colors.secondary, fontSize: 8 },
          styles: { fontSize: 8 },
          margin: { left: 14, right: 100 },
          tableWidth: 100,
          didParseCell: (data: any) => {
            if (data.section !== 'body') return;
            if (data.row.index < group.tiers.length) {
              const colorName = group.tiers[data.row.index].tierColor;
              if (data.column.index === 1) {
                data.cell.styles.fillColor = resolveTierTint(colorName);
                data.cell.styles.fontStyle = 'bold';
              }
            }
          },
        });

        yPos = (doc as any).lastAutoTable.finalY + 8;
      }

      yPos += 5;
    }
  }

  // --- Glossary of metrics (always last content section) ---
  const glossaryExplanations: Record<string, MetricExplanation> =
    reportData.metricExplanations ?? {};

  // Collect ordered metric codes for glossary rows
  const glossaryOrder: string[] = [];
  const pushCode = (code: unknown) => {
    if (typeof code === 'string' && code && !glossaryOrder.includes(code)) {
      glossaryOrder.push(code);
    }
  };
  if (reportData.reportType === 'team' && Array.isArray(reportData.teamStatistics)) {
    for (const code of sortCodesByGroups(reportData.teamStatistics.map((s: any) => s?.metric), reportData.metricGroups)) pushCode(code);
  } else if (reportData.reportType === 'individual' && reportData.athlete?.measurements) {
    for (const code of sortCodesByGroups(Object.keys(reportData.athlete.measurements), reportData.metricGroups)) pushCode(code);
  }
  // Only the metrics the report shows; every explanation only when it shows none (e.g. no data)
  if (glossaryOrder.length === 0) {
    for (const code of Object.keys(glossaryExplanations)) pushCode(code);
  }

  const glossaryRows = glossaryOrder
    .map((code) => {
      const entry = glossaryExplanations[code];
      if (!entry) return null;
      // Same name as the metric table
      const name = reportData.metricLabels?.[code] ?? entry.title ?? code;
      return [name, entry.whatItMeasures || '', entry.whyItMatters || '', entry.unitNote || ''];
    })
    .filter((row): row is string[] => row !== null);

  if (glossaryRows.length > 0) {
    doc.addPage();
    doc.setFontSize(18);
    doc.setTextColor(colors.primary[0], colors.primary[1], colors.primary[2]);
    doc.text('Glossary of Metrics', 14, 20);
    doc.setTextColor(colors.text[0], colors.text[1], colors.text[2]);

    autoTable(doc, {
      startY: 28,
      head: [['Metric', 'What it measures', 'Why it matters', 'Unit & direction']],
      body: glossaryRows,
      theme: isVisual ? 'grid' : 'striped',
      headStyles: {
        fillColor: colors.primary,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      styles: {
        fontSize: 9,
        cellPadding: 3,
        valign: 'top',
      },
      columnStyles: {
        0: { cellWidth: 32, fontStyle: 'bold' },
        1: { cellWidth: 60 },
        2: { cellWidth: 60 },
        3: { cellWidth: 30 },
      },
      margin: { left: 14, right: 14 },
    });
  }

  // Append trend-chart pages BEFORE adding footers, so the pages those charts
  // create are included in the footer pass below. Team reports (Stage 3) embed
  // their 6 captured chart sections the same way individual reports do —
  // addTrendChartsToPdf is generic (just images + labels), so no team-specific
  // branching is needed here.
  if ((reportData.reportType === 'individual' || reportData.reportType === 'team') && chartImages.length > 0) {
    addTrendChartsToPdf(doc, chartImages, reportData.metricLabels || {});
  }

  // Add footer to content pages — skip page 1 when a cover page was inserted
  const footerStartPage = reportData.reportType === 'individual' ? 2 : 1;
  addFooterToAllPages(doc, org?.name, footerStartPage);

  return doc;
}

/**
 * Helper function: Strip markdown formatting for plain text rendering in PDF
 */
function stripMarkdown(markdown: string): string {
  return markdown
    // Remove headers (# ## ###)
    .replace(/^#{1,6}\s+/gm, '')
    // Remove bold (**text** or __text__)
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    // Remove italic (*text* or _text_)
    .replace(/(\*|_)(.*?)\1/g, '$2')
    // Remove strikethrough (~~text~~)
    .replace(/~~(.*?)~~/g, '$1')
    // Remove code blocks (```code```)
    .replace(/```[\s\S]*?```/g, '')
    // Remove inline code (`code`)
    .replace(/`([^`]+)`/g, '$1')
    // Remove links ([text](url))
    .replace(/\[([^\]]+)\]\([^\)]+\)/g, '$1')
    // Remove images (![alt](url))
    .replace(/!\[([^\]]*)\]\([^\)]+\)/g, '$1')
    // Remove blockquotes (> text)
    .replace(/^>\s+/gm, '')
    // Remove horizontal rules (--- or ***)
    .replace(/^(-{3,}|\*{3,})$/gm, '')
    // Remove list markers (- or * or 1.)
    .replace(/^[\s]*[-*+]\s+/gm, '• ')
    .replace(/^[\s]*\d+\.\s+/gm, '')
    // Clean up extra whitespace
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Helper function: Calculate benchmark achievements for PDF
 * Groups by metric + benchmark to show values for each metric
 */
function calculateBenchmarkAchievements(athleteRankings: any[], teamStatistics?: any[]) {
  if (!athleteRankings || athleteRankings.length === 0) {
    return [];
  }

  // Build a map of metric -> benchmark -> { value, units } from teamStatistics
  const benchmarkValuesMap = new Map<string, Map<string, { value: number; units: string }>>();
  if (teamStatistics) {
    teamStatistics.forEach((stat: any) => {
      if (stat.benchmarks && Array.isArray(stat.benchmarks)) {
        const metricBenchmarks = new Map<string, { value: number; units: string }>();
        stat.benchmarks.forEach((benchmark: any) => {
          metricBenchmarks.set(benchmark.name, {
            value: benchmark.value,
            units: stat.units || ''
          });
        });
        benchmarkValuesMap.set(stat.metric, metricBenchmarks);
      }
    });
  }

  // Track achievements by metric + benchmark
  const achievementMap = new Map<string, {
    metric: string;
    benchmarkName: string;
    benchmarkValue: number;
    units: string;
    count: number;
  }>();

  // Count how many athletes meet each metric-benchmark combination
  athleteRankings.forEach((athlete: any) => {
    if (athlete.benchmarkComparisons) {
      Object.entries(athlete.benchmarkComparisons).forEach(([metric, comparisons]: [string, any]) => {
        comparisons.forEach((comp: any) => {
          if (comp.meetsOrExceeds) {
            const key = `${metric}:${comp.benchmarkName}`;

            if (!achievementMap.has(key)) {
              // Get benchmark value from teamStatistics if available
              const metricBenchmarks = benchmarkValuesMap.get(metric);
              const benchmarkInfo = metricBenchmarks?.get(comp.benchmarkName);

              achievementMap.set(key, {
                metric,
                benchmarkName: comp.benchmarkName,
                benchmarkValue: benchmarkInfo?.value ?? comp.benchmarkValue,
                units: benchmarkInfo?.units ?? '',
                count: 0
              });
            }

            achievementMap.get(key)!.count++;
          }
        });
      });
    }
  });

  // Convert to array and calculate percentages
  const achievements = Array.from(achievementMap.values())
    .map((achievement) => ({
      ...achievement,
      percentage: (achievement.count / athleteRankings.length) * 100,
    }))
    .filter((achievement) => achievement.count > 0)
    // Sort by metric first, then by count descending
    .sort((a, b) => {
      if (a.metric !== b.metric) {
        return a.metric.localeCompare(b.metric);
      }
      return b.count - a.count;
    });

  return achievements;
}

/**
 * Build report data structure for AI insights generation
 *
 * Includes a data size limit to prevent extremely large payloads:
 * - MAX_METRICS: 20 metrics maximum
 * Team metrics come from the full-roster teamStatistics; team prompts carry aggregates only, never
 * athlete names (insights are stored and shared with athletes and parents).
 *
 * Exported only so the integration test can assert the prompt data; routes should not import it.
 */
export async function buildReportDataForAI(
  report: Report,
  userId: string,
  reportService: ReportService,
  // Coach notes are for writers of the report's organization only; callers opt in once they have checked that
  opts: { includeCoachNotes?: boolean } = {},
): Promise<import("../services/ai-insights-service").ReportData> {
  // Data size limits to prevent large AI payloads
  const MAX_METRICS = 20;
  const MAX_HISTORY_POINTS = 30;

  try {
    // Fetch organization details
    const org = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, report.organizationId))
      .limit(1)
      .then((rows) => rows[0]);

    // Generate full report data using report service
    // Use unknown type then narrow based on report type
    let reportData: unknown;
    if (report.reportType === 'team') {
      reportData = await reportService.generateTeamReport(report.id, userId);
    } else {
      // For individual reports, we need the athlete ID from the report config
      const config = isIndividualReportConfig(report.config) ? report.config : null;
      const athleteId = config?.athleteId;

      if (!athleteId) {
        throw new Error("Individual report missing athlete ID in config");
      }

      reportData = await reportService.generateIndividualReport(
        report.id,
        userId,
        athleteId
      );
    }

    // Extract timeframe from report config
    // Use type guards to safely access config properties
    const reportConfig = isIndividualReportConfig(report.config) || isTeamReportConfig(report.config)
      ? report.config
      : null;
    const timeframe = formatEventReportTimeframe(
      reportConfig?.timeframe?.customStart,
      reportConfig?.timeframe?.customEnd
    );

    // Build metrics array from report data
    const metrics: import("../services/ai-insights-service").ReportData["metrics"] = [];

    // Cast reportData to typed object for accessing properties
    // The report service returns different structures for team vs individual reports
    const typedReportData = reportData as {
      teamStatistics?: Array<{
        metric: string;
        average: number;
        median: number;
        min: number;
        max: number;
        standardDeviation: number;
        units?: string;
      }>;
      athleteRankings?: Array<{
        benchmarkComparisons?: Record<string, BenchmarkComparison[]>;
      }>;
      athleteCount?: number;
      teamIds?: string[];
      athlete?: {
        userId: string;
        userName?: string;
        fullName?: string;
        positions?: string[];
        age?: number;
        gender?: string;
        sports?: string[];
        compositeIndex?: number;
        measurements?: Record<string, number>;
        percentiles?: Record<string, number>;
        teamAverages?: Record<string, number>;
        benchmarkComparisons?: Record<string, BenchmarkComparison[]>;
      };
      metricLabels?: Record<string, string>;
      comparisonLabel?: string;
      distributions?: Record<string, { stats: { min: number; q1: number; median: number; q3: number; max: number } }>;
      fvProfile?: { date: string; distanceUnit: string; f0Rel: string | null; v0: string | null; pmaxRel: string | null; fvSlope: string | null };
      // Present only when the report's sprint runs chart is on; rows carry calculationMetadata.runId
      sprintRunMeasurements?: import("@shared/report-sprint-runs-types").SprintRunMeasurement[];
      trends?: Record<string, { series?: Array<{ date: string; value: number }>; delta?: TrendDelta }>;
      // athleteSeries is never read: team prompts carry the team-average delta only
      teamTrends?: Record<string, { teamSeries?: unknown[]; delta?: TrendDelta }>;
      eventContext?: { eventName: string; eventDate: Date | string };
    };
    type TrendDelta = { from: number; to: number; pct: number }; // pct > 0 = improvement, direction applied

    // Trends only when the report shows its trends chart, so the prompt shows nothing the report does not
    const chartConfig = report.config as Parameters<typeof resolveChartSelection>[0];
    const trendsOn = report.reportType === 'team'
      ? resolveTeamChartSelection(chartConfig).trends
      : resolveChartSelection(chartConfig).trends;
    const trends = trendsOn ? typedReportData.trends : undefined;
    const teamTrends = trendsOn ? typedReportData.teamTrends : undefined;

    if (report.reportType === 'team' && typedReportData.teamStatistics) {
      // Team report metrics (limited to MAX_METRICS)
      const statsToProcess = typedReportData.teamStatistics.slice(0, MAX_METRICS);

      // One batch lookup (site metric first, then the report org's custom metric) to avoid N+1 DB queries
      const teamMetricTypes = await getMetricTypes(statsToProcess.map(s => s.metric), report.organizationId);

      for (const stat of statsToProcess) {
        const metricCode = stat.metric;
        // Spread from teamStatistics (full roster), not from athleteRankings values
        metrics.push({
          code: metricCode,
          label: typedReportData.metricLabels?.[metricCode] || metricCode, // Human-readable label
          values: [],
          unit: stat.units || "",
          lowerIsBetter: teamMetricTypes[metricCode] === 'lower_is_better',
          metricType: teamMetricTypes[metricCode],
          average: stat.average,
          median: stat.median,
          min: stat.min,
          max: stat.max,
          standardDeviation: stat.standardDeviation,
        });
      }
    } else if (report.reportType === 'individual' && typedReportData.athlete) {
      // Individual report metrics (limited to MAX_METRICS)
      const athlete = typedReportData.athlete;
      if (athlete.measurements) {
        const entries = Object.entries(athlete.measurements).slice(0, MAX_METRICS);

        // Batch lookups of unit and type (site metric first, then the report org's custom metric) to avoid N+1
        const individualMetricCodes = entries.filter(([, v]) => typeof v === 'number').map(([code]) => code);
        const { units: individualUnits } = await reportService.getMetricLabelsAndUnits(individualMetricCodes, report.organizationId);
        const individualMetricTypes = await getMetricTypes(individualMetricCodes, report.organizationId);

        for (const [metricCode, value] of entries) {
          if (typeof value === 'number') {
            metrics.push({
              code: metricCode,
              label: typedReportData.metricLabels?.[metricCode] || metricCode, // Human-readable label
              values: [value],
              unit: individualUnits[metricCode] || '',
              lowerIsBetter: individualMetricTypes[metricCode] === 'lower_is_better',
              metricType: individualMetricTypes[metricCode],
              percentile: athlete.percentiles?.[metricCode],
              teamAverage: athlete.teamAverages?.[metricCode],
            });
          }
        }
      }
    }

    // Benchmark rows are read only for metrics in the prompt. Tier rows (comparisonOperator 'range')
    // carry the tier midpoint in benchmarkValue and "upper half" in meetsOrExceeds, so neither is
    // used as a threshold for them: tierName / nextTierName / distanceToNextTier instead.
    const pct = (n: number, total: number) => Math.round((n / total) * 100);
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const ordinal = (n: number) => {
      const r = Math.round(n);
      const suffix = r % 100 >= 11 && r % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][r % 10] ?? 'th';
      return `${r}${suffix}`;
    };
    const withUnit = (value: number, unit: string) => (unit ? `${value.toFixed(2)} ${unit}` : value.toFixed(2));
    const tierText = (c: BenchmarkComparison) => `${c.tierName} tier of ${c.tierGroupName || c.benchmarkName}`;
    const tierGapText = (c: BenchmarkComparison, m: (typeof metrics)[number]) =>
      c.nextTierName && c.distanceToNextTier != null
        ? `; needs ${withUnit(c.distanceToNextTier, m.unit)} ${m.lowerIsBetter ? 'less' : 'more'} to reach ${c.nextTierName}`
        : '';
    // Where a tier row sits inside its OWN group (allTiers is sorted best first): index and group size
    const tierIndex = (c: BenchmarkComparison) => {
      const i = c.allTiers?.findIndex(t => t.tierName === c.tierName) ?? -1;
      return i < 0 ? undefined : { i, n: c.allTiers!.length };
    };
    // 0 = best tier, 1 = bottom tier; comparable across groups of different sizes
    const tierPosition = (c: BenchmarkComparison) => {
      const idx = tierIndex(c);
      return idx ? idx.i / Math.max(idx.n - 1, 1) : c.isBestTier ? 0 : 0.5;
    };
    // Generic on purpose: the on-screen label can be a team or cohort name, which the AI prompt must not carry
    const group = 'the comparison group';

    // Metrics that improved over the report window (from trend deltas; declines go to concerns)
    const improvements: Array<{ metric: string; improvement: string }> = [];

    // Build concerns array (metrics below expected performance)
    const concerns: Array<{ metric: string; concern: string }> = [];
    // Build benchmark comparisons array
    const benchmarkComparisons: Array<{ metric: string; performance: string }> = [];
    const keyFacts: string[] = [];
    let metricsWithBenchmarks = 0;
    let historyText: string;
    let sampleText: string;

    if (report.reportType === 'team') {
      // Aggregates only (no per-athlete rows): share meeting each single-value benchmark,
      // and the tier distribution for each tier group. The two kinds of share are not
      // comparable, so each is ranked on its own.
      type Share = { metric: string; share: number; text: string };
      const singleShares: Share[] = [];
      const tierShares: Share[] = [];
      const rankings = typedReportData.athleteRankings || [];

      for (const m of metrics) {
        const single = new Map<string, { met: number; total: number }>();
        type TierTally = { counts: Map<string, { n: number; order: number }>; bottomName?: string; total: number };
        const tiers = new Map<string, TierTally>();

        for (const athlete of rankings) {
          for (const c of athlete.benchmarkComparisons?.[m.code] || []) {
            if (c.comparisonOperator === 'range') {
              const key = c.tierGroupName || c.benchmarkName;
              const t: TierTally = tiers.get(key) || { counts: new Map(), total: 0 };
              const tierName = c.tierName || 'Unknown';
              const entry = t.counts.get(tierName) || { n: 0, order: c.tierOrder ?? Number.MAX_SAFE_INTEGER };
              entry.n++;
              t.counts.set(tierName, entry);
              t.total++;
              t.bottomName ??= c.allTiers?.[c.allTiers.length - 1]?.tierName;
              tiers.set(key, t);
            } else {
              const s = single.get(c.benchmarkName) || { met: 0, total: 0 };
              s.total++;
              if (c.meetsOrExceeds) s.met++;
              single.set(c.benchmarkName, s);
            }
          }
        }

        if (single.size > 0 || tiers.size > 0) metricsWithBenchmarks++;

        for (const [name, s] of single) {
          const text = `${pct(s.met, s.total)}% of athletes meet ${name} (${s.met}/${s.total})`;
          benchmarkComparisons.push({ metric: m.label, performance: text });
          if (s.met / s.total < 0.5) concerns.push({ metric: m.label, concern: text });
          singleShares.push({ metric: m.label, share: s.met / s.total, text });
        }
        for (const [name, t] of tiers) {
          const distribution = [...t.counts.entries()]
            .sort((a, b) => a[1].order - b[1].order)
            .map(([tierName, { n }]) => `${tierName} ${n}`)
            .join(', ');
          benchmarkComparisons.push({ metric: m.label, performance: `${name}: ${distribution} (of ${plural(t.total, 'athlete')})` });
          // Without allTiers the bottom tier is unknown: the distribution line is all we can say
          if (!t.bottomName) continue;
          const bottom = t.counts.get(t.bottomName)?.n ?? 0;
          if (bottom / t.total > 0.5) {
            concerns.push({
              metric: m.label,
              concern: `${pct(bottom, t.total)}% of athletes in the bottom tier (${t.bottomName}) of ${name} (${bottom}/${t.total})`,
            });
          }
          const above = t.total - bottom;
          tierShares.push({
            metric: m.label,
            share: above / t.total,
            text: `${pct(above, t.total)}% of athletes above the bottom tier (${t.bottomName}) of ${name} (${above}/${t.total})`,
          });
        }
      }

      const rank = (shares: Share[], strongestTitle: string, gapTitle: string) => {
        if (shares.length === 0) return;
        const sorted = [...shares].sort((a, b) => b.share - a.share);
        keyFacts.push(`${strongestTitle}: ${sorted[0].metric}, ${sorted[0].text}`);
        const gap = sorted[sorted.length - 1];
        if (gap.metric !== sorted[0].metric) keyFacts.push(`${gapTitle}: ${gap.metric}, ${gap.text}`);
      };
      rank(singleShares, 'Strongest benchmark result', 'Biggest benchmark gap');
      rank(tierShares, 'Best tier result', 'Biggest tier gap');

      // Only metrics in the prompt count
      const trendMetrics = metrics.filter(m => (teamTrends?.[m.code]?.teamSeries?.length ?? 0) >= 2).length;
      sampleText = plural(typedReportData.athleteCount || 0, 'athlete');
      historyText = trendMetrics > 0
        ? `history over time for ${plural(trendMetrics, 'metric')}`
        : 'no history over time in this report (best value per athlete)';
    } else {
      const athlete = typedReportData.athlete;
      const tierRows: Array<{ m: (typeof metrics)[number]; c: BenchmarkComparison }> = [];

      for (const m of metrics) {
        const comparisons = athlete?.benchmarkComparisons?.[m.code] || [];
        if (comparisons.length > 0) metricsWithBenchmarks++;
        const value = m.values[0];
        let singleTotal = 0;
        let singleMet = 0;

        for (const c of comparisons) {
          if (c.comparisonOperator === 'range') {
            tierRows.push({ m, c });
            benchmarkComparisons.push({ metric: m.label, performance: tierText(c) + tierGapText(c, m) });
            // Only the lower half of its own group is a concern; a higher non-best tier is a next step
            if (isBelowAverageComparison(c)) {
              concerns.push({ metric: m.label, concern: tierText(c) + tierGapText(c, m) });
            }
          } else {
            singleTotal++;
            if (c.meetsOrExceeds) {
              singleMet++;
            } else {
              concerns.push({
                metric: m.label,
                concern: `Below ${c.benchmarkName} benchmark (${withUnit(c.benchmarkValue, m.unit)}); athlete ${withUnit(value, m.unit)}`,
              });
            }
          }
        }
        if (singleTotal > 0) {
          benchmarkComparisons.push({ metric: m.label, performance: `Meets ${singleMet}/${singleTotal} benchmarks` });
        }
      }

      // Strongest: highest percentile, else best tier. Biggest gap: lowest tier (with distance), else lowest percentile.
      const withPercentile = metrics.filter(m => m.percentile !== undefined)
        .sort((a, b) => b.percentile! - a.percentile!);
      const byTier = [...tierRows].sort((a, b) => tierPosition(a.c) - tierPosition(b.c));
      let strongest: string | undefined;
      if (withPercentile.length > 0) {
        strongest = withPercentile[0].label;
        keyFacts.push(`Strongest metric: ${strongest}, ${ordinal(withPercentile[0].percentile!)} percentile vs ${group}`);
      } else if (byTier.length > 0) {
        strongest = byTier[0].m.label;
        keyFacts.push(`Strongest metric: ${strongest}, ${tierText(byTier[0].c)}`);
      }
      const tierGap = byTier.filter(r => !r.c.isBestTier).pop();
      const percentileGap = withPercentile[withPercentile.length - 1];
      if (tierGap && tierGap.m.label !== strongest) {
        keyFacts.push(`Biggest gap: ${tierGap.m.label}, ${tierText(tierGap.c)}${tierGapText(tierGap.c, tierGap.m)}`);
      } else if (percentileGap && percentileGap.label !== strongest) {
        keyFacts.push(`Biggest gap: ${percentileGap.label}, ${ordinal(percentileGap.percentile!)} percentile vs ${group}`);
      }

      // Only metrics in the prompt count
      const series = metrics.map(m => trends?.[m.code]?.series ?? []).filter(s => s.length >= 2);
      const sessions = new Set(series.flatMap(s => s.map(p => p.date))).size;
      sampleText = series.length > 0
        ? plural(sessions, 'testing session')
        : metrics.length > 0 ? 'Best value per metric only' : 'No measurements in this report';
      historyText = series.length > 0
        ? `history over time for ${plural(series.length, 'metric')}`
        : 'no history over time in this report';
    }

    // Change over the report window, per metric in the prompt. Team: the team-average delta only.
    let biggestChange: { pct: number; fact: string } | undefined;
    for (const m of metrics) {
      // A tracking metric (height, weight) has no better side: its change is never an improvement or a concern (#805)
      if (m.metricType === 'tracking') continue;
      const d = (report.reportType === 'team' ? teamTrends : trends)?.[m.code]?.delta;
      // No trend, NaN, no baseline (from = 0 gives pct 0) or a change that prints as 0.0%
      if (!d || !Number.isFinite(d.pct) || Math.abs(d.pct) < 0.05) continue;
      // The team average on each date is over the athletes tested that day, which can differ.
      // Values stay in seconds for durations, like the metric lines above.
      const text = `${report.reportType === 'team' ? 'team average (athletes tested on each date) ' : ''}${d.pct > 0 ? 'improved' : 'declined'} ${Math.abs(d.pct).toFixed(1)}% (from ${withUnit(d.from, m.unit)} to ${withUnit(d.to, m.unit)})`;
      if (d.pct > 0) improvements.push({ metric: m.label, improvement: text });
      else concerns.push({ metric: m.label, concern: text });
      if (!biggestChange || Math.abs(d.pct) > Math.abs(biggestChange.pct)) {
        biggestChange = { pct: d.pct, fact: `${BIGGEST_CHANGE_PREFIX} ${m.label}, ${text}` };
      }
    }
    if (biggestChange) keyFacts.push(biggestChange.fact);

    const benchmarkText = metricsWithBenchmarks > 0
      ? `benchmarks for ${metricsWithBenchmarks} of ${metrics.length} metrics`
      : 'no benchmarks';
    const dataConfidence = `${sampleText}; ${historyText}; ${benchmarkText}`;

    // Extract and validate audience from report config
    // athlete/parent audiences only apply to individual reports — team reports always use coach
    const VALID_AUDIENCES = ['coach', 'athlete', 'parent'] as const;
    const rawAudience = (reportConfig as any)?.audience;
    const audience = report.reportType === 'team'
      ? 'coach' as const
      : VALID_AUDIENCES.includes(rawAudience as typeof VALID_AUDIENCES[number])
        ? (rawAudience as typeof VALID_AUDIENCES[number])
        : undefined;

    // Build final ReportData object
    const aiReportData: import("../services/ai-insights-service").ReportData = {
      reportType: report.reportType as "individual" | "team",
      reportName: report.name,
      organizationName: org?.name || "Unknown Organization",
      organizationContext: org?.aiPromptContext || undefined,
      timeframe,
      isEventReport: !!typedReportData.eventContext,
      // Event dates are calendar dates stored as UTC midnight
      eventDate: typedReportData.eventContext?.eventDate && !isNaN(new Date(typedReportData.eventContext.eventDate).getTime())
        ? formatCalendarDate(typedReportData.eventContext.eventDate)
        : undefined,
      metrics,
      improvements,
      concerns,
      benchmarkComparisons,
      keyFacts,
      dataConfidence,
      audience,
    };
    if (report.reportType === 'individual') {
      aiReportData.belowAverage = belowAverageResults(metrics, typedReportData.athlete?.benchmarkComparisons ?? {});
      aiReportData.aboveAverage = aboveAverageResults(metrics, typedReportData.athlete?.benchmarkComparisons ?? {});
    }

    // Org style example (raw org row, not the admin-gated memberships). Names are re-checked now because a
    // member who joined after the save may match; if so it is dropped for this generation, not the request.
    if (org?.aiStyleExample) {
      try {
        const matched = memberNamesIn(org.aiStyleExample, await storage.getOrganizationMemberNames(report.organizationId));
        if (matched.length > 0) {
          console.warn(`[AI] Style example dropped for organization ${report.organizationId}: it now names a member`);
        } else {
          aiReportData.styleExample = org.aiStyleExample;
        }
      } catch {
        console.warn(`[AI] Style example dropped for organization ${report.organizationId}: member name check failed`);
      }
    }

    // Coach notes steer the insights of an individual report; team and eval rows never carry them
    if (report.reportType === 'individual' && opts.includeCoachNotes) {
      const notes = coachNotesSchema.safeParse(report.coachNotes);
      if (notes.success && Object.keys(notes.data).length > 0) {
        // Re-checked at generation: the notes may have been saved as shareable and the date of birth edited since
        const athleteId = (report.config as { athleteId?: string } | null)?.athleteId;
        aiReportData.coachNotes = (await resolveShareWhatISaw(notes.data, athleteId)).notes;
      }
    }

    // Add team-specific data
    if (report.reportType === 'team') {
      aiReportData.athleteCount = typedReportData.athleteCount || 0;

      // Fetch team info (name and sport) from the first team in teamIds
      if (typedReportData.teamIds && typedReportData.teamIds.length > 0) {
        const teamData = await db
          .select({
            name: teams.name,
            sport: teams.sport,
          })
          .from(teams)
          .where(eq(teams.id, typedReportData.teamIds[0]))
          .limit(1)
          .then((rows) => rows[0]);

        if (teamData) {
          aiReportData.teamName = teamData.name;
          aiReportData.teamSport = teamData.sport || undefined;
        }
      }
    }

    // Add individual-specific data
    if (report.reportType === 'individual' && typedReportData.athlete) {
      aiReportData.athleteName = typedReportData.athlete.userName || typedReportData.athlete.fullName;
      aiReportData.athletePosition = typedReportData.athlete.positions?.join(', ') || undefined;
      aiReportData.athleteAge = typedReportData.athlete.age;
      aiReportData.athleteGender = typedReportData.athlete.gender;
      // Extract sport from athlete.sports array (use first sport)
      aiReportData.athleteSport = typedReportData.athlete.sports?.[0] || undefined;

      // Everything else the report shows (each chart's data is present only when that chart is on)
      const athlete = typedReportData.athlete;
      if (typeof athlete.compositeIndex === 'number') aiReportData.compositeIndex = Math.round(athlete.compositeIndex * 100) / 100;

      const history = metrics
        .filter(m => (trends?.[m.code]?.series?.length ?? 0) >= 2)
        .map(m => {
          const points = trends![m.code].series!.map(p => ({ date: p.date, value: p.value }));
          // Bound the prompt: keep the first point (the baseline the change figures start from) and the latest ones
          return { code: m.code, label: m.label, points: points.length > MAX_HISTORY_POINTS ? [points[0], ...points.slice(1 - MAX_HISTORY_POINTS)] : points };
        });
      if (history.length > 0) aiReportData.history = history;

      const distributions = metrics
        .filter(m => typedReportData.distributions?.[m.code]?.stats)
        .map(m => ({ code: m.code, label: m.label, ...typedReportData.distributions![m.code].stats }));
      if (distributions.length > 0) aiReportData.distributions = distributions;

      const fv = typedReportData.fvProfile;
      if (fv) {
        // Number('') and Number('  ') are 0, which would read as a measured zero
        const num = (v: string | null) => (v === null || v.trim() === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
        aiReportData.fvProfile = {
          date: fv.date, distanceUnit: fv.distanceUnit,
          f0Rel: num(fv.f0Rel), v0: num(fv.v0), pmaxRel: num(fv.pmaxRel), fvSlope: num(fv.fvSlope),
        };
      }
    }

    // Defined relationships between metrics and same-run split facts. Evaluated on the full measurements (the
    // MAX_METRICS cut above can drop an input); split math reads one run's rows only, never the best-per-code values.
    if (report.reportType === 'individual' && typedReportData.athlete?.measurements) {
      const athlete = typedReportData.athlete;
      const values: Record<string, number> = {};
      const standing: RelationshipInput['standing'] = {};
      for (const code of RELATIONSHIP_CODES) {
        const v = athlete.measurements?.[code];
        if (typeof v === 'number') values[code] = v;
        const s = standingOf(athlete.benchmarkComparisons?.[code], athlete.percentiles?.[code]);
        if (s) standing[code] = s;
      }
      // Units matter only for the jump relationship; a failed lookup leaves it silent, it never fails the AI build
      let units: Record<string, string> | undefined;
      if ('JUMP_CMJ_HOH' in values && 'JUMP_SJ_HEIGHT' in values) {
        try {
          units = (await reportService.getMetricLabelsAndUnits(['JUMP_CMJ_HOH', 'JUMP_SJ_HEIGHT'], report.organizationId)).units;
        } catch {
          units = undefined;
        }
      }
      const splits = sameRunSplits(typedReportData.sprintRunMeasurements);
      const connections = firedRelationships({ values, standing, units, splits }).map((r) => r.text);
      if (connections.length > 0) aiReportData.connections = connections;
      const facts = splits ? splitFacts(splits) : [];
      if (facts.length > 0) aiReportData.splitFacts = facts;
    }

    return aiReportData;
  } catch (error) {
    console.error("Error building report data for AI:", error);
    throw new Error(
      `Failed to prepare report data for AI analysis: ${error instanceof Error ? error.message : "Unknown error"}`
    );
  }
}

