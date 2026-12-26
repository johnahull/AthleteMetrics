/**
 * Organization session settings (AM-FEAT-038)
 *
 * SECURITY MODEL: only an org admin of the organization in the URL (getOrgRole, never session.user.role) or a site
 * admin may read or write; everyone else gets 404. A deactivated organization is open to site admins only. These routes stay reachable while Sessions is off, because this is
 * where it is switched on.
 */

import type { Express, Response } from "express";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { storage } from "../storage";
import { requireAuth, type AuthenticatedRequest } from "../middleware";
import { getPgErrorCode, PG_UNIQUE_VIOLATION } from "../lib/pg-error";
import { hasOrgRole } from "../permissions/measurement-helpers";
import { isSiteAdmin } from "../permissions/helpers";
import { auditLogs, sessionSettings, type SessionSettings } from "@shared/schema";
import {
  DEFAULT_SESSION_SETTINGS, SETTINGS_NEVER_SAVED, publishWaiverVersionSchema, sessionSettingsSchema,
  type SessionSettingsInput, type SessionSettingsView,
} from "@shared/session-settings";

const uuid = z.string().uuid();
const timestamp = z.string().datetime();
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The caller acted on something that has changed since it was loaded; nothing is written */
class StaleError extends Error {}
const FIELDS = Object.keys(DEFAULT_SESSION_SETTINGS) as Array<keyof SessionSettingsInput>;

function toView(row: SessionSettings | undefined): SessionSettingsView {
  if (!row) return { ...DEFAULT_SESSION_SETTINGS, waiverCurrentVersion: 1, waiverOldestAcceptedVersion: 1, updatedAt: SETTINGS_NEVER_SAVED };
  const { organizationId, createdAt, updatedAt, ...view } = row;
  return { ...view, updatedAt: updatedAt.toISOString() };
}

async function loadSettings(organizationId: string): Promise<SessionSettingsView> {
  const [row] = await db.select().from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId));
  return toView(row);
}

/** The organization id from the URL when the caller may manage it; otherwise answers 404 */
async function managedOrganizationId(req: AuthenticatedRequest, res: Response): Promise<string | undefined> {
  const id = uuid.safeParse(req.params.id);
  if (id.success && (await hasOrgRole(req.session.user!, id.data, "org_admin"))) {
    const organization = await storage.getOrganization(id.data);
    if (organization && (organization.isActive || isSiteAdmin(req.session.user))) return id.data;
  }
  res.status(404).json({ message: "Organization not found" });
  return undefined;
}

/** In the transaction of the change, so there is never one without the other */
async function audit(tx: Transaction, req: AuthenticatedRequest, organizationId: string, details: Record<string, unknown>) {
  await tx.insert(auditLogs).values({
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
  if (error instanceof StaleError) {
    return res.status(409).json({ code: "stale", message: error.message });
  }
  if (getPgErrorCode(error) === PG_UNIQUE_VIOLATION) {
    return res.status(409).json({ message: "That link name is already in use" });
  }
  // Not the error itself: the message of a database error holds the query parameters
  console.error(`${what} error:`, getPgErrorCode(error) ?? (error instanceof Error ? error.name : "unknown error"));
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
      const { updatedAt, ...settings } = req.body ?? {};
      const expectedUpdatedAt = timestamp.parse(updatedAt);
      const input = sessionSettingsSchema.parse(settings);

      const now = new Date();
      const row = await db.transaction(async (tx) => {
        // Locked, so the audit compares with exactly the row this save replaces
        const [current] = await tx.select().from(sessionSettings).where(eq(sessionSettings.organizationId, organizationId)).for("update");
        const before = toView(current);
        const [saved] = await tx.insert(sessionSettings).values({ ...input, organizationId, updatedAt: now })
          .onConflictDoUpdate({
            target: sessionSettings.organizationId,
            // Always later than the previous save, also within one millisecond
            set: { ...input, updatedAt: sql`GREATEST(${now.toISOString()}::timestamp, ${sessionSettings.updatedAt} + INTERVAL '1 millisecond')` },
            // Milliseconds: that is all a JavaScript date keeps
            setWhere: sql`date_trunc('milliseconds', ${sessionSettings.updatedAt}) = ${expectedUpdatedAt}::timestamp`,
          })
          .returning();
        if (!saved) throw new StaleError("Someone else changed these settings. Reload the page to see their changes, then make yours again.");

        const changedFields = FIELDS.filter((field) => before[field] !== saved[field]);
        if (changedFields.length > 0) {
          await audit(tx, req, organizationId, { changedFields, sessionsEnabled: saved.sessionsEnabled, publicPageEnabled: saved.publicPageEnabled });
        }
        return saved;
      });
      res.json(toView(row));
    } catch (error) {
      sendError(res, error, "saving session settings");
    }
  });

  app.post("/api/organizations/:id/session-settings/waiver-versions", requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const organizationId = await managedOrganizationId(req, res);
      if (!organizationId) return;
      const { everyoneMustSignAgain, expectedCurrentVersion } = publishWaiverVersionSchema.parse(req.body);
      const version = expectedCurrentVersion + 1;

      const row = await db.transaction(async (tx) => {
        await tx.insert(sessionSettings).values({ organizationId, updatedAt: new Date(SETTINGS_NEVER_SAVED) }).onConflictDoNothing();
        const [published] = await tx.update(sessionSettings)
          .set({ waiverCurrentVersion: version, ...(everyoneMustSignAgain && { waiverOldestAcceptedVersion: version }) })
          .where(and(eq(sessionSettings.organizationId, organizationId), eq(sessionSettings.waiverCurrentVersion, expectedCurrentVersion)))
          .returning();
        if (!published) throw new StaleError("A new waiver version was already published. Check the current version before you publish again.");
        await audit(tx, req, organizationId, { waiverCurrentVersion: version, everyoneMustSignAgain });
        return published;
      });
      res.json(toView(row));
    } catch (error) {
      sendError(res, error, "publishing the waiver version");
    }
  });
}
