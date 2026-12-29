import { and, eq, type SQL } from "drizzle-orm";
import { measurements } from "@shared/schema";

/**
 * Verified measurements that belong to one organization: the row's own organization_id, not the athlete's
 * memberships or teams. A row without an organization belongs to no organization view.
 */
export function verifiedInOrg(organizationId: string): SQL {
  return and(eq(measurements.isVerified, true), eq(measurements.organizationId, organizationId))!;
}
