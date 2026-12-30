import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";

/**
 * Whether the Force-Velocity chart is available for reports: the site AND the org module must be on.
 * No site-admin bypass, unlike the sidebar and the Sprint F-V page.
 */
export function useSprintFvEnabled(organizationId: string | null | undefined): boolean {
  const { data: siteSettings } = useQuery<{ sprintFvEnabled?: boolean }>({
    queryKey: ["/api/site-settings/public"],
    queryFn: async () => (await apiRequest("GET", "/api/site-settings/public")).json(),
    staleTime: 5 * 60 * 1000,
  });
  const { data: org } = useQuery<{ sprintFvEnabled?: boolean }>({
    queryKey: [`/api/organizations/${organizationId}`],
    queryFn: async () => (await apiRequest("GET", `/api/organizations/${organizationId}`)).json(),
    enabled: !!organizationId,
    staleTime: 5 * 60 * 1000,
  });
  return (siteSettings?.sprintFvEnabled ?? false) && (org?.sprintFvEnabled ?? false);
}
