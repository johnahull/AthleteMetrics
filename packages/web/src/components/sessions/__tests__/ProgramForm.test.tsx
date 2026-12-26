import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ProgramView } from "@shared/training-programs";
import { ProgramForm } from "../ProgramForm";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const L1 = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e";
const L2 = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0f";
const location = { id: L1, publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false };
const program: ProgramView = {
  id: "p1", organizationId: "o1", name: "Founding", weeks: 8, levels: ["middle_school", "high_school"], shownPublicly: false, status: "published", timeZone: "America/Chicago",
  weeklyTimes: [{ id: "t1", dayOfWeek: 2, startTime: "17:00", endTime: "18:00", spots: 2, location, startsOn: null, endsOn: null, groupId: "t1" }], enrolledCount: 0, everEnrolled: false, updatedAt: "2027-01-01T00:00:00.000Z",
};
const time = { dayOfWeek: 2, startTime: "17:00", endTime: "18:00", locationId: L1, spots: 2 };
const onSaved = vi.fn();
const renderForm = async (over?: Partial<ProgramView>) => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ProgramForm organizationId="o1" program={over && { ...program, ...over }} onSaved={onSaved} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(api.get).toHaveBeenCalled());
};
const type = (scope: ReturnType<typeof within>, label: RegExp, value: string) => fireEvent.change(scope.getByLabelText(label), { target: { value } });
const choose = async (scope: ReturnType<typeof within>, box: string, option: RegExp) => {
  await userEvent.click(scope.getByRole("combobox", { name: box }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
};
const click = (name: string) => userEvent.click(screen.getByRole("button", { name }));
const group = (n: number) => within(screen.getByRole("group", { name: `Weekly time ${n}` }));

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockImplementation(async (url: string) => (url.endsWith("/session-locations") ? [location] : { timeZone: "America/Chicago" }));
  api.post.mockResolvedValue(program);
  api.put.mockResolvedValue(program);
});

describe("ProgramForm", () => {
  it("creates a program with two weekly times; the second starts with the first one's place and spots", async () => {
    await renderForm();
    type(within(document.body), /^name/i, "Founding");
    type(within(document.body), /length in weeks/i, "8");
    for (const name of [/middle school/i, /high school/i]) await userEvent.click(screen.getByRole("checkbox", { name }));
    await choose(group(1), "Day", /tuesday/i);
    type(group(1), /start time/i, "17:00");
    type(group(1), /end time/i, "18:00");
    type(group(1), /spots/i, "2");
    await choose(group(1), "Location", /austin/i);
    await click("Add weekly time");
    await choose(group(2), "Day", /sunday/i);
    type(group(2), /start time/i, "09:00");
    type(group(2), /end time/i, "10:00");
    await click("Publish");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/programs", {
      name: "Founding", weeks: 8, levels: ["middle_school", "high_school"], shownPublicly: false, publish: true,
      weeklyTimes: [time, { ...time, dayOfWeek: 0, startTime: "09:00", endTime: "10:00" }],
    }));
    expect(onSaved).toHaveBeenCalledWith(program);
  });

  it("says what is missing and saves nothing", async () => {
    await renderForm();
    await click("Save as draft");
    for (const text of ["Enter a name", "Enter the number of weeks", "Choose at least one level", "Choose a day", "Choose a location", "Enter the number of spots"]) expect(await screen.findByText(text)).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("edits with the version it loaded, and shows why the server refuses", async () => {
    api.put.mockRejectedValue(new Error("Someone else changed this program."));
    await renderForm({});
    type(within(document.body), /^name/i, "New name");
    await click("Save changes");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/programs/p1", {
      name: "New name", weeks: 8, levels: ["middle_school", "high_school"], shownPublicly: false, weeklyTimes: [time], publish: false, updatedAt: program.updatedAt,
    }));
    expect(await screen.findByText("Someone else changed this program.")).toBeInTheDocument();
  });

  it("after the first enrollment only the name and the public mark can change; the weekly times are not sent, also when old and new ones overlap", async () => {
    await renderForm({ everEnrolled: true, weeklyTimes: [{ ...program.weeklyTimes[0], endsOn: "2027-02-01" }, { ...program.weeklyTimes[0], id: "t2", startsOn: "2027-02-01" }] });
    expect(screen.getByText(/an athlete was enrolled/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/length in weeks/i)).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: /adult/i })).toBeDisabled();
    expect(screen.queryByRole("group", { name: "Weekly time 1" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add weekly time" })).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "Show on the public page" }));
    await click("Save changes");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/programs/p1", expect.objectContaining({ weeks: 8, levels: ["middle_school", "high_school"], shownPublicly: true, weeklyTimes: undefined })));
  });

  it("a retired location stays while nobody is enrolled", async () => {
    await renderForm({ weeklyTimes: [{ ...program.weeklyTimes[0], location: { ...location, id: L2, publicArea: "Waco", retired: true } }] });
    await click("Save changes");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/programs/p1", expect.objectContaining({ weeklyTimes: [{ ...time, locationId: L2 }] })));
  });
});
