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

const safety = { emergencyContactName: "Gran Example", emergencyContactPhone: "(512) 555-0100", medicalNotes: "Peanut allergy", updatedAt: "2026-12-01T10:00:00.000Z", canEdit: true };
const record = {
  id: "w1", signerName: "Pat Parent", signedOn: "2026-01-10", waiverVersion: 2, copyLocation: "Drive", markedByName: "Coach K", signedByGuardian: true,
  createdAt: "2026-01-11T10:00:00.000Z", voidedAt: null, voidedByName: null,
};
const coach: NonNullable<SessionAthleteView["coach"]> = {
  status: "cleared", pausedAt: null, birthDate: "2012-01-01", parents: [], coachSetGroup: null, canEdit: true,
  waiver: { required: true, currentVersion: 3, oldestAcceptedVersion: 2, onFile: false, records: [] },
};
const org = (over: Partial<SessionAthleteView> = {}): SessionAthleteView => ({ organizationId: "o1", organizationName: "Big Org", coach, safety, ...over });

const wrap = (node: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const renderCard = (...organizations: SessionAthleteView[]) => {
  api.get.mockResolvedValue({ organizations });
  return wrap(<AthleteSessionCard athleteId="a1" />);
};
const click = (name: RegExp | string, scope = screen as Pick<typeof screen, "getByRole">) => fireEvent.click(scope.getByRole("button", { name }));
const type = (label: RegExp | string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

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
    renderCard(org({ coach: { ...coach, birthDate: null, canEdit: false, waiver: { ...coach.waiver, records: [record] } } }));
    expect(await screen.findByText(/another coach or admin/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /pause|resume|mark waiver|void/i })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/signed by Pat Parent/)).toBeInTheDocument();
  });

  it("shows nothing when the server refuses", async () => {
    api.get.mockRejectedValue(Object.assign(new Error("Not found"), { status: 404 }));
    const { container } = wrap(<AthleteSessionCard athleteId="a1" />);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/athletes/a1/session-info"));
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the family only the safety info", async () => {
    renderCard(org({ coach: null }));
    expect(await screen.findByText("Peanut allergy")).toBeVisible();
    expect(screen.queryByText(/cleared|paused|waiver/i)).toBeNull();
    expect(screen.getByRole("link", { name: "(512) 555-0100" })).toHaveAttribute("href", "tel:5125550100");
  });

  it("shows a minor the safety info without an edit button", async () => {
    renderCard(org({ coach: null, safety: { ...safety, canEdit: false } }));
    await screen.findByText("Peanut allergy");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says when there is no emergency contact, and hides safety info the viewer may not see", async () => {
    renderCard(
      org({ safety: { emergencyContactName: null, emergencyContactPhone: null, medicalNotes: null, updatedAt: null, canEdit: true } }),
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
  it("marks a waiver for a minor only once a parent or guardian is confirmed", async () => {
    renderCard(org());
    expect(await screen.findByText("Missing")).toBeVisible();
    click("Mark waiver on file");
    type("Signer's name", "Pat Parent");
    type(/date signed/i, "2026-01-10");
    type(/copy/i, "Drive");
    click("Save waiver");
    expect(await screen.findByText(/confirm that a parent or guardian signed/i)).toBeVisible();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /parent or guardian/i }));
    click("Save waiver");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/athletes/a1/waivers", {
      signerName: "Pat Parent", signedOn: "2026-01-10", waiverVersion: 3, copyLocation: "Drive", signedByGuardian: true,
    }));
  });

  it("asks no guardian question for an adult on the date signed", async () => {
    renderCard(org({ coach: { ...coach, birthDate: "1990-01-01" } }));
    await screen.findByText("Missing");
    click("Mark waiver on file");
    expect(screen.queryByRole("checkbox")).toBeNull();
    type("Signer's name", "Al Adult");
    type(/date signed/i, "2026-01-10");
    type(/copy/i, "Drive");
    click("Save waiver");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ signedByGuardian: false })));
  });

  it("lists records with who marked them, and voids after a confirmation", async () => {
    const voided = { ...record, id: "w0", signerName: "Wrong Name", voidedAt: "2026-02-01T18:00:00.000Z", voidedByName: "Coach V" };
    renderCard(org({ coach: { ...coach, waiver: { ...coach.waiver, onFile: true, records: [record, voided] } } }));
    expect(await screen.findByText("On file")).toBeVisible();
    expect(screen.getAllByText(/marked by Coach K/i)[0]).toBeVisible();
    expect(screen.getByText(/voided by Coach V/i)).toBeVisible();
    expect(screen.getAllByRole("button", { name: /void/i })).toHaveLength(1);
    click(/^void/i);
    expect(api.post).not.toHaveBeenCalled();
    click("Void waiver", within(await screen.findByRole("dialog")));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/athletes/a1/waivers/w1/void", {}));
  });

  it("says when a record does not count because the athlete signed as a minor", async () => {
    renderCard(org({ coach: { ...coach, waiver: { ...coach.waiver, records: [{ ...record, signedByGuardian: false }] } } }));
    expect(await screen.findByText(/a parent or guardian must sign/i)).toBeVisible();
  });

  it("says when a record is too old to count", async () => {
    renderCard(org({ coach: { ...coach, waiver: { ...coach.waiver, records: [{ ...record, waiverVersion: 1 }] } } }));
    expect(await screen.findByText(/no longer accepted/i)).toBeVisible();
  });
});

describe("safety info form", () => {
  it("saves with the time it was loaded", async () => {
    renderCard(org({ coach: null }));
    await screen.findByText("Peanut allergy");
    click(/edit/i);
    type("Medical notes", "Bee stings");
    click("Save");
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/organizations/o1/athletes/a1/safety-info", {
      emergencyContactName: "Gran Example", emergencyContactPhone: "(512) 555-0100", medicalNotes: "Bee stings", updatedAt: safety.updatedAt,
    }));
  });

  it("needs a phone number with the name, and shows a conflict in the form", async () => {
    renderCard(org({ coach: null }));
    await screen.findByText("Peanut allergy");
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
