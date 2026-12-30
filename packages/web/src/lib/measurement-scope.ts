import type { EnhancedUser, UserOrganization } from "./types/user";

/**
 * GET /api/measurements returns other people's rows only for organizations the caller coaches or
 * administers, and without organizationId only looks at their primary one. These pick the
 * organizationId to send. An empty result means "send none": the server default is right.
 */
type ScopeUser = Pick<EnhancedUser, "id" | "isSiteAdmin"> | null | undefined;
type Memberships = Pick<UserOrganization, "organizationId" | "role">[] | null | undefined;

const coachedOrgIds = (memberships: Memberships) =>
  (memberships ?? []).filter((o) => o.role === "coach" || o.role === "org_admin").map((o) => o.organizationId);

/** For organization-wide lists: the selected organization, else the first one the user coaches. */
export function selectedMeasurementOrg(
  user: ScopeUser,
  organizationContext: string | null | undefined,
  memberships: Memberships
): string | undefined {
  if (!user || user.isSiteAdmin) return undefined;
  return organizationContext ?? coachedOrgIds(memberships)[0];
}

/** For one athlete: every organization the viewer coaches. Site admins and self-view are not narrowed. */
export function athleteMeasurementOrgs(athleteId: string | undefined, user: ScopeUser, memberships: Memberships): string[] {
  if (!user || user.isSiteAdmin || user.id === athleteId) return [];
  return coachedOrgIds(memberships);
}

/** One request per organization (the orgIds parameter is rate limited to 10 per 15 minutes), newest first. */
export async function fetchAthleteMeasurements<T extends { date: string }>(
  params: Record<string, string>,
  orgIds: string[]
): Promise<T[]> {
  const pages = await Promise.all(
    (orgIds.length ? orgIds : [undefined]).map(async (organizationId) => {
      const query = new URLSearchParams(organizationId ? { ...params, organizationId } : params);
      const res = await fetch(`/api/measurements?${query}`);
      if (!res.ok) throw new Error("Failed to fetch measurements");
      return (await res.json()) as T[];
    })
  );
  return pages.length === 1 ? pages[0] : pages.flat().sort((a, b) => b.date.localeCompare(a.date));
}
