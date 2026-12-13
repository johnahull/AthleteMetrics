/**
 * Personal API token routes (AM-FEAT-036)
 *
 * SECURITY MODEL:
 * - Only a coach / org admin of some active organization may create a token (a site admin who is not a coach may not),
 *   and creating one needs the account password again: a token bypasses MFA and the login lockout. Never while
 *   impersonating.
 * - The secret is returned once, by the create call; lists never carry the hash.
 * - Own tokens: list and revoke by the owner only (someone else's id is 404). Organization tokens: an org admin
 *   (or site admin) of that organization lists and revokes the tokens of its coaches and org admins. A token covers all
 *   of its owner's organizations, so revoking it there revokes it everywhere.
 */

import type { Express } from "express";
import rateLimit from "express-rate-limit";
import { z, ZodError } from "zod";
import { storage } from "../storage";
import { requireAuth, type AuthenticatedRequest } from "../middleware";
import { isPasswordPending, verifyUserPassword } from "../auth/pending-password";
import { emailService } from "../services/email-service";
import {
  createApiToken, ApiTokenPasswordChangedError, hasWriterMembership, listActiveTokensForUser, listOrganizationTokens, revokeApiToken, revokeOrganizationToken,
} from "../services/api-token-service";
import { getOrgRole } from "../permissions/measurement-helpers";
import { apiTokenCreateSchema } from "@shared/api-tokens";
import { isPlaceholderEmail } from "@shared/email-utils";

const NOT_FOUND = { message: "API token not found" };
const uuid = z.string().uuid();

// Password guesses: per user, on top of the general API limit
const createLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: (req) => (req as AuthenticatedRequest).session?.user?.id ?? "anonymous",
  message: { message: "Too many attempts, please try again later." },
  standardHeaders: "draft-7",
  legacyHeaders: false,
});

export function registerApiTokenRoutes(app: Express) {
  app.get("/api/api-tokens", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ tokens: await listActiveTokensForUser(req.session.user!.id) });
    } catch (error) {
      console.error("List API tokens error:", error);
      res.status(500).json({ message: "Failed to list API tokens" });
    }
  });

  app.post("/api/api-tokens", requireAuth, createLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.session.user!;
      if (req.session.isImpersonating) {
        return res.status(403).json({ message: "API tokens cannot be created while impersonating" });
      }
      const account = await storage.getUser(user.id);
      if (!account || account.isActive === false) {
        return res.status(403).json({ message: "Your account is not active" });
      }
      if (!(await hasWriterMembership(user.id))) {
        return res.status(403).json({ message: "Only coaches and organization admins can create API tokens" });
      }

      const input = apiTokenCreateSchema.parse(req.body);
      if (!account.password || (await isPasswordPending(account.password))) {
        return res.status(400).json({ message: "Set a password on your account before creating an API token" });
      }
      if (!(await verifyUserPassword(input.password, account.password))) {
        return res.status(403).json({ message: "Password is incorrect" });
      }

      const created = await createApiToken(user.id, input, account.password);
      const email = account.emails?.find((address) => !isPlaceholderEmail(address));
      if (email) {
        await emailService.sendApiTokenCreated(email, {
          tokenName: created.apiToken.name, scope: created.apiToken.scope, expiresAt: created.apiToken.expiresAt,
        }).catch((error: unknown) => console.error("API token notice email failed:", error));
      }
      res.status(201).json(created);
    } catch (error) {
      if (error instanceof ZodError) return res.status(400).json({ message: "Invalid input data", errors: error.issues });
      if (error instanceof ApiTokenPasswordChangedError) return res.status(409).json({ message: "Your password changed while the token was being created. Try again." });
      console.error("Create API token error:", error);
      res.status(500).json({ message: "Failed to create API token" });
    }
  });

  app.delete("/api/api-tokens/:id", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = uuid.safeParse(req.params.id);
      if (!id.success || !(await revokeApiToken(id.data, req.session.user!.id))) return res.status(404).json(NOT_FOUND);
      res.status(204).end();
    } catch (error) {
      console.error("Revoke API token error:", error);
      res.status(500).json({ message: "Failed to revoke API token" });
    }
  });

  /** The organization id when the caller is its org admin or a site admin, otherwise null (answered 403) */
  const orgAdminOf = async (req: AuthenticatedRequest): Promise<string | null> => {
    const organizationId = uuid.safeParse(req.params.organizationId);
    if (!organizationId.success) return null;
    const role = await getOrgRole(req.session.user!, organizationId.data);
    return role === "org_admin" || role === "site_admin" ? organizationId.data : null;
  };

  app.get("/api/organizations/:organizationId/api-tokens", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const organizationId = await orgAdminOf(req);
      if (!uuid.safeParse(req.params.organizationId).success) return res.status(400).json({ message: "Invalid organization id" });
      if (!organizationId) return res.status(403).json({ message: "Organization admin access required" });
      res.json({ tokens: await listOrganizationTokens(organizationId) });
    } catch (error) {
      console.error("List organization API tokens error:", error);
      res.status(500).json({ message: "Failed to list API tokens" });
    }
  });

  app.delete("/api/organizations/:organizationId/api-tokens/:id", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const organizationId = await orgAdminOf(req);
      if (!uuid.safeParse(req.params.organizationId).success) return res.status(400).json({ message: "Invalid organization id" });
      if (!organizationId) return res.status(403).json({ message: "Organization admin access required" });
      const id = uuid.safeParse(req.params.id);
      if (!id.success || !(await revokeOrganizationToken(organizationId, id.data))) return res.status(404).json(NOT_FOUND);
      res.status(204).end();
    } catch (error) {
      console.error("Revoke organization API token error:", error);
      res.status(500).json({ message: "Failed to revoke API token" });
    }
  });
}
