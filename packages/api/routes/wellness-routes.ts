/**
 * Wellness Questionnaire REST API Routes
 *
 * Provides endpoints for:
 * - Template management (CRUD)
 * - Request creation and distribution
 * - Response submission (both authenticated and magic link)
 * - Analytics queries (team summaries, athlete trends)
 */

import type { Express, Request, Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { storage } from "../storage";
import { db } from "../db";
import {
  validateDateString,
  validateQuestionIds,
  validateDateRange,
  limitArraySize,
} from "../lib/validation-utils";
import {
  validateTemplate,
  hasValidStatusConfig,
  getStatusConfig,
} from "../lib/wellness-type-guards";
import {
  requireAuth,
  requireOrganizationAccess,
  requireWellnessAccess,
  requireWellnessEnabled,
  checkWellnessEnabled,
} from "../middleware";
import {
  createWellnessTemplateSchema,
  updateWellnessTemplateSchema,
  createWellnessRequestSchema,
  updateWellnessRequestSchema,
  submitWellnessResponseSchema,
  generateResponseValidationSchema,
} from "@shared/wellness-validation";
import type { WellnessResponse, WellnessTemplateConfig } from "@shared/wellness-types";
import type { WellnessTrendDataPoint } from "@shared/wellness-analytics-types";
import { calculateAthleteStatus, getCommonInjuries, calculateTrend, summarizeEarlierEntry } from "@shared/wellness-status-utils";
import { WELLNESS_CONSTANTS } from "@shared/wellness-constants";
import { userTeams, userOrganizations } from "@shared/schema";
import { eq, and } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { emailService } from "../services/email-service";
import { WellnessAccessService } from "../auth/wellness-access";
import { RATE_LIMITS, RATE_LIMIT_WINDOW_MS } from "../constants/rate-limits";
import { getPushNotificationService } from "../services/push-notification-service";
import type { NotificationPayload } from "../services/push-notification-service";
import { sendWellnessRequestNotifications } from "../services/wellness-notification-service";
import {
  isTemplateUsableBy,
  getOrganizationMemberIds,
  targetsBelongToOrganization,
  getRequestTargetAthleteIds,
} from "../lib/wellness-org-scope";
import { getOrgRole } from "../permissions/measurement-helpers";
import { appUrl } from "../utils/url-utils";

// Helper function to check if rate limiting should be bypassed
const shouldBypassRateLimit = (): boolean => {
  // SECURITY: Never bypass rate limiting in production
  if (process.env.NODE_ENV === 'production') {
    return false;
  }
  // In non-production environments, allow bypass for testing
  return process.env.BYPASS_GENERAL_RATE_LIMIT === 'true';
};

// Helper function to create secure error response (prevents error message leakage in production)
const createErrorResponse = (message: string, error?: Error) => {
  const response: any = { message };
  if (process.env.NODE_ENV !== 'production' && error) {
    response.error = error.message;
  }
  return response;
};

// For routes that learn the organization from a row: answers 403 and returns true when wellness is off there
async function refuseIfWellnessDisabled(res: Response, organizationId: string): Promise<boolean> {
  const { enabled, message, disabledBy } = await checkWellnessEnabled(organizationId);
  if (!enabled) {
    res.status(403).json({ message, featureDisabled: true, disabledBy });
  }
  return !enabled;
}

// The team a response is stamped with: an active membership in the response's organization, preferring a team
// the request targets
async function pickResponseTeam(athleteId: string, organizationId: string | null, targetTeamIds?: string[] | null) {
  const memberships = (await storage.getUserTeams(athleteId))
    .filter(m => m.isActive && !m.leftAt && m.team.organizationId === organizationId);
  return (memberships.find(m => targetTeamIds?.includes(m.teamId)) ?? memberships[0])?.team ?? null;
}

// Looks up each row's template in one query; name only the organization's own or system templates
// (organizationId null)
async function usableTemplates<T extends { templateId: string; organizationId: string }>(rows: T[]) {
  const templates = await storage.getWellnessTemplatesBatch([...new Set(rows.map(r => r.templateId))]);
  const byId = new Map(templates.map(t => [t.id, t]));
  return (row: T) => {
    const template = byId.get(row.templateId);
    return template && (template.organizationId === row.organizationId || template.organizationId === null)
      ? template
      : undefined;
  };
}

// Helper function to verify if an athlete is targeted by a wellness request
async function verifyAthleteIsTargeted(
  request: { organizationId: string; targetAthleteIds?: string[] | null; targetTeamIds?: string[] | null },
  athleteId: string
): Promise<boolean> {
  // Only members of the request's organization, through its own teams, count as targeted
  if ((await getOrganizationMemberIds(request.organizationId, [athleteId])).size === 0) {
    return false;
  }

  // Check direct targeting
  if (request.targetAthleteIds?.includes(athleteId)) {
    return true;
  }

  // Check team-based targeting
  if (request.targetTeamIds && request.targetTeamIds.length > 0) {
    const athleteTeams = await storage.getUserTeams(athleteId);
    // Only current members: a removed athlete keeps a user_teams row with isActive=false and leftAt set
    const athleteTeamIds = athleteTeams
      .filter(ut => ut.isActive && !ut.leftAt && ut.team.organizationId === request.organizationId)
      .map(ut => ut.team.id);
    return request.targetTeamIds.some(teamId => athleteTeamIds.includes(teamId));
  }

  return false;
}

// Rate limiting configurations
const batchLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMITS.BATCH,
  message: { message: "Too many requests, please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => shouldBypassRateLimit(),
});

const highVolumeLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMITS.HIGH_VOLUME,
  message: { message: "Too many requests, please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => shouldBypassRateLimit(),
});

// Stricter rate limiting for analytics endpoints (sensitive athlete data)
const analyticsLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMITS.ANALYTICS, // 50 requests per 15 min (vs 200 for high volume)
  message: { message: "Too many analytics requests. Please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => shouldBypassRateLimit(),
});

// Strict rate limiting for magic link token validation (security-sensitive)
const tokenValidationLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  limit: RATE_LIMITS.TOKEN_VALIDATION, // 10 requests per 15 min - prevents brute force
  message: { message: "Too many authentication attempts. Please try again later." },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => shouldBypassRateLimit(),
  keyGenerator: (req) => ipKeyGenerator(req.ip || 'unknown'), // IPv6-aware IP normalization
});

/**
 * Register all wellness questionnaire routes
 */
export function registerWellnessRoutes(app: Express) {
  // =============================================================================
  // TEMPLATE ENDPOINTS
  // =============================================================================

  /**
   * POST /api/organizations/:organizationId/wellness/templates
   * Create a new wellness template
   * Access: Coach, Org Admin
   */
  app.post(
    "/api/organizations/:organizationId/wellness/templates",
    batchLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;
        const validation = createWellnessTemplateSchema.safeParse(req.body);

        if (!validation.success) {
          return res.status(400).json({
            message: "Invalid template data",
            errors: validation.error.issues,
          });
        }

        const template = await storage.createWellnessTemplate({
          organizationId,
          name: validation.data.name,
          description: validation.data.description,
          config: validation.data.config,
          isDefault: validation.data.isDefault,
          isActive: validation.data.isActive,
          createdBy: req.user!.id,
        });

        res.status(201).json(template);
      } catch (error: any) {
        console.error("Failed to create wellness template:", error);
        res.status(500).json(createErrorResponse("Failed to create wellness template", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/templates
   * List all templates for an organization
   * Access: All authenticated users in organization
   */
  app.get(
    "/api/organizations/:organizationId/wellness/templates",
    highVolumeLimiter,
    requireAuth,
    requireOrganizationAccess(),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;
        const activeOnly = req.query.activeOnly === 'true';

        const templates = await storage.getWellnessTemplates(organizationId, { activeOnly });

        res.json(templates);
      } catch (error: any) {
        console.error("Failed to fetch wellness templates:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness templates", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/templates/:id
   * Get single template by ID
   * Access: All authenticated users in organization
   */
  app.get(
    "/api/organizations/:organizationId/wellness/templates/:id",
    highVolumeLimiter,
    requireAuth,
    requireOrganizationAccess(),
    async (req: Request, res: Response) => {
      try {
        const { id, organizationId } = req.params;

        const template = await storage.getWellnessTemplate(id);
        if (!template || !isTemplateUsableBy(template, organizationId)) {
          return res.status(404).json({ message: "Template not found" });
        }

        res.json(template);
      } catch (error: any) {
        console.error("Failed to fetch wellness template:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness template", error));
      }
    }
  );

  /**
   * GET /api/wellness/templates/:id
   * Get wellness template by ID (for public wellness submissions)
   * Access: Public (no authentication required)
   * Security: Only returns system templates or templates accessed via valid magic link
   * Note: Returns only public-safe fields (excludes createdBy, organizationId for security)
   */
  app.get(
    "/api/wellness/templates/:id",
    highVolumeLimiter,
    async (req, res: Response) => {
      try {
        const { id } = req.params;

        const template = await storage.getWellnessTemplate(id);
        if (!template) {
          return res.status(404).json({ message: "Template not found" });
        }

        // SECURITY: Only allow access to system templates via public endpoint
        // Organization-specific templates require authentication or valid magic link
        if (template.organizationId !== null && !template.isSystemSeeded) {
          return res.status(404).json({ message: "Template not found" });
        }

        // Return only public-safe fields for unauthenticated access
        // Exclude sensitive fields: organizationId, createdBy
        const publicTemplate = {
          id: template.id,
          name: template.name,
          description: template.description,
          config: template.config, // Question configuration is safe to expose
          isActive: template.isActive,
        };

        res.json(publicTemplate);
      } catch (error: any) {
        console.error("Failed to fetch wellness template:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness template", error));
      }
    }
  );

  /**
   * PUT /api/organizations/:organizationId/wellness/templates/:id
   * Update a wellness template
   * Access: Coach, Org Admin
   */
  app.put(
    "/api/organizations/:organizationId/wellness/templates/:id",
    batchLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params;
        const validation = updateWellnessTemplateSchema.safeParse(req.body);

        if (!validation.success) {
          return res.status(400).json({
            message: "Invalid template data",
            errors: validation.error.issues,
          });
        }

        const template = await storage.getWellnessTemplate(id);
        if (!template) {
          return res.status(404).json({ message: "Template not found" });
        }

        // Verify template belongs to the organization
        if (template.organizationId !== req.params.organizationId) {
          return res.status(403).json({
            message: "Access denied to this template"
          });
        }

        const updated = await storage.updateWellnessTemplate(id, validation.data);

        res.json(updated);
      } catch (error: any) {
        console.error("Failed to update wellness template:", error);
        res.status(500).json(createErrorResponse("Failed to update wellness template", error));
      }
    }
  );

  /**
   * DELETE /api/organizations/:organizationId/wellness/templates/:id
   * Delete a wellness template
   * Access: Coach, Org Admin
   */
  app.delete(
    "/api/organizations/:organizationId/wellness/templates/:id",
    batchLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params;

        const template = await storage.getWellnessTemplate(id);
        if (!template) {
          return res.status(404).json({ message: "Template not found" });
        }

        // Verify template belongs to the organization
        if (template.organizationId !== req.params.organizationId) {
          return res.status(403).json({
            message: "Access denied to this template"
          });
        }

        await storage.deleteWellnessTemplate(id);

        res.status(204).send();
      } catch (error: any) {
        console.error("Failed to delete wellness template:", error);
        res.status(500).json(createErrorResponse("Failed to delete wellness template", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/library
   * Get wellness template library (global system templates only)
   * Organization-specific templates appear in the Templates tab instead
   * Access: All authenticated users in organization
   */
  app.get(
    "/api/organizations/:organizationId/wellness/library",
    highVolumeLimiter,
    requireAuth,
    requireOrganizationAccess(),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;
        const { category, tags, search } = req.query;

        // Get ONLY global system templates (NULL organization_id)
        // Library tab should only show system-seeded templates
        const globalTemplates = await storage.getSystemWellnessTemplates();

        let filteredTemplates = globalTemplates;

        // Filter by category if provided
        if (category && typeof category === 'string') {
          filteredTemplates = filteredTemplates.filter(t => t.category === category);
        }

        // Filter by tags if provided (comma-separated)
        if (tags && typeof tags === 'string') {
          const tagArray = tags.split(',').map(t => t.trim());
          filteredTemplates = filteredTemplates.filter(t =>
            t.tags && tagArray.some(tag => t.tags!.includes(tag))
          );
        }

        // Search in name and description if provided
        if (search && typeof search === 'string') {
          const searchLower = search.toLowerCase();
          filteredTemplates = filteredTemplates.filter(t =>
            t.name.toLowerCase().includes(searchLower) ||
            (t.description && t.description.toLowerCase().includes(searchLower))
          );
        }

        // Library only shows system-seeded templates (organizationId IS NULL)
        // Organization-specific templates appear in the Templates tab instead
        res.json({
          systemTemplates: filteredTemplates,
          orgTemplates: [], // Empty - org templates don't appear in library
          total: filteredTemplates.length,
        });
      } catch (error: any) {
        console.error("Failed to fetch wellness library:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness library", error));
      }
    }
  );

  /**
   * POST /api/organizations/:organizationId/wellness/templates/:id/clone
   * Clone a template to the organization
   * Access: Coach, Org Admin
   */
  app.post(
    "/api/organizations/:organizationId/wellness/templates/:id/clone",
    batchLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId, id } = req.params;

        // Get the source template
        const sourceTemplate = await storage.getWellnessTemplate(id);
        if (!sourceTemplate || !isTemplateUsableBy(sourceTemplate, organizationId)) {
          return res.status(404).json({ message: "Template not found" });
        }

        // Clone the template
        const clonedTemplate = await storage.createWellnessTemplate({
          organizationId,
          name: `${sourceTemplate.name} (Copy)`,
          description: sourceTemplate.description,
          config: sourceTemplate.config,
          isDefault: false,
          isActive: true,
          category: sourceTemplate.category,
          tags: sourceTemplate.tags,
          isSystemSeeded: false, // Cloned templates are not system-seeded
          sourceTemplateId: sourceTemplate.id, // Track the source
          createdBy: req.user!.id,
        });

        res.status(201).json(clonedTemplate);
      } catch (error: any) {
        console.error("Failed to clone wellness template:", error);
        res.status(500).json(createErrorResponse("Failed to clone wellness template", error));
      }
    }
  );

  // =============================================================================
  // REQUEST ENDPOINTS
  // =============================================================================

  /**
   * POST /api/organizations/:organizationId/wellness/requests
   * Create a new wellness request and send notifications
   * Access: Coach, Org Admin
   */
  app.post(
    "/api/organizations/:organizationId/wellness/requests",
    batchLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;
        const validation = createWellnessRequestSchema.safeParse(req.body);

        if (!validation.success) {
          return res.status(400).json({
            message: "Invalid request data",
            errors: validation.error.issues,
          });
        }

        const data = validation.data;

        const template = await storage.getWellnessTemplate(data.templateId);
        if (!template || !isTemplateUsableBy(template, organizationId)) {
          return res.status(404).json({ message: "Template not found" });
        }
        if (!(await targetsBelongToOrganization(organizationId, data.targetAthleteIds, data.targetTeamIds))) {
          return res.status(400).json({ message: "Targets must be athletes and teams of this organization" });
        }

        // Generate public token for all distribution methods
        // Token is used for navigation to submission page regardless of distribution method
        const publicToken = WellnessAccessService.generateMagicLinkToken();

        // Determine if this is a future-scheduled request
        const isScheduled = data.scheduledFor && new Date(data.scheduledFor) > new Date();

        // Create request with appropriate status
        const request = await storage.createWellnessRequest({
          organizationId,
          templateId: data.templateId,
          requestedBy: req.user!.id,
          distributionMethod: data.distributionMethod,
          targetAthleteIds: data.targetAthleteIds || [],
          targetTeamIds: data.targetTeamIds || [],
          publicToken,
          requiresAuth: data.requiresAuth || false,
          scheduledFor: data.scheduledFor ? new Date(data.scheduledFor) : undefined,
          expiresAt: data.expiresAt ? new Date(data.expiresAt) : undefined,
          status: isScheduled ? 'scheduled' : 'active',
          isStanding: data.isStanding,
        });

        // Skip notifications for scheduled requests — the cron job will send them when due
        if (isScheduled) {
          res.status(201).json({
            ...request,
            scheduled: true,
            scheduledFor: data.scheduledFor,
          });
          return;
        }

        // Send notifications immediately for non-scheduled requests
        const notificationResults = await sendWellnessRequestNotifications(
          request,
          data,
          req.user!.id,
          organizationId
        );

        res.status(201).json({
          ...request,
          ...notificationResults,
        });
      } catch (error: any) {
        console.error("Failed to create wellness request:", error);
        res.status(500).json(createErrorResponse("Failed to create wellness request", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/requests
   * List all requests for an organization
   * Access: Coach, Org Admin
   */
  app.get(
    "/api/organizations/:organizationId/wellness/requests",
    highVolumeLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;
        const status = req.query.status as string | undefined;

        const requests = await storage.getWellnessRequests(organizationId, { status: status as any });
        const templateOf = await usableTemplates(requests);

        res.json(requests.map(r => ({ ...r, templateName: templateOf(r)?.name })));
      } catch (error: any) {
        console.error("Failed to fetch wellness requests:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness requests", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/requests/:id
   * Get single request by ID
   * Access: Coach, Org Admin
   */
  app.get(
    "/api/organizations/:organizationId/wellness/requests/:id",
    highVolumeLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params;

        const request = await storage.getWellnessRequest(id);
        // A request of another organization looks the same as a missing one
        if (!request || request.organizationId !== req.params.organizationId) {
          return res.status(404).json({ message: "Request not found" });
        }

        res.json(request);
      } catch (error: any) {
        console.error("Failed to fetch wellness request:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness request", error));
      }
    }
  );

  /**
   * GET /api/wellness/requests/by-token/:token
   * Get wellness request by public token (for magic links)
   * Access: Public (no authentication required)
   */
  app.get(
    "/api/wellness/requests/by-token/:token",
    highVolumeLimiter,
    async (req, res: Response) => {
      try {
        const { token } = req.params;

        const request = await storage.getWellnessRequestByToken(token);
        if (!request) {
          return res.status(404).json({ message: "Wellness request not found" });
        }
        if (await refuseIfWellnessDisabled(res, request.organizationId)) return;

        // Check if expired
        if (request.expiresAt && new Date(request.expiresAt) < new Date()) {
          return res.status(410).json({ message: "This wellness request has expired" });
        }

        res.json(request);
      } catch (error: any) {
        console.error("Failed to fetch wellness request by token:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness request", error));
      }
    }
  );

  /**
   * GET /api/wellness/requests/by-token/:token/template
   * Get wellness template for a valid request token
   * Access: Public (token acts as authentication)
   */
  app.get(
    "/api/wellness/requests/by-token/:token/template",
    highVolumeLimiter,
    async (req, res: Response) => {
      try {
        const { token } = req.params;

        // Validate token and get request
        const request = await storage.getWellnessRequestByToken(token);
        if (!request) {
          return res.status(404).json({ message: "Wellness request not found" });
        }
        if (await refuseIfWellnessDisabled(res, request.organizationId)) return;

        // Check if expired
        if (request.expiresAt && new Date(request.expiresAt) < new Date()) {
          return res.status(410).json({ message: "This wellness request has expired" });
        }

        // Get template - token proves legitimate access
        const template = await storage.getWellnessTemplate(request.templateId);
        if (!template || !isTemplateUsableBy(template, request.organizationId)) {
          return res.status(404).json({ message: "Template not found" });
        }

        // Return public-safe template fields
        const publicTemplate = {
          id: template.id,
          name: template.name,
          description: template.description,
          config: template.config,
          isActive: template.isActive,
        };

        res.json(publicTemplate);
      } catch (error: any) {
        console.error("Failed to fetch template by token:", error);
        res.status(500).json(createErrorResponse("Failed to fetch template", error));
      }
    }
  );

  /**
   * GET /api/wellness/requests/by-token/:token/targeted-athletes
   * Get list of targeted athletes for a wellness request (for athlete dropdown)
   * Access: Public (no authentication required)
   */
  app.get(
    "/api/wellness/requests/by-token/:token/targeted-athletes",
    highVolumeLimiter,
    async (req, res: Response) => {
      try {
        const { token } = req.params;

        // Get wellness request by token
        const request = await storage.getWellnessRequestByToken(token);
        if (!request) {
          return res.status(404).json({ message: "Wellness request not found" });
        }
        if (await refuseIfWellnessDisabled(res, request.organizationId)) return;

        // Check if expired
        if (request.expiresAt && new Date(request.expiresAt) < new Date()) {
          return res.status(410).json({ message: "This wellness request has expired" });
        }

        // Direct targets and active members of targeted teams, limited to the request's organization
        const uniqueAthleteIds = await getRequestTargetAthleteIds(request);

        // Batch fetch user details
        const athletes = await storage.getUsersByIds(uniqueAthleteIds);

        // Get primary team (a current team of the request's organization) for each athlete
        const athletesWithTeams = await Promise.all(
          athletes.map(async (athlete) => {
            const primaryTeam = await pickResponseTeam(athlete.id, request.organizationId, request.targetTeamIds);

            return {
              id: athlete.id,
              fullName: athlete.fullName,
              teamName: primaryTeam?.name || null,
              teamId: primaryTeam?.id || null,
            };
          })
        );

        res.json({ athletes: athletesWithTeams });
      } catch (error: any) {
        console.error("Failed to fetch targeted athletes:", error);
        res.status(500).json(createErrorResponse("Failed to fetch targeted athletes", error));
      }
    }
  );

  /**
   * PUT /api/organizations/:organizationId/wellness/requests/:id/cancel
   * Cancel a wellness request
   * Access: Coach, Org Admin
   */
  app.put(
    "/api/organizations/:organizationId/wellness/requests/:id/cancel",
    batchLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params;

        const request = await storage.getWellnessRequest(id);
        // A request of another organization looks the same as a missing one
        if (!request || request.organizationId !== req.params.organizationId) {
          return res.status(404).json({ message: "Request not found" });
        }

        const updated = await storage.updateWellnessRequest(id, { status: 'cancelled' });

        res.json(updated);
      } catch (error: any) {
        console.error("Failed to cancel wellness request:", error);
        res.status(500).json(createErrorResponse("Failed to cancel wellness request", error));
      }
    }
  );

  /**
   * POST /api/organizations/:organizationId/wellness/requests/:id/resend-notifications
   * Resend push notifications for a wellness request
   * Access: Coach, Org Admin
   */
  app.post(
    "/api/organizations/:organizationId/wellness/requests/:id/resend-notifications",
    batchLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId, id } = req.params;

        const request = await storage.getWellnessRequest(id);
        // A request of another organization looks the same as a missing one
        if (!request || request.organizationId !== req.params.organizationId) {
          return res.status(404).json({ message: "Request not found" });
        }

        if (request.status !== 'active') {
          return res.status(400).json({ message: "Can only resend notifications for active requests" });
        }

        // Only magic_link and athlete_account support push notifications
        if (request.distributionMethod !== 'magic_link' && request.distributionMethod !== 'athlete_account') {
          return res.status(400).json({
            message: "Push notifications are only available for Magic Link and Athlete Account distribution methods"
          });
        }

        const pushResults = {
          sent: 0,
          failed: 0,
          noSubscription: 0,
          skipped: 0,
          errors: [] as Array<{ athleteName: string; reason: string }>,
        };

        try {
          const pushService = getPushNotificationService(db);
          const template = await storage.getWellnessTemplate(request.templateId);
          const coach = await storage.getUser(req.user!.id);

          // For magic_link, regenerate magic links
          let magicLinks: Map<string, string> | null = null;
          if (request.distributionMethod === 'magic_link') {
            magicLinks = await WellnessAccessService.generateMagicLinksForRequest(request.id);
          }

          // Get athlete IDs
          // Direct targets and members of targeted teams, limited to the organization (as the magic links are)
          const athleteIds = magicLinks
            ? Array.from(magicLinks.keys())
            : await getRequestTargetAthleteIds(request);

          const athletes = await storage.getUsersByIds(athleteIds);
          const athleteMap = new Map(athletes.map(a => [a.id, a]));

          const athleteAccountUrl = `${appUrl()}/wellness/my-requests`;

          // Send push notification to each targeted athlete
          for (const athleteId of athleteIds) {
            const athlete = athleteMap.get(athleteId);
            if (athlete) {
              try {
                const notificationUrl = magicLinks?.get(athleteId) || athleteAccountUrl;

                const notification: NotificationPayload = {
                  title: '⏰ Reminder: Wellness Check',
                  body: `${coach!.fullName} is waiting for your wellness questionnaire`,
                  url: notificationUrl,
                  type: 'wellness_survey',
                  tag: `wellness-reminder-${request.id}`,
                  data: {
                    requestId: request.id,
                    templateName: template!.name,
                    coachName: coach!.fullName,
                    isReminder: true,
                  },
                  actions: [
                    { action: 'open', title: 'Complete Now' },
                  ],
                  requireInteraction: true,
                };

                const result = await pushService.sendToUser(
                  athleteId,
                  notification,
                  organizationId
                );

                if (result.noSubscription) {
                  pushResults.noSubscription++;
                } else if (result.skipped) {
                  pushResults.skipped++;
                  pushResults.errors.push({
                    athleteName: athlete.fullName,
                    reason: result.reason || 'skipped',
                  });
                } else if (result.successful > 0) {
                  pushResults.sent++;
                } else if (result.failed > 0) {
                  pushResults.failed++;
                  pushResults.errors.push({
                    athleteName: athlete.fullName,
                    reason: 'delivery_failed',
                  });
                }
              } catch (pushError) {
                console.error(`Failed to send push to ${athlete.fullName}:`, pushError);
                pushResults.failed++;
                pushResults.errors.push({
                  athleteName: athlete.fullName,
                  reason: (pushError as Error).message,
                });
              }
            }
          }
        } catch (pushError) {
          console.error("Failed to resend push notifications:", pushError);
          return res.status(500).json({
            message: "Failed to resend notifications",
            error: (pushError as Error).message,
          });
        }

        res.json({
          message: "Notifications resent",
          results: pushResults,
        });
      } catch (error: any) {
        console.error("Failed to resend wellness notifications:", error);
        res.status(500).json(createErrorResponse("Failed to resend notifications", error));
      }
    }
  );

  /**
   * DELETE /api/organizations/:organizationId/wellness/requests/:id
   * Delete a wellness request permanently
   * Access: Coach, Org Admin
   */
  app.delete(
    "/api/organizations/:organizationId/wellness/requests/:id",
    batchLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params;

        const request = await storage.getWellnessRequest(id);
        // A request of another organization looks the same as a missing one
        if (!request || request.organizationId !== req.params.organizationId) {
          return res.status(404).json({ message: "Request not found" });
        }

        await storage.deleteWellnessRequest(id);

        res.status(204).send();
      } catch (error: any) {
        console.error("Failed to delete wellness request:", error);
        res.status(500).json({
          message: "Failed to delete wellness request",
          error: error.message,
        });
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/requests/:requestId/completion-rate
   * Get accurate completion rate for a wellness request
   * Properly expands team targets to athlete counts
   * Access: Coach, Org Admin
   */
  app.get(
    "/api/organizations/:organizationId/wellness/requests/:requestId/completion-rate",
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId, requestId } = req.params;

        const completionRate = await storage.getRequestCompletionRate(
          organizationId,
          requestId
        );

        res.json(completionRate);
      } catch (error: any) {
        console.error("Error calculating completion rate:", error);
        res.status(500).json(createErrorResponse("Failed to calculate completion rate", error));
      }
    }
  );

  // =============================================================================
  // RESPONSE ENDPOINTS
  // =============================================================================

  /**
   * POST /api/wellness/responses
   * Submit a wellness response (supports both authenticated and magic link access)
   * Access: Authenticated user OR valid magic link
   * Security: Uses strict token validation rate limiter to prevent brute force attacks
   */
  app.post(
    "/api/wellness/responses",
    tokenValidationLimiter, // Stricter rate limiting for magic link validation
    requireWellnessAccess(false),
    async (req: Request, res: Response) => {
      try {
        const validation = submitWellnessResponseSchema.safeParse(req.body);

        if (!validation.success) {
          return res.status(400).json({
            message: "Invalid response data",
            errors: validation.error.issues,
          });
        }

        const data = validation.data;

        // Get template to validate responses match question structure
        const template = await storage.getWellnessTemplate(data.templateId);
        if (!template) {
          return res.status(404).json({ message: "Template not found" });
        }

        // A system template has no organization: the response then belongs to the organization of the request
        const request = data.requestId ? await storage.getWellnessRequest(data.requestId) : undefined;
        const organizationId = request?.organizationId ?? template.organizationId;

        // For authenticated users (not magic link access), verify organization membership
        if ((req.user as any).accessMethod === 'authenticated' || !(req.user as any).accessMethod) {
          const userOrgs = await storage.getUserOrganizations(req.user!.id);
          const hasAccess = userOrgs.some(uo => uo.organizationId === organizationId);

          // Site admins can access any organization
          const user = await storage.getUser(req.user!.id);
          const isSiteAdmin = user?.isSiteAdmin === true;

          if (!hasAccess && !isSiteAdmin) {
            return res.status(403).json({
              message: "You don't have access to this organization's wellness requests"
            });
          }
        }

        if (organizationId && await refuseIfWellnessDisabled(res, organizationId)) return;

        // Validate requestId belongs to same organization as template (prevents cross-org data leakage)
        if (data.requestId) {
          if (!request) {
            return res.status(404).json({ message: "Request not found" });
          }

          // Verify the template is a system template or one of the request's organization
          if (!isTemplateUsableBy(template, request.organizationId)) {
            return res.status(400).json({
              message: "Request and template must belong to the same organization"
            });
          }

          // For magic link access, verify the submitted requestId and templateId match the validated request
          if ((req.user as any).accessMethod === 'magic_link') {
            const validatedRequest = (req as any).wellnessRequest;

            // SECURITY: Verify that the request and template IDs in the body match what was validated in middleware
            // This prevents attackers from submitting responses to different requests/templates using a stolen token
            if (!validatedRequest || validatedRequest.id !== data.requestId) {
              return res.status(403).json({
                message: "Request ID does not match the authenticated magic link"
              });
            }

            if (validatedRequest.templateId !== data.templateId) {
              return res.status(403).json({
                message: "Template ID does not match the authenticated magic link"
              });
            }

            // NOTE: Authorization check (athlete is targeted) is already performed in requireWellnessAccess middleware
            // No need to duplicate the check here
          }
        }

        // The answers are validated against data.templateId, so it must be the request's own template
        if (request && request.templateId !== data.templateId) {
          return res.status(400).json({ message: "Template does not match this request" });
        }

        // Validate responses match template questions
        try {
          const responseSchema = generateResponseValidationSchema(template.config as any);
          responseSchema.parse(data.responses);
        } catch (validationError: any) {
          // Log validation error for debugging (without sensitive response data)
          console.error('Response validation error:', validationError.message || 'Unknown validation error');

          // Transform Zod errors into user-friendly messages
          const friendlyErrors = validationError.issues?.map((err: any) => {
            const field = err.path.join('.');
            let message = err.message;

            // Customize messages for common validation failures
            if (err.code === 'invalid_type' && err.expected === 'object') {
              message = `Question "${field}" requires an answer`;
            } else if (err.code === 'too_small') {
              message = `Answer for "${field}" is too short (minimum ${err.minimum} characters)`;
            } else if (err.code === 'too_big') {
              message = `Answer for "${field}" is too long (maximum ${err.maximum} characters)`;
            }

            return { field, message };
          }) || [];

          return res.status(400).json({
            message: "Some answers don't match the expected format. Please check your responses and try again.",
            errors: friendlyErrors,
          });
        }

        // Standing (anytime) requests: signed-in, targeted athletes only, while active, for a day near today
        if (request?.isStanding) {
          // SECURITY: a magic link can name any targeted athlete, so it must never write to a standing request
          if ((req.user as { accessMethod?: string }).accessMethod !== 'authenticated') {
            return res.status(403).json({ message: "Please sign in to submit this check-in" });
          }

          if (!(await verifyAthleteIsTargeted(request, req.user!.id))) {
            return res.status(403).json({ message: "You are not part of this check-in" });
          }

          if (request.status !== 'active') {
            return res.status(409).json({ message: "This check-in is no longer open" });
          }

          const oneDayMs = 24 * 60 * 60 * 1000;
          const todayUtc = Date.parse(new Date().toISOString().split('T')[0]);
          if (!(Math.abs(Date.parse(data.date) - todayUtc) <= oneDayMs)) {
            return res.status(400).json({ message: "Check-in date must be yesterday, today or tomorrow" });
          }
        }

        // Get user details (handle both authenticated and magic link submissions)
        let userId: string;
        let userFullName: string;
        let teamId: string | undefined;
        let teamNameSnapshot: string | undefined;

        if ((req.user as any).accessMethod === 'magic_link') {
          // The athlete picked from the list, or else the one the middleware checked
          const selectedAthleteId = data.selectedAthleteId ?? req.user!.id;

          // SECURITY: Verify athlete is in targeted list
          // Fetched above whenever a requestId was sent (an unknown one already answered 404)
          if (!request) {
            return res.status(400).json({ message: "requestId is required when selecting an athlete" });
          }

          const isTargeted = await verifyAthleteIsTargeted(request, selectedAthleteId);

          if (!isTargeted) {
            return res.status(403).json({
              message: "Selected athlete is not authorized for this request"
            });
          }

          const user = await storage.getUser(selectedAthleteId);
          if (!user) {
            return res.status(404).json({ message: "Selected athlete not found" });
          }

          const primaryTeam = await pickResponseTeam(selectedAthleteId, organizationId, request.targetTeamIds);

          userId = user.id;
          userFullName = user.fullName;
          teamId = primaryTeam?.id;
          teamNameSnapshot = primaryTeam?.name;
        } else {
          // Authenticated submission: get user from database
          const user = await storage.getUser(req.user!.id);
          if (!user) {
            return res.status(404).json({ message: "User not found" });
          }

          // Get team details if user belongs to teams
          const primaryTeam = await pickResponseTeam(req.user!.id, organizationId, request?.targetTeamIds);

          userId = user.id;
          userFullName = user.fullName;
          teamId = primaryTeam?.id;
          teamNameSnapshot = primaryTeam?.name;
        }

        // Create response
        const responseData = {
          requestId: data.requestId,
          organizationId: organizationId || '',
          templateId: data.templateId,
          userId,
          userFullName,
          teamId: teamId || null,
          teamNameSnapshot: teamNameSnapshot || null,
          submittedAt: new Date(),
          date: data.date,
          responses: data.responses,
          accessMethod: (req.user as any).accessMethod || data.accessMethod || 'authenticated',
          ipAddress: req.ip || req.socket.remoteAddress || null,
          userAgent: req.get('user-agent') || null,
        };

        if (request?.isStanding) {
          const { response, replaced } = await storage.createStandingWellnessResponse({
            ...responseData,
            requestId: request.id,
          });
          return res.status(201).json({ ...response, replaced });
        }

        const response = await storage.createWellnessResponse(responseData);

        res.status(201).json(response);
      } catch (error: any) {
        console.error("Failed to submit wellness response:", error);
        res.status(500).json(createErrorResponse("Failed to submit wellness response", error));
      }
    }
  );

  /**
   * GET /api/wellness/responses/:id
   * Get single response by ID
   * Access: Authenticated user (coach/athlete viewing own data)
   */
  app.get(
    "/api/wellness/responses/:id",
    highVolumeLimiter,
    requireAuth,
    async (req: Request, res: Response) => {
      try {
        const { id } = req.params;

        const response = await storage.getWellnessResponse(id);
        if (!response) {
          return res.status(404).json({ message: "Response not found" });
        }

        // Check authorization - user can only view their own responses or coach can view team responses
        if (req.user!.id !== response.userId) {
          // Check if user is a coach in the organization
          const userOrgs = await storage.getUserOrganizations(req.user!.id);
          const hasOrgAccess = userOrgs.some(org =>
            org.organizationId === response.organizationId && (org.role === 'coach' || org.role === 'org_admin')
          );

          if (!hasOrgAccess && !req.user!.isSiteAdmin) {
            return res.status(403).json({ message: "Access denied" });
          }

          // Athletes keep access to their own answers
          if (await refuseIfWellnessDisabled(res, response.organizationId)) return;
        }

        res.json(response);
      } catch (error: any) {
        console.error("Failed to fetch wellness response:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness response", error));
      }
    }
  );

  // =============================================================================
  // ATHLETE-SPECIFIC ENDPOINTS
  // =============================================================================

  /**
   * GET /api/wellness/my-requests
   * Get pending wellness requests for authenticated athlete
   * Access: Authenticated user (athlete)
   */
  app.get(
    "/api/wellness/my-requests",
    highVolumeLimiter,
    requireAuth,
    async (req: Request, res: Response) => {
      try {
        const userId = req.user!.id;

        // Get all wellness requests targeted at this user
        // This includes requests with targetAthleteIds containing this user
        // and requests with targetTeamIds where the user is a team member
        const userTeams = await storage.getUserTeams(userId);
        const currentTeams = userTeams.filter(ut => ut.isActive && !ut.leftAt);

        // Get user's organizations to scope requests
        const userOrgs = await storage.getUserOrganizations(userId);
        const wellnessOn = await Promise.all(userOrgs.map(uo => checkWellnessEnabled(uo.organizationId)));
        const orgIds = userOrgs.map(uo => uo.organizationId).filter((_, i) => wellnessOn[i].enabled);

        // Get all active requests for user's organizations (batch query to avoid N+1)
        const allRequests = await storage.getWellnessRequestsByOrganizations(orgIds, { status: 'active' });

        // Filter requests targeted at this user
        const targetedRequests = allRequests.filter(request => {
          // Check if user is directly targeted
          if (request.targetAthleteIds && request.targetAthleteIds.includes(userId)) {
            return true;
          }

          // Check if any of user's teams are targeted
          // A team counts only for requests of its own organization
          if (request.targetTeamIds && currentTeams.some(ut =>
            ut.team.organizationId === request.organizationId && request.targetTeamIds!.includes(ut.teamId))) {
            return true;
          }

          return false;
        });

        // Get user's responses to filter out already-completed requests
        const userResponses = await storage.getWellnessResponsesByAthlete(userId);
        const respondedRequestIds = new Set(userResponses.map(r => r.requestId));

        // Filter out requests the user has already responded to (standing requests stay open for more check-ins)
        const pendingRequests = targetedRequests.filter(request =>
          request.isStanding || !respondedRequestIds.has(request.id)
        );

        // What the request card shows, so the athlete needs no template lookups
        const templateOf = await usableTemplates(pendingRequests);
        res.json(pendingRequests.map(r => {
          const template = templateOf(r);
          return {
            ...r,
            templateName: template?.name,
            templateDescription: template?.description ?? undefined,
            templateQuestionCount: (template?.config as WellnessTemplateConfig | undefined)?.questions.length,
          };
        }));
      } catch (error: any) {
        console.error("Failed to fetch athlete wellness requests:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness requests", error));
      }
    }
  );

  /**
   * GET /api/wellness/my-responses
   * Get submission history for authenticated athlete
   * Access: Authenticated user (athlete)
   */
  app.get(
    "/api/wellness/my-responses",
    highVolumeLimiter,
    requireAuth,
    async (req: Request, res: Response) => {
      try {
        const userId = req.user!.id;

        // Parse pagination parameters
        const page = Math.max(1, parseInt(req.query.page as string) || 1);
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit as string) || 20));
        const offset = (page - 1) * limit;

        // Get all responses by this user
        const allResponses = await storage.getWellnessResponsesByAthlete(userId);

        // Sort by submission date (most recent first)
        allResponses.sort((a, b) =>
          new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
        );

        // Apply pagination
        const totalCount = allResponses.length;
        const paginatedResponses = allResponses.slice(offset, offset + limit);
        const templateOf = await usableTemplates(paginatedResponses);

        res.json({
          responses: paginatedResponses.map(r => ({ ...r, templateName: templateOf(r)?.name })),
          pagination: {
            page,
            limit,
            total: totalCount,
            totalPages: Math.ceil(totalCount / limit),
            hasMore: offset + limit < totalCount,
          },
        });
      } catch (error: any) {
        console.error("Failed to fetch athlete wellness responses:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness responses", error));
      }
    }
  );

  /**
   * GET /api/wellness/my-status
   * Get computed wellness status for authenticated athlete's dashboard
   * Access: Authenticated user (athlete)
   * Returns: { lastSubmissionDate, flaggedConcerns, overallStatus }
   */
  app.get(
    "/api/wellness/my-status",
    highVolumeLimiter,
    requireAuth,
    async (req: Request, res: Response) => {
      try {
        const userId = req.user!.id;

        // Get the latest response for this athlete
        const allResponses = await storage.getWellnessResponsesByAthlete(userId);

        if (!allResponses || allResponses.length === 0) {
          return res.json(null);
        }

        // Sort by submission date and get the most recent
        allResponses.sort((a, b) =>
          new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
        );
        const latestResponse = allResponses[0];

        // Get the template for this response
        const template = await storage.getWellnessTemplate(latestResponse.templateId);
        if (!template) {
          // Template was deleted, return null
          return res.json(null);
        }

        // Validate template config using type guard
        const validatedTemplate = validateTemplate(template);
        if (!validatedTemplate) {
          console.error(`Invalid template config for wellness status, template ${template.id}`);
          return res.json(null);
        }

        // Calculate status using shared utility
        // Type assertion: Database schema type is compatible with WellnessResponse interface
        // Both define the same structure for responses field (Record<string, { value: any }>)
        const { status } = calculateAthleteStatus(
          latestResponse as unknown as WellnessResponse,
          validatedTemplate
        );

        // Build flagged concerns from low scores and injuries
        const flaggedConcerns: { question: string; answer: string }[] = [];
        const responses = latestResponse.responses as Record<string, { value: any }>;

        // Check scale questions for concerning values
        for (const question of validatedTemplate.config.questions) {
          const answer = responses[question.id];
          if (!answer) continue;

          if (question.type === 'scale' && typeof answer.value === 'number') {
            // Get scale range
            const scaleMin = question.scaleMin;
            const scaleMax = question.scaleMax;
            const range = scaleMax - scaleMin;

            // Check orientation
            const orientation = validatedTemplate.config.statusConfig?.scaleOrientation || 'higher_is_better';

            if (orientation === 'higher_is_better') {
              // Low values are concerning
              if (answer.value <= scaleMin + Math.round(range * 0.3)) {
                flaggedConcerns.push({
                  question: question.label,
                  answer: `${answer.value}/${scaleMax}`,
                });
              }
            } else {
              // High values are concerning (lower_is_better)
              if (answer.value >= scaleMax - Math.round(range * 0.3)) {
                flaggedConcerns.push({
                  question: question.label,
                  answer: `${answer.value}/${scaleMax}`,
                });
              }
            }
          }

          // Check body_map for injuries
          if (question.type === 'body_map' && Array.isArray(answer.value) && answer.value.length > 0) {
            flaggedConcerns.push({
              question: question.label,
              answer: `${answer.value.length} area(s) marked`,
            });
          }
        }

        res.json({
          lastSubmissionDate: latestResponse.submittedAt,
          flaggedConcerns,
          overallStatus: status,
        });
      } catch (error: any) {
        console.error("Failed to fetch athlete wellness status:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness status", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/responses
   * Get all wellness responses for an organization with filtering
   * Access: Coach, Org Admin
   */
  app.get(
    "/api/organizations/:organizationId/wellness/responses",
    highVolumeLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;
        const { startDate, endDate, teamIds, athleteIds } = req.query;

        // Validate required parameters
        if (!startDate || !endDate) {
          return res.status(400).json({
            message: "startDate and endDate query parameters are required"
          });
        }

        // Validate date format (YYYY-MM-DD)
        const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
        if (!dateRegex.test(startDate as string) || !dateRegex.test(endDate as string)) {
          return res.status(400).json({
            message: "Dates must be in YYYY-MM-DD format"
          });
        }

        // Get all responses for the organization within date range
        let responses = await storage.getWellnessResponsesByOrganization(organizationId, {
          startDate: startDate as string,
          endDate: endDate as string,
        });

        // UUID validation regex (RFC 4122)
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

        // Filter by athleteIds if provided
        if (athleteIds && typeof athleteIds === 'string') {
          const athleteIdArray = athleteIds.split(',').map(id => id.trim()).filter(id => uuidRegex.test(id));
          if (athleteIdArray.length > 0) {
            responses = responses.filter(r => athleteIdArray.includes(r.userId));
          }
        }

        // Filter by teamIds if provided
        if (teamIds && typeof teamIds === 'string') {
          const teamIdArray = teamIds.split(',').map(id => id.trim()).filter(id => uuidRegex.test(id));
          if (teamIdArray.length > 0) {
            responses = responses.filter(r => r.teamId && teamIdArray.includes(r.teamId));
          }
        }

        // Sort by submission date (most recent first)
        responses.sort((a, b) =>
          new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime()
        );

        res.json(responses);
      } catch (error: any) {
        console.error("Failed to fetch organization wellness responses:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness responses", error));
      }
    }
  );

  /**
   * GET /api/wellness/requests/:requestId/check-submission
   * Check if the current user has already submitted a response for this request
   * Access: Public (supports both authenticated and magic link access)
   */
  app.get(
    "/api/wellness/requests/:requestId/check-submission",
    highVolumeLimiter,
    requireWellnessAccess(false),
    async (req: Request, res: Response) => {
      try {
        const { requestId } = req.params;
        const userId = req.user!.id;

        // A standing request can be answered again any day, so it never counts as submitted
        const wellnessRequest = await storage.getWellnessRequest(requestId);
        if (wellnessRequest?.isStanding) {
          // Only a targeted member of the request's organization learns that it is standing; anyone else just
          // has nothing submitted
          const isMember = (await storage.getUserOrganizations(userId))
            .some(membership => membership.organizationId === wellnessRequest.organizationId);
          const isTargeted = isMember && await verifyAthleteIsTargeted(wellnessRequest, userId);
          return res.json(isTargeted ? { hasSubmitted: false, isStanding: true } : { hasSubmitted: false });
        }

        // Get all responses for this user
        const userResponses = await storage.getWellnessResponsesByAthlete(userId);

        // Check if any response matches this request
        const existingResponse = userResponses.find(
          response => response.requestId === requestId
        );

        if (existingResponse) {
          return res.json({
            hasSubmitted: true,
            submittedAt: existingResponse.submittedAt,
            responseId: existingResponse.id,
          });
        }

        res.json({
          hasSubmitted: false,
        });
      } catch (error: any) {
        console.error("Failed to check submission status:", error);
        res.status(500).json(createErrorResponse("Failed to check submission status", error));
      }
    }
  );

  // =============================================================================
  // ANALYTICS ENDPOINTS
  // =============================================================================

  /**
   * GET /api/organizations/:organizationId/wellness/analytics/team
   * Get team wellness summary
   * Access: Coach, Org Admin
   */
  app.get(
    "/api/organizations/:organizationId/wellness/analytics/team",
    analyticsLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;
        const { teamId, startDate, endDate } = req.query;

        if (typeof teamId !== 'string' || !teamId || !startDate || !endDate) {
          return res.status(400).json({
            message: "teamId, startDate, and endDate are required",
          });
        }

        if (!(await targetsBelongToOrganization(organizationId, [], [teamId]))) {
          return res.status(404).json({ message: "Team not found" });
        }

        const summary = await storage.getTeamWellnessSummary(teamId, {
          startDate: startDate as string,
          endDate: endDate as string,
          organizationId,
        });

        res.json(summary);
      } catch (error: any) {
        console.error("Failed to fetch team wellness summary:", error);
        res.status(500).json(createErrorResponse("Failed to fetch team wellness summary", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/analytics/athlete/:athleteId
   * Get athlete wellness summary
   * Access: Coach, Org Admin, Athlete (own data)
   */
  app.get(
    "/api/organizations/:organizationId/wellness/analytics/athlete/:athleteId",
    analyticsLimiter,
    requireAuth,
    requireOrganizationAccess(),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { athleteId, organizationId } = req.params;
        const { startDate, endDate } = req.query;

        if (!startDate || !endDate) {
          return res.status(400).json({
            message: "startDate and endDate are required",
          });
        }

        // Own data, otherwise coach / org admin of this organization (role in this organization) or site admin
        if (req.user!.id !== athleteId) {
          const role = await getOrgRole(req.user!, organizationId);
          if (role !== 'coach' && role !== 'org_admin' && role !== 'site_admin') {
            return res.status(403).json({ message: "Access denied" });
          }
        }

        if (!(await targetsBelongToOrganization(organizationId, [athleteId]))) {
          return res.status(404).json({ message: "Athlete not found" });
        }

        const summary = await storage.getAthleteWellnessSummary(athleteId, {
          startDate: startDate as string,
          endDate: endDate as string,
          organizationId,
        });

        res.json(summary);
      } catch (error: any) {
        console.error("Failed to fetch athlete wellness summary:", error);
        res.status(500).json(createErrorResponse("Failed to fetch athlete wellness summary", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/analytics/trends
   * Get wellness trends for organization
   * Access: Coach, Org Admin
   */
  app.get(
    "/api/organizations/:organizationId/wellness/analytics/trends",
    analyticsLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;
        const { startDate, endDate, questionIds } = req.query;

        if (!startDate || !endDate) {
          return res.status(400).json({
            message: "startDate and endDate are required",
          });
        }

        // Validate dates
        const validatedStartDate = validateDateString(startDate as string, 'startDate');
        const validatedEndDate = validateDateString(endDate as string, 'endDate');

        // Validate date range (max 365 days)
        validateDateRange(validatedStartDate, validatedEndDate, 365);

        // Validate and sanitize question IDs (prevents SQL injection)
        const questionIdArray = validateQuestionIds(questionIds as string | undefined, 50);

        const trends = await storage.getWellnessTrends(organizationId, {
          startDate: validatedStartDate,
          endDate: validatedEndDate,
          questionIds: questionIdArray,
        });

        res.json(trends);
      } catch (error: any) {
        console.error("Failed to fetch wellness trends:", error);
        res.status(500).json(createErrorResponse("Failed to fetch wellness trends", error));
      }
    }
  );

  /**
   * GET /api/organizations/:organizationId/wellness/dashboard
   * Get team wellness dashboard data with status calculations
   * Access: Coach, Org Admin
   */
  app.get(
    "/api/organizations/:organizationId/wellness/dashboard",
    highVolumeLimiter,
    requireAuth,
    requireOrganizationAccess("coach"),
    requireWellnessEnabled,
    async (req: Request, res: Response) => {
      try {
        const { organizationId } = req.params;

        // Validate date parameter
        const date = validateDateString(req.query.date as string | undefined, 'date');

        const teamIdsParam = req.query.teamIds as string | undefined;
        const teamIds = teamIdsParam ? teamIdsParam.split(',').map(id => id.trim()) : undefined;

        // Fetch teams
        let teams = await storage.getTeams(organizationId);
        if (teamIds && teamIds.length > 0) {
          teams = teams.filter(t => teamIds.includes(t.id));
        }

        // PERFORMANCE OPTIMIZATION: Batch fetch all data upfront (reduces N+1 queries)
        // Before: 5-15 queries per team (40-60+ total for 5 teams)
        // After: 4 queries total for all teams

        // Query 1: Batch fetch all team rosters for the organization
        const allRosters = await storage.getTeamRostersBatch(organizationId);
        const rostersByTeam = new Map<string, typeof allRosters>();
        for (const roster of allRosters) {
          if (!rostersByTeam.has(roster.teamId)) {
            rostersByTeam.set(roster.teamId, []);
          }
          rostersByTeam.get(roster.teamId)!.push(roster);
        }

        // Query 2: Batch fetch responses for both current and previous dates
        const previousDate = new Date(date);
        previousDate.setDate(previousDate.getDate() - 1);
        const previousDateStr = previousDate.toISOString().split('T')[0];

        const allResponses = await storage.getWellnessResponsesByOrganization(organizationId, {
          startDate: previousDateStr,
          endDate: date,
        });

        // Group responses by date for easy filtering
        const currentDateResponses = allResponses.filter(r => r.date === date);
        const previousDateResponses = allResponses.filter(r => r.date === previousDateStr);

        // Query 3: the selected date's superseded (edited) entries, shown to the coach but never scored or counted
        const supersededResponses = await storage.getSupersededResponses(organizationId, date);
        const supersededByUser = new Map<string, typeof supersededResponses>();
        for (const r of supersededResponses) {
          if (!supersededByUser.has(r.userId)) supersededByUser.set(r.userId, []);
          supersededByUser.get(r.userId)!.push(r);
        }

        // Query 4: Batch fetch all unique templates
        const uniqueTemplateIds = [...new Set([...allResponses, ...supersededResponses].map(r => r.templateId))];
        const templates = await storage.getWellnessTemplatesBatch(uniqueTemplateIds);
        const templateMap = new Map(templates.map(t => [t.id, t]));

        // Query 5: each athlete's latest live entry, for freshness ("last entry N days ago")
        const latestSubmissions = await storage.getLatestLiveSubmissions(organizationId);
        const latestByUser = new Map(latestSubmissions.map(s => [s.userId, s]));

        // Log warning if any templates are missing
        const missingTemplates = uniqueTemplateIds.filter(id => !templateMap.has(id));
        if (missingTemplates.length > 0) {
          console.warn(`Dashboard: Missing templates [${missingTemplates.join(', ')}] - filtering out responses`);
        }

        // Now process each team using in-memory data (fast)
        const dashboardData = [];

        for (const team of teams) {
          // Get team roster from batched data
          const teamRoster = rostersByTeam.get(team.id) || [];
          let athleteIds = teamRoster.map(r => r.userId);

          if (athleteIds.length === 0) {
            // Skip teams with no athletes
            continue;
          }

          // Limit athlete count to prevent memory exhaustion (Issue #4)
          if (athleteIds.length > WELLNESS_CONSTANTS.MAX_ATHLETES_PER_TEAM) {
            console.warn(`Team ${team.id} has ${athleteIds.length} athletes, limiting to ${WELLNESS_CONSTANTS.MAX_ATHLETES_PER_TEAM}`);
            athleteIds = limitArraySize(athleteIds, WELLNESS_CONSTANTS.MAX_ATHLETES_PER_TEAM, `Team ${team.id} athletes`);
          }

          // Filter responses for this team's athletes (in-memory operation)
          const teamResponses = currentDateResponses.filter(r => athleteIds.includes(r.userId));

          // Calculate athlete statuses
          const athleteStatuses = athleteIds.map(athleteId => {
            const athleteResponse = teamResponses.find(r => r.userId === athleteId);
            if (!athleteResponse) {
              return null;
            }

            const template = templateMap.get(athleteResponse.templateId);
            if (!template) {
              return null;
            }

            // Validate template config using type guard (replaces unsafe any cast)
            const validatedTemplate = validateTemplate(template);
            if (!validatedTemplate) {
              console.error(`Invalid template config for athlete ${athleteId}, template ${template.id}`);
              return null;
            }

            // Cast response to expected type
            const typedResponse = athleteResponse as WellnessResponse;
            const status = calculateAthleteStatus(typedResponse, validatedTemplate);
            return {
              id: athleteId,
              name: athleteResponse.userFullName,
              status: status.status,
              score: status.score,
              injuries: status.injuries,
              lastSubmission: athleteResponse.submittedAt,
              // Never dropped: a deleted or invalid template still shows the stored answers and pain
              earlierEntries: (supersededByUser.get(athleteId) ?? []).map(earlier => {
                const earlierTemplate = templateMap.get(earlier.templateId);
                const validated = earlierTemplate ? validateTemplate(earlierTemplate) : null;
                return summarizeEarlierEntry(earlier as WellnessResponse, validated ?? undefined);
              }),
            };
          }).filter((a): a is NonNullable<typeof a> => a !== null);

          // Count by status
          const redCount = athleteStatuses.filter(a => a.status === 'red').length;
          const yellowCount = athleteStatuses.filter(a => a.status === 'yellow').length;
          const greenCount = athleteStatuses.filter(a => a.status === 'green').length;

          // Calculate team status based on average of athlete scores
          let teamStatus: 'red' | 'yellow' | 'green' = 'green';
          let teamAverageScore: number | null = null;
          let scaleMax = 10; // Default scale max

          const athleteScores = athleteStatuses
            .map(a => a.score)
            .filter((s): s is number => s !== null);

          if (athleteScores.length > 0) {
            teamAverageScore = athleteScores.reduce((sum, score) => sum + score, 0) / athleteScores.length;

            // Get first template's status config to determine team status
            const firstTemplate = templateMap.values().next().value;
            const validatedFirstTemplate = firstTemplate ? validateTemplate(firstTemplate) : null;
            if (validatedFirstTemplate && hasValidStatusConfig(validatedFirstTemplate)) {
              const config = getStatusConfig(validatedFirstTemplate);

              if (config) {
                // Extract scaleMax from template's scale questions
                const scaleQuestions = validatedFirstTemplate.config.questions.filter(q => q.type === 'scale');
                if (scaleQuestions.length > 0) {
                  const firstScale = scaleQuestions[0];
                  if ('scaleMax' in firstScale) {
                    const calculationMethod = config.calculationMethod || 'average';
                    if (calculationMethod === 'sum') {
                      // For sum method, max is scaleMax * number of questions
                      scaleMax = firstScale.scaleMax * scaleQuestions.length;
                    } else {
                      // For average method, use single question's scaleMax
                      scaleMax = firstScale.scaleMax;
                    }
                  }
                }
              }

              if (config) {
                const scaleOrientation = config.scaleOrientation;

                if (scaleOrientation === 'higher_is_better') {
                  // Higher scores are better
                  if (teamAverageScore <= config.redThreshold) {
                    teamStatus = 'red';
                  } else if (teamAverageScore <= config.yellowThreshold) {
                    teamStatus = 'yellow';
                  } else {
                    teamStatus = 'green';
                  }
                } else {
                  // Lower scores are better
                  if (teamAverageScore >= config.redThreshold) {
                    teamStatus = 'red';
                  } else if (teamAverageScore >= config.yellowThreshold) {
                    teamStatus = 'yellow';
                  } else {
                    teamStatus = 'green';
                  }
                }
              }
            }
          }

          // Calculate completion rate
          const completionRate = athleteIds.length > 0
            ? Math.round((athleteStatuses.length / athleteIds.length) * 100)
            : 0;

          // Get common injuries
          const commonInjuries = getCommonInjuries(athleteStatuses);

          // Calculate trend (compare to previous day) - using batched data
          const teamPreviousResponses = previousDateResponses.filter(r => athleteIds.includes(r.userId));

          const currentScores = athleteStatuses
            .map(a => a.score)
            .filter((s): s is number => s !== null);

          const previousScores = teamPreviousResponses.map(r => {
            const template = templateMap.get(r.templateId);
            if (!template) return null;

            // Validate template using type guard (replaces unsafe any cast)
            const validatedTemplate = validateTemplate(template);
            if (!validatedTemplate) {
              return null;
            }

            const typedResponse = r as WellnessResponse;
            const status = calculateAthleteStatus(typedResponse, validatedTemplate);
            return status.score;
          }).filter((s): s is number => s !== null);

          let trend = calculateTrend(currentScores, previousScores);

          // 'up' means improving, so a rising score on a lower_is_better scale is 'down'
          const trendTemplate = templateMap.get(teamResponses[0]?.templateId);
          const validatedTrendTemplate = trendTemplate ? validateTemplate(trendTemplate) : null;
          if (
            validatedTrendTemplate &&
            hasValidStatusConfig(validatedTrendTemplate) &&
            getStatusConfig(validatedTrendTemplate)?.scaleOrientation === 'lower_is_better'
          ) {
            if (trend === 'up') trend = 'down';
            else if (trend === 'down') trend = 'up';
          }

          // Calculate template aggregates (per-template wellness averages)
          // Group current responses by templateId
          const responsesByTemplate = new Map<string, typeof teamResponses>();
          for (const response of teamResponses) {
            if (!responsesByTemplate.has(response.templateId)) {
              responsesByTemplate.set(response.templateId, []);
            }
            responsesByTemplate.get(response.templateId)!.push(response);
          }

          // Group previous responses by templateId for trend calculation
          const previousResponsesByTemplate = new Map<string, typeof teamPreviousResponses>();
          for (const response of teamPreviousResponses) {
            if (!previousResponsesByTemplate.has(response.templateId)) {
              previousResponsesByTemplate.set(response.templateId, []);
            }
            previousResponsesByTemplate.get(response.templateId)!.push(response);
          }

          // Build template aggregates
          const templateAggregates: {
            templateId: string;
            templateName: string;
            averageScore: number | null;
            scaleMax: number;
            responseCount: number;
            trend: 'up' | 'down' | 'stable';
            status: 'red' | 'yellow' | 'green';
          }[] = [];

          for (const [templateId, responses] of responsesByTemplate.entries()) {
            const template = templateMap.get(templateId);
            if (!template) continue;

            const validatedTemplate = validateTemplate(template);
            if (!validatedTemplate) continue;

            // Calculate average score for this template
            const scores = responses.map(r => {
              const typedResponse = r as WellnessResponse;
              const status = calculateAthleteStatus(typedResponse, validatedTemplate);
              return status.score;
            }).filter((s): s is number => s !== null);

            const averageScore = scores.length > 0
              ? scores.reduce((sum, score) => sum + score, 0) / scores.length
              : null;

            // Determine scaleMax from template config
            let templateScaleMax = 10; // Default
            if (hasValidStatusConfig(validatedTemplate)) {
              const config = getStatusConfig(validatedTemplate);
              if (config) {
                const scaleQuestions = validatedTemplate.config.questions.filter(q => q.type === 'scale');
                if (scaleQuestions.length > 0) {
                  const firstScale = scaleQuestions[0];
                  if ('scaleMax' in firstScale) {
                    const calculationMethod = config.calculationMethod || 'average';
                    if (calculationMethod === 'sum') {
                      // For sum method, max is scaleMax * number of questions
                      templateScaleMax = firstScale.scaleMax * scaleQuestions.length;
                    } else {
                      // For average method, use single question's scaleMax
                      templateScaleMax = firstScale.scaleMax;
                    }
                  }
                }
              }
            }

            // Calculate trend for this template
            const previousTemplateResponses = previousResponsesByTemplate.get(templateId) || [];
            const previousTemplateScores = previousTemplateResponses.map(r => {
              const template = templateMap.get(r.templateId);
              if (!template) return null;
              const validatedTemplate = validateTemplate(template);
              if (!validatedTemplate) return null;
              const typedResponse = r as WellnessResponse;
              const status = calculateAthleteStatus(typedResponse, validatedTemplate);
              return status.score;
            }).filter((s): s is number => s !== null);

            let templateTrend = calculateTrend(scores, previousTemplateScores);

            // Invert trend for lower_is_better scales (increase in score = worse performance = 'down' trend)
            if (hasValidStatusConfig(validatedTemplate)) {
              const config = getStatusConfig(validatedTemplate);
              if (config && config.scaleOrientation === 'lower_is_better') {
                if (templateTrend === 'up') templateTrend = 'down';
                else if (templateTrend === 'down') templateTrend = 'up';
                // 'stable' remains 'stable'
              }
            }

            // Calculate status based on template thresholds
            let templateStatus: 'red' | 'yellow' | 'green' = 'green';
            if (averageScore !== null && hasValidStatusConfig(validatedTemplate)) {
              const config = getStatusConfig(validatedTemplate);
              if (config) {
                const scaleOrientation = config.scaleOrientation;
                if (scaleOrientation === 'higher_is_better') {
                  // Higher scores are better
                  if (averageScore <= config.redThreshold) {
                    templateStatus = 'red';
                  } else if (averageScore <= config.yellowThreshold) {
                    templateStatus = 'yellow';
                  } else {
                    templateStatus = 'green';
                  }
                } else {
                  // Lower scores are better (e.g., fatigue/stress scales)
                  if (averageScore >= config.redThreshold) {
                    templateStatus = 'red';
                  } else if (averageScore >= config.yellowThreshold) {
                    templateStatus = 'yellow';
                  } else {
                    templateStatus = 'green';
                  }
                }
              }
            }

            templateAggregates.push({
              templateId,
              templateName: template.name,
              averageScore,
              scaleMax: templateScaleMax,
              responseCount: responses.length,
              trend: templateTrend,
              status: templateStatus,
            });
          }

          dashboardData.push({
            teamId: team.id,
            teamName: team.name,
            teamStatus,
            teamAverageScore,
            scaleMax,
            redCount,
            yellowCount,
            greenCount,
            totalAthletes: athleteIds.length,
            completionRate,
            trend,
            commonInjuries,
            athletes: athleteStatuses,
            templateAggregates,
            // Every roster athlete, including those with no entry on the selected date
            lastEntries: athleteIds.map(userId => {
              const latest = latestByUser.get(userId);
              return {
                userId,
                name: teamRoster.find(r => r.userId === userId)?.userFullName ?? null,
                lastSubmittedAt: latest?.submittedAt ?? null,
                lastDate: latest?.date ?? null,
              };
            }),
          });
        }

        res.json(dashboardData);
      } catch (error: any) {
        console.error("Dashboard API error:", error);
        res.status(500).json(createErrorResponse("Failed to fetch dashboard data", error));
      }
    }
  );
}
