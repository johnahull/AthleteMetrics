import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useBulkVerify, BULK_VERIFY_MAX, useApiTokens, errorMessage } from "../api-tokens-api";

const apiRequest = vi.fn();
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...a: unknown[]) => apiRequest(...a) }));

const wrapper = (client: QueryClient) => ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);

beforeEach(() => {
  apiRequest.mockReset();
  apiRequest.mockImplementation(async (_m: string, _u: string, body: { measurementIds: string[] }) => ({
    json: async () => ({ verified: body.measurementIds.length - 1, failed: 1, errors: [{ message: "nope" }] }),
  }));
});

describe("useBulkVerify", () => {
  it("sends at most 100 ids per call, sums the results, and refreshes measurement queries", async () => {
    const client = new QueryClient();
    const spy = vi.spyOn(client, "invalidateQueries");
    const ids = Array.from({ length: 150 }, (_, i) => `id${i}`);
    const { result } = renderHook(() => useBulkVerify("o1"), { wrapper: wrapper(client) });

    const total = await result.current.mutateAsync(ids);

    expect(BULK_VERIFY_MAX).toBe(100);
    expect(apiRequest).toHaveBeenCalledTimes(2);
    expect(apiRequest.mock.calls.map((c) => c[2].measurementIds.length)).toEqual([100, 50]);
    expect(total).toEqual({ verified: 148, failed: 2, errors: [{ message: "nope" }, { message: "nope" }] });
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ["/api/measurements"] }));
  });

  it("a failing later batch keeps the earlier counts and marks the rest failed", async () => {
    apiRequest.mockReset();
    apiRequest
      .mockResolvedValueOnce({ json: async () => ({ verified: 100, failed: 0, errors: [] }) })
      .mockRejectedValueOnce(new Error("429: too many requests"));
    const client = new QueryClient();
    const { result } = renderHook(() => useBulkVerify("o1"), { wrapper: wrapper(client) });

    const total = await result.current.mutateAsync(Array.from({ length: 150 }, (_, i) => `id${i}`));

    expect(total.verified).toBe(100);
    expect(total.failed).toBe(50);
    expect(total.errors).toEqual([{ message: "429: too many requests" }]);
  });
});

describe("usePendingAiEntries", () => {
  it("asks for the server's largest page", async () => {
    const { PENDING_PAGE_LIMIT } = await import("../api-tokens-api");
    expect(PENDING_PAGE_LIMIT).toBe(1000);
  });
});

describe("read errors", () => {
  it("surface the server's message, like mutations do", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 403, text: async () => JSON.stringify({ message: "Coach access required" }) }) as any;
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { result } = renderHook(() => useApiTokens(true), { wrapper: wrapper(client) });
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(errorMessage(result.current.error, "fallback")).toBe("Coach access required");
    } finally {
      globalThis.fetch = original;
    }
  });
});
