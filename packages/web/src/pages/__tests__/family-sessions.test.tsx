import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";
import type { FamilyAthlete, FamilyBooking, FamilyPlace, FamilySession } from "@shared/family-sessions";
import MySession from "../my-session";
import MySessions from "../my-sessions";
import MySessionsSchedule from "../my-sessions-schedule";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const auth = vi.hoisted(() => ({ user: {} as object }));
vi.mock("@/lib/auth", () => ({ useAuth: () => auth }));
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));
const ics = vi.hoisted(() => ({ downloadICS: vi.fn() }));
vi.mock("@/utils/event-calendar", async (original) => ({ ...(await original<object>()), ...ics }));

const ana: FamilyAthlete = { id: "a1", name: "Ana Lee", isSelf: false };
const ben: FamilyAthlete = { id: "a2", name: "Ben Lee", isSelf: false };
const self: FamilyAthlete = { id: "me", name: "Sam Self", isSelf: true };
const place = (athleteId: string, over: Partial<FamilyPlace> = {}): FamilyPlace => ({ athleteId, bookingId: null, canCancel: false, refusal: null, needsWaiver: false, ...over });
const booked = (athleteId: string, over: Partial<FamilyPlace> = {}) => place(athleteId, { bookingId: `b-${athleteId}`, canCancel: true, ...over });
const session = (over: Partial<FamilySession> = {}): FamilySession => ({
  id: "s1", organizationId: "o1", name: "Acceleration", focus: "First steps", levels: ["middle_school", "high_school"], sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:15", timeZone: "America/Chicago",
  startsAt: "2027-01-05T23:00:00.000Z", endsAt: "2027-01-06T00:15:00.000Z", area: "Austin", address: null, mapUrl: null, availability: "open", places: [place("a1")], ...over,
});
const ORG = { id: "o1", name: "Big Org", contactNumber: "512-555-0100", messageFull: "This session is full. Text us about other times.", waiverUrl: "https://example.com/waiver" };
const schedule = (sessions: FamilySession[], athletes = [ana]) => ({ athletes, organizations: [ORG], sessions });
const booking = (over: Partial<FamilyBooking> = {}): FamilyBooking => ({
  bookingId: "b1", sessionId: "s1", organizationName: "Big Org", name: "Acceleration", sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:15",
  timeZone: "America/Chicago", startsAt: "2027-01-05T23:00:00.000Z", endsAt: "2027-01-06T00:15:00.000Z", focus: null, area: "Austin", address: "1 Track Rd", mapUrl: null, outcome: "upcoming", coachAssigned: false, canCancel: true, ...over,
});
const refused = (status: number, message: string) => Object.assign(new Error(message), { status, details: { message } });

let answers: Record<string, unknown>;
const show = (path: string) => {
  window.history.replaceState(null, "", path);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Route path="/my-sessions"><MySessions /></Route>
      <Route path="/my-sessions/schedule"><MySessionsSchedule /></Route>
      {path !== "/my-sessions/schedule" && <Route path="/my-sessions/:id"><MySession /></Route>}
    </QueryClientProvider>,
  );
};

// The fixtures are in January 2027: the calendar buttons are only there until a session ends
afterEach(() => vi.useRealTimers());
const calendar = async (item: string | RegExp, button = "Add to calendar") => {
  await userEvent.click(screen.getByRole("button", { name: button }));
  return screen.findByRole("menuitem", { name: item });
};

beforeEach(() => {
  vi.setSystemTime(new Date("2026-12-27T12:00:00Z"));
  vi.clearAllMocks();
  auth.user = { id: "me", role: "parent" };
  answers = { "/athletes/a1/session-info": { organizations: [] } };
  api.get.mockImplementation(async (url: string) => {
    const answer = answers[url] ?? refused(404, "Not found");
    if (answer instanceof Error) throw answer;
    return answer;
  });
  api.post.mockResolvedValue({ id: "new" });
  api.put.mockResolvedValue({});
});

describe("Schedule", () => {
  const show1 = async (data: object) => {
    answers["/my/session-schedule"] = data;
    show("/my-sessions/schedule");
    return screen.findAllByRole("listitem");
  };

  it("groups by day, and says open, full, coach placement or cancelled in words", async () => {
    const rows = await show1(schedule([
      session(), session({ id: "s2", name: "Top speed", availability: "full", places: [place("a1", { refusal: { code: "full", message: "This session is full." } })] }),
      session({ id: "s3", name: "Block", sessionDate: "2027-01-07", availability: "coach_placement" }), session({ id: "s4", name: "Rain", sessionDate: "2027-01-07", availability: "cancelled", places: [] }),
    ]));
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual(["Tuesday, January 5", "Thursday, January 7"]);
    for (const [i, label] of ["Open", "Full", "Coach placement", "Cancelled"].entries()) expect(rows[i]).toHaveTextContent(label);
    expect(rows[0]).toHaveTextContent("5:00 PM – 6:15 PM");
    expect(rows[0]).toHaveTextContent("Austin");
    expect(rows[0]).toHaveTextContent("First steps");
    expect(within(rows[0]).getByRole("link", { name: "Acceleration" })).toHaveAttribute("href", "/my-sessions/s1");
  });

  it("names who is booked, and says why a session cannot be booked (V2)", async () => {
    const rows = await show1(schedule([
      session({ places: [booked("a1"), place("a2")] }),
      session({ id: "s2", places: [place("a1", { refusal: { code: "wrong_level", message: "This session is for a different level." } }), place("a2", { refusal: { code: "wrong_level", message: "This session is for a different level." } })] }),
    ], [ana, ben]));
    expect(rows[0]).toHaveTextContent("Booked: Ana Lee");
    expect(within(rows[1]).getAllByText("This session is for a different level.")).toHaveLength(1);
  });

  it("shows 30 at first and the rest on request", async () => {
    const rows = await show1(schedule(Array.from({ length: 32 }, (_, i) => session({ id: `s${i}`, name: `Session ${i}` }))));
    expect(rows).toHaveLength(30);
    await userEvent.click(screen.getByRole("button", { name: "Show all 32 sessions" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(32);
  });

  it("says so when there is nothing, when Sessions is off, and when it fails", async () => {
    answers["/my/session-schedule"] = schedule([]);
    show("/my-sessions/schedule");
    expect(await screen.findByText("No sessions are planned right now.")).toBeInTheDocument();
  });

  it("points a parent who is not verified to the page that sends the email", async () => {
    auth.user = { id: "me", role: "parent", hasLinkedChildren: true };
    show("/my-sessions/schedule");
    expect(await screen.findByText(/not available for your account/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "My Children" })).toHaveAttribute("href", "/parent-dashboard");
  });
});

describe("Session", () => {
  const show1 = async (over: Partial<FamilySession> = {}, athletes = [ana]) => {
    answers["/my/sessions/s1"] = schedule([session(over)], athletes);
    show("/my-sessions/s1");
    await screen.findByRole("heading", { level: 1 });
  };

  it.each([["1 Track Rd", "LOCATION:1 Track Rd"], [null, "LOCATION:https://maps.example.com/austin"]])("the coach's map link is used, with address %s", async (address, location) => {
    const mapUrl = "https://maps.example.com/austin";
    answers["/my/sessions/s1"] = schedule([session({ address, mapUrl, places: [booked("a1")] })]);
    show("/my-sessions/s1");
    const link = await screen.findByRole("link", { name: "Map" });
    expect(link).toHaveAttribute("href", mapUrl);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    if (address) expect(screen.getByText(address)).toBeInTheDocument();
    await userEvent.click(await calendar(/\.ics file/));
    const text = ics.downloadICS.mock.calls[0][1].replace(/\r\n /g, "");
    expect(text).toContain(`${location}\r\n`);
    expect(text).toContain(address ? `DESCRIPTION:First steps\\nMap: ${mapUrl}\r\n` : "DESCRIPTION:First steps\r\n");
  });

  it("My sessions links to the map of a coming session, not of a past one", async () => {
    const mapUrl = "https://maps.example.com/austin";
    answers["/my/session-bookings"] = { athletes: [{ ...ana, upcoming: [booking({ address: null, mapUrl })], past: [booking({ bookingId: "b2", outcome: "attended", canCancel: false, mapUrl })] }] };
    show("/my-sessions");
    const link = await screen.findByRole("link", { name: "Map of Austin" });
    expect(link).toHaveAttribute("href", mapUrl);
    expect(link.parentElement).toHaveTextContent("Big Org · Austin · Map");
  });

  it("books in one tap; the address, map, calendar and waiver come with the booking", async () => {
    await show1();
    expect(screen.queryByText(/Track Rd/)).not.toBeInTheDocument();
    answers["/my/sessions/s1"] = schedule([session({ address: "1 Track Rd, Austin", places: [booked("a1", { needsWaiver: true })] })]);
    await userEvent.click(screen.getByRole("button", { name: "Book Ana Lee" }));
    expect(api.post).toHaveBeenCalledWith("/my/sessions/s1/bookings", { athleteId: "a1" });
    expect(await screen.findByText(/1 Track Rd, Austin/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Map/ })).toHaveAttribute("href", "https://www.google.com/maps/search/?api=1&query=1%20Track%20Rd%2C%20Austin");
    expect(screen.getByRole("link", { name: "Sign the waiver" })).toHaveAttribute("href", "https://example.com/waiver");
    await userEvent.click(await calendar(/\.ics file/));
    const [name, text] = ics.downloadICS.mock.calls[0];
    expect(name).toBe("Acceleration");
    expect(text).toContain("DTSTART:20270105T230000Z");
    expect(text).toContain("DTEND:20270106T001500Z");
    expect(text).toContain("LOCATION:1 Track Rd\\, Austin");
  });

  it("opens Google Calendar with the session filled in, also without an address or a map", async () => {
    await show1({ places: [booked("a1")] });
    const link = await calendar("Add to Google Calendar");
    const url = new URL(link.getAttribute("href")!);
    expect(url.origin).toBe("https://calendar.google.com");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ text: "Acceleration", dates: "20270105T230000Z/20270106T001500Z", ctz: "America/Chicago", location: "Austin" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(url.href).not.toContain("Ana");
  });

  it.each<[string, Partial<FamilySession>]>([
    ["not booked", {}],
    ["cancelled", { availability: "cancelled", places: [booked("a1")] }],
    ["over", { places: [booked("a1")], startsAt: "2026-12-20T23:00:00.000Z", endsAt: "2026-12-21T00:00:00.000Z" }],
  ])("has no calendar button when the session is %s", async (_, over) => {
    await show1(over);
    expect(screen.queryByRole("button", { name: "Add to calendar" })).not.toBeInTheDocument();
  });

  it("an athlete books for themself", async () => {
    await show1({ places: [place("me")] }, [self]);
    await userEvent.click(screen.getByRole("button", { name: "Book" }));
    expect(api.post).toHaveBeenCalledWith("/my/sessions/s1/bookings", { athleteId: "me" });
  });

  it("a parent chooses the child", async () => {
    await show1({ places: [place("a1"), place("a2")] }, [ana, ben]);
    await userEvent.click(screen.getByRole("button", { name: "Book Ben Lee" }));
    expect(api.post).toHaveBeenCalledWith("/my/sessions/s1/bookings", { athleteId: "a2" });
  });

  it("shows why it cannot be booked instead of a button, with the number to contact", async () => {
    await show1({ places: [place("a1", { refusal: { code: "contact_coach", message: "Contact your coach." } })] });
    expect(screen.getByText("Contact your coach.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "512-555-0100" })).toHaveAttribute("href", "tel:5125550100");
    expect(screen.queryByRole("button", { name: /Book/ })).not.toBeInTheDocument();
  });

  it("shows the organization's own message when it is full", async () => {
    await show1({ availability: "full", places: [place("a1", { refusal: { code: "full", message: "This session is full." } })] });
    expect(screen.getByText("This session is full. Text us about other times.")).toBeInTheDocument();
  });

  it("somebody else took the last spot: says so and shows the new state", async () => {
    await show1();
    api.post.mockRejectedValue(refused(409, "This session is full."));
    answers["/my/sessions/s1"] = schedule([session({ availability: "full", places: [place("a1", { refusal: { code: "full", message: "This session is full." } })] })]);
    await userEvent.click(screen.getByRole("button", { name: "Book Ana Lee" }));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Not booked", description: "This session is full.", variant: "destructive" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Book/ })).not.toBeInTheDocument());
  });

  it("cancels after a question, and warns when only the coach can give the spot back (B12)", async () => {
    await show1({ availability: "coach_placement", places: [booked("a1")] });
    await userEvent.click(screen.getByRole("button", { name: "Cancel the spot of Ana Lee" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Only your coach can give the spot back.");
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel spot" }));
    expect(api.post).toHaveBeenCalledWith("/my/session-bookings/b-a1/cancel", {});
  });

  describe("emergency contact after booking (R7)", () => {
    const safety = (over: object) => ({ organizations: [{ organizationId: "o1", organizationName: "Big Org", coach: null, safety: { emergencyContactName: null, emergencyContactPhone: null, updatedAt: null, canEdit: true, ...over } }] });
    it("asks for one when none is on file", async () => {
      answers["/athletes/a1/session-info"] = safety({});
      await show1({ places: [booked("a1")] });
      expect(await screen.findByText("Add an emergency contact for Ana Lee")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Edit emergency contact" }));
      await userEvent.type(screen.getByLabelText("Emergency contact name"), "Gran");
      await userEvent.type(screen.getByLabelText("Emergency contact phone"), "512-555-0177");
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(api.put).toHaveBeenCalledWith("/organizations/o1/athletes/a1/safety-info", { emergencyContactName: "Gran", emergencyContactPhone: "512-555-0177", updatedAt: null });
    });
    it.each([["there is one", { emergencyContactPhone: "512-555-0100" }], ["the viewer may not write it, such as a minor", { canEdit: false }]])("does not ask when %s", async (_, over) => {
      answers["/athletes/a1/session-info"] = safety(over);
      await show1({ places: [booked("a1")] });
      await waitFor(() => expect(api.get).toHaveBeenCalledWith("/athletes/a1/session-info"));
      expect(screen.queryByText(/Add an emergency contact/)).not.toBeInTheDocument();
    });
    it("does not ask before the booking", async () => {
      answers["/athletes/a1/session-info"] = safety({});
      await show1();
      expect(screen.queryByText(/Add an emergency contact/)).not.toBeInTheDocument();
    });
  });

  it("an unknown or hidden session is not found", async () => {
    show("/my-sessions/s1");
    expect(await screen.findByText(/This session was not found\./)).toBeInTheDocument();
  });
});

describe("My sessions", () => {
  it("lists each child: ahead with a cancel button, then past with attended or not", async () => {
    answers["/my/session-bookings"] = {
      athletes: [
        {
          ...ana, upcoming: [booking(), booking({ bookingId: "b2", sessionId: "s2", outcome: "session_cancelled", canCancel: false, address: null })],
          past: [booking({ bookingId: "b3", sessionId: "s3", outcome: "attended", canCancel: false }), booking({ bookingId: "b4", sessionId: "s4", outcome: "not_checked_in", canCancel: false })],
        },
        { ...ben, upcoming: [], past: [] },
      ],
    };
    show("/my-sessions");
    const mine = await screen.findByRole("region", { name: "Ana Lee" });
    const rows = within(mine).getAllByRole("listitem");
    for (const [i, text] of ["1 Track Rd", "Cancelled by coach", "Attended", "Not attended"].entries()) expect(rows[i]).toHaveTextContent(text);
    expect(within(mine).getAllByRole("button", { name: /Cancel the spot/ })).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Ben Lee" })).getByText("No sessions ahead.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Book a session" })).toHaveAttribute("href", "/my-sessions/schedule");
  });

  it("adds a coming booking to a calendar, with a name that tells the rows apart", async () => {
    answers["/my/session-bookings"] = {
      athletes: [
        { ...ana, upcoming: [booking({ focus: "First steps" }), booking({ bookingId: "b2", sessionId: "s2", outcome: "session_cancelled", canCancel: false })], past: [booking({ bookingId: "b3", sessionId: "s3", outcome: "attended" })] },
        { ...ben, upcoming: [booking({ bookingId: "b4" })], past: [] },
      ],
    };
    show("/my-sessions");
    await screen.findByRole("region", { name: "Ana Lee" });
    expect(screen.getAllByRole("button", { name: /^Add to calendar/ }).map((b) => b.getAttribute("aria-label")))
      .toEqual(["Add to calendar: Acceleration, January 5, Ana Lee", "Add to calendar: Acceleration, January 5, Ben Lee"]);
    const link = await calendar("Add to Google Calendar", "Add to calendar: Acceleration, January 5, Ana Lee");
    expect(Object.fromEntries(new URL(link.getAttribute("href")!).searchParams)).toMatchObject({ location: "1 Track Rd", details: "First steps" });
  });

  it("cancels a date", async () => {
    answers["/my/session-bookings"] = { athletes: [{ ...self, upcoming: [booking()], past: [] }] };
    show("/my-sessions");
    await userEvent.click(await screen.findByRole("button", { name: /Cancel your spot/ }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel spot" }));
    expect(api.post).toHaveBeenCalledWith("/my/session-bookings/b1/cancel", {});
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Spot cancelled" })));
  });
});
