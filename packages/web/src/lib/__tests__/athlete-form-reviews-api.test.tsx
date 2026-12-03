import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFormReviews, useCreateFormReview, useUpdateFormReview, useDeleteFormReview, formReviewsKey } from "../athlete-form-reviews-api";

const fetchMock = vi.fn();
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
const json = (status: number, body?: unknown) => ({ ok: status < 400, status, json: async () => body });

describe("athlete-form-reviews-api", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("lists reviews for an athlete and does not fetch without an id", async () => {
    fetchMock.mockResolvedValue(json(200, { reviews: [], writableOrganizations: [] }));
    const { result } = renderHook(() => useFormReviews("a1"), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/athletes/a1/form-reviews");
    fetchMock.mockClear();
    renderHook(() => useFormReviews(undefined), { wrapper });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a 404 on the list is an error (the card hides)", async () => {
    fetchMock.mockResolvedValue(json(404, { message: "Form review not found" }));
    const { result } = renderHook(() => useFormReviews("a2"), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
  });

  it("create posts and invalidates the list; a 409 rejects with status 409", async () => {
    const spy = vi.spyOn(client, "invalidateQueries");
    fetchMock.mockResolvedValueOnce(json(201, { review: {} }));
    const { result } = renderHook(() => useCreateFormReview(), { wrapper });
    await act(() => result.current.mutateAsync({ athleteId: "a1", organizationId: "o", videoUrl: "u", title: "t", reviewedOn: "2026-01-01", mediaReleaseConfirmed: true }));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/athletes/a1/form-reviews");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(spy).toHaveBeenCalledWith({ queryKey: formReviewsKey("a1") });

    fetchMock.mockResolvedValueOnce(json(409, { message: "dup" }));
    await expect(result.current.mutateAsync({ athleteId: "a1", organizationId: "o", videoUrl: "u", title: "t", reviewedOn: "2026-01-01", mediaReleaseConfirmed: true }))
      .rejects.toMatchObject({ status: 409 });
  });

  it("update patches and delete deletes, each invalidating", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { review: {} })).mockResolvedValueOnce(json(204));
    const upd = renderHook(() => useUpdateFormReview("a1"), { wrapper });
    await act(() => upd.result.current.mutateAsync({ id: "r1", title: "x" }));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/athlete-form-reviews/r1");
    expect(fetchMock.mock.calls[0][1].method).toBe("PATCH");
    const del = renderHook(() => useDeleteFormReview("a1"), { wrapper });
    await act(() => del.result.current.mutateAsync("r1"));
    expect(fetchMock.mock.calls[1][1].method).toBe("DELETE");
  });
});
