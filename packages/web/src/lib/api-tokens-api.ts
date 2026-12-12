/**
 * AI agent access (AM-FEAT-036): personal API tokens, organization token list, and the coach's pending AI entries.
 * The server decides who may do what; these are thin React Query wrappers.
 */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiTokenCreateInput } from "@shared/api-tokens";
import { apiRequest } from "@/lib/queryClient";

export interface ApiTokenRow {
  id: string;
  name: string;
  tokenPrefix: string;
  scope: "read" | "read_write";
  lastUsedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface OrgApiTokenRow extends ApiTokenRow {
  ownerName: string;
}

export interface PendingAiEntry {
  id: string;
  date: string;
  metric: string;
  value: number;
  units: string;
  createdAt: string;
  user: { id: string; fullName: string };
}

export interface BulkVerifyResult {
  verified: number;
  failed: number;
  errors?: Array<{ message?: string } | string>;
}

/** apiRequest throws "<status>: <json body>"; show the server's message alone */
export function errorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : "";
  const body = raw.replace(/^\d+:\s*/, "");
  try {
    const message = JSON.parse(body).message;
    if (typeof message === "string") return message;
  } catch {
    // not JSON
  }
  return body || fallback;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: "include" });
  if (!response.ok) throw new Error("Request failed");
  return response.json();
}

const tokensKey = ["/api/api-tokens"] as const;
const orgTokensKey = (organizationId: string) => ["/api/organizations", organizationId, "api-tokens"] as const;
export const pendingAiKey = (organizationId: string) => ["/api/measurements", "pending-ai", organizationId] as const;

export function useApiTokens(enabled = true) {
  return useQuery({ queryKey: tokensKey, queryFn: () => getJson<{ tokens: ApiTokenRow[] }>("/api/api-tokens"), enabled });
}

export function useCreateApiToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: ApiTokenCreateInput) =>
      (await apiRequest("POST", "/api/api-tokens", input)).json() as Promise<{ token: string; apiToken: ApiTokenRow }>,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tokensKey }),
  });
}

export function useRevokeApiToken() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/api-tokens/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: tokensKey }),
  });
}

export function useOrgApiTokens(organizationId: string, enabled = true) {
  return useQuery({
    queryKey: orgTokensKey(organizationId),
    queryFn: () => getJson<{ tokens: OrgApiTokenRow[] }>(`/api/organizations/${organizationId}/api-tokens`),
    enabled,
  });
}

export function useRevokeOrgApiToken(organizationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/organizations/${organizationId}/api-tokens/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orgTokensKey(organizationId) }),
  });
}

export function usePendingAiEntries(organizationId: string | undefined) {
  return useQuery({
    queryKey: pendingAiKey(organizationId ?? ""),
    queryFn: () => getJson<PendingAiEntry[]>(`/api/measurements?organizationId=${organizationId}&pendingAiEntries=true`),
    enabled: !!organizationId,
  });
}

export function useBulkVerify(organizationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (measurementIds: string[]) => {
      // 207 (partial) is a success status for apiRequest
      return (await apiRequest("POST", "/api/measurements/bulk-verify", { measurementIds })).json() as Promise<BulkVerifyResult>;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: pendingAiKey(organizationId) }),
  });
}
