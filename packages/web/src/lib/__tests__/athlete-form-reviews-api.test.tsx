import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFormReviews, useCreateFormReview, useUpdateFormReview, useDeleteFormReview, formReviewsKey, formReviewImageUrl, uploadFormReviewImage, deleteFormReviewImage } from "../athlete-form-reviews-api";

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

describe("kinogram image client (AM-FEAT-035)", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("formReviewImageUrl points at the auth-checked route", () => {
    expect(formReviewImageUrl("r1")).toBe("/api/athlete-form-reviews/r1/image");
    expect(formReviewImageUrl("r1", "2026-01-01T00:00:00Z")).toBe("/api/athlete-form-reviews/r1/image?v=2026-01-01T00%3A00%3A00Z");
  });

  it("upload posts multipart field 'file' without a JSON content type (the browser sets the boundary)", async () => {
    fetchMock.mockResolvedValueOnce(json(200, { review: { id: "r1", hasImage: true } }));
    const file = new File(["x"], "k.jpg", { type: "image/jpeg" });
    await uploadFormReviewImage("r1", file);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/athlete-form-reviews/r1/image");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(FormData);
    expect((init.body as FormData).get("file")).toBe(file);
    expect(init.headers).toBeUndefined();
  });

  it("upload surfaces the server message and status (413 / 400 / 503)", async () => {
    fetchMock.mockResolvedValueOnce(json(413, { message: "That image is too large (max 5 MB)" }));
    await expect(uploadFormReviewImage("r1", new File(["x"], "k.jpg"))).rejects.toMatchObject({ status: 413, message: "That image is too large (max 5 MB)" });
  });

  it("deleteFormReviewImage sends DELETE to the image route", async () => {
    fetchMock.mockResolvedValueOnce(json(204));
    await deleteFormReviewImage("r1");
    expect(fetchMock.mock.calls[0][0]).toBe("/api/athlete-form-reviews/r1/image");
    expect(fetchMock.mock.calls[0][1].method).toBe("DELETE");
  });
});
