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
const deleteReview = vi.fn();
const uploadImage = vi.fn();
const deleteImage = vi.fn();
vi.mock("@/lib/athlete-form-reviews-api", () => ({
  useCreateFormReview: () => ({ mutateAsync: createReview, isPending: false }),
  useUpdateFormReview: () => ({ mutateAsync: updateReview, isPending: false }),
  useDeleteFormReview: () => ({ mutateAsync: deleteReview, isPending: false }),
  uploadFormReviewImage: (...args: unknown[]) => uploadImage(...args),
  deleteFormReviewImage: (...args: unknown[]) => deleteImage(...args),
  formReviewImageUrl: (id: string, v?: string) => `/api/athlete-form-reviews/${id}/image${v ? `?v=${v}` : ""}`,
  formReviewsKey: (id: string) => ["/api/athletes", id, "form-reviews"],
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
    expect(screen.getByRole("checkbox", { name: "I have a parent media release on file for this athlete, covering this video or image." })).toBeInTheDocument();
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
    fireEvent.click(screen.getByRole("checkbox", { name: "I have a parent media release on file for this athlete, covering this video or image." }));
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
    fireEvent.click(screen.getByRole("checkbox", { name: "I have a parent media release on file for this athlete, covering this video or image." }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(createReview).toHaveBeenCalled());
    expect(createReview.mock.calls[0][0]).toMatchObject({ sessionDate: "2026-10-30", runId: null, includeOnReports: true });
  });

  it("without a prefill the session date is blank and sent as null", async () => {
    renderDialog();
    expect(screen.getByLabelText("Session date (optional)")).toHaveValue("");
    fillValid();
    fireEvent.click(screen.getByRole("checkbox", { name: "I have a parent media release on file for this athlete, covering this video or image." }));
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

const RELEASE = "I have a parent media release on file for this athlete, covering this video or image.";
const jpeg = (size = 1000) => {
  const file = new File(["x"], "kino.jpg", { type: "image/jpeg" });
  Object.defineProperty(file, "size", { value: size });
  return file;
};
const chooseImage = (file: File) => fireEvent.change(screen.getByLabelText("Kinogram image (optional)"), { target: { files: [file] } });
const fillImageOnly = (file = jpeg()) => {
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Kinogram rep 2" } });
  chooseImage(file);
  fireEvent.click(screen.getByRole("checkbox", { name: RELEASE }));
};

describe("AddFormReviewDialog kinogram image (AM-FEAT-035)", () => {
  const createObjectURL = vi.fn(() => "blob:preview-1");
  const revokeObjectURL = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    createReview.mockResolvedValue({ review: { id: "new-1" } });
    updateReview.mockResolvedValue({});
    deleteReview.mockResolvedValue(undefined);
    uploadImage.mockResolvedValue({ hasImage: true });
    deleteImage.mockResolvedValue(undefined);
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
  });

  it("explains the crop and location rules and accepts only JPEG, PNG and WebP", () => {
    renderDialog();
    expect(screen.getByLabelText("Kinogram image (optional)")).toHaveAttribute("accept", "image/jpeg,image/png,image/webp");
    expect(screen.getByText("Crop to this athlete only. Photos are re-saved without location data.")).toBeInTheDocument();
  });

  it("needs a link or an image: neither shows an inline error and sends nothing", async () => {
    renderDialog();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Rep" } });
    fireEvent.click(screen.getByRole("checkbox", { name: RELEASE }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    expect(await screen.findByText("Add a YouTube link or a kinogram image.")).toBeInTheDocument();
    expect(createReview).not.toHaveBeenCalled();
  });

  it("previews the chosen image; closing the dialog revokes the preview URL and forgets the file", () => {
    const client = new QueryClient();
    const ui = (open: boolean) => (
      <QueryClientProvider client={client}>
        <AddFormReviewDialog open={open} onOpenChange={vi.fn()} athlete={{ id: "a1", name: "Sam Sprinter" }} organizationOptions={[{ id: ORG, name: "Org One" }]} />
      </QueryClientProvider>
    );
    const view = render(ui(true));
    chooseImage(jpeg());
    expect(screen.getByTestId("kinogram-preview")).toHaveAttribute("src", "blob:preview-1");
    view.rerender(ui(false));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");
    view.rerender(ui(true));
    expect(screen.queryByTestId("kinogram-preview")).toBeNull();
  });

  it("refuses a file that is not JPEG, PNG or WebP, whatever the picker allowed", () => {
    renderDialog();
    chooseImage(new File(["<svg/>"], "k.svg", { type: "image/svg+xml" }));
    expect(screen.getByText("Choose a JPEG, PNG or WebP image.")).toBeInTheDocument();
    expect(screen.queryByTestId("kinogram-preview")).toBeNull();
  });

  it("editing: adding an image to a review without one asks for the media release again", async () => {
    renderDialog({ review: existing });
    expect(screen.queryByRole("checkbox", { name: RELEASE })).toBeNull();
    chooseImage(jpeg());
    fireEvent.click(screen.getByTestId("save-form-review"));
    expect(await screen.findByText(/confirm you have a parent media release/i)).toBeInTheDocument();
    expect(uploadImage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: RELEASE }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(uploadImage).toHaveBeenCalled());
    expect(updateReview.mock.calls[0][0]).not.toHaveProperty("mediaReleaseConfirmed");
  });

  it("editing: replacing an existing image does not ask for the release again", async () => {
    renderDialog({ review: { ...existing, hasImage: true } });
    chooseImage(jpeg());
    expect(screen.queryByRole("checkbox", { name: RELEASE })).toBeNull();
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(uploadImage).toHaveBeenCalled());
  });

  it("editing: the upload succeeds but saving the fields fails: error toast, the dialog stays open, the list is refreshed", async () => {
    updateReview.mockRejectedValue(new Error("Server error"));
    const onOpenChange = vi.fn();
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    render(
      <QueryClientProvider client={client}>
        <AddFormReviewDialog open onOpenChange={onOpenChange} athlete={{ id: "a1", name: "Sam Sprinter" }} review={{ ...existing, hasImage: true }} />
      </QueryClientProvider>,
    );
    chooseImage(jpeg());
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "Server error", variant: "destructive" })));
    expect(uploadImage).toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["/api/athletes", "a1", "form-reviews"] });
  });

  it("a failed cleanup delete after a failed upload still shows the upload error and stays open", async () => {
    uploadImage.mockRejectedValue(Object.assign(new Error("That file is not a usable image"), { status: 400 }));
    deleteReview.mockRejectedValue(new Error("network"));
    const onOpenChange = vi.fn();
    renderDialog({ onOpenChange });
    fillImageOnly();
    fireEvent.click(screen.getByTestId("save-form-review"));
    expect(await screen.findByText("That file is not a usable image")).toBeInTheDocument();
    expect(deleteReview).toHaveBeenCalledWith("new-1");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("refuses a file over 5 MB before upload", async () => {
    renderDialog();
    chooseImage(jpeg(5 * 1024 * 1024 + 1));
    expect(screen.getByText("That image is larger than 5 MB. Export a smaller JPEG and try again.")).toBeInTheDocument();
    expect(screen.queryByTestId("kinogram-preview")).toBeNull();
  });

  it("an image-only review is created with withImage and no link, then the image is uploaded", async () => {
    const onOpenChange = vi.fn();
    renderDialog({ onOpenChange });
    const file = jpeg();
    fillImageOnly(file);
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(uploadImage).toHaveBeenCalledWith("new-1", file));
    const sent = createReview.mock.calls[0][0];
    expect(sent).toMatchObject({ withImage: true, title: "Kinogram rep 2", mediaReleaseConfirmed: true });
    expect(sent).not.toHaveProperty("videoUrl");
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("a failed upload on an image-only review deletes the new review, shows the error and stays open", async () => {
    uploadImage.mockRejectedValue(Object.assign(new Error("Image is too large"), { status: 413 }));
    const onOpenChange = vi.fn();
    renderDialog({ onOpenChange });
    fillImageOnly();
    fireEvent.click(screen.getByTestId("save-form-review"));
    expect(await screen.findByText("Image is too large")).toBeInTheDocument();
    expect(deleteReview).toHaveBeenCalledWith("new-1");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("a failed upload on a review with a link keeps the review and says to retry via edit", async () => {
    uploadImage.mockRejectedValue(Object.assign(new Error("Image storage is not configured"), { status: 503 }));
    const onOpenChange = vi.fn();
    renderDialog({ onOpenChange });
    fillValid();
    chooseImage(jpeg());
    fireEvent.click(screen.getByRole("checkbox", { name: RELEASE }));
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(createReview.mock.calls[0][0]).toMatchObject({ videoUrl: URL_OK });
    expect(createReview.mock.calls[0][0]).not.toHaveProperty("withImage");
    expect(deleteReview).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: "The review was saved, but the image was not: Image storage is not configured. Edit the review to try again.",
      variant: "destructive",
    }));
  });

  it("editing shows the current image; Remove image is disabled with a hint when there is no video", () => {
    renderDialog({ review: { ...existing, videoId: null, videoUrl: null, hasImage: true, updatedAt: "u1" } });
    expect(screen.getByAltText("Kinogram: Rep 3")).toHaveAttribute("src", "/api/athlete-form-reviews/r1/image?v=u1");
    expect(screen.getByRole("button", { name: "Remove image" })).toBeDisabled();
    expect(screen.getByText("Add a YouTube link before removing the image, or delete the review.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Replace" })).toBeEnabled();
  });

  it("editing a review with a video: Remove image deletes the image after saving the fields", async () => {
    renderDialog({ review: { ...existing, hasImage: true } });
    fireEvent.click(screen.getByRole("button", { name: "Remove image" }));
    expect(screen.queryByAltText("Kinogram: Rep 3")).toBeNull();
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(deleteImage).toHaveBeenCalledWith("r1"));
    expect(updateReview).toHaveBeenCalled();
  });

  it("editing: the video can be removed while an image remains (sent as null), not otherwise", async () => {
    renderDialog({ review: { ...existing, hasImage: true } });
    fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(updateReview).toHaveBeenCalled());
    expect(updateReview.mock.calls[0][0]).toMatchObject({ id: "r1", videoUrl: null });
  });

  it("editing: removing the only video without an image is refused inline", async () => {
    renderDialog({ review: existing });
    fireEvent.change(screen.getByLabelText("YouTube link"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("save-form-review"));
    expect(await screen.findByText("Add a YouTube link or a kinogram image.")).toBeInTheDocument();
    expect(updateReview).not.toHaveBeenCalled();
  });

  it("editing: Replace uploads the new image before saving the fields", async () => {
    renderDialog({ review: { ...existing, hasImage: true } });
    const file = jpeg();
    chooseImage(file);
    fireEvent.click(screen.getByTestId("save-form-review"));
    await waitFor(() => expect(uploadImage).toHaveBeenCalledWith("r1", file));
    expect(uploadImage.mock.invocationCallOrder[0]).toBeLessThan(updateReview.mock.invocationCallOrder[0]);
  });
});
