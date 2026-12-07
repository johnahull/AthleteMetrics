import React from "react";
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom";
import { AddFormReviewDialog } from "../AddFormReviewDialog";
import type { FormReviewRow } from "@/lib/athlete-form-reviews-api";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

vi.mock("@/lib/api", () => ({
  apiClient: { get: vi.fn(async () => [{ id: "6f1c2d3e-4a5b-4c6d-8e7f-1a2b3c4d5e6f", name: "Spring Eval" }]) },
}));

const createReview = vi.fn();
const updateReview = vi.fn();
vi.mock("@/lib/athlete-form-reviews-api", () => ({
  useCreateFormReview: () => ({ mutateAsync: createReview, isPending: false }),
  useUpdateFormReview: () => ({ mutateAsync: updateReview, isPending: false }),
}));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ORG2 = "1a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const URL_OK = "https://youtu.be/dQw4w9WgXcQ";

const existing: FormReviewRow = {
  id: "r1", athleteId: "a1", organizationId: ORG, organizationName: "Org One", authorId: "me", authorName: "Me",
  eventId: null, eventName: null, videoId: "dQw4w9WgXcQ", videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  source: "youtube", title: "Rep 3", sprintPhase: "start", cue: "Low", drill: null, summary: null,
  mediaReleaseConfirmed: true, reviewedOn: "2026-03-05", sessionDate: null, runId: null, includeOnReports: false, hasImage: false, createdAt: "", updatedAt: "",
};

const renderDialog = (props: Partial<React.ComponentProps<typeof AddFormReviewDialog>> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AddFormReviewDialog open onOpenChange={vi.fn()} athlete={{ id: "a1", name: "Sam Sprinter" }} organizationOptions={[{ id: ORG, name: "Org One" }]} {...props} />
    </QueryClientProvider>,
  );

const fillValid = () => {
  fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: URL_OK } });
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "  Rep 3  " } });
};

beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
  Element.prototype.scrollIntoView ??= () => {};
});

describe("AddFormReviewDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createReview.mockResolvedValue({});
    updateReview.mockResolvedValue({});
  });

  it("shows the consent checkbox, posting guidance and the content rule", () => {
    renderDialog();
    expect(screen.getByRole("checkbox", { name: "I have a parent media release on file for this athlete." })).toBeInTheDocument();
    expect(screen.getByTestId("posting-guidance")).toHaveTextContent(/unlisted/i);
    expect(screen.getByTestId("posting-guidance")).toHaveTextContent(/not made for kids/i);
    expect(screen.getByTestId("posting-guidance")).toHaveTextContent(/comments off/i);
    expect(screen.getByTestId("posting-guidance")).toHaveTextContent(/full name/i);
    expect(screen.getByText("The athlete will see this review. Describe technique only: no injury, readiness, effort or attitude comments.")).toBeInTheDocument();
  });

  it("shows an inline error for a bad link and does not submit", async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: "https://vimeo.com/123" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Rep" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /parent media release/i }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    expect(await screen.findByText("Enter a YouTube link (youtube.com or youtu.be).")).toBeInTheDocument();
    expect(createReview).not.toHaveBeenCalled();
  });

  it("previews the thumbnail once the link is valid, not before", () => {
    renderDialog();
    expect(screen.queryByTestId("video-preview")).toBeNull();
    fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: URL_OK } });
    expect(screen.getByTestId("video-preview")).toHaveAttribute("src", "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg");
  });

  it("a double click on Add sends exactly one request", async () => {
    renderDialog();
    fillValid();
    fireEvent.click(screen.getByRole("checkbox", { name: /parent media release/i }));
    const save = screen.getByTestId("save-form-review");
    fireEvent.click(save);
    fireEvent.click(save);
    await waitFor(() => expect(createReview).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 50));
    expect(createReview).toHaveBeenCalledTimes(1);
  });

  it("blocks submit without the release checkbox", async () => {
    renderDialog();
    fillValid();
    fireEvent.click(screen.getByTestId("save-form-review"));
    expect(await screen.findByText(/confirm you have a parent media release/i)).toBeInTheDocument();
    expect(createReview).not.toHaveBeenCalled();
  });

  it("creates with the single organization chosen, trimmed text, null optionals and the release flag", async () => {
    const onOpenChange = vi.fn();
    renderDialog({ onOpenChange });
    expect(screen.queryByTestId("form-review-org-select")).toBeNull();
    fillValid();
    fireEvent.click(screen.getByRole("checkbox", { name: /parent media release/i }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(createReview).toHaveBeenCalledTimes(1));
    expect(createReview).toHaveBeenCalledWith(
      expect.objectContaining({
        athleteId: "a1",
        organizationId: ORG,
        videoUrl: URL_OK,
        title: "Rep 3",
        reviewedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        sprintPhase: null,
        cue: null,
        drill: null,
        summary: null,
        eventId: null,
        mediaReleaseConfirmed: true,
      }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("shows the organization select only with several organizations, and does not preselect", () => {
    renderDialog({ organizationOptions: [{ id: ORG, name: "Org One" }, { id: ORG2, name: "Org Two" }] });
    expect(screen.getByTestId("form-review-org-select")).toBeInTheDocument();
    fillValid();
    expect(screen.getByTestId("save-form-review")).toBeDisabled();
  });

  it("cannot save when the server offers no organization", () => {
    renderDialog({ organizationOptions: [] });
    expect(screen.getByTestId("no-writable-org")).toBeInTheDocument();
    expect(screen.getByTestId("save-form-review")).toBeDisabled();
  });

  it("maps a 409 to a friendly message and stays open", async () => {
    createReview.mockRejectedValue(Object.assign(new Error("This video is already recorded for this athlete"), { status: 409 }));
    const onOpenChange = vi.fn();
    renderDialog({ onOpenChange });
    fillValid();
    fireEvent.click(screen.getByRole("checkbox", { name: /parent media release/i }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "This video is already added for this athlete.", variant: "destructive" })));
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("editing prefills, hides the release checkbox, and updates by id without organization or release", async () => {
    renderDialog({ review: existing });
    expect(screen.getByLabelText("YouTube link")).toHaveValue(existing.videoUrl);
    expect(screen.getByLabelText("Title")).toHaveValue("Rep 3");
    expect(screen.getByLabelText("Review date")).toHaveValue("2026-03-05");
    expect(screen.queryByRole("checkbox", { name: /parent media release/i })).toBeNull();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Rep 4" } });
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(updateReview).toHaveBeenCalledTimes(1));
    const arg = updateReview.mock.calls[0][0];
    expect(arg).toEqual(expect.objectContaining({ id: "r1", title: "Rep 4", sprintPhase: "start", cue: "Low", drill: null }));
    expect(arg).not.toHaveProperty("organizationId");
    expect(arg).not.toHaveProperty("mediaReleaseConfirmed");
    expect(createReview).not.toHaveBeenCalled();
  });
});

describe("AddFormReviewDialog session and run link (AM-FEAT-035)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createReview.mockResolvedValue({});
    updateReview.mockResolvedValue({});
  });

  it("a prefill from a run row sends the session date and run id, and includeOnReports defaults to false", async () => {
    renderDialog({ prefill: { sessionDate: "2026-10-30", runId: "run-1" } });
    expect(screen.getByLabelText("Session date (optional)")).toHaveValue("2026-10-30");
    expect(screen.getByText(/linked to the run on/i)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /include on individual reports/i })).not.toBeChecked();
    fillValid();
    fireEvent.click(screen.getByRole("checkbox", { name: "I have a parent media release on file for this athlete." }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(createReview).toHaveBeenCalled());
    expect(createReview.mock.calls[0][0]).toMatchObject({ sessionDate: "2026-10-30", runId: "run-1", includeOnReports: false });
  });

  it("the coach can remove the run link, keeping the session date, and opt in to reports", async () => {
    renderDialog({ prefill: { sessionDate: "2026-10-30", runId: "run-1" } });
    fireEvent.click(screen.getByRole("button", { name: /remove run link/i }));
    expect(screen.queryByText(/linked to the run on/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: /include on individual reports/i }));
    fillValid();
    fireEvent.click(screen.getByRole("checkbox", { name: "I have a parent media release on file for this athlete." }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(createReview).toHaveBeenCalled());
    expect(createReview.mock.calls[0][0]).toMatchObject({ sessionDate: "2026-10-30", runId: null, includeOnReports: true });
  });

  it("without a prefill the session date is blank and sent as null", async () => {
    renderDialog();
    expect(screen.getByLabelText("Session date (optional)")).toHaveValue("");
    fillValid();
    fireEvent.click(screen.getByRole("checkbox", { name: "I have a parent media release on file for this athlete." }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(createReview).toHaveBeenCalled());
    expect(createReview.mock.calls[0][0]).toMatchObject({ sessionDate: null, runId: null, includeOnReports: false });
  });

  it("editing loads the stored link and sends changes", async () => {
    renderDialog({ review: { ...existing, sessionDate: "2026-03-04", runId: "r-9", includeOnReports: true } });
    expect(screen.getByLabelText("Session date (optional)")).toHaveValue("2026-03-04");
    expect(screen.getByRole("checkbox", { name: /include on individual reports/i })).toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: /include on individual reports/i }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(updateReview).toHaveBeenCalled());
    expect(updateReview.mock.calls[0][0]).toMatchObject({ id: "r1", sessionDate: "2026-03-04", runId: "r-9", includeOnReports: false });
  });

  it("editing: moving the session date drops the run link instead of failing on the server", async () => {
    renderDialog({ review: { ...existing, sessionDate: "2026-03-04", runId: "r-9", includeOnReports: false } });
    fireEvent.change(screen.getByLabelText("Session date (optional)"), { target: { value: "2026-03-06" } });
    expect(screen.queryByText(/linked to the run on/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(updateReview).toHaveBeenCalled());
    expect(updateReview.mock.calls[0][0]).toMatchObject({ sessionDate: "2026-03-06", runId: null });
  });
});
