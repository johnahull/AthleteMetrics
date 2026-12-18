/**
 * Which organizations and athletes an MCP token may reach (AM-FEAT-036).
 *
 * A token acts as its user, and only in organizations where that user is a coach or org admin (getOrgRole rules: the
 * role in the organization itself, never session.user.role) AND an org admin switched MCP access on. Site-admin status
 * adds nothing: the token's user is never a site admin.
 */

import { storage } from "../storage";

/** A refusal the agent may read; anything else thrown inside a tool is logged and reported as a generic failure */
export class McpToolError extends Error {}

export interface McpOrganization {
  id: string;
  name: string;
  role: "coach" | "org_admin";
  wellnessEnabled: boolean;
  sprintFvEnabled: boolean;
}

const NOT_AVAILABLE = "That organization is not available for AI agent access";
const ATHLETE_NOT_FOUND = "Athlete not found";

/** The fields of a storage membership row this module reads: a renamed column fails the compile here, not silently */
interface MembershipRow {
  organizationId: string;
  role: string;
  organization?: { name: string; isActive: boolean; mcpEnabled: boolean; wellnessEnabled: boolean; sprintFvEnabled: boolean };
}

export async function mcpOrganizations(userId: string): Promise<McpOrganization[]> {
  const memberships = ((await storage.getUserOrganizations(userId)) ?? []) as MembershipRow[];
  return memberships
    .filter((m) => (m.role === "coach" || m.role === "org_admin") && m.organization?.isActive === true && m.organization?.mcpEnabled === true)
    .map((m) => ({
      id: m.organizationId,
      name: m.organization!.name,
      role: m.role as McpOrganization["role"],
      wellnessEnabled: m.organization!.wellnessEnabled === true,
      sprintFvEnabled: m.organization!.sprintFvEnabled === true,
    }));
}

export async function requireMcpOrganization(userId: string, organizationId: string): Promise<McpOrganization> {
  const org = (await mcpOrganizations(userId)).find((o) => o.id === organizationId);
  if (!org) throw new McpToolError(NOT_AVAILABLE);
  return org;
}

/**
 * The organization an athlete tool works in: one of the caller's MCP organizations the athlete belongs to (as an
 * athlete member). Unknown athlete and out-of-scope athlete answer the same text. An athlete in
 * several of the caller's organizations needs organizationId.
 */
export async function resolveAthleteOrganization(userId: string, athleteId: string, organizationId?: string): Promise<McpOrganization> {
  const callerOrgs = (await mcpOrganizations(userId)).filter((o) => !organizationId || o.id === organizationId);
  if (callerOrgs.length === 0) throw new McpToolError(organizationId ? NOT_AVAILABLE : ATHLETE_NOT_FOUND);

  // Current athletes only: an athlete membership, as list_athletes uses. A leftover or inactive team row, or a
  // coach / parent on a team, does not make someone an athlete of the organization.
  const athleteAccount = await storage.getUser(athleteId);
  if (!athleteAccount || athleteAccount.isActive === false || athleteAccount.deletedAt) throw new McpToolError(ATHLETE_NOT_FOUND);
  const athleteOrgIds = new Set<string>(
    ((await storage.getUserOrganizations(athleteId)) ?? []).filter((m: any) => m.role === "athlete").map((m: any) => m.organizationId),
  );
  const candidates = callerOrgs.filter((o) => athleteOrgIds.has(o.id));

  if (candidates.length === 0) throw new McpToolError(ATHLETE_NOT_FOUND);
  if (candidates.length > 1) {
    throw new McpToolError("This athlete belongs to several of your organizations: pass organizationId");
  }
  return candidates[0];
}
