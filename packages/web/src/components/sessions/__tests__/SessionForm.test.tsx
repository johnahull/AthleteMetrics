import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CoachSessionView } from "@shared/training-sessions";
import { coachSession } from "./coach-session";
import { SessionForm } from "../SessionForm";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const L1 = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e";
const L2 = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0f";
const location = { id: L1, publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false };
const session = coachSession({ focus: "First steps", location, endTime: "18:00", bookedCount: 0, everBooked: false });
const saved = {
  name: "Acceleration", focus: "First steps", levels: ["middle_school", "high_school"], locationId: L1, sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:00",
  spots: 6, bookingMode: "open", hidden: false,
};
const onSaved = vi.fn();
const renderForm = async (over?: Partial<CoachSessionView>) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionForm organizationId="o1" session={over && { ...session, ...over }} onSaved={onSaved} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(api.get).toHaveBeenCalled());
};
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const chooseLocation = async (name: RegExp) => {
  await userEvent.click(screen.getByRole("combobox", { name: "Location" }));
  await userEvent.click(await screen.findByRole("option", { name }));
};

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue([location]);
  api.post.mockImplementation(async (url: string) => (url.endsWith("/clashes") ? [] : [session]));
  api.put.mockResolvedValue(session);
});

describe("new session", () => {
  const fill = async () => {
    type(/^name/i, "Acceleration");
    type(/focus/i, "First steps");
    type(/^date/i, "2027-01-05");
    type(/start time/i, "17:00");
    type(/end time/i, "18:00");
    type(/spots/i, "6");
    for (const name of [/high school/i, /middle school/i]) await userEvent.click(screen.getByRole("checkbox", { name }));
    await chooseLocation(/austin/i);
  };

  it("publishes a repeat with a time per day, without the date that was unticked", async () => {
    api.post.mockImplementation(async (url: string) => (url.endsWith("/clashes") ? [{ sessionDate: "2027-01-09", startTime: "09:00", name: "Kids", otherStartTime: "09:30", otherEndTime: "10:30" }] : [session]));
    await renderForm();
    await fill();
    await userEvent.click(screen.getByRole("switch", { name: /repeat/i }));
    await click("Add weekly time");
    const second = within(screen.getByRole("group", { name: "Weekly time 2" }));
    await userEvent.click(second.getByRole("combobox", { name: "Day" }));
    await userEvent.click(await screen.findByRole("option", { name: "Saturday" }));
    fireEvent.change(second.getByLabelText("Start time"), { target: { value: "09:00" } });
    fireEvent.change(second.getByLabelText("End time"), { target: { value: "10:00" } });
    fireEvent.change(second.getByLabelText("Spots"), { target: { value: "8" } });
    type(/^number of sessions/i, "4");
    await userEvent.click(await screen.findByRole("checkbox", { name: /Tue, Jan 12/ }));
    expect(screen.getByText("3 sessions, 1 skipped")).toBeInTheDocument();
    expect(await screen.findByText(/same place and time as Kids/i)).toBeInTheDocument();
    await click("Publish 3 sessions");
    const { name, focus, levels, bookingMode, hidden } = saved;
    const saturday = { slot: 1, startTime: "09:00", endTime: "10:00", locationId: L1, spots: 8 };
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/session-repeats", {
      name, focus, levels, bookingMode, hidden, publish: true, dates: [
        { slot: 0, sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:00", locationId: L1, spots: 6 },
        { ...saturday, sessionDate: "2027-01-09" }, { ...saturday, sessionDate: "2027-01-16" },
      ],
    }));
    expect(onSaved).toHaveBeenCalledWith(session);
  });

  it("an unticked date stays unticked when a weekly time before it is removed", async () => {
    await renderForm();
    await fill();
    await userEvent.click(screen.getByRole("switch", { name: "Repeat" }));
    await click("Add weekly time");
    const second = within(screen.getByRole("group", { name: "Weekly time 2" }));
    await userEvent.click(second.getByRole("combobox", { name: "Day" }));
    await userEvent.click(await screen.findByRole("option", { name: "Saturday" }));
    fireEvent.change(second.getByLabelText("Start time"), { target: { value: "09:00" } });
    fireEvent.change(second.getByLabelText("End time"), { target: { value: "10:00" } });
    await userEvent.click(await screen.findByRole("checkbox", { name: /Sat, Jan 16/ }));
    await userEvent.click(screen.getByRole("checkbox", { name: /Tue, Jan 12/ }));
    await click("Remove weekly time 1");
    expect(screen.getAllByRole("checkbox", { name: /Jan/ }).filter((box) => box.getAttribute("aria-checked") === "false")).toEqual([screen.getByRole("checkbox", { name: /Sat, Jan 16/ })]);
  });

  it("a repeat names what is missing, and switching it off keeps the single session", async () => {
    await renderForm();
    await fill();
    await userEvent.click(screen.getByRole("switch", { name: /repeat/i }));
    type(/^number of sessions/i, "");
    await click(/^Publish/);
    expect(await screen.findByText("Enter the number of sessions")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: /repeat/i }));
    await click("Publish");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/sessions", { ...saved, publish: true }));
  });

  it("shows the organization's time zone", async () => {
    api.get.mockImplementation(async (url: string) => (url.endsWith("/sessions") ? { timeZone: "America/Denver", sessions: [] } : [location]));
    await renderForm();
    expect(await screen.findByText("Times are in Mountain Time.")).toBeInTheDocument();
  });

  it("saves a draft", async () => {
    await renderForm();
    await fill();
    await click("Save as draft");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/sessions", { ...saved, publish: false }));
  });

  it("the levels have no default; what is missing is named", async () => {
    await renderForm();
    await click("Publish");
    for (const message of ["Enter a name", "Choose at least one level", "Choose a location", "Choose a date", "Enter a start time", "Enter the number of spots"]) {
      expect(await screen.findByText(message)).toBeInTheDocument();
    }
    expect(api.post).not.toHaveBeenCalled();
  });

  it("only a coach-assigned session can be hidden; switching to open clears it", async () => {
    await renderForm();
    await fill();
    expect(screen.queryByRole("switch", { name: /hide/i })).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: /coach-assigned/i }));
    await userEvent.click(screen.getByRole("switch", { name: /hide/i }));
    await click("Publish");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ bookingMode: "coach_assigned", hidden: true })));
    await userEvent.click(screen.getByRole("radio", { name: /^open/i }));
    await click("Publish");
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ bookingMode: "open", hidden: false })));
  });

  it("an evaluation slot is booked by request, and choosing it clears hidden", async () => {
    await renderForm();
    await fill();
    await userEvent.click(screen.getByRole("radio", { name: /coach-assigned/i }));
    await userEvent.click(screen.getByRole("switch", { name: /hide/i }));
    await userEvent.click(screen.getByRole("radio", { name: /by request/i }));
    expect(screen.getByText(/65 minutes and 1 spot/i)).toBeInTheDocument();
    await click("Publish");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ bookingMode: "request", hidden: false })));
  });

  it("warns against school and team names, which would be public", async () => {
    await renderForm();
    expect(screen.getByText(/leave out school and team names/i)).toBeInTheDocument();
  });

  it("shows why the server refused, and stays on the form", async () => {
    api.post.mockRejectedValue(Object.assign(new Error("That time has already ended. Choose a later date or time."), { status: 400 }));
    await renderForm();
    await fill();
    await click("Publish");
    expect(await screen.findByRole("alert")).toHaveTextContent("That time has already ended");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("adds a location without leaving or submitting the form, and chooses it", async () => {
    await renderForm();
    await fill();
    api.post.mockResolvedValueOnce({ id: L2, publicArea: "Round Rock", address: "9 Field Ln", mapUrl: null, retired: false });
    api.get.mockResolvedValue([location, { id: L2, publicArea: "Round Rock", address: "9 Field Ln", mapUrl: null, retired: false }]);
    await click("Manage locations");
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText("Public area"), "Round Rock");
    await userEvent.type(within(dialog).getByLabelText("Address"), "9 Field Ln");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add location" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/session-locations", { publicArea: "Round Rock", address: "9 Field Ln", mapUrl: null }));
    expect(api.post).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Location" })).toHaveTextContent("Round Rock"));
  });
});

describe("edit session", () => {
  it("names a location without an address by its shortened link", async () => {
    const mapUrl = "https://www.google.com/maps/place/Memorial+Stadium/@30.2836813,-97.7325343,17z";
    await renderForm({ location: { ...location, address: null, mapUrl, retired: true } });
    expect(screen.getByRole("combobox", { name: "Location" })).toHaveTextContent("Austin, google.com/maps/place/Memorial+Stadium/@… (retired)");
  });

  it("saves with the time of the last save, and cannot start to repeat", async () => {
    await renderForm({});
    expect(screen.queryByRole("switch", { name: /repeat/i })).toBeNull();
    type(/end time/i, "18:30");
    await click("Save changes");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/sessions/s1", { ...saved, endTime: "18:30", publish: false, updatedAt: session.updatedAt }));
    expect(onSaved).toHaveBeenCalledWith(session);
  });

  it("a refetch behind the form does not hide that someone else saved", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const form = (s: CoachSessionView) => <QueryClientProvider client={client}><SessionForm organizationId="o1" session={s} onSaved={onSaved} /></QueryClientProvider>;
    const { rerender } = render(form(session));
    rerender(form({ ...session, name: "Changed elsewhere", updatedAt: "2027-01-02T00:00:00.000Z" }));
    await click("Save changes");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/sessions/s1", expect.objectContaining({ name: "Acceleration", updatedAt: session.updatedAt })));
  });

  const inZone = (timeZone: string) => api.get.mockImplementation(async (url: string) => (url.endsWith("/sessions") ? { timeZone, sessions: [] } : [location]));

  it("shows the time zone, and warns when the organization's is another one now", async () => {
    inZone("America/Denver");
    await renderForm({});
    expect(await screen.findByText(/in Central Time, but your organization now uses Mountain Time/)).toBeInTheDocument();
  });

  it("shows only the time zone when both are the same", async () => {
    inZone("America/Chicago");
    await renderForm({});
    expect(await screen.findByText("Times are in Central Time.")).toBeInTheDocument();
    expect(screen.queryByText(/organization now uses/)).toBeNull();
  });

  it("a draft can be published", async () => {
    await renderForm({ status: "draft" });
    await click("Publish");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/sessions/s1", expect.objectContaining({ publish: true })));
  });

  it("levels can change after an athlete was booked", async () => {
    await renderForm({ everBooked: true });
    await userEvent.click(screen.getByRole("checkbox", { name: /adult/i }));
    await userEvent.click(screen.getByRole("checkbox", { name: /middle school/i }));
    await click("Save changes");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/sessions/s1", expect.objectContaining({ levels: ["high_school", "adult"] })));
  });

  it("a retired location stays chosen and says so", async () => {
    api.get.mockResolvedValue([]);
    await renderForm({ location: { ...location, retired: true } });
    expect(screen.getByRole("combobox", { name: "Location" })).toHaveTextContent("Austin, 1 Track Rd (retired)");
  });

  it("a program session cannot become open", async () => {
    await renderForm({ programId: "p1", bookingMode: "coach_assigned" });
    expect(screen.getByRole("radio", { name: /^open/i })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /adult/i })).toBeDisabled();
  });

  describe("that repeats", () => {
    const linked = { repeatId: "r1", repeatSlot: 0 };
    const later = coachSession({ ...linked, id: "s2", sessionDate: "2027-01-12", spots: 8, location });
    const repeatOf = (list: CoachSessionView[]) => api.get.mockImplementation(async (url: string) => (url.endsWith("/repeat") ? list : url.endsWith("/sessions") ? { timeZone: "America/Chicago", sessions: [] } : [location]));
    const plan = {
      planId: "p1", weeklyTimeFields: ["spots"], everyDayFields: ["name"], dates: [{ sessionId: "s1", from: "2027-01-05", to: "2027-01-06", startTime: "17:00" }],
      stays: [{ sessionId: "s2", sessionDate: "2027-01-12", startTime: "17:00", reason: "changed", fields: ["spots"] }], athletes: 2, emailed: 0,
    };

    it("asks for which dates; the default is only this one", async () => {
      repeatOf([{ ...session, ...linked }, later]);
      await renderForm(linked);
      type(/spots/i, "7");
      await click("Save changes");
      const dialog = within(await screen.findByRole("dialog"));
      expect(dialog.getByRole("radio", { name: "Only Tue, Jan 5" })).toBeChecked();
      await userEvent.click(dialog.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(api.put).toHaveBeenCalledWith("/sessions/s1", { ...saved, spots: 7, publish: false, updatedAt: session.updatedAt }));
      expect(api.post).not.toHaveBeenCalledWith(expect.stringContaining("/change"), expect.anything());
      expect(onSaved).toHaveBeenCalled();
    });

    it("shows what changes and what stays before a wider change is saved", async () => {
      repeatOf([{ ...session, ...linked }, later]);
      api.post.mockResolvedValue(plan);
      await renderForm(linked);
      type(/spots/i, "7");
      await click("Save changes");
      await userEvent.click(await screen.findByRole("radio", { name: "This and later dates" }));
      await click("Check");
      const input = { ...saved, spots: 7, publish: false, updatedAt: session.updatedAt, scope: "later", includeChanged: false };
      expect(await screen.findByText("Tue, Jan 5 moves to Wed, Jan 6, 5:00 PM")).toBeInTheDocument();
      expect(screen.getByText("Tue, Jan 12, 5:00 PM: spots stays 8")).toBeInTheDocument();
      expect(screen.getByText(/2 athletes are booked.*No email is sent/)).toBeInTheDocument();
      expect(api.post).toHaveBeenLastCalledWith("/sessions/s1/repeat/change", input);
      await click("Change these too");
      await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/sessions/s1/repeat/change", { ...input, includeChanged: true }));
      await click("Change 1 session");
      await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/sessions/s1/repeat/change", { ...input, includeChanged: true, planId: "p1" }));
      expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", sessionDate: "2027-01-06" }));
    });

    it("names the time zone of a date that keeps its time in another one", async () => {
      repeatOf([{ ...session, ...linked }, { ...later, timeZone: "America/Denver" }]);
      api.post.mockResolvedValue({ ...plan, stays: [{ ...plan.stays[0], fields: ["time"] }] });
      await renderForm(linked);
      await click("Save changes");
      await userEvent.click(await screen.findByRole("radio", { name: "All upcoming dates" }));
      await click("Check");
      expect(await screen.findByText(/day and time stays Tue, Jan 12, .*\(Mountain Time\)/)).toBeInTheDocument();
    });

    it("does not ask when no other date is left", async () => {
      repeatOf([{ ...session, ...linked }, { ...later, status: "cancelled" }]);
      await renderForm(linked);
      await waitFor(() => expect(api.get).toHaveBeenCalledWith("/sessions/s1/repeat"));
      await screen.findByText(/Times are in/);
      await click("Save changes");
      await waitFor(() => expect(api.put).toHaveBeenCalled());
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });
});
