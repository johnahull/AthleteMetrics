/**
 * API gate for the Sessions module (AM-FEAT-038).
 *
 * The caller says which organization the requested row belongs to; unlike requireWellnessEnabled it never guesses from
 * the caller's own memberships. An unknown row, Sessions switched off and a deactivated organization all give the same
 * 404, so the answer reveals nothing. It does not check who the caller is: a route still needs its own role check.
 */

import type { Request, Response, NextFunction } from "express";
import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { organizations, sessionSettings } from "@shared/schema";

/** The ids of the organizations with Sessions on, as a query; only this one when given */
export const organizationsWithSessions = (organizationId?: string) => db.select({ organizationId: sessionSettings.organizationId })
  .from(sessionSettings)
  .innerJoin(organizations, eq(organizations.id, sessionSettings.organizationId))
  .where(and(
    organizationId ? eq(sessionSettings.organizationId, organizationId) : undefined,
    eq(sessionSettings.sessionsEnabled, true),
    eq(organizations.isActive, true),
  ));

export async function areSessionsEnabled(organizationId: string): Promise<boolean> {
  return !!organizationId && (await organizationsWithSessions(organizationId)).length > 0;
}

/**
 * @param getOrganizationId the organization of the row the request is about (from the URL, or looked up by the row's id)
 *
 * @example
 * app.get('/api/organizations/:id/sessions', requireAuth, requireSessionsEnabled((req) => req.params.id), handler)
 */
export function requireSessionsEnabled(
  getOrganizationId: (req: Request) => string | null | undefined | Promise<string | null | undefined>
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    let enabled: boolean;
    try {
      const organizationId = await getOrganizationId(req);
      enabled = !!organizationId && (await areSessionsEnabled(organizationId));
    } catch (error) {
      // Fail closed
      console.error("Error checking whether Sessions is enabled:", error);
      return res.status(503).json({ message: "Unable to check access to sessions. Please try again later." });
    }
    if (!enabled) return res.status(404).json({ message: "Not found" });
    next();
  };
}
