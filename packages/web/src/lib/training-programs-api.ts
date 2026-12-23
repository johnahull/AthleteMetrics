/** Programs and enrollments (AM-FEAT-038): React Query hooks. Coaches and admins only; others, and everyone while Sessions is off, get 404. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  EnrollmentCreateInput, EnrollmentPlan, EnrollmentPreviewInput, ProgramCreateInput, ProgramDetail, ProgramUpdateInput, ProgramView,
} from "@shared/training-programs";
import { apiClient } from "@/lib/api";
import { SESSIONS } from "@/lib/training-sessions-api";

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

function useProgramMutation<Input, Output>(mutationFn: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  // Also after a refusal: the page may show the program as it was before someone else changed it
  return useMutation({ mutationFn, onSettled: () => queryClient.invalidateQueries({ queryKey: [SESSIONS] }) });
}

export const useCreateProgram = (organizationId: string) =>
  useProgramMutation((input: ProgramCreateInput) => apiClient.post<ProgramView>(`/organizations/${organizationId}/programs`, input));
export const useUpdateProgram = () =>
  useProgramMutation(({ id, ...input }: ProgramUpdateInput & { id: string }) => apiClient.put<ProgramView>(`/programs/${id}`, input));
export const useRetireProgram = () => useProgramMutation((id: string) => apiClient.post<ProgramView>(`/programs/${id}/retire`, {}));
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
  useProgramMutation((input: EnrollmentCreateInput) => apiClient.post<{ id: string }>(`/programs/${programId}/enrollments`, input));
