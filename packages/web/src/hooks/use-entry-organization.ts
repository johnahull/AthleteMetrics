/**
 * The organization measurements are entered for. Every entry screen shares one choice: it starts from the
 * organization the user is viewing, else their only one, and is never guessed when there are several.
 */
import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth";

export interface EntryOrganization {
  id: string;
  name: string;
}

// The choice lasts until reload, for one user and one viewed organization
let chosen: { key: string; id: string } | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** The athlete list of one organization. Invalidating ["/api/athletes"] still reaches it (the server ignores the slash) */
export const athletesKey = (organizationId?: string) =>
  organizationId ? ["/api/athletes", `?organizationId=${organizationId}`] : ["/api/athletes"];

export function useEntryOrganization(athleteId?: string) {
  const { user, organizationContext, userOrganizations } = useAuth();
  const isSiteAdmin = !!user?.isSiteAdmin;
  const stored = useSyncExternalStore(subscribe, () => chosen);

  const { data: allOrganizations } = useQuery<Array<EntryOrganization & { isActive?: boolean }>>({
    queryKey: ["/api/organizations"],
    enabled: isSiteAdmin,
  });
  const writable: EntryOrganization[] = isSiteAdmin
    ? (Array.isArray(allOrganizations) ? allOrganizations : []).filter((o) => o.isActive !== false)
    : (userOrganizations ?? [])
        .filter((m) => m.role === "coach" || m.role === "org_admin")
        .map((m) => ({ id: m.organizationId, name: (m as { organizationName?: string }).organizationName ?? "Organization" }));

  // Entering for one athlete: only the organizations they belong to that the user may write in
  const forAthlete = !!athleteId && athleteId !== user?.id;
  const { data: athleteScope } = useQuery<{ writableOrganizations?: EntryOrganization[] }>({
    queryKey: [`/api/athletes/${athleteId}/notes`],
    enabled: forAthlete && (isSiteAdmin || writable.length > 0),
  });
  const athleteOrganizations = athleteScope?.writableOrganizations;
  const options = forAthlete && athleteOrganizations
    ? writable.filter((o) => athleteOrganizations.some((a) => a.id === o.id))
    : writable;

  const key = `${user?.id}:${organizationContext ?? ""}`;
  const usable = (id: string | null | undefined) => (id && options.some((o) => o.id === id) ? id : undefined);
  const organizationId =
    usable(stored?.key === key ? stored.id : undefined) ??
    usable(organizationContext) ??
    (options.length === 1 ? options[0].id : undefined);

  return {
    organizationId,
    options,
    /** Staff enter for an organization; athletes, entering only their own results, do not */
    required: isSiteAdmin || writable.length > 0,
    setOrganizationId: (id: string) => {
      chosen = { key, id };
      listeners.forEach((listener) => listener());
    },
  };
}
