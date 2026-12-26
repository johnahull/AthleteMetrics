import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { todayIn } from "@shared/session-athletes";
import type { EnrollmentPlan, EnrollmentView, PlannedDate, ProgramDetail, TimesPlan } from "@shared/training-programs";
import { ChangeTimesDialog, EnrollDialog } from "../EnrollDialog";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const location = { id: "l1", publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false };
const program: ProgramDetail = {
  id: "p1", organizationId: "o1", name: "Founding", weeks: 3, levels: ["middle_school", "high_school"], shownPublicly: false, status: "published", timeZone: "America/Chicago", enrollments: [], cancelledDates: [],
  weeklyTimes: [
    { id: "tue", dayOfWeek: 2, startTime: "17:00", endTime: "18:00", spots: 2, location, startsOn: null, endsOn: null, groupId: "tue" }, { id: "thu", dayOfWeek: 4, startTime: "17:00", endTime: "18:00", spots: 2, location, startsOn: null, endsOn: null, groupId: "thu" },
  ],
  enrolledCount: 0, everEnrolled: false, updatedAt: "2027-01-01T00:00:00.000Z",
};
const date = (sessionDate: string, status: PlannedDate["status"], alternatives: PlannedDate[] = [], weeklyTimeId = "tue") =>
  ({ key: `${weeklyTimeId}:${sessionDate}`, weeklyTimeId, sessionDate, startTime: "17:00", endTime: "18:00", location: "Austin", status, alternatives });
const plan = (over: Partial<EnrollmentPlan> = {}): EnrollmentPlan => ({
  planId: "v1", endDate: "2027-01-25", dates: [date("2027-01-05", "book"), date("2027-01-12", "book")], warnings: [], otherPrograms: [], missingWaiver: false, ...over,
});
const input = { athleteId: "a1", startDate: "2027-01-04", weeklyTimeIds: ["tue"] };
const PREVIEW = "/programs/p1/enrollments/preview";
let previewed: () => Promise<unknown>;
let saved: () => Promise<unknown>;

/** Up to the list of dates */
const openPlan = async (first: EnrollmentPlan | Error) => {
  previewed = async () => { if (first instanceof Error) throw first; return first; };
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EnrollDialog program={program} /></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: "Add athlete" }));
  await userEvent.click(await screen.findByRole("button", { name: "Ana Ace" }));
  expect(screen.getByRole("button", { name: "Check dates" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2027-01-04" } });
  await userEvent.click(screen.getByRole("checkbox", { name: /tuesday, 5:00 PM/i }));
  await userEvent.click(screen.getByRole("button", { name: "Check dates" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith(PREVIEW, input));
};
const saveCalls = () => api.post.mock.calls.filter(([url]) => url === "/programs/p1/enrollments");

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue({ athletes: [{ athleteId: "a1", name: "Ana Ace", status: "cleared" }] });
  saved = async () => ({ id: "e1" });
  api.post.mockImplementation((url: string) => (url === PREVIEW ? previewed() : saved()));
});

describe("EnrollDialog", () => {
  it("shows every date, what is skipped and why, and saves only after the confirmation", async () => {
    await openPlan(plan({
      dates: [date("2027-01-05", "past"), date("2027-01-12", "cancelled"), date("2027-01-19", "book"), date("2027-02-02", "already_booked"), { ...date("2027-02-09", "moved"), movedTo: "2027-02-20" }], missingWaiver: true,
    }));
    expect(await screen.findByText("Dates to book (2)")).toBeInTheDocument();
    expect(screen.getByText("Skipped, not made up (3)")).toBeInTheDocument();
    for (const text of [/Tue, Jan 5, 5:00 PM.*past/, /Tue, Jan 12, 5:00 PM.*cancelled/, /Tue, Feb 2.*already booked/, /Tue, Feb 9, 5:00 PM: moved to Sat, Feb 20/]) {
      expect(screen.getAllByRole("listitem").some((li) => text.test(li.textContent!)), String(text)).toBe(true);
    }
    expect(screen.getByText(/no waiver is on file/i)).toBeInTheDocument();
    expect(saveCalls()).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Enroll" }));
    await waitFor(() => expect(saveCalls()).toEqual([["/programs/p1/enrollments", { ...input, planId: "v1", fullDates: {} }]]));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Ana Ace enrolled" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("each full date needs an answer: past the limit, skip, or another time that week", async () => {
    const thursday = date("2027-01-07", "book", [], "thu");
    await openPlan(plan({ dates: [date("2027-01-05", "full", [thursday]), date("2027-01-12", "full")] }));
    const enroll = await screen.findByRole("button", { name: "Enroll" });
    expect(enroll).toBeDisabled();
    await userEvent.click(within(screen.getByRole("radiogroup", { name: "Tue, Jan 5, 5:00 PM" })).getByRole("radio", { name: "Use Thu, Jan 7, 5:00 PM" }));
    expect(enroll).toBeDisabled();
    const second = within(screen.getByRole("radiogroup", { name: "Tue, Jan 12, 5:00 PM" }));
    expect(second.getAllByRole("radio")).toHaveLength(2);
    await userEvent.click(second.getByRole("radio", { name: "Add past the limit" }));
    await userEvent.click(enroll);
    await waitFor(() => expect(saveCalls()[0][1].fullDates).toEqual({ "tue:2027-01-05": "thu", "tue:2027-01-12": "add" }));
  });

  it("marks the dates on which the athlete fits no level, and asks to enroll anyway", async () => {
    const other = { ...date("2027-01-12", "full", [{ ...date("2027-01-14", "book", [], "thu"), wrongLevel: true }]), wrongLevel: true as const };
    await openPlan(plan({ dates: [date("2027-01-05", "book"), { ...date("2027-01-19", "book"), wrongLevel: true }, other] }));
    expect(await screen.findByText(/fits none of the levels of this program on the dates marked "other level"/)).toBeInTheDocument();
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Tue, Jan 5, 5:00 PM", "Tue, Jan 19, 5:00 PM: other level"]);
    await userEvent.click(screen.getByRole("radio", { name: "Use Thu, Jan 14, 5:00 PM: other level" }));
    expect(screen.getByRole("button", { name: "Enroll anyway" })).toBeEnabled();
  });

  it("names every warning before the coach continues", async () => {
    await openPlan(plan({ warnings: ["paused", "no_parent_email"], otherPrograms: ["Speed"] }));
    for (const text of ["The athlete is paused.", "The athlete is a minor with no parent email on file.", "The athlete is also in Speed during these weeks."]) expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enroll anyway" })).toBeEnabled();
  });

  it("when something changed, it shows the new list, forgets the answers and saves with the new plan", async () => {
    await openPlan(plan({ dates: [date("2027-01-05", "full")] }));
    await userEvent.click(await screen.findByRole("radio", { name: "Skip this date" }));
    const next = plan({ planId: "v2", dates: [date("2027-01-05", "full"), date("2027-01-12", "full")] });
    saved = async () => { throw Object.assign(new Error("Something changed since you saw this list."), { details: { code: "plan_changed", plan: next } }); };
    await userEvent.click(screen.getByRole("button", { name: "Enroll" }));
    expect(await screen.findByText(/something changed/i)).toBeInTheDocument();
    expect(screen.getByText(/full dates \(2\)/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enroll" })).toBeDisabled();
    for (const radio of screen.getAllByRole("radio", { name: "Skip this date" })) { expect(radio).not.toBeChecked(); await userEvent.click(radio); }
    await userEvent.click(screen.getByRole("button", { name: "Enroll" }));
    await waitFor(() => expect(saveCalls()[1][1].planId).toBe("v2"));
  });

  it("says why an athlete cannot be enrolled, with a way to the profile when the group is missing", async () => {
    await openPlan(Object.assign(new Error("This athlete has no date of birth."), { details: { code: "needs_age_group" } }));
    expect(await screen.findByText("This athlete has no date of birth.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open profile" })).toHaveAttribute("href", "/athletes/a1");
    expect(screen.queryByRole("button", { name: /enroll/i })).toBeNull();
  });
});

describe("weekly times that change (G14)", () => {
  it("offers a time and the one that replaces it as one choice, and none that is over", async () => {
    const [tue, thu] = program.weeklyTimes;
    const weeklyTimes = [{ ...tue, endsOn: "2099-01-05" }, { ...tue, id: "wed", dayOfWeek: 3, startsOn: "2099-01-05", groupId: "tue" }, { ...thu, endsOn: "2020-01-06" }];
    render(<QueryClientProvider client={new QueryClient()}><EnrollDialog program={{ ...program, weeklyTimes }} /></QueryClientProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Add athlete" }));
    await userEvent.click(await screen.findByRole("button", { name: "Ana Ace" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByText(/Tuesday.*until Jan 4.*; then Wednesday.*from Jan 5/)).toBeInTheDocument();
  });
});

describe("ChangeTimesDialog (G8)", () => {
  const enrollment: EnrollmentView = { id: "e1", athleteId: "a1", name: "Ana Ace", weeklyTimes: [{ id: "tue", from: null, until: null }], startDate: "2099-01-05", endDate: "2099-03-02", endedOn: null, endReason: null, current: true };
  it("starts with the times the athlete has, shows what goes and what comes, and saves with the plan", async () => {
    const onClose = vi.fn();
    const answer: TimesPlan = { ...plan({ dates: [date("2099-01-08", "book", [], "thu"), date("2099-01-15", "cancelled_by_family", [], "thu"), date("2099-01-22", "already_booked", [], "thu")] }), removed: [date("2099-01-06", "book")] };
    api.post.mockImplementation(async (url: string) => (url.endsWith("/preview") ? answer : { id: "e1" }));
    render(<QueryClientProvider client={new QueryClient()}><ChangeTimesDialog program={program} enrollment={enrollment} onClose={onClose} /></QueryClientProvider>);
    expect(screen.queryByRole("button", { name: "Change athlete" })).toBeNull();
    expect(screen.getByLabelText("First day of the change")).toHaveValue(todayIn(program.timeZone));
    expect(screen.getByRole("checkbox", { name: /tuesday/i })).toBeChecked();
    await userEvent.click(screen.getByRole("checkbox", { name: /tuesday/i }));
    await userEvent.click(screen.getByRole("checkbox", { name: /thursday/i }));
    await userEvent.click(screen.getByRole("button", { name: "Check dates" }));
    const body = { fromDate: todayIn(program.timeZone), weeklyTimeIds: ["thu"] };
    expect(await screen.findByText("No longer booked (1)")).toBeInTheDocument();
    expect(api.post).toHaveBeenCalledWith("/programs/p1/enrollments/e1/weekly-times/preview", body);
    expect(screen.getByText("Dates from then (2)")).toBeInTheDocument();
    expect(screen.getByText(/cancelled by the family/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Save new times" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/programs/p1/enrollments/e1/weekly-times", { ...body, planId: "v1", fullDates: {} }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});
