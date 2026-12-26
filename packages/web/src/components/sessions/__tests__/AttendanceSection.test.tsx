import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AttendanceEntry } from "@shared/session-bookings";
import { AttendanceSection } from "../AttendanceSection";

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const entry = (over: Partial<AttendanceEntry> = {}): AttendanceEntry => ({
  bookingId: "b1", sessionId: "s1", sessionName: "Acceleration", sessionDate: "2027-01-05", startTime: "17:00", timeZone: "America/Chicago", location: "Austin",
  outcome: "attended", bookedAt: "2027-01-01T15:00:00.000Z", bookedByName: "Coach K", checkedInAt: "2027-01-05T22:50:00.000Z", checkedInByName: "Coach K",
  endedAt: null, endedByName: null, ...over,
});
const renderSection = (entries: AttendanceEntry[] | Error) => {
  if (entries instanceof Error) api.get.mockRejectedValue(entries);
  else api.get.mockResolvedValue({ entries });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <AttendanceSection organizationId="o1" athleteId="a1" />
    </QueryClientProvider>,
  );
};

beforeEach(() => vi.clearAllMocks());

describe("AttendanceSection", () => {
  it.each([
    ["attended", "Attended"], ["not_checked_in", "Not checked in"], ["attendance_not_taken", "Attendance not taken"], ["upcoming", "Booked"],
    ["cancelled_by_family", "Cancelled by family"], ["session_cancelled", "Cancelled by coach"], ["removed_by_coach", "Removed by coach"],
    ["left_organization", "Left the organization"], ["consent_revoked", "Consent withdrawn"], ["times_changed", "Moved to another time"],
  ] as const)("%s reads %s", async (outcome, label) => {
    renderSection([entry({ outcome })]);
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith("/organizations/o1/athletes/a1/session-attendance");
  });

  it("says who cancelled and when, in the session's time zone", async () => {
    renderSection([entry({ outcome: "cancelled_by_family", checkedInAt: null, endedAt: "2027-01-05T14:30:00.000Z", endedByName: "Pat Lee" })]);
    expect(await screen.findByText(/Pat Lee, Jan 5, 8:30 AM/)).toBeInTheDocument();
  });

  it("shows ten and then all", async () => {
    renderSection(Array.from({ length: 12 }, (_, i) => entry({ bookingId: `b${i}`, sessionId: `s${i}` })));
    expect(await screen.findAllByRole("listitem")).toHaveLength(10);
    await userEvent.click(screen.getByRole("button", { name: "Show all 12" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(12);
  });

  it("has a word for none and for a failure", async () => {
    renderSection([]);
    expect(await screen.findByText("No sessions yet.")).toBeInTheDocument();
  });

  it("says when it could not be loaded", async () => {
    renderSection(new Error("boom"));
    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
  });
});
