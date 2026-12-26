/** Evaluation requests for the coach (AM-FEAT-038): React Query hooks. Coaches and admins only; others, and everyone while Sessions is off, get 404. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CoachEvaluationRequests, EvaluationBookInput, EvaluationCompleteInput, EvaluationInvitationInput, EvaluationOutcome } from "@shared/evaluation-requests";
import { apiClient } from "@/lib/api";
import { SESSIONS } from "@/lib/training-sessions-api";

/** Reloaded every minute: families confirm and give consent while the page is open, and holds run out */
export function useEvaluationRequests(organizationId: string | null) {
  return useQuery({
    queryKey: [SESSIONS, "evaluation-requests", organizationId],
    queryFn: () => apiClient.get<CoachEvaluationRequests>(`/organizations/${organizationId}/evaluation-requests`),
    enabled: !!organizationId,
    staleTime: 0,
    refetchInterval: 60_000,
  });
}

export function useInviteFamily(sessionId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: EvaluationInvitationInput) => apiClient.post(`/sessions/${sessionId}/evaluation-invitations`, input),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [SESSIONS] }),
  });
}

export function useEvaluationAnswers() {
  const queryClient = useQueryClient();
  // Awaited, so a button stays disabled until the list shows the result. Also after a refusal: the list may be old.
  const onSettled = () => queryClient.invalidateQueries({ queryKey: [SESSIONS] });
  const url = (id: string, action: string) => `/evaluation-requests/${id}/${action}`;
  return {
    approve: useMutation({ mutationFn: (id: string) => apiClient.post(url(id, "approve"), {}), onSettled }),
    decline: useMutation({ mutationFn: (id: string) => apiClient.post(url(id, "decline"), {}), onSettled }),
    complete: useMutation({ mutationFn: ({ id, ...body }: EvaluationCompleteInput & { id: string }) => apiClient.post<EvaluationOutcome>(url(id, "complete"), body), onSettled }),
    sendConsent: useMutation({ mutationFn: (id: string) => apiClient.post<EvaluationOutcome>(url(id, "send-consent"), {}), onSettled }),
    book: useMutation({ mutationFn: ({ id, ...body }: EvaluationBookInput & { id: string }) => apiClient.post<EvaluationOutcome>(url(id, "book"), body), onSettled }),
    dismissRefund: useMutation({ mutationFn: (id: string) => apiClient.delete(`/evaluation-refunds/${id}`), onSettled }),
  };
}
