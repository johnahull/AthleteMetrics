/**
 * Authentication routes
 */

import { resolveGateDecision } from '../middleware/profile-completion-gate';
import type { Express, Request, Response, NextFunction } from "express";
import { AuthService } from "../services/auth-service";
import { coppaService } from "../services/coppa-service";
import { requireAuth, requireSiteAdmin } from "../middleware";
import { verifyLiveSession } from "../auth/live-session";
import { shouldSkipRateLimiting } from "../utils/rate-limit-utils";
import { createAuthRateLimiters } from "../middleware/auth-rate-limiters";
import { COPPA_ACTIONS, COPPA_LOGIN_BLOCKED_STATUSES } from "@shared/coppa-utils";
import { storage } from "../storage";
import { generateParentEmailToken } from "../services/coppa-email-token-store";
import { regenerateSession, saveSession } from "../lib/session-helpers";
import { PasswordResetService } from "../auth/password-reset";
// Session types are loaded globally

const authService = new AuthService();

export interface AuthRoutesOptions {
  /** Tests inject `() => false` to exercise the real limiters; production uses the localhost/test-env bypass. */
  skipRateLimit?: (req: Request) => boolean;
}

export function registerAuthRoutes(app: Express, options: AuthRoutesOptions = {}) {
  // Login counts only failed attempts; forgot-password and the two token endpoints each have their own bucket
  const { loginLimiter, forgotPasswordLimiter, resetTokenLimiter } = createAuthRateLimiters({
    skip: options.skipRateLimit ?? ((req) => shouldSkipRateLimiting(req, 'auth')),
  });

  /**
   * User login
   */
  app.post("/api/auth/login", loginLimiter, async (req, res) => {
    try {
      const { username, password, mfaToken } = req.body;

      const result = await authService.login({
        username,
        password,
        mfaToken,
        ipAddress: req.ip || '0.0.0.0',
        userAgent: req.get('User-Agent'),
      });

      if (!result.success) {
        // MFA challenge: not an error — the client should prompt for a code.
        if (result.requiresMFA) {
          return res.status(200).json({ requiresMFA: true, message: "Enter your authentication code" });
        }
        // Locked account: 423 Locked so the client can show a distinct message.
        if (result.accountLocked) {
          return res.status(423).json({
            message: result.error,
            accountLocked: true,
            lockUntil: result.lockUntil,
          });
        }
        return res.status(401).json({ message: result.error });
      }

      const user = result.user!;

      // COPPA check: block login for under-13 athletes without parental consent.
      // IMPORTANT: This check runs AFTER password validation to prevent leaking
      // whether an account exists via different error codes on wrong passwords.
      if ((COPPA_LOGIN_BLOCKED_STATUSES as readonly string[]).includes(user.coppaStatus)) {
        const codeMap: Record<string, string> = {
          pending_consent: 'coppa_pending_consent',
          needs_parent_email: 'coppa_needs_parent_email',
          consent_revoked: 'coppa_consent_revoked',
        };

        // Write audit log for blocked login (fire-and-forget — never fails the request)
        const auditAction = user.coppaStatus === 'consent_revoked'
          ? COPPA_ACTIONS.LOGIN_BLOCKED_REVOKED
          : COPPA_ACTIONS.LOGIN_BLOCKED_PENDING;
        coppaService.writeCoppaAudit({
          action: auditAction,
          athleteUserId: user.id,
          ip: req.ip,
          userAgent: req.get('User-Agent'),
        }).catch((err) => {
          console.error('[COPPA] Failed to write login block audit log:', err);
        });

        // For needs_parent_email, generate an opaque token so the frontend can
        // redirect without putting the username in the URL (prevents minor enumeration).
        const parentEmailToken = user.coppaStatus === 'needs_parent_email'
          ? generateParentEmailToken(user.id)
          : undefined;

        return res.status(403).json({
          code: codeMap[user.coppaStatus],
          coppaStatus: user.coppaStatus,
          message: "Account access requires parental consent.",
          ...(parentEmailToken && { parentEmailToken }),
        });
      }

      // Determine user's actual role and organization context
      const roleContext = await authService.determineUserRoleAndContext(user);

      // Regenerate the session before storing the authenticated user to prevent
      // session fixation (mirrors the OAuth and invitation-acceptance flows).
      await regenerateSession(req);

      // Set session
      req.session.user = {
        id: user.id,
        username: user.username,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.emails?.[0] || user.username + '@temp.local',
        role: roleContext.role,
        isSiteAdmin: user.isSiteAdmin === true,
        primaryOrganizationId: roleContext.primaryOrganizationId,
        athleteId: roleContext.role === 'athlete' ? user.id : undefined,
        emailVerified: user.isEmailVerified === true,
      };

      // Get user organizations for context
      const organizations = await authService.getUserOrganizations(user.id);

      // Determine redirect URL based on role
      let redirectUrl = '/dashboard';
      if (user.isSiteAdmin) {
        redirectUrl = '/admin';
      } else if (roleContext.role === 'athlete') {
        redirectUrl = '/my-dashboard';
      } else if (roleContext.role === 'parent') {
        redirectUrl = '/parent-dashboard';
      }
      // org_admin, coach, and others default to /dashboard

      // Persist the regenerated session before responding so the Set-Cookie is
      // written before the body (avoids a race with the client's next request).
      const { missing } = await resolveGateDecision(req);
      await saveSession(req);

      res.json({
        user: { ...req.session.user, missingProfileFields: missing, hasLinkedChildren: await storage.isParentAccount(user.id) },
        organizations,
        redirectUrl
      });
    } catch (error) {
      console.error("Login error:", error);
      res.status(500).json({ message: "Login failed" });
    }
  });

  /**
   * Get current user
   */
  app.get("/api/auth/me", async (req, res, next) => {
    let live: boolean;
    try {
      live = await verifyLiveSession(req);
    } catch (error) {
      return next(error);
    }
    if (req.session?.user && live) {
      // The gate skips this path, so resolve the profile state here.
      let decision: Awaited<ReturnType<typeof resolveGateDecision>>;
      try {
        decision = req.session.isImpersonating ? { missing: [] } : await resolveGateDecision(req);
      } catch (error) {
        console.error("Error resolving profile status:", error);
        return res.status(500).json({ message: "Failed to load user" });
      }
      if (decision.coppaBlock) {
        return res.status(403).json({
          code: decision.coppaBlock.code,
          coppaStatus: decision.coppaBlock.coppaStatus,
          message: "Account access requires parental consent.",
        });
      }
      res.json({
        user: {
          ...req.session.user,
          missingProfileFields: decision.missing,
          hasLinkedChildren: await storage.isParentAccount(req.session.user.id),
        },
        impersonating: req.session.isImpersonating ? {
          userId: req.session.user!.id,
          username: req.session.user!.username,
          startedAt: req.session.impersonationStartTime,
          startedBy: req.session.originalUser?.id
        } : null
      });
    } else {
      res.status(401).json({ message: "Not authenticated" });
    }
  });

  /**
   * Get user organizations
   */
  app.get("/api/auth/me/organizations", async (req, res) => {
    try {
      if (!req.session.user || !(await verifyLiveSession(req))) {
        return res.status(401).json({ message: "Not authenticated" });
      }

      const rawOrganizations = await authService.getUserOrganizations(req.session.user.id);

      // Transform to match frontend UserOrganization interface
      // Backend returns: { organizationId, role, organization: { id, name, ... } }
      // Frontend expects: { organizationId, organizationName, role, createdAt }
      // Filter out deleted organizations (where organization or organization.name is null)
      const organizations = rawOrganizations
        .filter((org) => org.organization && org.organization.name) // Exclude deleted orgs
        .map((org) => {
          // Runtime assertion for type safety - should never fail due to filter above
          if (!org.organization?.name) {
            throw new Error(`Organization data incomplete for ID ${org.organizationId}`);
          }
          return {
            organizationId: org.organizationId,
            organizationName: org.organization.name,
            role: org.role,
            wellnessEnabled: org.organization.wellnessEnabled,
            createdAt: org.createdAt,
          };
        });

      res.json(organizations);
    } catch (error) {
      console.error("Get organizations error:", error);
      res.status(500).json({ message: "Failed to fetch organizations" });
    }
  });

  /**
   * User logout
   */
  app.post("/api/auth/logout", (req, res) => {
    req.session.destroy((err) => {
      if (err) {
        console.error("Logout error:", err);
        return res.status(500).json({ message: "Logout failed" });
      }
      res.clearCookie('connect.sid');
      res.json({ message: "Logged out successfully" });
    });
  });

  /**
   * Start impersonation (site admin only)
   */
  app.post("/api/admin/impersonate/:userId", requireSiteAdmin, async (req, res) => {
    try {
      if (!req.session.user) {
        return res.status(401).json({ message: "Not authenticated" });
      }

      const targetUserId = req.params.userId;

      // Block impersonation of minors without parental consent — accessing
      // a child's data before the parent has consented is a COPPA violation
      // regardless of admin privilege level.
      const targetCheck = await storage.getUser(targetUserId);
      if (!targetCheck) {
        return res.status(404).json({ message: "Target user not found" });
      }
      if ((COPPA_LOGIN_BLOCKED_STATUSES as readonly string[]).includes(targetCheck.coppaStatus ?? '')) {
        return res.status(403).json({
          message: "Cannot impersonate this account: parental consent has not been granted.",
          code: "coppa_impersonation_blocked",
        });
      }

      const targetUser = await authService.startImpersonation(req.session.user.id, targetUserId);

      // Determine target user's actual role and organization context
      const targetRoleContext = await authService.determineUserRoleAndContext(targetUser);

      // Store original user for stopping impersonation
      if (!req.session.originalUser) {
        req.session.originalUser = req.session.user;
      }

      // Set impersonated user as current session user
      req.session.user = {
        id: targetUser.id,
        username: targetUser.username,
        firstName: targetUser.firstName,
        lastName: targetUser.lastName,
        email: targetUser.emails?.[0] || targetUser.username + '@temp.local',
        role: targetRoleContext.role,
        isSiteAdmin: targetUser.isSiteAdmin === true,
        primaryOrganizationId: targetRoleContext.primaryOrganizationId,
        athleteId: targetRoleContext.role === 'athlete' ? targetUser.id : undefined,
        emailVerified: targetUser.isEmailVerified === true,
      };

      req.session.isImpersonating = true;
      req.session.impersonationStartTime = new Date().toISOString();

      // Get user organizations for context
      const organizations = await authService.getUserOrganizations(targetUser.id);

      res.json({
        user: req.session.user,
        organizations,
        impersonating: req.session.isImpersonating ? {
          userId: targetUser.id,
          username: targetUser.username,
          startedAt: new Date().toISOString(),
          startedBy: req.session.originalUser!.id
        } : null
      });
    } catch (error) {
      console.error("Impersonation error:", error);
      const message = error instanceof Error ? error.message : "Impersonation failed";
      res.status(error instanceof Error && error.message.includes("Unauthorized") ? 403 : 500)
         .json({ message });
    }
  });

  /**
   * Stop impersonation
   */
  // Not requireAuth: only the admin's own row is re-checked here, so stop still works when it is the first request
  // after the impersonated user was deactivated or deleted. Any other request first ends the whole session, and
  // the admin signs in again.
  const requireLiveAdminSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      if (req.session?.user && !(await verifyLiveSession(req, { checkImpersonatedUser: false }))) {
        return res.status(401).json({ message: "Not authenticated" });
      }
      next();
    } catch (error) {
      next(error);
    }
  };

  app.post("/api/admin/stop-impersonation", requireLiveAdminSession, (req, res) => {
    try {
      if (!req.session.user || !req.session.originalUser) {
        return res.status(401).json({ message: "Not impersonating any user" });
      }

      // Restore original user
      req.session.user = req.session.originalUser;
      delete req.session.originalUser;
      req.session.isImpersonating = false;
      delete req.session.impersonationStartTime;

      res.json({
        user: req.session.user,
        message: "Impersonation stopped successfully"
      });
    } catch (error) {
      console.error("Stop impersonation error:", error);
      res.status(500).json({ message: "Failed to stop impersonation" });
    }
  });

  /**
   * Get impersonation status
   */
  app.get("/api/admin/impersonation-status", requireAuth, (req, res) => {
    if (!req.session.user) {
      return res.status(401).json({ message: "Not authenticated" });
    }

    res.json({
      isImpersonating: !!req.session.isImpersonating,
      impersonating: req.session.isImpersonating ? {
        userId: req.session.user!.id,
        username: req.session.user!.username,
        startedAt: req.session.impersonationStartTime,
        startedBy: req.session.originalUser?.id
      } : null,
      originalUser: req.session.originalUser || null,
      targetUser: req.session.isImpersonating ? req.session.user : null
    });
  });

  // ---- Password reset (pre-authentication) ----
  // Mounted at /api/auth/* to match the web client. CSRF is skipped for these
  // unauthenticated requests. Responses never reveal whether an account exists.

  app.post("/api/auth/forgot-password", forgotPasswordLimiter, async (req, res) => {
    try {
      const { email } = req.body;
      if (!email || typeof email !== 'string') {
        return res.status(400).json({ success: false, message: "Email is required" });
      }
      const ipAddress = req.ip || '0.0.0.0';
      const result = await PasswordResetService.requestPasswordReset(email, ipAddress, req.get('User-Agent'));
      return res.status(200).json(result);
    } catch (error) {
      console.error("Forgot-password error:", error);
      return res.status(500).json({ success: false, message: "Failed to process request" });
    }
  });

  app.post("/api/auth/validate-reset-token", resetTokenLimiter, async (req, res) => {
    try {
      const { token } = req.body;
      if (!token || typeof token !== 'string') {
        return res.status(400).json({ valid: false, message: "Token is required" });
      }
      const validation = await PasswordResetService.validateResetToken(token);
      return res.status(200).json(validation);
    } catch (error) {
      console.error("Validate-reset-token error:", error);
      return res.status(500).json({ valid: false, message: "Failed to validate token" });
    }
  });

  app.post("/api/auth/reset-password", resetTokenLimiter, async (req, res) => {
    try {
      const { token, newPassword } = req.body;
      if (!token || !newPassword) {
        return res.status(400).json({ success: false, message: "Token and new password are required" });
      }
      const ipAddress = req.ip || '0.0.0.0';
      const result = await PasswordResetService.resetPassword(token, newPassword, ipAddress, req.get('User-Agent'));
      return res.status(200).json(result);
    } catch (error) {
      console.error("Reset-password error:", error);
      return res.status(500).json({ success: false, message: "Failed to reset password" });
    }
  });
}