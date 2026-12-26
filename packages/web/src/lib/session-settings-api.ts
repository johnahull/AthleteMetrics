/** Organization session settings (AM-FEAT-038): React Query hooks. Org admins and site admins only; others get 404. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SessionSettingsInput, SessionSettingsView } from "@shared/session-settings";
import { apiClient, type ApiError } from "@/lib/api";

const endpoint = (organizationId: string) => `/organizations/${organizationId}/session-settings`;
const queryKey = (organizationId: string) => [`/api${endpoint(organizationId)}`];

/** 409 because the settings or waiver version changed after they were loaded, not because of a taken link name */
export const isStale = (error: ApiError) => error.status === 409 && error.details?.code === "stale";

export function useSessionSettings(organizationId: string) {
  return useQuery({
    queryKey: queryKey(organizationId),
    queryFn: () => apiClient.get<SessionSettingsView>(endpoint(organizationId)),
  });
}

export function useSaveSessionSettings(organizationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: SessionSettingsInput & { updatedAt: string }) => apiClient.put<SessionSettingsView>(endpoint(organizationId), settings),
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey(organizationId), saved);
      // The menu shows Sessions from the organization's sessionsEnabled
      queryClient.invalidateQueries({ queryKey: [`/api/organizations/${organizationId}`] });
    },
  });
}

export function usePublishWaiverVersion(organizationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { everyoneMustSignAgain: boolean; expectedCurrentVersion: number }) =>
      apiClient.post<SessionSettingsView>(`${endpoint(organizationId)}/waiver-versions`, body),
    onSuccess: (saved) => queryClient.setQueryData(queryKey(organizationId), saved),
    // Someone else may have published: show the version that is current now
    onError: () => queryClient.invalidateQueries({ queryKey: queryKey(organizationId) }),
  });
}
