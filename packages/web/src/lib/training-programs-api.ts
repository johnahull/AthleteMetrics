/** Programs and enrollments (AM-FEAT-038): React Query hooks. Coaches and admins only; others, and everyone while Sessions is off, get 404. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  EnrollmentCreateInput, EnrollmentPlan, EnrollmentPreviewInput, ProgramCreateInput, ProgramDetail, ProgramUpdateInput, ProgramView, TimesChangeInput, TimesPlan, TimesPreviewInput,
} from "@shared/training-programs";
import { apiClient } from "@/lib/api";
import { SESSIONS, useSessionMutation } from "@/lib/training-sessions-api";

export function usePrograms(organizationId: string | null) {
  return useQuery({
    queryKey: [SESSIONS, "programs", organizationId],
    queryFn: () => apiClient.get<ProgramView[]>(`/organizations/${organizationId}/programs`),
    enabled: !!organizationId,
    staleTime: 0,
  });
}

/** Never from the cache: the edit form is filled once */
export function useProgram(id: string | undefined) {
  return useQuery({
    queryKey: [SESSIONS, "program", id],
    queryFn: () => apiClient.get<ProgramDetail>(`/programs/${id}`),
    enabled: !!id,
    staleTime: 0,
    gcTime: 0,
  });
}

export const useCreateProgram = (organizationId: string) =>
  useSessionMutation((input: ProgramCreateInput) => apiClient.post<ProgramView>(`/organizations/${organizationId}/programs`, input));
export const useUpdateProgram = () =>
  useSessionMutation(({ id, ...input }: ProgramUpdateInput & { id: string }) => apiClient.put<ProgramView>(`/programs/${id}`, input));
export const useRetireProgram = () => useSessionMutation((id: string) => apiClient.post<ProgramView>(`/programs/${id}/retire`, {}));
export function useDeleteProgram() {
  const queryClient = useQueryClient();
  // Only the list: the page of the deleted program is still open and would ask for it again
  return useMutation({
    mutationFn: (id: string) => apiClient.delete<{ id: string }>(`/programs/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [SESSIONS, "programs"] }),
  });
}

/** Writes nothing */
export const usePreviewEnrollment = (programId: string) =>
  useMutation({ mutationFn: (input: EnrollmentPreviewInput) => apiClient.post<EnrollmentPlan>(`/programs/${programId}/enrollments/preview`, input) });
export const useEnroll = (programId: string) =>
  useSessionMutation((input: EnrollmentCreateInput) => apiClient.post<{ id: string }>(`/programs/${programId}/enrollments`, input));

const enrollmentUrl = (programId: string, enrollmentId: string) => `/programs/${programId}/enrollments/${enrollmentId}`;
/** Writes nothing */
export const usePreviewTimes = (programId: string, enrollmentId: string) =>
  useMutation({ mutationFn: (input: TimesPreviewInput) => apiClient.post<TimesPlan>(`${enrollmentUrl(programId, enrollmentId)}/weekly-times/preview`, input) });
export const useChangeTimes = (programId: string, enrollmentId: string) =>
  useSessionMutation((input: TimesChangeInput) => apiClient.post<{ id: string }>(`${enrollmentUrl(programId, enrollmentId)}/weekly-times`, input));
export const useRemoveFromProgram = (programId: string, enrollmentId: string) =>
  useSessionMutation((fromDate: string) => apiClient.post<{ id: string }>(`${enrollmentUrl(programId, enrollmentId)}/remove`, { fromDate }));
