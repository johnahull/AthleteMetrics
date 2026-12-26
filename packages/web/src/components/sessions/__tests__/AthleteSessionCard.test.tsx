import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SessionAthleteView } from "@shared/session-athletes";
import { AthleteSessionCard } from "../AthleteSessionCard";
import { ClearanceBadge } from "../ClearanceBadge";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const safety = { emergencyContactName: "Gran Example", emergencyContactPhone: "(512) 555-0100", updatedAt: "2026-12-01T10:00:00.000Z", canEdit: true };
const coach: NonNullable<SessionAthleteView["coach"]> = {
  status: "cleared", pausedAt: null, birthDate: "2012-01-01", parents: [], coachSetGroup: null, levels: ["high_school"], canEdit: true,
  waiver: { required: true, currentVersion: 3, onFile: false, signAgain: false, markedByName: null, markedAt: null },
};
const onFile = { ...coach.waiver, onFile: true, markedByName: "Coach K", markedAt: "2026-01-11T18:00:00.000Z" };
const org = (over: Partial<SessionAthleteView> = {}): SessionAthleteView => ({ organizationId: "o1", organizationName: "Big Org", coach, safety, ...over });

const wrap = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const renderCard = (...organizations: SessionAthleteView[]) => {
  api.get.mockResolvedValue({ organizations });
  return wrap(<AthleteSessionCard athleteId="a1" />);
};
const click = (name: RegExp | string, scope = screen as Pick<typeof screen, "getByRole">) => fireEvent.click(scope.getByRole("button", { name }));
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

const waiverBox = () => screen.getByRole("checkbox", { name: "Signed waiver on file (by a parent if under 18 when signed)" });

beforeEach(() => {
  vi.clearAllMocks();
  for (const method of [api.put, api.post, api.patch]) method.mockResolvedValue(undefined);
});

describe("AthleteSessionCard", () => {
  it("says so when loading fails for another reason than a refusal", async () => {
    api.get.mockRejectedValue(Object.assign(new Error("boom"), { status: 500 }));
    wrap(<AthleteSessionCard athleteId="a1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be loaded/i);
  });

  it("offers no change of status, group or waiver when the server does not allow one, and says who can", async () => {
    renderCard(org({ coach: { ...coach, birthDate: null, canEdit: false, waiver: onFile } }));
    expect(await screen.findByText(/another coach or admin/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pause|resume/i })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(waiverBox()).toBeChecked();
    expect(waiverBox()).toBeDisabled();
  });

  it("shows nothing when the server refuses", async () => {
    api.get.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    const { container } = wrap(<AthleteSessionCard athleteId="a1" />);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/athletes/a1/session-info"));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the family only the emergency contact", async () => {
    renderCard(org({ coach: null }));
    expect(await screen.findByText(/Gran Example/)).toBeVisible();
    expect(screen.queryByText(/cleared|paused|waiver/i)).toBeNull();
    expect(screen.getByRole("link", { name: "(512) 555-0100" })).toHaveAttribute("href", "tel:5125550100");
  });

  it("shows a minor the emergency contact without an edit button", async () => {
    renderCard(org({ coach: null, safety: { ...safety, canEdit: false } }));
    await screen.findByText(/Gran Example/);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says when there is no emergency contact, and hides safety info the viewer may not see", async () => {
    renderCard(
      org({ safety: { emergencyContactName: null, emergencyContactPhone: null, updatedAt: null, canEdit: true } }),
      org({ organizationId: "o2", organizationName: "Other Org", safety: null }),
    );
    expect(await screen.findByText("No emergency contact")).toBeVisible();
    expect(within(screen.getByRole("group", { name: "Other Org" })).queryByText(/emergency/i)).toBeNull();
  });

  it("pauses and resumes", async () => {
    renderCard(org());
    await screen.findByText("Cleared");
    click("Pause");
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/organizations/o1/athletes/a1/session-status", { paused: true }));
  });

  it("shows Paused in words with a Resume button", async () => {
    renderCard(org({ coach: { ...coach, status: "paused", pausedAt: "2026-12-01T10:00:00.000Z" } }));
    expect(await screen.findByText("Paused")).toBeVisible();
    click("Resume");
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/organizations/o1/athletes/a1/session-status", { paused: false }));
  });

  it("offers the age group only without a date of birth", async () => {
    renderCard(org(), org({ organizationId: "o2", organizationName: "Other Org", coach: { ...coach, birthDate: null } }));
    await screen.findAllByText("Cleared");
    expect(screen.getAllByRole("combobox", { name: /age group/i })).toHaveLength(1);
  });

  it("reports a failed change", async () => {
    api.patch.mockRejectedValue(new Error("nope"));
    renderCard(org());
    await screen.findByText("Cleared");
    click("Pause");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive", description: "nope" })));
  });
});

describe("waiver", () => {
  const withWaiver = (waiver: object) => org({ coach: { ...coach, waiver: { ...coach.waiver, ...waiver } } });
  const URL = "/organizations/o1/athletes/a1/waiver";

  it("one tick marks it on file, with the version the page shows", async () => {
    renderCard(org());
    await screen.findByText("Cleared");
    expect(waiverBox()).not.toBeChecked();
    expect(waiverBox()).toHaveAccessibleDescription("Current waiver: version 3");
    fireEvent.click(waiverBox());
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(URL, { onFile: true, waiverVersion: 3 }));
  });

  it("says who marked it and when, and unticks only after a confirmation", async () => {
    renderCard(withWaiver(onFile));
    expect(await screen.findByText("Marked by Coach K on Jan 11, 2026")).toBeVisible();
    expect(waiverBox()).toBeChecked();
    fireEvent.click(waiverBox());
    const dialog = await screen.findByRole("dialog");
    expect(api.put).not.toHaveBeenCalled();
    click("Cancel", within(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.put).not.toHaveBeenCalled();
    fireEvent.click(waiverBox());
    click("Remove waiver", within(await screen.findByRole("dialog")));
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(URL, { onFile: false, waiverVersion: 3 }));
  });

  it("names a deleted marker a former coach", async () => {
    renderCard(withWaiver({ ...onFile, markedByName: null }));
    expect(await screen.findByText(/marked by a former coach/i)).toBeVisible();
  });

  it("says when an earlier waiver no longer counts", async () => {
    renderCard(withWaiver({ signAgain: true }));
    expect(await screen.findByText(/must be signed again/i)).toBeVisible();
    expect(waiverBox()).not.toBeChecked();
  });

  it("reports a refused tick", async () => {
    api.put.mockRejectedValue(new Error("There is a new waiver version."));
    renderCard(org());
    await screen.findByText("Cleared");
    fireEvent.click(waiverBox());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive", description: "There is a new waiver version." })));
    await waitFor(() => expect(waiverBox()).not.toBeChecked());
  });
});

describe("emergency contact form", () => {
  it("saves with the time it was loaded", async () => {
    renderCard(org({ coach: null }));
    await screen.findByText(/Gran Example/);
    click(/edit/i);
    type(/contact name/i, "Uncle Example");
    click("Save");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/organizations/o1/athletes/a1/safety-info", {
      emergencyContactName: "Uncle Example", emergencyContactPhone: "(512) 555-0100", updatedAt: safety.updatedAt,
    }));
  });

  it("needs a phone number with the name, and shows a conflict in the form", async () => {
    renderCard(org({ coach: null }));
    await screen.findByText(/Gran Example/);
    click(/edit/i);
    type(/contact phone/i, "");
    click("Save");
    expect(await screen.findByText("Enter the contact's phone number")).toBeVisible();
    expect(api.put).not.toHaveBeenCalled();

    api.put.mockRejectedValue(Object.assign(new Error("Someone else changed this information."), { status: 409 }));
    type(/contact phone/i, "512-555-0199");
    click("Save");
    expect(await screen.findByRole("alert")).toHaveTextContent("Someone else changed this information.");
    expect(screen.getByLabelText(/contact phone/i)).toHaveValue("512-555-0199");
  });
});

describe("ClearanceBadge", () => {
  it("shows the status in words, and nothing when the list is refused", async () => {
    api.get.mockResolvedValue({ athletes: [{ athleteId: "a1", status: "paused" }, { athleteId: "a2", status: "needs_consent" }] });
    const { unmount } = wrap(<><ClearanceBadge organizationId="o1" athleteId="a1" /><ClearanceBadge organizationId="o1" athleteId="a2" /></>);
    expect(await screen.findByText("Paused")).toBeVisible();
    expect(screen.getByText("Needs parental consent")).toBeVisible();
    expect(api.get).toHaveBeenCalledTimes(1);
    unmount();

    api.get.mockRejectedValue(new Error("Not found"));
    const { container } = wrap(<ClearanceBadge organizationId="o1" athleteId="a1" />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(container).toBeEmptyDOMElement();
  });
});
