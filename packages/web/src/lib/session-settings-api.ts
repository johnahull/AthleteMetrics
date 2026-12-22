/** Organization session settings (AM-FEAT-038): React Query hooks. Org admins and site admins only; others get 404. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SessionSettingsInput, SessionSettingsView } from "@shared/session-settings";
import { apiClient } from "@/lib/api";

const endpoint = (organizationId: string) => `/organizations/${organizationId}/session-settings`;
const queryKey = (organizationId: string) => [`/api${endpoint(organizationId)}`];

export function useSessionSettings(organizationId: string) {
  return useQuery({
    queryKey: queryKey(organizationId),
    queryFn: () => apiClient.get<SessionSettingsView>(endpoint(organizationId)),
  });
}

export function useSaveSessionSettings(organizationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (settings: SessionSettingsInput) => apiClient.put<SessionSettingsView>(endpoint(organizationId), settings),
    onSuccess: (saved) => queryClient.setQueryData(queryKey(organizationId), saved),
  });
}

export function usePublishWaiverVersion(organizationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (everyoneMustSignAgain: boolean) =>
      apiClient.post<SessionSettingsView>(`${endpoint(organizationId)}/waiver-versions`, { everyoneMustSignAgain }),
    onSuccess: (saved) => queryClient.setQueryData(queryKey(organizationId), saved),
  });
}
