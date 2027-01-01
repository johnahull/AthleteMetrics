/**
 * COPPA Data Export Routes
 *
 * Endpoints for the data export right (COPPA §312.6(a)(2)).
 * Parents can request and download a full export of their child's data.
 *
 * Endpoints:
 *   POST /api/coppa/data-export/request   — Initiate export (token-gated or auth)
 *   GET  /api/coppa/data-export/download/:downloadToken — One-time download
 */

import type { Express } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth } from '../middleware';
import { coppaExportService } from '../services/coppa-export-service';
import { shouldSkipRateLimiting } from '../utils/rate-limit-utils';
import { isOrgAdminOfMember } from '../helpers/org-access';
import { linkedChildAmong } from '../permissions/parent-middleware';
import { verifyLiveSession } from '../auth/live-session';

// Rate limiter for export request endpoint (strict — prevents export enumeration)
const exportRequestLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 10,
  message: { message: 'Too many export requests, please try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, 'auth'),
});

// Rate limiter for download endpoint (permissive — token itself is the gate)
const exportDownloadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  message: { message: 'Too many download requests, please try again later.' },
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: (req) => shouldSkipRateLimiting(req, 'auth'),
});

/**
 * Auth-gated request body schema.
 * When the caller is authenticated (site_admin or org_admin), they provide athleteUserId.
 */
const authExportRequestSchema = z.object({
  athleteUserId: z.string().min(1, 'athleteUserId is required'),
  // Site admins only: the accounts of the athlete, after a 409 that named them
  accountIds: z.array(z.string().min(1)).optional(),
});

/**
 * Token-gated (public) request body schema.
 * Parents supply their consentId + email to prove ownership without logging in.
 */
const tokenGatedExportRequestSchema = z.object({
  consentId: z.string().min(1, 'consentId is required'),
  parentEmail: z.string().email('parentEmail must be a valid email'),
});

export function registerCoppaExportRoutes(app: Express) {
  /**
   * POST /api/coppa/data-export/request
   *
   * Two access modes:
   *
   * 1. Authenticated (site_admin, org_admin or linked parent):
   *    Body: { athleteUserId, accountIds? }
   *    An org admin can ask, but the link goes to the verified address of a parent (409 if there is none)
   *
   * 2. Token-gated (parent, unauthenticated):
   *    Body: { consentId, parentEmail }
   *    Verifies consentId belongs to parentEmail (confirmed consent required)
   */
  app.post('/api/coppa/data-export/request', exportRequestLimiter, async (req, res) => {
    try {
      // A session the live check rejects (deactivated, deleted, password changed) counts as anonymous
      const isAuthenticated = !!req.session.user && await verifyLiveSession(req);

      if (isAuthenticated) {
        // ---- Authenticated path ----
        const actor = req.session.user!;

        const bodyResult = authExportRequestSchema.safeParse(req.body);
        if (!bodyResult.success) {
          return res.status(400).json({
            message: 'Invalid request body',
            errors: bodyResult.error.issues,
          });
        }

        const { athleteUserId, accountIds } = bodyResult.data;
        // Authenticated actors cannot redirect the download-ready notification
        // (a one-time link to the athlete's full data export) to an arbitrary
        // address — always use the session's own email, ignoring the body.
        // For an org admin the service sends it to a parent instead.
        const requestedByEmail = actor.email;

        // Authorization: site_admin can request for any athlete.
        // parent must have an active link to the athlete (covers 13-17 minors with no consent record).
        // org_admin must share an organization with the athlete.
        if (!actor.isSiteAdmin) {
          // Checked by link, not by session role: a parent may also be a coach or athlete
          if (await linkedChildAmong(actor, [athleteUserId])) {
            // Authorized as the athlete's parent
          } else if (actor.role === 'org_admin') {
            // org_admin must share an organization with the athlete
            if (!(await isOrgAdminOfMember(actor.id, athleteUserId))) {
              return res.status(403).json({ message: 'Insufficient permissions' });
            }
          } else {
            return res.status(403).json({ message: 'Insufficient permissions' });
          }
        }

        const result = await coppaExportService.requestExport({
          athleteUserId,
          requestedByEmail,
          ip: req.ip,
          userAgent: req.get('User-Agent'),
          actorUserId: actor.id,
          siteAdmin: actor.isSiteAdmin ? { accountIds } : undefined,
        });

        if (!result.success) {
          return res.status(result.statusCode ?? 500).json({ message: result.error || 'Failed to create export request' });
        }

        return res.json({ success: true, exportRequestId: result.exportRequestId, sentToParent: result.sentToParent });
      }

      // ---- Token-gated (public) path ----
      const bodyResult = tokenGatedExportRequestSchema.safeParse(req.body);
      if (!bodyResult.success) {
        return res.status(400).json({
          message: 'Invalid request body. Provide either (consentId + parentEmail) or authenticate as an admin.',
          errors: bodyResult.error.issues,
        });
      }

      const { consentId, parentEmail } = bodyResult.data;

      // Verify the parent owns this consent record
      const ownershipCheck = await coppaExportService.verifyConsentOwnership(consentId, parentEmail);
      if (!ownershipCheck.valid) {
        const statusCode = ownershipCheck.reason === 'not_found' ? 404 : 403;
        return res.status(statusCode).json({ message: ownershipCheck.error });
      }

      const result = await coppaExportService.requestExport({
        athleteUserId: ownershipCheck.athleteUserId!,
        requestedByEmail: parentEmail,
        consentId,
        ip: req.ip,
        userAgent: req.get('User-Agent'),
      });

      if (!result.success) {
        return res.status(result.statusCode ?? 500).json({ message: result.error || 'Failed to create export request' });
      }

      return res.json({ success: true, exportRequestId: result.exportRequestId, sentToParent: result.sentToParent });
    } catch (error) {
      console.error('[COPPA Export] POST /data-export/request error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });

  /**
   * GET /api/coppa/data-export/download/:downloadToken
   *
   * One-time download endpoint — the download token is the authorization.
   * Returns JSON export bundle. Token is invalidated (status → 'delivered') after first use.
   *
   * Status codes:
   *  200 - Export bundle returned, token consumed
   *  400 - Invalid token format
   *  403 - The person who asked no longer has access to the athlete
   *  404 - Token not found
   *  409 - The accounts of the athlete need a review first
   *  410 - Token already used or expired
   *  500 - Internal error
   */
  app.get('/api/coppa/data-export/download/:downloadToken', exportDownloadLimiter, async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const { downloadToken } = req.params;

      if (!downloadToken || typeof downloadToken !== 'string' || downloadToken.length !== 64 || !/^[0-9a-f]+$/i.test(downloadToken)) {
        return res.status(400).json({ message: 'Invalid token format' });
      }

      const result = await coppaExportService.downloadExport(downloadToken);

      if (!result.success) {
        return res.status(result.statusCode || 400).json({ message: result.error });
      }

      // Return the export bundle as JSON
      // Content-Disposition allows browsers to "Save As" the file
      res.setHeader('Content-Disposition', 'attachment; filename="athlete-data-export.json"');
      res.setHeader('Content-Type', 'application/json');
      return res.json(result.bundle);
    } catch (error) {
      console.error('[COPPA Export] GET /data-export/download/:downloadToken error:', error);
      res.status(500).json({ message: 'Internal server error' });
    }
  });
}
