/**
 * Who may create a measurement, and for whom (issues #514, #515). One function for POST /api/measurements and the MCP
 * create_measurement tool (AM-FEAT-036), so they can never disagree.
 *
 * What the caller may do is decided by their role in the organization the measurement will belong to, NOT by
 * session.user.role (their role in their first organization).
 */

import { eq } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { organizations, teams, type InsertMeasurement } from "@shared/schema";
import { isSiteAdmin, type SessionUser } from "../utils/auth-helpers";
import { getOrgRole, isMeasurementWriterRole } from "../permissions/index";
import { hasOrganizationAccess } from "../helpers/org-access";
import { MeasurementService } from "./measurement-service";

const measurementService = new MeasurementService();

/** A refusal with the HTTP status the route answers with (the MCP tool reports the message) */
export class MeasurementCreateDenied extends Error {
  constructor(readonly status: 400 | 403 | 404, message: string) {
    super(message);
    this.name = "MeasurementCreateDenied";
  }
}

export const SELECT_ORGANIZATION = "Select an organization before entering a measurement (reload the page if you see no choice)";

export type WriterMemberships = Array<{ organizationId: string; role: string }>;

/**
 * Parent, guest and any other role cannot create measurements. Checked BEFORE the body is validated so such a session
 * gets a 403 whatever it sends. A user with no organization membership has a session role of 'athlete' or 'parent'
 * (there is no first organization to take it from). Returns the memberships (empty for a site admin).
 */
export async function loadMeasurementWriterMemberships(user: SessionUser): Promise<WriterMemberships> {
  if (isSiteAdmin(user)) return [];
  const memberships: WriterMemberships = (await storage.getUserOrganizations(user.id)) ?? [];
  const mayWrite = memberships.length === 0
    ? user.role === 'athlete'
    : memberships.some(m => ['athlete', 'coach', 'org_admin'].includes(m.role));
  if (!mayWrite) throw new MeasurementCreateDenied(403, "Your role cannot create measurements");
  return memberships;
}

/** Refuses a deactivated organization, whoever the writer is (site admins too) */
export async function assertOrganizationActive(organizationId: string): Promise<void> {
  const [organization] = await db.select({ isActive: organizations.isActive })
    .from(organizations).where(eq(organizations.id, organizationId));
  if (!organization?.isActive) throw new MeasurementCreateDenied(400, "That organization is not active");
}

/**
 * The organization a staff write goes to, and the writer's role there. A request without one (a page opened before
 * the picker existed) uses the writer's only organization; a site admin, or a writer of several, must name it.
 */
export async function requireWriterOrganization(
  user: SessionUser,
  requested: string | undefined,
  memberships?: WriterMemberships,
): Promise<{ organizationId: string; writerRole: string }> {
  let organizationId = requested;
  if (!organizationId && !isSiteAdmin(user)) {
    const all: WriterMemberships = memberships ?? (await storage.getUserOrganizations(user.id)) ?? [];
    const writable = [...new Set(all.filter((m) => isMeasurementWriterRole(m.role)).map((m) => m.organizationId))];
    if (writable.length === 1) organizationId = writable[0];
  }
  if (!organizationId) throw new MeasurementCreateDenied(400, SELECT_ORGANIZATION);

  const writerRole = await getOrgRole(user, organizationId);
  if (!isMeasurementWriterRole(writerRole)) {
    throw new MeasurementCreateDenied(403, "Your role cannot create measurements in this organization");
  }
  await assertOrganizationActive(organizationId);
  return { organizationId, writerRole: writerRole! };
}

/**
 * writerRole goes to the service (Movement Quality / clip rules, auto-verification). expectedOrganizationId is the
 * organization the write is authorized against; the service re-checks it inside its transaction.
 * undefined: no restriction (site admin); null: a personal row.
 *
 * `selected` is the organization the writer is working in. Writing for someone else requires it: the row belongs to it,
 * a team is optional, and authorizedOrganizationId is returned.
 */
export async function authorizeMeasurementCreate(
  user: SessionUser,
  memberships: WriterMemberships,
  data: Pick<InsertMeasurement, 'userId' | 'date' | 'teamId'>,
  selected: { organizationId: string | undefined },
): Promise<{ writerRole: string; expectedOrganizationId: string | null | undefined; authorizedOrganizationId?: string }> {
  // SECURITY: Validate teamId exists (applies to all users)
  if (data.teamId) {
    const [team] = await db
      .select({ organizationId: teams.organizationId })
      .from(teams)
      .where(eq(teams.id, data.teamId));

    if (!team) throw new MeasurementCreateDenied(404, "Team not found");

    // SECURITY: Validate user has access to team's organization via database membership
    if (!(await hasOrganizationAccess(user, team.organizationId))) {
      throw new MeasurementCreateDenied(403, "Cannot assign measurements to teams in different organizations");
    }
  }

  const isSelf = data.userId === user.id;
  const hasTeam = !!data.teamId && data.teamId.trim() !== '';

  if (!isSelf) {
    const { organizationId, writerRole } = await requireWriterOrganization(user, selected.organizationId, memberships);
    if (hasTeam) {
      const [team] = await db.select({ organizationId: teams.organizationId }).from(teams).where(eq(teams.id, data.teamId!));
      if (team?.organizationId !== organizationId) {
        throw new MeasurementCreateDenied(400, "The team is not part of the selected organization");
      }
    }
    if (!(await measurementService.athleteBelongsTo(data.userId, organizationId))) {
      throw new MeasurementCreateDenied(400, "This athlete does not belong to the selected organization");
    }
    return { writerRole, expectedOrganizationId: organizationId, authorizedOrganizationId: organizationId };
  }

  if (isSiteAdmin(user)) return { writerRole: 'site_admin', expectedOrganizationId: undefined };

  // Only a result for yourself gets here
  if (!hasTeam) {
    // Personal self-entry: no team, no organization, the athlete's own row
    return { writerRole: 'athlete', expectedOrganizationId: null };
  }

  // Self-entry on a chosen team: the team's organization
  const expectedOrganizationId = (await measurementService.resolveMeasurementOrganization(data)).organizationId;
  const orgRole = await getOrgRole(user, expectedOrganizationId);
  if (orgRole !== 'athlete' && !isMeasurementWriterRole(orgRole)) {
    throw new MeasurementCreateDenied(403, "Your role cannot create measurements in this organization");
  }
  // A role in it means there is an organization
  await assertOrganizationActive(expectedOrganizationId!);
  return { writerRole: orgRole!, expectedOrganizationId };
}
