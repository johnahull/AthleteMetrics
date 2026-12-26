import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CoachSessionView } from "@shared/training-sessions";
import { SessionForm } from "../SessionForm";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const L1 = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e";
const L2 = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0f";
const location = { id: L1, publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false };
const session: CoachSessionView = {
  id: "s1", organizationId: "o1", name: "Acceleration", focus: "First steps", levels: ["middle_school", "high_school"], location, sessionDate: "2027-01-05",
  startTime: "17:00", endTime: "18:00", timeZone: "America/Chicago", spots: 6, bookingMode: "open", hidden: false, status: "published", programId: null,
  missingWaivers: 0, waitingRequests: 0, bookedCount: 0, everBooked: false, ended: false, updatedAt: "2027-01-01T00:00:00.000Z",
};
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
  api.post.mockResolvedValue([session]);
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

  it("publishes weekly copies in one step", async () => {
    await renderForm();
    await fill();
    type(/weeks/i, "8");
    await click("Publish 8 sessions");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/sessions", { ...saved, weeks: 8, publish: true }));
    expect(onSaved).toHaveBeenCalledWith(session);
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
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/sessions", { ...saved, weeks: 1, publish: false }));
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

  it("saves with the time of the last save, and has no weekly copies", async () => {
    await renderForm({});
    expect(screen.queryByLabelText(/weeks/i)).toBeNull();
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
});
