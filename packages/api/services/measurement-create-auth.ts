/**
 * Who may create a measurement, and for whom (issues #514, #515). One function for POST /api/measurements and the MCP
 * create_measurement tool (AM-FEAT-036), so they can never disagree.
 *
 * What the caller may do is decided by their role in the organization the measurement will belong to, NOT by
 * session.user.role (their role in their first organization).
 */

import { and, eq } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { teams, userTeams, type InsertMeasurement } from "@shared/schema";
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

/**
 * writerRole goes to the service (Movement Quality / clip rules, auto-verification). expectedOrganizationId is the
 * organization the write is authorized against; the service re-checks it inside its transaction.
 * undefined: no restriction (site admin); null: a personal row.
 *
 * workingOrganizationId is the organization the writer has selected. It decides a row for someone else when no team
 * is picked, if the writer may write there and the athlete belongs to it; otherwise it is ignored and the athlete's
 * teams decide. authorizedOrganizationId is returned when it was used.
 */
export async function authorizeMeasurementCreate(
  user: SessionUser,
  memberships: WriterMemberships,
  data: Pick<InsertMeasurement, 'userId' | 'date' | 'teamId'>,
  workingOrganizationId?: string,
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

  const chosen = async () =>
    !isSelf && !hasTeam && workingOrganizationId &&
    await measurementService.athleteBelongsTo(data.userId, workingOrganizationId)
      ? workingOrganizationId : undefined;

  if (isSiteAdmin(user)) {
    const organizationId = await chosen();
    return { writerRole: 'site_admin', expectedOrganizationId: organizationId, authorizedOrganizationId: organizationId };
  }

  // Writing for someone else needs a coach / org_admin role somewhere. Refuse everyone else before any
  // lookup that depends on the target: a 404 or 400 about the target's teams would reveal who is on one.
  if (!isSelf && !memberships.some(m => m.role === 'coach' || m.role === 'org_admin')) {
    throw new MeasurementCreateDenied(403, "Athletes can only create measurements for themselves");
  }

  if (isSelf && !hasTeam) {
    // Personal self-entry: no team, no organization, the athlete's own row
    return { writerRole: 'athlete', expectedOrganizationId: null };
  }

  let expectedOrganizationId: string | null;
  if (!isSelf) {
    // The athlete must currently be on an active team (the same check coaches always had)
    const targetUserTeams = await db
      .select({ organizationId: teams.organizationId })
      .from(userTeams)
      .innerJoin(teams, eq(userTeams.teamId, teams.id))
      .where(and(
        eq(userTeams.userId, data.userId),
        eq(userTeams.isActive, true),      // SECURITY: Only current team memberships
        eq(teams.isArchived, false)        // SECURITY: Only active teams
      ));

    if (targetUserTeams.length === 0) throw new MeasurementCreateDenied(404, "User not found or not on any team");

    const organizationId = await chosen();
    if (organizationId) {
      const role = await getOrgRole(user, organizationId);
      // A writer role elsewhere, or none here: fall through to the teams
      if (isMeasurementWriterRole(role)) {
        return { writerRole: role!, expectedOrganizationId: organizationId, authorizedOrganizationId: organizationId };
      }
    }

    const target = await measurementService.resolveMeasurementOrganization(data);
    if (!target.organizationId) {
      throw new MeasurementCreateDenied(400, target.ambiguous
        ? "This athlete is on teams of several organizations: choose a team (teamId) for this measurement"
        : "This athlete had no team on that date: choose a team (teamId) for this measurement");
    }
    // SECURITY: the athlete must belong to the organization the row will be attributed to,
    // otherwise a coach could attribute a row to their own team for any user
    if (!targetUserTeams.some(t => t.organizationId === target.organizationId)) {
      throw new MeasurementCreateDenied(403, "Cannot create measurements for users in different organizations");
    }
    expectedOrganizationId = target.organizationId;
  } else {
    // Self-entry on a chosen team: the team's organization
    expectedOrganizationId = (await measurementService.resolveMeasurementOrganization(data)).organizationId;
  }

  const orgRole = await getOrgRole(user, expectedOrganizationId);
  if (orgRole === 'athlete' && isSelf) return { writerRole: 'athlete', expectedOrganizationId };
  if (orgRole === 'athlete') throw new MeasurementCreateDenied(403, "Athletes can only create measurements for themselves");
  if (isMeasurementWriterRole(orgRole)) return { writerRole: orgRole!, expectedOrganizationId };
  throw new MeasurementCreateDenied(403, "Your role cannot create measurements in this organization");
}
