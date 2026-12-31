import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { format } from "date-fns";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CoachSessionView } from "@shared/training-sessions";
import { coachSession } from "@/components/sessions/__tests__/coach-session";
import Sessions from "../sessions";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));
const auth = vi.hoisted(() => ({ role: "coach", organizationId: "o1" }));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { id: "u1" }, organizationContext: auth.organizationId, userOrganizations: [{ organizationId: auth.organizationId, role: auth.role }] }),
}));

const week = (sessions: CoachSessionView[]) => ({ timeZone: "America/Chicago", today: "2027-01-05", weekStart: "2027-01-04", sessions });
let weekResponse: (date?: string) => Promise<unknown>;
const renderPage = (sessions: CoachSessionView[], url = "/sessions") => {
  weekResponse = async (date) => ({ ...week(sessions), weekStart: date ?? "2027-01-04" });
  api.get.mockImplementation(async (url: string, params?: { week?: string }) => (url.endsWith("/session-locations") ? [] : weekResponse(params?.week)));
  window.history.replaceState(null, "", url);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = () => <QueryClientProvider client={client}><Sessions /></QueryClientProvider>;
  const { rerender } = render(page());
  return { rerender: () => rerender(page()) };
};
const row = async (name: string) => (await screen.findByText(name)).closest("li")!;
const openMenu = async (name: string) => userEvent.click(within(await row(name)).getByRole("button", { name: `Actions for ${name}` }));

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  auth.role = "coach";
  auth.organizationId = "o1";
  api.post.mockResolvedValue({});
  api.delete.mockResolvedValue({});
});

describe("Sessions page", () => {
  it("groups the week by day, with time, place and how many are booked", async () => {
    renderPage([coachSession({ replies: { yes: 2, no: 1, none: 1 } }), coachSession({ id: "s2", name: "Speed", sessionDate: "2027-01-07", startTime: "09:00", endTime: "10:00", bookedCount: 0 })]);
    expect(await row("Acceleration")).toHaveTextContent("5:00 PM – 6:15 PM");
    expect(await row("Acceleration")).toHaveTextContent("Austin");
    expect(await row("Acceleration")).toHaveTextContent("4 of 6 booked");
    expect(await row("Acceleration")).toHaveTextContent("2 yes · 1 no · 1 no reply");
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Tuesday, January 5 (today)", "Thursday, January 7"]);
    expect(screen.getByText(/Jan 4 – Jan 10, 2027/)).toBeInTheDocument();
    expect(screen.getByText(/Central Time/)).toBeInTheDocument();
  });

  it("opens the roster from the name, also after the session, and counts missing waivers", async () => {
    renderPage([coachSession({ missingWaivers: 1 }), coachSession({ id: "s2", name: "Speed", missingWaivers: 0, ended: true }), coachSession({ id: "s3", name: "Agility", missingWaivers: 2 })]);
    expect(await row("Acceleration")).toHaveTextContent("1 missing waiver");
    expect(await row("Agility")).toHaveTextContent("2 missing waivers");
    expect(await row("Speed")).not.toHaveTextContent("waiver");
    expect(within(await row("Speed")).getByRole("link", { name: "Speed" })).toHaveAttribute("href", "/sessions/s2");
  });

  it("links to the evaluation requests, and shows on a session how many wait", async () => {
    renderPage([coachSession({ bookingMode: "request", waitingRequests: 2 }), coachSession({ id: "s2", name: "Speed", waitingRequests: 1 }), coachSession({ id: "s3", name: "Agility" })]);
    expect(within(await row("Acceleration")).getByRole("link", { name: "2 requests" })).toHaveAttribute("href", "/sessions/requests");
    expect(within(await row("Speed")).getByRole("link", { name: "1 request" })).toBeInTheDocument();
    expect(await row("Agility")).not.toHaveTextContent("request");
    expect(screen.getByRole("link", { name: "Requests" })).toHaveAttribute("href", "/sessions/requests");
  });

  it("before cancelling, says that the families who requested are told by email, and offers the line for it", async () => {
    renderPage([coachSession({ bookingMode: "request", bookedCount: 0, everBooked: false, waitingRequests: 2 })]);
    await openMenu("Acceleration");
    await userEvent.click(await screen.findByRole("menuitem", { name: "Cancel session" }));
    expect(await screen.findByText(/2 families requested it.* told by email/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/Line for the email/), "Rain");
    await userEvent.click(screen.getByRole("button", { name: "Cancel session" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/sessions/s1/cancel", { note: "Rain" }));
  });

  it("says in words what is a draft, cancelled, full, hidden or coach-assigned", async () => {
    renderPage([
      coachSession({ id: "a", name: "A", status: "draft" }),
      coachSession({ id: "b", name: "B", status: "cancelled", bookedCount: 0 }),
      coachSession({ id: "c", name: "C", spots: 3, bookingMode: "coach_assigned", hidden: true, levels: ["adult"] }),
    ]);
    expect(within(await row("A")).getByText("Draft")).toBeInTheDocument();
    expect(within(await row("B")).getByText("Cancelled")).toBeInTheDocument();
    expect(await row("B")).not.toHaveTextContent("booked");
    for (const label of ["Full", "Coach-assigned", "Hidden", "Adult"]) expect(within(await row("C")).getByText(label)).toBeInTheDocument();
    expect(await row("C")).toHaveTextContent("4 of 3 booked");
    expect(within(await row("A")).queryByText("Full")).toBeNull();
  });

  it("moves between weeks", async () => {
    renderPage([]);
    expect(await screen.findByText(/no sessions this week/i)).toBeInTheDocument();
    expect(api.get).toHaveBeenLastCalledWith("/organizations/o1/sessions", { week: undefined });
    await userEvent.click(screen.getByRole("button", { name: "Next week" }));
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith("/organizations/o1/sessions", { week: "2027-01-11" }));
    expect(await screen.findByText("Jan 11 – Jan 17, 2027")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Previous week" }));
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith("/organizations/o1/sessions", { week: "2027-01-04" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "This week" })).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Next week" }));
    await userEvent.click(await screen.findByRole("button", { name: "This week" }));
    await waitFor(() => expect(window.location.search).toBe("?view=week"));
  });

  it("cancels a booked session after a confirmation; it cannot be deleted", async () => {
    renderPage([coachSession()]);
    await openMenu("Acceleration");
    expect(screen.queryByRole("menuitem", { name: /delete/i })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Cancel session" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/4 athletes are booked. Families with a verified email address are told by email/i);
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/sessions/s1/cancel", {}));
  });

  it("sends the coach's line for the email; a draft and an empty session have no such line", async () => {
    renderPage([coachSession(), coachSession({ id: "s2", name: "Planned", status: "draft" }), coachSession({ id: "s3", name: "Empty", bookedCount: 0 })]);
    for (const [name, text] of [["Planned", /draft, so no email is sent/i], ["Empty", /stays in the list as cancelled/i]] as const) {
      await openMenu(name);
      await userEvent.click(screen.getByRole("menuitem", { name: "Cancel session" }));
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent(text);
      expect(within(dialog).queryByRole("textbox")).toBeNull();
      await userEvent.click(within(dialog).getByRole("button", { name: "Keep session" }));
    }
    await openMenu("Acceleration");
    await userEvent.click(screen.getByRole("menuitem", { name: "Cancel session" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByRole("textbox", { name: "Line for the email (optional)" }), "Rain.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel session" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/sessions/s1/cancel", { note: "Rain." }));
  });

  it("deletes a session nobody was ever booked on, and shows why when the server refuses", async () => {
    renderPage([coachSession({ bookedCount: 0, everBooked: false })]);
    api.delete.mockRejectedValue(new Error("An athlete was booked on this session"));
    await openMenu("Acceleration");
    await userEvent.click(screen.getByRole("menuitem", { name: "Delete session" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete session" }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/sessions/s1"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "An athlete was booked on this session", variant: "destructive" })));
  });

  it("offers no action on an ended session with bookings, and no edit on a cancelled one", async () => {
    renderPage([coachSession({ id: "a", name: "A", ended: true }), coachSession({ id: "b", name: "B", status: "cancelled", everBooked: false, bookedCount: 0 })]);
    expect(within(await row("A")).queryByRole("button")).toBeNull();
    await openMenu("B");
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Delete session"]);
  });

  it("a program date can be cancelled, never deleted", async () => {
    renderPage([coachSession({ programId: "p1", everBooked: false, bookedCount: 0 })]);
    await openMenu("Acceleration");
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual(["Edit", "Add to Google Calendar", "Apple Calendar or Outlook (.ics file)", "Cancel session"]);
  });

  it.each(["published", "draft"] as const)("adds a %s session to the coach's calendar from its menu", async (status) => {
    renderPage([coachSession({ status, focus: "Starts" })]);
    await openMenu("Acceleration");
    const url = new URL(screen.getByRole("menuitem", { name: "Add to Google Calendar" }).getAttribute("href")!);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ text: "Acceleration", dates: "20270105T230000Z/20270106T001500Z", location: "1 Track Rd", details: "Starts" });
  });

  it("explains a 404: Sessions is off", async () => {
    renderPage([]);
    weekResponse = async () => { throw Object.assign(new Error("Not found"), { status: 404 }); };
    await userEvent.click(await screen.findByRole("button", { name: "Next week" }));
    expect(await screen.findByText(/sessions is off/i)).toBeInTheDocument();
  });

  it("never shows another organization's sessions while the chosen one loads", async () => {
    const { rerender } = renderPage([coachSession()]);
    await row("Acceleration");
    weekResponse = () => new Promise(() => {});
    auth.organizationId = "o2";
    rerender();
    expect(await screen.findByText("Loading sessions...")).toBeInTheDocument();
    expect(screen.queryByText("Acceleration")).toBeNull();
  });

  it("does not load anything for an athlete", () => {
    auth.role = "athlete";
    renderPage([]);
    expect(api.get).not.toHaveBeenCalled();
  });
});

describe("Sessions page, month view", () => {
  const january = "/sessions?view=month&month=2027-01";
  const dayButton = (name: RegExp) => screen.findByRole("button", { name });
  const lastWeekParams = () => api.get.mock.calls.filter(([url]) => url === "/organizations/o1/sessions").slice(-1)[0][1];

  it("asks for the weeks of the month and puts each session on its day", async () => {
    renderPage([coachSession({ replies: { yes: 2, no: 1, none: 1 } }), coachSession({ id: "s2", name: "Speed", sessionDate: "2027-01-07" })], january);
    expect(await dayButton(/^Tuesday, January 5, 1 session$/)).toHaveAttribute("aria-current", "date");
    expect(await dayButton(/^Thursday, January 7, 1 session$/)).toBeInTheDocument();
    expect(await dayButton(/^Friday, January 8, no sessions$/)).toBeInTheDocument();
    expect(screen.getByText("January 2027")).toBeInTheDocument();
    expect(lastWeekParams()).toEqual({ week: "2026-12-28", weeks: 5 });
    expect(screen.getByRole("link", { name: /5:00 PM Speed/ })).toHaveAttribute("href", "/sessions/s2");
  });

  it("starts on today, and lists the sessions of the chosen day", async () => {
    renderPage([coachSession({ replies: { yes: 2, no: 1, none: 1 } }), coachSession({ id: "s2", name: "Speed", sessionDate: "2027-01-07" })], january);
    expect(await row("Acceleration")).toHaveTextContent("4 of 6 booked");
    expect(await row("Acceleration")).toHaveTextContent("2 yes · 1 no · 1 no reply");
    expect(await dayButton(/January 5,/)).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(await dayButton(/January 7,/));
    expect(screen.getByRole("heading", { level: 2, name: "Thursday, January 7" })).toBeInTheDocument();
    expect(await row("Speed")).toHaveTextContent("booked");
    await userEvent.click(await dayButton(/January 8,/));
    expect(screen.getByText("No sessions this day.")).toBeInTheDocument();
  });

  it("marks cancelled and draft sessions, and cuts a full day at three", async () => {
    renderPage([
      coachSession({ id: "a", name: "A", status: "cancelled" }),
      coachSession({ id: "b", name: "B", status: "draft" }),
      coachSession({ id: "c", name: "C" }),
      coachSession({ id: "d", name: "D" }),
    ], january);
    expect(await screen.findByRole("link", { name: /A \(cancelled\)/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Draft: B/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1 more on Tuesday, January 5" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /PM D$/ })).toBeNull();
  });

  it("moves between months, also across a year, and a month that starts on a Sunday has six weeks", async () => {
    renderPage([], january);
    await userEvent.click(await screen.findByRole("button", { name: "Previous month" }));
    await waitFor(() => expect(lastWeekParams()).toEqual({ week: "2026-11-30", weeks: 5 }));
    expect(await screen.findByText("December 2026")).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "This month" }));
    expect(await screen.findByText("January 2027")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "This month" })).toBeNull();
    window.history.pushState(null, "", "/sessions?view=month&month=2027-08");
    await waitFor(() => expect(lastWeekParams()).toEqual({ week: "2027-07-26", weeks: 6 }));
  });

  it("switches from the week to its month and back to the week of the chosen day", async () => {
    renderPage([coachSession()], "/sessions?week=2027-01-04");
    await row("Acceleration");
    await userEvent.click(screen.getByRole("button", { name: "Month" }));
    await userEvent.click(await dayButton(/January 20,/));
    await userEvent.click(screen.getByRole("button", { name: "Week" }));
    await waitFor(() => expect(lastWeekParams()).toEqual({ week: "2027-01-20" }));
  });

  it("opens the week of a chosen day of the month before, and switching adds no history", async () => {
    renderPage([], january);
    const length = window.history.length;
    await userEvent.click(await dayButton(/December 30,/));
    await userEvent.click(screen.getByRole("button", { name: "Week" }));
    await waitFor(() => expect(lastWeekParams()).toEqual({ week: "2026-12-30" }));
    await userEvent.click(await screen.findByRole("button", { name: "Month" }));
    expect(window.history.length).toBe(length);
  });

  it("stays in the month when a link leads back with only a week", async () => {
    sessionStorage.setItem("sessions-view", "month");
    renderPage([coachSession({ sessionDate: "2027-03-09" })], "/sessions?week=2027-03-09");
    expect(await screen.findByText("March 2027")).toBeInTheDocument();
    expect(await dayButton(/March 9,/)).toHaveAttribute("aria-pressed", "true");
  });

  it("does not show a day as empty while the next month loads", async () => {
    renderPage([coachSession()], january);
    await dayButton(/January 5, 1 session/);
    weekResponse = () => new Promise(() => {});
    await userEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(await screen.findByText("Loading sessions...")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /no sessions/ })).toBeNull();
    expect(screen.queryByText("No sessions this day.")).toBeNull();
    expect(screen.getByRole("button", { name: "Next month" })).toHaveFocus();
  });

  it.each(["month=2027-13", "month=abc"])("shows this month for an invalid value in the address: %s", async (bad) => {
    renderPage([], `/sessions?view=month&${bad}`);
    await screen.findByRole("button", { name: "Next month" });
    expect(screen.getByText(format(new Date(), "MMMM yyyy"))).toBeInTheDocument();
  });

  it("ignores a day that does not exist", async () => {
    renderPage([], `${january}&day=2027-02-30`);
    expect(await dayButton(/January 5,/)).toHaveAttribute("aria-pressed", "true");
  });

  it("explains a 404 and never shows another organization's sessions", async () => {
    const { rerender } = renderPage([coachSession()], january);
    await dayButton(/January 5, 1 session/);
    weekResponse = () => new Promise(() => {});
    auth.organizationId = "o2";
    rerender();
    expect(await screen.findByText("Loading sessions...")).toBeInTheDocument();
    expect(screen.queryByText("Acceleration")).toBeNull();
    weekResponse = async () => { throw Object.assign(new Error("Not found"), { status: 404 }); };
    auth.organizationId = "o3";
    rerender();
    expect(await screen.findByText(/sessions is off/i)).toBeInTheDocument();
  });
});
