import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";
import type { EnrollmentView, ProgramDetail } from "@shared/training-programs";
import ProgramPage from "../program-detail";
import Programs from "../programs";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));
const auth = vi.hoisted(() => ({ role: "coach" }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1" }, organizationContext: "o1", userOrganizations: [{ organizationId: "o1", role: auth.role }] }) }));

const enrollment = (over: Partial<EnrollmentView> = {}): EnrollmentView => ({
  id: "e1", athleteId: "a1", name: "Ana Ace", weeklyTimeIds: ["t1"], startDate: "2027-01-04", endDate: "2027-03-01", endedOn: null, endReason: null, current: true, ...over,
});
const program = (over: Partial<ProgramDetail> = {}): ProgramDetail => ({
  id: "p1", organizationId: "o1", name: "Founding", weeks: 8, ageGroup: "youth", shownPublicly: false, status: "published", timeZone: "America/Chicago",
  weeklyTimes: [{ id: "t1", dayOfWeek: 2, startTime: "17:00", endTime: "18:00", spots: 1, location: { id: "l1", publicArea: "Austin", address: "1 Track Rd", retired: false } }],
  enrolledCount: 1, everEnrolled: true, updatedAt: "2027-01-01T00:00:00.000Z", enrollments: [enrollment()], ...over,
});
const renderAt = (path: string, answer: () => Promise<unknown>) => {
  api.get.mockImplementation(answer);
  window.history.replaceState(null, "", path);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Route path="/programs"><Programs /></Route><Route path="/programs/:id"><ProgramPage /></Route>
    </QueryClientProvider>,
  );
};
const notFound = async () => { throw Object.assign(new Error("Not found"), { status: 404 }); };

beforeEach(() => {
  vi.clearAllMocks();
  auth.role = "coach";
  api.post.mockResolvedValue({});
  api.delete.mockResolvedValue({});
});

describe("Programs page", () => {
  it("lists weekly times, status in words and how many are enrolled; retired ones last", async () => {
    renderAt("/programs", async () => [program({ id: "r", name: "A retired one", status: "retired" }), program(), program({ id: "d", name: "Planned", status: "draft", shownPublicly: true })]);
    const row = (await screen.findByText("Founding")).closest("li")!;
    expect(row).toHaveTextContent("8 weeks · 1 enrolled");
    expect(row).toHaveTextContent("Tuesday, 5:00 PM – 6:00 PM · Austin · 1 spot");
    expect(within(row).getByRole("link", { name: "Founding" })).toHaveAttribute("href", "/programs/p1");
    expect(screen.getByText("Planned").closest("li")).toHaveTextContent(/Draft.*On the public page/);
    expect(screen.getAllByRole("link", { name: /founding|planned|retired/i }).map((l) => l.textContent)).toEqual(["Founding", "Planned", "A retired one"]);
  });

  it("explains a 404, and loads nothing for an athlete", async () => {
    renderAt("/programs", notFound);
    expect(await screen.findByText(/sessions is off/i)).toBeInTheDocument();
    api.get.mockClear();
    auth.role = "athlete";
    renderAt("/programs", notFound);
    expect(api.get).not.toHaveBeenCalled();
  });
});

describe("Program page (G11)", () => {
  it("shows who is enrolled, their weekly times, first and last day, and who stopped", async () => {
    renderAt("/programs/p1", async () => program({ enrollments: [
      enrollment(), enrollment({ id: "e2", name: "Ben Bow", endedOn: "2027-01-20", endReason: "left_organization", current: false }),
      enrollment({ id: "e3", name: "Cy Cole", endedOn: "2027-01-04", endReason: "consent_revoked", current: false }), enrollment({ id: "e4", name: "Di Done", current: false }),
    ] }));
    const row = async (name: string) => (await screen.findByText(name)).closest("li")!;
    expect(await row("Ana Ace")).toHaveTextContent("Jan 4, 2027 – Feb 28, 2027");
    expect(await row("Ana Ace")).toHaveTextContent("Tuesday 5:00 PM");
    expect(await row("Ben Bow")).toHaveTextContent("Stopped Jan 20, 2027: left the organization");
    expect(await row("Cy Cole")).toHaveTextContent("Stopped before the start: no parental consent");
    expect(await row("Di Done")).not.toHaveTextContent("Stopped");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Enrolled (1)", "Finished or stopped (3)"]);
  });

  it("a program with enrollments is retired, never deleted", async () => {
    renderAt("/programs/p1", async () => program());
    await userEvent.click(await screen.findByRole("button", { name: "Retire" }));
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retire program" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/programs/p1/retire", {}));
  });

  it("a draft takes no athletes and can be deleted, which leads back to the list", async () => {
    renderAt("/programs/p1", async () => program({ status: "draft", everEnrolled: false, enrollments: [] }));
    expect(await screen.findByText(/edit and publish it/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add athlete" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    api.get.mockResolvedValue([]);
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete program" }));
    await waitFor(() => expect(window.location.pathname).toBe("/programs"));
    expect(api.delete).toHaveBeenCalledWith("/programs/p1");
  });

  it("a retired program offers neither athletes nor retiring again", async () => {
    renderAt("/programs/p1", async () => program({ status: "retired" }));
    expect(await screen.findByText("Retired")).toBeInTheDocument();
    for (const name of ["Add athlete", "Retire", "Delete"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("says when it does not exist", async () => {
    renderAt("/programs/nope", notFound);
    expect(await screen.findByText("This program was not found.")).toBeInTheDocument();
  });
});
