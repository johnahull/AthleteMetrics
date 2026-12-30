import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";
import type { RosterAthlete, SessionRoster } from "@shared/session-bookings";
import { coachSession } from "@/components/sessions/__tests__/coach-session";
import SessionRosterPage from "../session-roster";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), delete: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const athlete = (over: Partial<RosterAthlete> = {}): RosterAthlete => ({ bookingId: "b1", athleteId: "a1", name: "Ana Lee", checkedInAt: null, reply: null, levels: ["high_school"], flags: [], canMarkWaiver: true, ...over });
const roster = (over: Partial<SessionRoster> = {}, session: Partial<SessionRoster["session"]> = {}): SessionRoster => ({
  session: coachSession({ bookedCount: 1, ...session }),
  checkInOpensAt: "2027-01-05T22:00:00.000Z", checkInOpen: true, waiverRequired: true, waiverVersion: 2, attendanceDoneAt: null, athletes: [athlete()], ...over,
});
const card = (over: object = {}) => ({
  organizations: [
    { organizationId: "other", organizationName: "Other", coach: null, safety: null },
    {
      organizationId: "o1", organizationName: "Big Org",
      coach: {
        status: "cleared", pausedAt: null, birthDate: "2012-03-04", parents: [{ name: "Pat Lee", phones: ["(512) 555-0177"] }], coachSetGroup: null, canEdit: true,
        waiver: { required: true, currentVersion: 2, onFile: false, signAgain: false, markedByName: null, markedAt: null },
      },
      safety: { emergencyContactName: "Gran", emergencyContactPhone: "512-555-0100", updatedAt: null, canEdit: true },
      ...over,
    },
  ],
});
let info: object;
const renderPage = (data: SessionRoster | Error) => {
  api.get.mockImplementation(async (url: string) => {
    if (url.endsWith("/session-info")) return info;
    if (url.endsWith("/session-clearance")) {
      return { athletes: [{ athleteId: "a1", name: "Ana Lee", status: "cleared" }, { athleteId: "a2", name: "Ben Ray", status: "paused" }, { athleteId: "a3", name: "Cy Fox", status: "cleared" }] };
    }
    if (data instanceof Error) throw data;
    return data;
  });
  window.history.replaceState(null, "", "/sessions/s1");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Route path="/sessions/:id"><SessionRosterPage /></Route>
    </QueryClientProvider>,
  );
  return client;
};
const row = async (name: string) => (await screen.findByRole("button", { name: `Open card of ${name}` })).closest("li")!;
const refused = (body: { message: string; code?: string; warnings?: string[] }) => Object.assign(new Error(body.message), { status: 409, details: body });

beforeEach(() => {
  vi.clearAllMocks();
  info = card();
  for (const method of [api.post, api.put, api.delete]) method.mockResolvedValue({});
});

describe("Session roster", () => {
  it("links to the map, also without an address", async () => {
    const mapUrl = "https://maps.example.com/austin";
    renderPage(roster({}, { location: { id: "l1", publicArea: "Austin", address: null, mapUrl, retired: false } }));
    const link = await screen.findByRole("link", { name: "Map of Austin" });
    expect(link).toHaveAttribute("href", mapUrl);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.parentElement).toHaveTextContent(/^Austin · Map$/);
  });

  it("shows when and where, the counts, and every flag as words", async () => {
    renderPage(roster({
      athletes: [
        athlete({ flags: ["no_waiver", "paused", "no_emergency_contact", "wrong_level"] }),
        athlete({ bookingId: "b2", athleteId: "a2", name: "Ben Ray", checkedInAt: "2027-01-05T22:50:00.000Z" }),
      ],
    }, { bookedCount: 2, missingWaivers: 1, replies: { yes: 1, no: 0, none: 1 } }));
    for (const label of ["No waiver", "Paused", "No emergency contact", "Other level"]) expect(within(await row("Ana Lee")).getByText(label)).toBeInTheDocument();
    expect(await row("Ben Ray")).toHaveTextContent("Checked in 4:50 PM"); // in the session's time zone
    const page = document.body;
    expect(page).toHaveTextContent("Tuesday, January 5");
    expect(page).toHaveTextContent("5:00 PM – 6:15 PM");
    expect(page).toHaveTextContent("1 Track Rd");
    expect(page).toHaveTextContent("2 of 6 booked");
    expect(page).toHaveTextContent("1 yes · 0 no · 1 no reply · 1 checked in");
    expect(page).toHaveTextContent("1 missing waiver");
  });

  it("says beside each name who is coming, as words, in the order it got", async () => {
    renderPage(roster({ athletes: [
      athlete({ reply: "no" }), athlete({ bookingId: "b2", athleteId: "a2", name: "Ben Ray", reply: "yes" }), athlete({ bookingId: "b3", athleteId: "a3", name: "Cy Fox" }),
    ] }));
    expect(await row("Ana Lee")).toHaveTextContent("Reply: No");
    expect(await row("Ben Ray")).toHaveTextContent("Reply: Yes");
    expect(await row("Cy Fox")).toHaveTextContent("No reply");
    expect(screen.getAllByRole("button", { name: /^Open card/ }).map((b) => b.textContent)).toEqual(["Ana Lee", "Ben Ray", "Cy Fox"]);
  });

  it("checks in with one tap and undoes it", async () => {
    renderPage(roster({ athletes: [athlete(), athlete({ bookingId: "b2", athleteId: "a2", name: "Ben Ray", checkedInAt: "2027-01-05T22:50:00.000Z" })] }));
    await row("Ana Lee");
    await userEvent.click(screen.getByRole("button", { name: "Check in Ana Lee" }));
    expect(api.put).toHaveBeenCalledWith("/sessions/s1/bookings/b1/check-in", { checkedIn: true });
    await userEvent.click(screen.getByRole("button", { name: "Undo check-in of Ben Ray" }));
    expect(api.put).toHaveBeenLastCalledWith("/sessions/s1/bookings/b2/check-in", { checkedIn: false });
  });

  it("says why when a check-in is refused", async () => {
    api.put.mockRejectedValue(new Error("No waiver on file."));
    renderPage(roster());
    await userEvent.click(await screen.findByRole("button", { name: "Check in Ana Lee" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "No waiver on file.", variant: "destructive" })));
  });

  it("without a required waiver the button opens the card, where it is ticked", async () => {
    renderPage(roster({ athletes: [athlete({ flags: ["no_waiver"] })] }));
    await row("Ana Lee");
    expect(screen.queryByRole("button", { name: "Check in Ana Lee" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Waiver needed for Ana Lee" }));
    expect(await within(await screen.findByRole("dialog")).findByRole("checkbox", { name: /signed waiver on file/i })).toBeInTheDocument();
  });

  it("ticks a missing waiver in the row, also when none is required or check-in is not open yet", async () => {
    renderPage(roster({
      waiverRequired: false, checkInOpen: false,
      athletes: [athlete({ flags: ["no_waiver"] }), athlete({ bookingId: "b2", athleteId: "a2", name: "Ben Ray" })],
    }));
    const box = within(await row("Ana Lee")).getByRole("checkbox", { name: "Signed waiver on file (by a parent if under 18 when signed) Ana Lee" });
    expect(box).toHaveAccessibleDescription("Current waiver: version 2");
    await userEvent.click(box);
    expect(api.put).toHaveBeenCalledWith("/organizations/o1/athletes/a1/waiver", { onFile: true, waiverVersion: 2 });
    expect(within(await row("Ben Ray")).queryByRole("checkbox")).toBeNull();
  });

  it("names the athlete after a tick, also when the tick is gone by then", async () => {
    renderPage(roster({ athletes: [athlete({ flags: ["no_waiver"] })] }));
    api.put.mockImplementation(async () => { api.get.mockResolvedValue(roster()); });
    await userEvent.click(within(await row("Ana Lee")).getByRole("checkbox"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Waiver of Ana Lee marked on file" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("says why a tick is refused, also when the tick is gone by then", async () => {
    renderPage(roster({ athletes: [athlete({ flags: ["no_waiver"] })] }));
    api.put.mockImplementation(async () => { api.get.mockResolvedValue(roster()); throw new Error("The current waiver is version 3."); });
    await userEvent.click(within(await row("Ana Lee")).getByRole("checkbox"));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Waiver not saved", description: "The current waiver is version 3.", variant: "destructive" }));
  });

  it("offers no tick for an athlete who left the organization", async () => {
    renderPage(roster({ athletes: [athlete({ flags: ["no_waiver", "not_a_member"] })] }));
    expect(within(await row("Ana Lee")).queryByRole("checkbox")).toBeNull();
    expect(screen.queryByText(/another coach or admin/i)).toBeNull();
  });

  it("says who can mark the viewer's own waiver when the server would refuse it", async () => {
    renderPage(roster({ athletes: [athlete({ flags: ["no_waiver"], canMarkWaiver: false }), athlete({ bookingId: "b2", athleteId: "a2", name: "Ben Ray", canMarkWaiver: false })] }));
    expect(within(await row("Ana Lee")).queryByRole("checkbox")).toBeNull();
    expect(await row("Ana Lee")).toHaveTextContent("Another coach or admin must change your status, age group and waiver.");
    expect(await row("Ben Ray")).not.toHaveTextContent("Another coach or admin");
  });

  it("a missing waiver does not stop check-in when none is required", async () => {
    renderPage(roster({ waiverRequired: false, athletes: [athlete({ flags: ["no_waiver"] })] }));
    expect(await screen.findByRole("button", { name: "Check in Ana Lee" })).toBeEnabled();
  });

  it("before check-in opens there are no buttons, and it says when", async () => {
    renderPage(roster({ checkInOpen: false }));
    expect(await screen.findByText("Check-in opens at 4:00 PM.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /check in|attendance/i })).toBeNull();
  });

  it("opens the card with date of birth, tap-to-call phones and the emergency contact of this organization", async () => {
    renderPage(roster());
    await userEvent.click(await screen.findByRole("button", { name: "Open card of Ana Lee" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("Gran")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("March 4, 2012");
    expect(within(dialog).getByRole("link", { name: "(512) 555-0177" })).toHaveAttribute("href", "tel:5125550177");
    expect(within(dialog).getByRole("link", { name: "512-555-0100" })).toHaveAttribute("href", "tel:5125550100");
  });

  it("tells a site admin without a role why phones are missing", async () => {
    const { coach } = card().organizations[1];
    info = card({ safety: null, coach: { ...coach, parents: null } });
    renderPage(roster());
    await userEvent.click(await screen.findByRole("button", { name: "Open card of Ana Lee" }));
    expect(await within(await screen.findByRole("dialog")).findByText(/only coaches and admins of this organization/i)).toBeInTheDocument();
  });

  it("says so when the card cannot be loaded, so missing phones are never taken for none", async () => {
    renderPage(roster());
    await row("Ana Lee");
    const get = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (url: string) => { if (url.endsWith("/session-info")) throw new Error("boom"); return get(url); });
    await userEvent.click(screen.getByRole("button", { name: "Open card of Ana Lee" }));
    expect(await within(await screen.findByRole("dialog")).findByRole("alert")).toHaveTextContent(/could not be loaded/i);
  });

  it("removes an athlete after a confirmation; a checked-in one cannot be removed", async () => {
    renderPage(roster({ athletes: [athlete(), athlete({ bookingId: "b2", athleteId: "a2", name: "Ben Ray", checkedInAt: "2027-01-05T22:50:00.000Z" })] }));
    await row("Ana Lee");
    expect(screen.queryByRole("button", { name: "Remove Ben Ray" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Remove Ana Lee" }));
    const dialog = await screen.findByRole("dialog");
    expect(api.post).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove athlete" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/sessions/s1/bookings/b1/remove", {}));
  });

  it.each([
    ["the family is told", {}, {}, /family is told by email, if their address is verified/i],
    ["a draft", {}, { status: "draft" }, /draft, so no email/i],
    ["a session that started", { checkInOpensAt: "2020-01-05T22:00:00.000Z" }, {}, /has started, so no email/i],
  ] as Array<[string, Partial<SessionRoster>, Partial<SessionRoster["session"]>, RegExp]>)("says whether an email goes out: %s", async (_name, over, session, text) => {
    renderPage(roster(over, session));
    await userEvent.click(await screen.findByRole("button", { name: "Remove Ana Lee" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(text);
    await userEvent.click(screen.getByRole("button", { name: "Keep athlete" }));
    await userEvent.click(screen.getByRole("button", { name: "Add athlete" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(text);
  });

  it("adds an athlete who is not on the roster, found by name", async () => {
    renderPage(roster());
    await userEvent.click(await screen.findByRole("button", { name: "Add athlete" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByRole("button", { name: /Ben Ray/ })).toHaveTextContent("Paused");
    expect(within(dialog).queryByRole("button", { name: /Ana Lee/ })).toBeNull();
    await userEvent.type(within(dialog).getByLabelText("Search athletes"), "cy");
    expect(within(dialog).queryByRole("button", { name: /Ben Ray/ })).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: /Cy Fox/ }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/sessions/s1/bookings", { athleteId: "a3", accept: [] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows the warnings and adds only after the coach accepts them", async () => {
    api.post.mockRejectedValueOnce(refused({ message: "Confirm", code: "needs_confirmation", warnings: ["over_capacity", "paused", "no_parent_email"] }));
    renderPage(roster());
    await userEvent.click(await screen.findByRole("button", { name: "Add athlete" }));
    await userEvent.click(await screen.findByRole("button", { name: /Ben Ray/ }));
    const alert = await screen.findByRole("alert");
    for (const text of [/session is full/i, /paused/i, /no parent email/i]) expect(alert).toHaveTextContent(text);
    await userEvent.click(screen.getByRole("button", { name: "Add anyway" }));
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/sessions/s1/bookings", { athleteId: "a2", accept: ["over_capacity", "paused", "no_parent_email"] }));
  });

  it("shows why an athlete can never be added, without a way past it", async () => {
    api.post.mockRejectedValue(refused({ message: "Parental consent is not confirmed.", code: "needs_consent" }));
    renderPage(roster());
    await userEvent.click(await screen.findByRole("button", { name: "Add athlete" }));
    await userEvent.click(await screen.findByRole("button", { name: /Ben Ray/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Parental consent is not confirmed.");
    expect(screen.queryByRole("button", { name: "Add anyway" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open profile" })).toBeNull();
  });

  it("without a date of birth it links to the profile, where the group is set: a coach is not in the athlete list", async () => {
    api.post.mockRejectedValue(refused({ message: "Set youth or adult on their profile first.", code: "needs_age_group" }));
    renderPage(roster());
    await userEvent.click(await screen.findByRole("button", { name: "Add athlete" }));
    await userEvent.click(await screen.findByRole("button", { name: /Cy Fox/ }));
    expect(await screen.findByRole("link", { name: "Open profile" })).toHaveAttribute("href", "/athletes/a3");
  });

  it("marks attendance done and reopens it", async () => {
    renderPage(roster());
    await userEvent.click(await screen.findByRole("button", { name: "Mark attendance done" }));
    expect(api.put).toHaveBeenCalledWith("/sessions/s1/attendance-done", { done: true });
  });

  it("an ended session keeps attendance and walk-ups but not its other actions; attendance done can be reopened", async () => {
    renderPage(roster({ attendanceDoneAt: "2027-01-06T00:20:00.000Z" }, { ended: true }));
    expect(await screen.findByRole("button", { name: "Check in Ana Lee" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add athlete" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Actions for/ })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reopen attendance" }));
    expect(api.put).toHaveBeenCalledWith("/sessions/s1/attendance-done", { done: false });
  });

  it("a cancelled session offers nothing to do", async () => {
    renderPage(roster({ athletes: [] }, { status: "cancelled", bookedCount: 0 }));
    expect(await screen.findByText(/this session is cancelled/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add athlete|attendance|check in/i })).toBeNull();
  });

  it("says so when the roster cannot be loaded", async () => {
    renderPage(new Error("boom"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be loaded/i);
  });

  describe("message the roster", () => {
    const BUTTON = { name: "Message roster" };
    const open = async () => {
      renderPage(roster());
      await userEvent.click(await screen.findByRole("button", BUTTON));
      return within(screen.getByRole("dialog"));
    };
    const box = () => screen.getByLabelText("Message");
    const submit = () => userEvent.click(screen.getByRole("button", { name: "Send message" }));
    const sentBody = (call: number) => api.post.mock.calls[call][1] as { messageId: string; message: string };

    it.each([
      ["a draft", roster({}, { status: "draft" })],
      ["an ended session", roster({}, { ended: true })],
      ["a session without athletes", roster({ athletes: [] })],
    ])("not for %s", async (_name, data) => {
      renderPage(data);
      await screen.findByRole("button", { name: "Add athlete" });
      expect(screen.queryByRole("button", BUTTON)).toBeNull();
    });

    it("says what may be in it and who sees the address, counts, and sends once", async () => {
      api.post.mockResolvedValue({ athletes: 1, unreachable: [] });
      const dialog = await open();
      expect(dialog.getByText(/Logistics only\. No names or medical details: everyone gets the same text/)).toBeInTheDocument();
      expect(dialog.getByText(/One email for each athlete.*a parent of two gets two/)).toBeInTheDocument();
      expect(dialog.getByText(/Families will see your email address/)).toBeInTheDocument();
      expect(dialog.getByRole("button", { name: "Send message" })).toBeDisabled();
      await userEvent.type(box(), "Bring spikes.");
      expect(dialog.getByText("13 of 1000")).toBeInTheDocument();
      expect(box()).toHaveAttribute("maxLength", "1000");
      await submit();
      expect(api.post).toHaveBeenCalledWith("/sessions/s1/messages", { messageId: expect.stringMatching(/^[0-9a-f-]{36}$/), message: "Bring spikes." });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(toast).toHaveBeenCalledWith({ title: "Message sent", description: "The family of 1 athlete gets it by email." });
      await userEvent.click(screen.getByRole("button", BUTTON));
      expect(box()).toHaveValue("");
    });

    it("lists who was not reached until the coach closes it", async () => {
      api.post.mockResolvedValue({ athletes: 2, unreachable: ["Ben Ray", "Cy Fox"] });
      const dialog = await open();
      await userEvent.type(box(), "Hi");
      await submit();
      expect(await dialog.findByText("Ben Ray")).toBeInTheDocument();
      expect(dialog.getByText("Cy Fox")).toBeInTheDocument();
      expect(dialog.getByRole("status")).toHaveTextContent("The families of 2 athletes get it by email.");
      expect(dialog.queryByLabelText("Message")).toBeNull();
      await userEvent.click(dialog.getByRole("button", { name: "Done" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it.each([
      ["is cancelled", roster({ athletes: [] }, { status: "cancelled", bookedCount: 0 })],
      ["ends", roster({}, { ended: true })],
      ["has nobody left", roster({ athletes: [] })],
    ])("keeps the draft and the names when the session %s while the dialog is open", async (_name, later) => {
      api.post.mockResolvedValue({ athletes: 1, unreachable: ["Ben Ray"] });
      const client = renderPage(roster());
      await userEvent.click(await screen.findByRole("button", BUTTON));
      const dialog = within(screen.getByRole("dialog"));
      await userEvent.type(box(), "Hi");
      const reload = async (data: SessionRoster) => {
        api.get.mockResolvedValue(data);
        await act(() => client.invalidateQueries());
      };
      await reload(later);
      await waitFor(() => expect(screen.queryByRole("button", { ...BUTTON, hidden: true })).toBeNull());
      expect(box()).toHaveValue("Hi");
      await submit();
      expect(await dialog.findByText("Ben Ray")).toBeInTheDocument();
      await reload(roster());
      await reload(later);
      expect(dialog.getByText("Ben Ray")).toBeInTheDocument();
      await userEvent.click(dialog.getByRole("button", { name: "Done" }));
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("trying again keeps the id, also after closing; a new text gets a new one", async () => {
      api.post.mockRejectedValue(new Error("Network error"));
      await open();
      await userEvent.type(box(), "Hi");
      await submit();
      expect(await screen.findByRole("alert")).toHaveTextContent("Network error");
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await userEvent.click(screen.getByRole("button", BUTTON));
      expect(box()).toHaveValue("Hi");
      await submit();
      expect(sentBody(1)).toEqual(sentBody(0));
      await userEvent.type(box(), "!");
      expect(screen.queryByRole("alert")).toBeNull();
      await submit();
      expect(sentBody(2).message).toBe("Hi!");
      expect(sentBody(2).messageId).not.toBe(sentBody(0).messageId);
      await userEvent.type(box(), "{Backspace} ");
      await submit();
      expect(sentBody(3).messageId).toBe(sentBody(0).messageId); // the first try may have arrived, and the server trims
      api.post.mockResolvedValue({ athletes: 1, unreachable: [] });
      await submit();
      await userEvent.click(await screen.findByRole("button", BUTTON));
      await userEvent.type(box(), "Hi");
      await submit();
      expect(sentBody(5).messageId).not.toBe(sentBody(0).messageId); // sent on purpose a second time
    });

    it("names everyone when nobody can be reached", async () => {
      api.post.mockRejectedValue(Object.assign(new Error("Nobody can be reached, so nothing was sent."), { status: 409, details: { code: "nobody_reachable", unreachable: ["Ana Lee"] } }));
      const dialog = await open();
      await userEvent.type(box(), "Hi");
      await submit();
      const alert = await dialog.findByRole("alert");
      expect(alert).toHaveTextContent("Nobody can be reached");
      expect(alert).toHaveTextContent("Ana Lee");
    });

    it("sends a coach without a verified address to the page that verifies it", async () => {
      api.post.mockRejectedValue(refused({ message: "Verify your own email address first.", code: "sender_unverified" }));
      const dialog = await open();
      await userEvent.type(box(), "Hi");
      await submit();
      expect(await dialog.findByRole("link", { name: "Send Verification Email" })).toHaveAttribute("href", "/profile");
    });
  });

  describe("invite a family", () => {
    const SLOT = { bookingMode: "request", sessionDate: "2099-01-05" } as const;
    const slot = (session: object = {}) => roster({ checkInOpensAt: "2099-01-05T22:00:00.000Z", checkInOpen: false, athletes: [] }, { ...SLOT, ...session });
    const fill = async () => {
      await userEvent.click(await screen.findByRole("button", { name: "Invite a family" }));
      const dialog = within(screen.getByRole("dialog"));
      await userEvent.click(dialog.getByRole("radio", { name: /parent or guardian/ }));
      for (const [label, value] of [["Parent's first name", "Pat"], ["Parent's last name", "Lee"], ["Parent's email", "pat@example.com"], ["Athlete's first name", "Sam"], ["Athlete's last name", "Lee"]]) {
        await userEvent.type(dialog.getByLabelText(label), value);
      }
      await userEvent.type(dialog.getByLabelText("Athlete's date of birth"), "2012-03-01");
      return dialog;
    };

    it("only on an evaluation slot that is published and ahead", async () => {
      renderPage(roster());
      await screen.findByRole("button", { name: "Add athlete" });
      expect(screen.queryByRole("button", { name: "Invite a family" })).toBeNull();
    });

    it("not on a draft", async () => {
      renderPage(slot({ status: "draft" }));
      await screen.findByRole("button", { name: "Add athlete" });
      expect(screen.queryByRole("button", { name: "Invite a family" })).toBeNull();
    });

    it("shows what is missing and sends nothing; no payment is preselected", async () => {
      renderPage(slot());
      await userEvent.click(await screen.findByRole("button", { name: "Invite a family" }));
      for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked();
      await userEvent.click(screen.getByRole("button", { name: "Send invitation" }));
      expect(await screen.findByText("Choose who gets the invitation")).toBeInTheDocument();
      expect(screen.getByText("Choose what the family pays")).toBeInTheDocument();
      expect(api.post).not.toHaveBeenCalled();
    });

    it("sends the invitation, and asks before it makes a new athlete who may be a member", async () => {
      api.post.mockRejectedValueOnce(Object.assign(new Error("A member may be the same athlete."), { details: { code: "maybe_member", matches: ["Samuel Lee"] } })).mockResolvedValue({});
      renderPage(slot());
      const dialog = await fill();
      await userEvent.click(dialog.getByRole("radio", { name: /Nothing/ }));
      await userEvent.click(dialog.getByRole("button", { name: "Send invitation" }));
      expect(await dialog.findByRole("alert")).toHaveTextContent("Samuel Lee");
      const body = {
        relation: "parent", parentFirstName: "Pat", parentLastName: "Lee", contactEmail: "pat@example.com", athleteFirstName: "Sam", athleteLastName: "Lee", birthDate: "2012-03-01", payment: "waived",
      };
      expect(api.post).toHaveBeenLastCalledWith("/sessions/s1/evaluation-invitations", body);
      await userEvent.click(dialog.getByRole("button", { name: "Invite as a new athlete" }));
      await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/sessions/s1/evaluation-invitations", { ...body, newAthlete: true }));
      await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Invitation sent" })));
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("asks who gets it when both are possible, and before it invites an athlete of another level", async () => {
      api.post.mockRejectedValueOnce(Object.assign(new Error("The athlete fits none of the levels."), { details: { code: "wrong_level" } }))
        .mockRejectedValueOnce(Object.assign(new Error("A member may be the same athlete."), { details: { code: "maybe_member", matches: ["Samuel Lee"] } }));
      renderPage(slot());
      const dialog = await fill();
      await userEvent.click(dialog.getByRole("radio", { name: /Nothing/ }));
      await userEvent.click(dialog.getByRole("button", { name: "Send invitation" }));
      expect(await dialog.findByRole("alert")).toHaveTextContent("The athlete fits none of the levels.");
      await userEvent.click(dialog.getByRole("button", { name: "Invite anyway" }));
      await userEvent.click(await dialog.findByRole("button", { name: "Invite as a new athlete" }));
      await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/sessions/s1/evaluation-invitations", expect.objectContaining({ wrongLevel: true, newAthlete: true })));
    });

    it("an adult session invites the athlete, without a parent", async () => {
      renderPage(slot({ levels: ["adult"] }));
      await userEvent.click(await screen.findByRole("button", { name: "Invite a family" }));
      expect(screen.queryByLabelText("Parent's first name")).toBeNull();
      expect(screen.getByLabelText("Athlete's email")).toBeInTheDocument();
    });
  });
});
