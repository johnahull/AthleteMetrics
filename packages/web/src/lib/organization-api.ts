/**
 * Organization API client and React Query hooks
 * Provides type-safe API calls and data fetching hooks for organization management
 */

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { Organization, UpdateOrganization } from "@shared/schema";
import type { OrgAIPromptOverrideKey } from "@shared/ai-prompt-overrides";
import { request } from "@/lib/request";

// ============================================================================
// API Client Functions
// ============================================================================

/**
 * Fetch organization by ID
 */
export async function fetchOrganization(organizationId: string): Promise<Organization> {
  return request(`/api/organizations/${organizationId}`, { fallback: 'Failed to fetch organization' });
}

/**
 * Update organization settings (site admin only)
 */
export async function updateOrganization(
  organizationId: string,
  updates: UpdateOrganization
): Promise<Organization> {
  return request(`/api/organizations/${organizationId}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
    fallback: 'Failed to update organization',
  });
}

/**
 * Update organization settings (Org Admin - limited fields)
 */
export type OrgAdminSettings = {
  aiEnabled?: boolean;
  /** AI agent (MCP) access; turning it on needs mcpNoticeAccepted: true */
  mcpEnabled?: boolean;
  mcpNoticeAccepted?: true;
  wellnessEnabled?: boolean;
  eventsEnabled?: boolean;
  brandLogoUrl?: string | null;
  brandPrimaryColor?: string | null;
  brandSecondaryColor?: string | null;
  brandTagline?: string | null;
  aiPromptContext?: string | null;
  aiStyleExample?: string | null;
  aiPromptOverrides?: Partial<Record<OrgAIPromptOverrideKey, string>> | null;
};

export async function updateOrgAdminSettings(
  organizationId: string,
  settings: OrgAdminSettings
): Promise<Organization> {
  return request(`/api/organizations/${organizationId}/org-settings`, {
    method: 'PATCH',
    body: JSON.stringify(settings),
    fallback: 'Failed to update organization settings',
  });
}

// ============================================================================
// React Query Hooks
// ============================================================================

/**
 * Hook to fetch organization by ID
 */
export function useOrganization(organizationId: string | undefined) {
  return useQuery({
    queryKey: ['organization', organizationId],
    queryFn: () => fetchOrganization(organizationId!),
    enabled: !!organizationId,
  });
}

/**
 * Hook to update organization settings (site admin only)
 * Automatically invalidates organization queries on success
 */
export function useUpdateOrganization(organizationId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (updates: UpdateOrganization) => updateOrganization(organizationId, updates),
    onSuccess: (updatedOrg) => {
      // Invalidate and refetch organization queries
      queryClient.invalidateQueries({ queryKey: ['organization', organizationId] });
      queryClient.invalidateQueries({ queryKey: ['organizations'] });
      queryClient.invalidateQueries({ queryKey: ['my-organizations'] });

      // Optimistically update the cache with the new data
      queryClient.setQueryData(['organization', organizationId], updatedOrg);
    },
  });
}

/**
 * Hook to update organization settings (org admin only - limited fields)
 * Automatically invalidates organization queries on success
 */
export function useUpdateOrgAdminSettings(organizationId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (settings: OrgAdminSettings) => updateOrgAdminSettings(organizationId, settings),
    onSuccess: (updatedOrg) => {
      // Invalidate and refetch organization queries
      queryClient.invalidateQueries({ queryKey: ['organization', organizationId] });
      queryClient.invalidateQueries({ queryKey: ['organizations'] });
      queryClient.invalidateQueries({ queryKey: ['my-organizations'] });

      // Optimistically update the cache with the new data
      queryClient.setQueryData(['organization', organizationId], updatedOrg);
    },
  });
}
