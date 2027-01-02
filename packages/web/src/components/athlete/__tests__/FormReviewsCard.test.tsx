import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
// West of UTC: a review dated 2026-03-05 must still read Mar 5
process.env.TZ = "America/Los_Angeles";

import { FormReviewsCard } from "../FormReviewsCard";
import type { FormReviewRow } from "@/lib/athlete-form-reviews-api";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

let mockUser: any;
let mockOrgs: any[];
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: mockUser, userOrganizations: mockOrgs, organizationContext: "org1" }),
}));

let query: { isSuccess: boolean; data?: FormReviewRow[]; refetchFailed?: boolean };
let writable: Array<{ id: string; name: string }> = [{ id: "org1", name: "Org One" }];
const removeReview = vi.fn();
vi.mock("@/lib/athlete-form-reviews-api", () => ({
  useFormReviews: () => ({
    isSuccess: query.isSuccess,
    data: query.isSuccess || query.refetchFailed ? { reviews: query.data ?? [], writableOrganizations: writable } : undefined,
  }),
  useDeleteFormReview: () => ({ mutateAsync: removeReview, isPending: false }),
  formReviewImageUrl: (id: string) => `/api/athlete-form-reviews/${id}/image`,
}));

vi.mock("../AddFormReviewDialog", () => ({
  PHASE_LABEL: { start: "Start", acceleration: "Acceleration", transition: "Transition", max_velocity: "Max velocity", other: "Other" },
  AddFormReviewDialog: ({ open, athlete, review, organizationOptions }: any) =>
    open ? (
      <div data-testid="dialog-stub">
        {review ? `edit:${review.id}` : `add:${athlete?.id}:${(organizationOptions ?? []).map((o: any) => o.id).join(",")}`}
      </div>
    ) : null,
}));

const review = (over: Partial<FormReviewRow>): FormReviewRow => ({
  id: "r1",
  athleteId: "a1",
  organizationId: "org1",
  organizationName: "Org One",
  authorId: "me",
  authorName: "Coach Me",
  eventId: null,
  eventName: null,
  videoId: "dQw4w9WgXcQ",
  videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  source: "youtube",
  title: "30m acceleration, rep 3",
  sprintPhase: "acceleration",
  cue: "Push the floor away",
  drill: "Wall drives 3x10",
  summary: "Shin angles are improving.",
  mediaReleaseConfirmed: true,
  reviewedOn: "2026-03-05",
  sessionDate: null,
  runId: null,
  includeOnReports: false,
  hasImage: false,
  createdAt: "2026-03-05T12:00:00.000Z",
  updatedAt: "2026-03-05T12:00:00.000Z",
  ...over,
});

const renderCard = (mode: "coach" | "athlete" = "coach", show?: "new" | "older") =>
  render(<FormReviewsCard athleteId="a1" athleteName="Sam Sprinter" mode={mode} show={show} />);

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString();

describe("FormReviewsCard", () => {
  it("runs west of UTC, so the calendar-date assertion can fail", () => {
    expect(new Date("2026-03-05").getDate()).toBe(4);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockUser = { id: "me", isSiteAdmin: false };
    mockOrgs = [{ organizationId: "org1", organizationName: "Org One", role: "coach", createdAt: "" }];
    query = { isSuccess: true, data: [] };
    writable = [{ id: "org1", name: "Org One" }];
    removeReview.mockResolvedValue(undefined);
  });

  it("renders nothing until the list loads (error/404 hides the card)", () => {
    query = { isSuccess: false };
    const { container } = renderCard();
    expect(container).toBeEmptyDOMElement();
  });

  it("stays visible when a background refetch fails after a first success", () => {
    query = { isSuccess: false, refetchFailed: true, data: [review({})] };
    render(<FormReviewsCard athleteId="a1" athleteName="Sam" mode="coach" />);
    expect(screen.getByTestId("form-reviews-card")).toBeInTheDocument();
    expect(screen.getByTestId("form-review")).toBeInTheDocument();
  });

  it("coach empty state", () => {
    renderCard();
    expect(screen.getByTestId("no-form-reviews")).toBeInTheDocument();
    expect(screen.getByTestId("add-form-review-button")).toBeInTheDocument();
  });

  it("an image-only review shows no YouTube thumbnail or link", () => {
    query = { isSuccess: true, data: [review({ videoId: null, videoUrl: null, hasImage: true })] };
    renderCard();
    expect(screen.getByTestId("form-review")).toHaveTextContent("30m acceleration, rep 3");
    expect(screen.queryByText(/Watch on YouTube/)).toBeNull();
    expect(document.querySelector('img[src*="ytimg"]')).toBeNull();
  });

  it("a review with a kinogram shows its thumbnail, which opens the image; the video link stays", () => {
    query = { isSuccess: true, data: [review({ hasImage: true })] };
    renderCard();
    const row = screen.getByTestId("form-review");
    const open = within(row).getByRole("button", { name: "Kinogram: 30m acceleration, rep 3" });
    expect(open.querySelector("img")).toHaveAttribute("src", expect.stringContaining("/api/athlete-form-reviews/"));
    expect(within(row).getByText(/Watch on YouTube/)).toBeInTheDocument();
  });

  it.each(["new", "older"] as const)("athlete mode: no card at all without %s reviews", (show) => {
    const { container } = renderCard("athlete", show);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists a review with thumbnail, chip, cue, drill, summary and calendar date", () => {
    query = { isSuccess: true, data: [review({})] };
    renderCard();
    const row = screen.getByTestId("form-review");
    const img = within(row).getByRole("img", { name: /30m acceleration, rep 3/, hidden: true });
    expect(img).toHaveAttribute("src", "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg");
    expect(img).toHaveAttribute("referrerpolicy", "no-referrer");
    expect(within(row).getByText("30m acceleration, rep 3")).toBeInTheDocument();
    expect(within(row).getByText("Acceleration")).toBeInTheDocument();
    expect(within(row).getByText("Push the floor away")).toBeInTheDocument();
    expect(within(row).getByText("Wall drives 3x10")).toBeInTheDocument();
    expect(within(row).getByText("Shin angles are improving.")).toBeInTheDocument();
    expect(within(row).getByText("Mar 5, 2026")).toBeInTheDocument();
  });

  it("opens YouTube safely from the Watch link and the thumbnail", () => {
    query = { isSuccess: true, data: [review({})] };
    renderCard();
    const links = within(screen.getByTestId("form-review")).getAllByRole("link", { hidden: true });
    expect(links.length).toBeGreaterThanOrEqual(2);
    // The thumbnail link is out of the tab order and the a11y tree: the text link is the accessible one
    expect(links[0]).toHaveAttribute("aria-hidden", "true");
    expect(links[0]).toHaveAttribute("tabindex", "-1");
    links.forEach((l) => {
      expect(l).toHaveAttribute("href", "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
      expect(l).toHaveAttribute("target", "_blank");
      expect(l).toHaveAttribute("rel", "noopener noreferrer");
    });
    expect(screen.getByRole("link", { name: /^Watch on YouTube: / })).toBeInTheDocument();
  });

  it("swaps the thumbnail for a fallback tile when it fails to load", () => {
    query = { isSuccess: true, data: [review({})] };
    renderCard();
    fireEvent.error(screen.getByRole("img", { name: /30m acceleration/, hidden: true }));
    expect(screen.queryByRole("img", { name: /30m acceleration/, hidden: true })).toBeNull();
    expect(screen.getByTestId("thumb-fallback")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /^Watch on YouTube: / })).toBeInTheDocument();
  });

  it("omits optional parts that are empty", () => {
    query = { isSuccess: true, data: [review({ sprintPhase: null, cue: null, drill: null, summary: null })] };
    renderCard();
    const row = screen.getByTestId("form-review");
    expect(within(row).queryByText(/cue/i)).toBeNull();
    expect(within(row).queryByText(/drill/i)).toBeNull();
  });

  it("shows the organization only when reviews span several", () => {
    query = { isSuccess: true, data: [review({ id: "a" }), review({ id: "b", videoId: "aaaaaaaaaaa", organizationId: "org2", organizationName: "Org Two" })] };
    renderCard();
    expect(screen.getByText(/Org Two/)).toBeInTheDocument();
  });

  it("athlete mode has no menu, no add, no edit/delete even for own-looking rows", () => {
    query = { isSuccess: true, data: [review({})] };
    renderCard("athlete", "older");
    expect(screen.queryByRole("button", { name: "Edit form review" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete form review" })).toBeNull();
    expect(screen.queryByTestId("add-form-review-button")).toBeNull();
  });

  it("coach: edit only for the author", () => {
    query = { isSuccess: true, data: [review({ id: "mine" }), review({ id: "theirs", videoId: "bbbbbbbbbbb", authorId: "other" })] };
    renderCard();
    const [mine, theirs] = screen.getAllByTestId("form-review");
    expect(within(mine).getByRole("button", { name: "Edit form review" })).toBeInTheDocument();
    expect(within(theirs).queryByRole("button", { name: "Edit form review" })).toBeNull();
    expect(within(theirs).queryByRole("button", { name: "Delete form review" })).toBeNull();
  });

  it("org admin of that org can delete another coach's review; admin of another org cannot", () => {
    mockOrgs = [{ organizationId: "org1", organizationName: "Org One", role: "org_admin", createdAt: "" }];
    query = { isSuccess: true, data: [review({ id: "theirs", authorId: "other" })] };
    const { unmount } = renderCard();
    expect(screen.getByRole("button", { name: "Delete form review" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit form review" })).toBeNull();
    unmount();

    mockOrgs = [{ organizationId: "org2", organizationName: "Org Two", role: "org_admin", createdAt: "" }];
    renderCard();
    expect(screen.queryByRole("button", { name: "Delete form review" })).toBeNull();
  });

  it("site admin can delete another coach's review", () => {
    mockUser = { id: "me", isSiteAdmin: true };
    mockOrgs = [];
    query = { isSuccess: true, data: [review({ authorId: "other" })] };
    renderCard();
    expect(screen.getByRole("button", { name: "Delete form review" })).toBeInTheDocument();
  });

  it("confirms before deleting, then deletes by id", async () => {
    query = { isSuccess: true, data: [review({ id: "mine" })] };
    renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Delete form review" }));
    expect(removeReview).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(removeReview).toHaveBeenCalledWith("mine"));
  });

  it("no Add button when the viewer can write in none of the athlete's organizations", () => {
    writable = [];
    query = { isSuccess: true, data: [review({})] };
    renderCard();
    expect(screen.queryByTestId("add-form-review-button")).toBeNull();
    expect(screen.getByTestId("form-review")).toBeInTheDocument();
  });

  it("opens the dialog for Add and Edit", () => {
    query = { isSuccess: true, data: [review({ id: "mine" })] };
    renderCard();
    fireEvent.click(screen.getByTestId("add-form-review-button"));
    expect(screen.getByTestId("dialog-stub")).toHaveTextContent("add:a1:org1");
    fireEvent.click(screen.getByRole("button", { name: "Edit form review" }));
    expect(screen.getAllByTestId("dialog-stub").map((d) => d.textContent)).toContain("edit:mine");
  });

  describe("new and older reviews (athlete mode)", () => {
    // A review is new for 14 days after it was posted (createdAt), whatever its review date says
    const both = () => [
      review({ id: "new", title: "Fresh", createdAt: daysAgo(13) }),
      review({ id: "old", title: "Stale", videoId: "ccccccccccc", createdAt: daysAgo(15) }),
    ];

    it("the new card lists only reviews posted in the last 14 days, with a New dot", () => {
      query = { isSuccess: true, data: both() };
      renderCard("athlete", "new");
      const row = screen.getByTestId("form-review");
      expect(row).toHaveTextContent("Fresh");
      expect(within(row).getByTestId("form-review-new")).toBeInTheDocument();
      expect(screen.getByText("Form Reviews")).toBeInTheDocument();
    });

    it("the older card lists the rest, without a dot", () => {
      query = { isSuccess: true, data: both() };
      renderCard("athlete", "older");
      expect(screen.getByTestId("form-review")).toHaveTextContent("Stale");
      expect(screen.queryByTestId("form-review-new")).toBeNull();
      expect(screen.getByText("Earlier Form Reviews")).toBeInTheDocument();
    });

    it.each([["new", 15], ["older", 13]] as const)("renders nothing for the %s card when the only review is %i days old", (show, days) => {
      query = { isSuccess: true, data: [review({ createdAt: daysAgo(days) })] };
      const { container } = renderCard("athlete", show);
      expect(container).toBeEmptyDOMElement();
    });

    it("athlete mode: h2 card heading, h3 review titles; coach mode keeps h4", () => {
      query = { isSuccess: true, data: both() };
      const { unmount } = renderCard("athlete", "new");
      expect(screen.getByRole("heading", { level: 2, name: "Form Reviews" })).toHaveClass("text-lg", "font-semibold");
      expect(screen.getByRole("heading", { level: 3, name: "Fresh" })).toBeInTheDocument();
      unmount();
      renderCard("coach");
      expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
      expect(screen.getByRole("heading", { level: 4, name: "Fresh" })).toBeInTheDocument();
    });

    it("names the YouTube link after the review and keeps the thumbnail 16:9", () => {
      query = { isSuccess: true, data: both() };
      renderCard("athlete", "new");
      expect(screen.getByRole("link", { name: "Watch on YouTube: Fresh" })).toBeInTheDocument();
      expect(screen.getByAltText("Thumbnail for Fresh").closest("a")).toHaveClass("aspect-video", "sm:self-start");
    });

    it("coach mode lists everything without a dot", () => {
      query = { isSuccess: true, data: both() };
      renderCard("coach");
      expect(screen.getAllByTestId("form-review")).toHaveLength(2);
      expect(screen.queryByTestId("form-review-new")).toBeNull();
    });
  });
});
