import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";
import { todayIn } from "@shared/session-athletes";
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
  id: "e1", athleteId: "a1", name: "Ana Ace", weeklyTimes: [{ id: "t1", from: null, until: null }], startDate: "2027-01-04", endDate: "2027-03-01", endedOn: null, endReason: null, current: true, ...over,
});
const program = (over: Partial<ProgramDetail> = {}): ProgramDetail => ({
  id: "p1", organizationId: "o1", name: "Founding", weeks: 8, levels: ["middle_school", "high_school"], shownPublicly: false, status: "published", timeZone: "America/Chicago",
  weeklyTimes: [{ id: "t1", dayOfWeek: 2, startTime: "17:00", endTime: "18:00", spots: 1, location: { id: "l1", publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false }, startsOn: null, endsOn: null, groupId: "t1" }], cancelledDates: [],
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

describe("changes to a program (G8-G10, G14)", () => {
  const choose = async (of: string, item: string) => {
    await userEvent.click(await screen.findByRole("button", { name: `Actions for ${of}` }));
    await userEvent.click(await screen.findByRole("menuitem", { name: item }));
    return within(await screen.findByRole("dialog"));
  };
  const L1 = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e";
  const location = { id: L1, publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false };
  const time = { ...program().weeklyTimes[0], location };
  const serve = (p: ProgramDetail) => renderAt("/programs/p1", (async (url: string) => (url.endsWith("/session-locations") ? [location] : p)) as any);
  const planned = (plan: object) => api.post.mockImplementation(async () => ({ planId: "v1", ...plan }));

  it("removes an athlete from a chosen day; one who is finished has no actions", async () => {
    serve(program({ enrollments: [enrollment({ startDate: "2099-01-05", endDate: "2099-03-02" }), enrollment({ id: "e2", name: "Ben Bow", current: false })] }));
    const dialog = await choose("Ana Ace", "Remove from program");
    expect(screen.queryByRole("button", { name: "Actions for Ben Bow" })).toBeNull();
    expect(dialog.getByLabelText("First day without the athlete")).toHaveValue(todayIn("America/Chicago")); // not the start: a date can lie before it (G14)
    fireEvent.change(dialog.getByLabelText("First day without the athlete"), { target: { value: "2099-01-12" } });
    api.post.mockRejectedValueOnce(new Error("This enrollment is over."));
    await userEvent.click(dialog.getByRole("button", { name: "Remove athlete" }));
    expect(await dialog.findByText("This enrollment is over.")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Remove athlete" }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/programs/p1/enrollments/e1/remove", { fromDate: "2099-01-12" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows weekly times with their first and last day, and a planned stop in the future", async () => {
    serve(program({
      weeklyTimes: [{ ...time, endsOn: "2099-02-02" }, { ...time, id: "t2", dayOfWeek: 4, startsOn: "2099-02-02" }, { ...time, id: "t0", dayOfWeek: 5, endsOn: "2020-01-06" }],
      enrollments: [enrollment({ endDate: "2099-03-02", endedOn: "2099-02-10", endReason: "removed_by_coach", weeklyTimes: [{ id: "t1", from: null, until: "2099-02-02" }, { id: "t2", from: "2099-02-02", until: null }] })],
    }));
    const row = (await screen.findByText("Ana Ace")).closest("li")!;
    expect(row).toHaveTextContent("Tuesday 5:00 PM (until Feb 1), Thursday 5:00 PM (from Feb 2)");
    expect(row).toHaveTextContent("Stops Feb 10, 2099: removed by a coach");
    expect(screen.getByText(/Tuesday, 5:00 PM – 6:00 PM \(until Feb 1\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Friday/)).toBeNull();
    expect(screen.getAllByRole("button", { name: /Actions for (Tuesday|Thursday)/ })).toHaveLength(1);
  });

  it("changes a weekly time only after the coach saw the dates", async () => {
    planned({ dates: [{ from: "2099-01-06", to: "2099-01-07" }], stays: ["2099-01-15"], athletes: 2, notMoved: [{ name: "Cy Cole", sessionDate: "2099-01-07" }] });
    serve(program({ weeklyTimes: [time] }));
    const dialog = await choose("Tuesday 5:00 PM", "Change from a week");
    fireEvent.change(dialog.getByLabelText("From the week of"), { target: { value: "2099-01-07" } });
    fireEvent.change(dialog.getByLabelText("Start time"), { target: { value: "17:30" } });
    await userEvent.click(dialog.getByRole("button", { name: "Check" }));
    const body = { fromWeek: "2099-01-07", weeklyTime: { dayOfWeek: 2, startTime: "17:30", endTime: "18:00", locationId: L1, spots: 1 } };
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/programs/p1/weekly-times/t1", body));
    expect(await dialog.findByText("From the week of Jan 5, 2099")).toBeInTheDocument();
    for (const text of [/Tue, Jan 6 moves to Wed, Jan 7/, /Thu, Jan 15/, /Cy Cole/, /2 athletes are booked/]) expect(dialog.getAllByText(text).length).toBeGreaterThan(0);

    // Someone else changed it: the new list, nothing saved
    api.post.mockRejectedValueOnce(Object.assign(new Error("Something changed."), { details: { plan: { planId: "v2", dates: [], stays: [], athletes: 0, notMoved: [] } } }));
    await userEvent.click(dialog.getByRole("button", { name: "Change weekly time" }));
    expect(await dialog.findByText("Something changed.")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Change weekly time" }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/programs/p1/weekly-times/t1", { ...body, planId: "v2" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("ends a weekly time", async () => {
    planned({ dates: [{ from: "2099-01-06", to: null }], stays: [], athletes: 1, notMoved: [] });
    serve(program({ weeklyTimes: [time] }));
    const dialog = await choose("Tuesday 5:00 PM", "End from a week");
    expect(dialog.queryByLabelText("Start time")).toBeNull();
    fireEvent.change(dialog.getByLabelText("From the week of"), { target: { value: "2099-01-07" } });
    await userEvent.click(dialog.getByRole("button", { name: "Check" }));
    expect(await dialog.findByText("Dates to cancel (1)")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "End weekly time" }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/programs/p1/weekly-times/t1", { fromWeek: "2099-01-07", weeklyTime: null, planId: "v1" }));
  });

  it("adds a make-up for a cancelled date, and names who is placed and who is not", async () => {
    planned({ placed: [{ name: "Ana Ace", warnings: ["paused"] }, { name: "Di Done", warnings: ["over_capacity"] }], notPlaced: [{ name: "Ben Bow", reason: "Not enrolled in the program on that date." }] });
    serve(program({ weeklyTimes: [time], cancelledDates: [{ sessionId: L1, sessionDate: "2099-01-06", startTime: "17:00", endTime: "18:00", location, spots: 1 }] }));
    await userEvent.click(await screen.findByRole("button", { name: "Add make-up date for Jan 6" }));
    const dialog = within(await screen.findByRole("dialog"));
    fireEvent.change(dialog.getByLabelText("Date"), { target: { value: "2099-01-09" } });
    await userEvent.click(dialog.getByRole("button", { name: "Check" }));
    expect(await dialog.findByText("Placed on it (2)")).toBeInTheDocument();
    expect(dialog.getByText("There are more athletes than spots.")).toBeInTheDocument();
    expect(dialog.getByText(/The athlete is paused/)).toBeInTheDocument();
    expect(dialog.getByText(/Not enrolled in the program/)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Add make-up date" }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/programs/p1/make-ups", { sessionId: L1, sessionDate: "2099-01-09", startTime: "17:00", endTime: "18:00", locationId: L1, spots: 1, planId: "v1" }));
  });
});
