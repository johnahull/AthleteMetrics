import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { coachSession } from "./coach-session";
import { SessionActionsMenu } from "../SessionActionsMenu";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const L1 = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e";
const location = { id: L1, publicArea: "Austin", address: "1 Track Rd", mapUrl: null, retired: false };
const date = (id: string, sessionDate: string, over = {}) => coachSession({ id, sessionDate, location, repeatId: "r1", repeatSlot: 0, bookedCount: 0, ...over });
const dates = [
  date("s0", "2026-12-29", { ended: true }), date("s1", "2027-01-05", { bookedCount: 2 }), date("s2", "2027-01-12", { bookedCount: 1 }),
  date("s3", "2027-01-19", { status: "draft" }), date("s4", "2027-01-26", { status: "cancelled" }),
];
const open = async (item: string, session = dates[1], list = dates) => {
  api.get.mockImplementation(async (url: string) => (url.endsWith("/repeat") ? list : [location]));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SessionActionsMenu session={session} /></QueryClientProvider>);
  await userEvent.click(screen.getByRole("button", { name: /actions for/i }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
};
const click = (name: string) => userEvent.click(screen.getByRole("button", { name }));

beforeEach(() => { vi.clearAllMocks(); api.post.mockResolvedValue([]); });

describe("cancel several dates", () => {
  it("offers the dates to come, ticks this one, and sends what is ticked with the line for the email", async () => {
    api.post.mockResolvedValue({ cancelled: 2 });
    await open("Cancel several dates");
    expect(await screen.findAllByRole("checkbox")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Cancel 1 session" })).toBeInTheDocument();
    await click("This and later dates");
    expect(screen.getByRole("status")).toHaveTextContent("3 dates, 3 bookings.");
    await userEvent.click(screen.getByRole("checkbox", { name: /Jan 19/ }));
    fireEvent.change(screen.getByLabelText(/line for the email/i), { target: { value: "Track closed" } });
    await click("Cancel 2 sessions");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/sessions/s1/repeat/cancel", { sessionIds: ["s1", "s2"], note: "Track closed" }));
    expect(toast).toHaveBeenCalledWith({ title: "2 sessions cancelled" });
  });

  it("ticks a range, and only drafts send no email", async () => {
    api.post.mockResolvedValue({ cancelled: 1 });
    await open("Cancel several dates");
    fireEvent.change(await screen.findByLabelText("To"), { target: { value: "2027-01-31" } });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2027-01-15" } });
    expect(screen.getByRole("status")).toHaveTextContent("No email is sent.");
    expect(screen.queryByLabelText(/line for the email/i)).toBeNull();
    await click("Cancel 1 session");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/sessions/s1/repeat/cancel", { sessionIds: ["s3"] }));
  });

  it("this and later starts at this session, not at an earlier one that day", async () => {
    await open("Cancel several dates", dates[1], [date("morning", "2027-01-05", { startTime: "09:00", endTime: "10:00", repeatSlot: 1 }), dates[1], dates[2]]);
    await userEvent.click(await screen.findByRole("button", { name: "This and later dates" }));
    expect(screen.getByRole("checkbox", { name: /9:00 AM/ })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Cancel 2 sessions" })).toBeInTheDocument();
  });

  it("is not there for a session that does not repeat", async () => {
    await open("Add more dates", date("s1", "2027-01-05", { repeatId: null, repeatSlot: null }));
    expect(screen.queryByRole("menuitem", { name: "Cancel several dates" })).toBeNull();
  });
});

it("adds dates after the last one, with the time of each weekly time", async () => {
  api.post.mockImplementation(async (url: string) => (url.endsWith("/clashes") ? [] : [dates[1], dates[2]]));
  const list = [...dates, date("s5", "2027-01-23", { repeatSlot: 1, startTime: "09:00", endTime: "10:00", spots: 8 })];
  await open("Add more dates", dates[1], list);
  fireEvent.change(await screen.findByLabelText("Number of sessions"), { target: { value: "3" } });
  await userEvent.click(await screen.findByRole("checkbox", { name: /Sat, Jan 30/ }));
  await click("Publish 2 sessions");
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/sessions/s1/repeat/dates", {
    publish: true, lastDate: "2027-01-26", dates: [
      { slot: 0, sessionDate: "2027-02-02", startTime: "17:00", endTime: "18:15", locationId: L1, spots: 6 },
      { slot: 1, sessionDate: "2027-02-06", startTime: "09:00", endTime: "10:00", locationId: L1, spots: 8 },
    ],
  }));
});

it("fills the form from the last date that was not cancelled, also of drafts, and names what is missing", async () => {
  const draft = { status: "draft" as const };
  await open("Add more dates", date("s1", "2027-01-05", draft), [
    date("s1", "2027-01-05", { ...draft, location: { ...location, retired: true } }), date("s2", "2027-01-13", { status: "cancelled" }),
  ]);
  expect(await screen.findByRole("combobox", { name: "Day" })).toHaveTextContent("Tuesday");
  await userEvent.click(screen.getByRole("button", { name: /^Publish/ }));
  expect(await screen.findByText("Choose a location")).toBeInTheDocument();
});

it("never starts before today", async () => {
  await open("Add more dates", date("s0", "2020-01-07", { ended: true }), [date("s0", "2020-01-07", { ended: true })]);
  expect((await screen.findByLabelText<HTMLInputElement>("First day")).value >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)).toBe(true);
});
