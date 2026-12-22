/**
 * Organization session settings (AM-FEAT-038)
 *
 * SECURITY MODEL: only an org admin of the organization in the URL (getOrgRole, never session.user.role) or a site
 * admin may read or write; everyone else gets 404. These routes stay reachable while Sessions is off, because this is
 * where it is switched on.
 */

import type { Express, Response } from "express";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../storage";
import { requireAuth, type AuthenticatedRequest } from "../middleware";
import { getPgErrorCode, PG_UNIQUE_VIOLATION } from "../lib/pg-error";
import { hasOrgRole } from "../permissions/measurement-helpers";
import { sessionSettings, type SessionSettings } from "@shared/schema";
import {
  DEFAULT_SESSION_SETTINGS, publishWaiverVersionSchema, sessionSettingsSchema,
  type SessionSettingsInput, type SessionSettingsView,
} from "@shared/session-settings";

const uuid = z.string().uuid();
const FIELDS = Object.keys(DEFAULT_SESSION_SETTINGS) as Array<keyof SessionSettingsInput>;

function toView(row: SessionSettings | undefined): SessionSettingsView {
  if (!row) return { ...DEFAULT_SESSION_SETTINGS, waiverCurrentVersion: 1, waiverOldestAcceptedVersion: 1 };
  const { organizationId, createdAt, updatedAt, ...view } = row;
  return view;
}

async function loadSettings(organizationId: string): Promise<SessionSettingsView> {
  const [row] = await db.select().from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId));
  return toView(row);
}

/** The organization id from the URL when the caller may manage it; otherwise answers 404 */
async function managedOrganizationId(req: AuthenticatedRequest, res: Response): Promise<string | undefined> {
  const id = uuid.safeParse(req.params.id);
  if (id.success && (await hasOrgRole(req.session.user!, id.data, "org_admin")) && (await storage.getOrganization(id.data))) return id.data;
  res.status(404).json({ message: "Organization not found" });
  return undefined;
}

async function audit(req: AuthenticatedRequest, organizationId: string, details: Record<string, unknown>) {
  await storage.createAuditLog({
    userId: req.session.user!.id,
    action: "organization_updated",
    resourceType: "organization",
    resourceId: organizationId,
    details: JSON.stringify({ section: "session_settings", ...details }),
    ipAddress: req.ip || null,
    userAgent: req.get("user-agent") || null,
  });
}

function sendError(res: Response, error: unknown, what: string) {
  if (error instanceof z.ZodError) {
    return res.status(400).json({ message: "Invalid session settings", errors: error.issues });
  }
  if (getPgErrorCode(error) === PG_UNIQUE_VIOLATION) {
    return res.status(409).json({ message: "That link name is already in use" });
  }
  console.error(`${what} error:`, error);
  return res.status(500).json({ message: `An error occurred while ${what}` });
}

export function registerSessionSettingsRoutes(app: Express) {
  app.get("/api/organizations/:id/session-settings", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const organizationId = await managedOrganizationId(req, res);
      if (!organizationId) return;
      res.json(await loadSettings(organizationId));
    } catch (error) {
      sendError(res, error, "loading session settings");
    }
  });

  // Replaces every setting, so the rules between fields are checked on what is stored. The waiver versions stay.
  app.put("/api/organizations/:id/session-settings", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const organizationId = await managedOrganizationId(req, res);
      if (!organizationId) return;
      const input = sessionSettingsSchema.parse(req.body);

      const before = await loadSettings(organizationId);
      const [row] = await db.insert(sessionSettings).values({ ...input, organizationId })
        .onConflictDoUpdate({ target: sessionSettings.organizationId, set: { ...input, updatedAt: new Date() } })
        .returning();

      const changedFields = FIELDS.filter((field) => before[field] !== row[field]);
      if (changedFields.length > 0) {
        await audit(req, organizationId, { changedFields, sessionsEnabled: row.sessionsEnabled, publicPageEnabled: row.publicPageEnabled });
      }
      res.json(toView(row));
    } catch (error) {
      sendError(res, error, "saving session settings");
    }
  });

  app.post("/api/organizations/:id/session-settings/waiver-versions", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const organizationId = await managedOrganizationId(req, res);
      if (!organizationId) return;
      const { everyoneMustSignAgain } = publishWaiverVersionSchema.parse(req.body);

      // One statement, so two admins publishing at once get two versions
      const next = sql`${sessionSettings.waiverCurrentVersion} + 1`;
      const [row] = await db.insert(sessionSettings)
        .values({ organizationId, waiverCurrentVersion: 2, waiverOldestAcceptedVersion: everyoneMustSignAgain ? 2 : 1 })
        .onConflictDoUpdate({
          target: sessionSettings.organizationId,
          set: { waiverCurrentVersion: next, ...(everyoneMustSignAgain && { waiverOldestAcceptedVersion: next }), updatedAt: new Date() },
        })
        .returning();

      await audit(req, organizationId, { waiverCurrentVersion: row.waiverCurrentVersion, everyoneMustSignAgain });
      res.json(toView(row));
    } catch (error) {
      sendError(res, error, "publishing the waiver version");
    }
  });
}
