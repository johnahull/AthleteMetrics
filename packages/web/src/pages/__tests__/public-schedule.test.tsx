import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";
import type { PublicScheduleSession } from "@shared/public-schedule";
import { SESSION_MESSAGE_DEFAULTS } from "@shared/session-settings";
import PublicSchedule from "../public-schedule";

const auth = vi.hoisted(() => ({ user: null as object | null }));
vi.mock("@/lib/auth", () => ({ useAuth: () => auth }));
const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const session = (over: Partial<PublicScheduleSession> = {}): PublicScheduleSession => ({
  id: "s1", name: "Acceleration", focus: "First steps", levels: ["high_school", "adult"], sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:15", timeZone: "America/Chicago", area: "Austin", availability: "open", ...over,
});
const ORG = {
  name: "Big Org", logoUrl: "https://example.com/logo.png", introSentence: "Speed for field athletes.", websiteUrl: "https://example.com", contactNumber: "512-555-0100",
  evaluationUrl: "https://example.com/start", ...SESSION_MESSAGE_DEFAULTS,
};
const show = async (sessions: PublicScheduleSession[], organization: object = {}) => {
  api.get.mockResolvedValue({ organization: { ...ORG, ...organization }, sessions });
  open();
  await screen.findByRole("heading", { level: 1, name: "Big Org" });
};
const open = () => {
  window.history.replaceState(null, "", "/schedule/big-org");
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Route path="/schedule/:slug"><PublicSchedule /></Route>
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  vi.clearAllMocks();
  auth.user = null;
});

describe("Public schedule", () => {
  it("shows the organization: logo, sentence, website, number, and where new visitors start (P2, P6)", async () => {
    await show([session()]);
    expect(api.get).toHaveBeenCalledWith("/public/schedules/big-org");
    expect(document.querySelector("img")).toHaveAttribute("src", "https://example.com/logo.png");
    expect(screen.getByText("Speed for field athletes.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Website" })).toHaveAttribute("href", "https://example.com");
    expect(screen.getByRole("link", { name: "512-555-0100" })).toHaveAttribute("href", "tel:5125550100");
    expect(screen.getByText("Not training with us yet? Start with an evaluation.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Get started" })).toHaveAttribute("href", "https://example.com/start");
  });

  it("leaves out what the organization has not filled in", async () => {
    await show([], { logoUrl: null, introSentence: null, websiteUrl: null, contactNumber: null, evaluationUrl: null });
    expect(document.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link", { name: /Website|Get started/ })).toBeNull();
  });

  it("groups by day, with open, full and coach placement in words and the full message (P3, P6)", async () => {
    await show([session(), session({ id: "s2", name: "Top speed", availability: "full" }), session({ id: "s3", name: "Block", sessionDate: "2027-01-07", availability: "coach_placement" })]);
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Tuesday, January 5", "Thursday, January 7"]);
    const rows = screen.getAllByRole("listitem");
    for (const text of ["5:00 PM – 6:15 PM", "Austin", "First steps", "Open"]) expect(rows[0]).toHaveTextContent(text);
    expect(rows[1]).toHaveTextContent("Full");
    expect(rows[1]).toHaveTextContent("This session is full. Text us about other times.");
    expect(rows[2]).toHaveTextContent("Coach placement");
    for (const row of rows.slice(1)) expect(within(row).queryByRole("link")).toBeNull();
  });

  it("an evaluation slot: open with a request button, signed in or not, or unavailable without one", async () => {
    auth.user = { id: "me" };
    await show([session({ name: "Evaluation", availability: "request" }), session({ id: "s2", name: "Evaluation B", availability: "unavailable" })]);
    const [free, taken] = screen.getAllByRole("listitem");
    expect(free).toHaveTextContent("Open");
    expect(within(free).getByRole("link", { name: "Request Evaluation" })).toHaveAttribute("href", "/schedule/big-org/request/s1");
    expect(taken).toHaveTextContent("Unavailable");
    expect(taken).not.toHaveTextContent("This session is full");
    expect(within(taken).queryByRole("link", { name: /Request/ })).toBeNull();
  });

  it("signed out: sign-in returns to the chosen session (F2)", async () => {
    await show([session()]);
    expect(screen.getByRole("link", { name: "Sign in to sign up Acceleration" })).toHaveAttribute("href", `/login?redirect=${encodeURIComponent("/my-sessions/s1")}`);
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", `/login?redirect=${encodeURIComponent("/my-sessions/schedule")}`);
  });

  it("signed in: goes to the session, also a full one", async () => {
    auth.user = { id: "me" };
    await show([session(), session({ id: "s2", name: "Top speed", availability: "full" })]);
    expect(screen.getByRole("link", { name: "Sign up Acceleration" })).toHaveAttribute("href", "/my-sessions/s1");
    expect(screen.getByRole("link", { name: "Top speed" })).toHaveAttribute("href", "/my-sessions/s2");
    expect(screen.queryByRole("link", { name: /Sign in/ })).toBeNull();
  });

  it("says so when nothing is planned (P6)", async () => {
    await show([]);
    expect(screen.getByText("New sessions are posted here. Start with an evaluation.")).toBeInTheDocument();
  });

  it("shows 30 at first and the rest on request", async () => {
    await show(Array.from({ length: 32 }, (_, i) => session({ id: `s${i}` })));
    expect(screen.getAllByRole("listitem")).toHaveLength(30);
    await userEvent.click(screen.getByRole("button", { name: "Show all 32 sessions" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(32);
  });

  it("tells a dead link from a page that did not load", async () => {
    api.get.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    open();
    expect(await screen.findByText(/There is no schedule at this link/)).toBeInTheDocument();
  });

  it("asks to try again when it fails", async () => {
    api.get.mockRejectedValue(Object.assign(new Error("x"), { status: 500 }));
    open();
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
  });
});
