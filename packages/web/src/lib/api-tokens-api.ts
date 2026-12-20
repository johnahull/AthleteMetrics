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
  // Same shape apiRequest throws, so errorMessage() shows the server's message for reads too
  if (!response.ok) throw new Error(`${response.status}: ${await response.text()}`);
  return response.json();
}

/** The server accepts at most this many ids per bulk-verify call */
export const BULK_VERIFY_MAX = 100;
/** The review queue is fetched in one page of at most this many rows (the server's maximum) */
export const PENDING_PAGE_LIMIT = 1000;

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

/** A token covers all its owner's organizations, so a revoke anywhere changes both the personal and the org lists */
function useInvalidateTokenLists() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: tokensKey }),
      // Only the token lists of organizations, not every query rooted at /api/organizations
      queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] === "/api/organizations" && q.queryKey[2] === "api-tokens" }),
    ]);
}

export function useRevokeApiToken() {
  const invalidate = useInvalidateTokenLists();
  return useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/api-tokens/${id}`),
    onSuccess: invalidate,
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
  const invalidate = useInvalidateTokenLists();
  return useMutation({
    mutationFn: (id: string) => apiRequest("DELETE", `/api/organizations/${organizationId}/api-tokens/${id}`),
    onSuccess: invalidate,
  });
}

export function usePendingAiEntries(organizationId: string | undefined) {
  return useQuery({
    queryKey: pendingAiKey(organizationId ?? ""),
    queryFn: () => getJson<PendingAiEntry[]>(`/api/measurements?organizationId=${organizationId}&pendingAiEntries=true&limit=${PENDING_PAGE_LIMIT}`),
    enabled: !!organizationId,
  });
}

export function useBulkVerify(organizationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (measurementIds: string[]) => {
      const total: BulkVerifyResult = { verified: 0, failed: 0, errors: [] };
      for (let i = 0; i < measurementIds.length; i += BULK_VERIFY_MAX) {
        const batch = measurementIds.slice(i, i + BULK_VERIFY_MAX);
        try {
          // 207 (partial) is a success status for apiRequest
          const res = await apiRequest("POST", "/api/measurements/bulk-verify", { measurementIds: batch });
          const part = (await res.json()) as BulkVerifyResult;
          total.verified += part.verified;
          total.failed += part.failed;
          total.errors!.push(...(part.errors ?? []));
        } catch (error) {
          // Earlier batches are already verified: report them, count this and the remaining ids as failed
          const message = error instanceof Error ? error.message : "Request failed";
          const rest = measurementIds.slice(i);
          total.failed += rest.length;
          total.errors!.push({ message });
          break;
        }
      }
      return total;
    },
    // Settled, not success: earlier batches may have been verified before a later one failed
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: pendingAiKey(organizationId) }),
        queryClient.invalidateQueries({ queryKey: ["/api/measurements"] }),
      ]),
  });
}
