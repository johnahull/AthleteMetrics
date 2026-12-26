import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DEFAULT_SESSION_SETTINGS } from "@shared/session-settings";
import { SessionSettingsCard } from "../SessionSettingsCard";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const saved = {
  ...DEFAULT_SESSION_SETTINGS, publicSlug: "bta", timeZone: "America/Chicago", waiverUrl: "https://example.com/waiver",
  waiverCurrentVersion: 2, waiverOldestAcceptedVersion: 1, updatedAt: "2026-12-01T10:00:00.000Z",
};

const renderCard = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionSettingsCard organizationId="o1" />
    </QueryClientProvider>,
  );
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: /save session settings/i }));

beforeEach(() => {
  vi.clearAllMocks();
  api.get.mockResolvedValue(saved);
  api.put.mockImplementation(async (_url: string, body: object) => ({ ...saved, ...body }));
});

describe("SessionSettingsCard", () => {
  it("loads the organization's settings; both switches are off by default", async () => {
    renderCard();
    expect(await screen.findByRole("switch", { name: "Sessions" })).not.toBeChecked();
    expect(screen.getByRole("switch", { name: "Public page" })).not.toBeChecked();
    expect(api.get).toHaveBeenCalledWith("/organizations/o1/session-settings");
    expect(screen.getByLabelText(/link name/i)).toHaveValue("bta");
    expect(screen.getByLabelText(/session is full/i)).toHaveValue("This session is full. Text us about other times.");
    expect(screen.getByRole("combobox", { name: /time zone/i })).toHaveTextContent("Central Time");
  });

  it("shows the public link to copy only while the page is really there", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderCard();
    fireEvent.click(await screen.findByRole("switch", { name: "Public page" }));
    fireEvent.click(screen.getByRole("switch", { name: "Sessions" }));
    expect(screen.queryByRole("button", { name: /copy link/i })).toBeNull(); // not saved yet
    save();
    const url = `${window.location.origin}/schedule/bta`;
    expect(await screen.findByRole("link", { name: url })).toHaveAttribute("href", url);
    fireEvent.click(screen.getByRole("button", { name: /copy link/i }));
    expect(writeText).toHaveBeenCalledWith(url);
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Link copied" })));
  });

  it("shows no link while Sessions is off", async () => {
    api.get.mockResolvedValue({ ...saved, publicPageEnabled: true });
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    expect(screen.queryByRole("button", { name: /copy link/i })).toBeNull();
  });

  it("shows an error, and no form, when the settings cannot be loaded", async () => {
    api.get.mockRejectedValue(new Error("nope"));
    renderCard();
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not be loaded/i);
    expect(screen.queryByRole("button", { name: /save session settings/i })).toBeNull();
  });

  it("saves the whole form, without the waiver versions, and blank fields as null", async () => {
    renderCard();
    fireEvent.click(await screen.findByRole("switch", { name: "Sessions" }));
    type(/website/i, "https://example.com");
    type(/waiver link/i, "");
    save();
    await waitFor(() => expect(api.put).toHaveBeenCalledWith("/organizations/o1/session-settings", {
      ...DEFAULT_SESSION_SETTINGS, publicSlug: "bta", timeZone: "America/Chicago", sessionsEnabled: true, websiteUrl: "https://example.com", waiverUrl: null,
      updatedAt: saved.updatedAt,
    }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Session settings saved" })));
  });

  it("sends the enrollment agreement back untouched, also on a second save", async () => {
    const agreement = { enrollmentAgreementUrl: "https://example.com/agreement", enrollmentAgreementVersion: "2027-01-05" };
    api.get.mockResolvedValue({ ...saved, ...agreement });
    api.put.mockImplementation(async (_url: string, body: object) => ({ ...saved, ...body }));
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    for (const count of [1, 2]) {
      type(/website/i, `https://example.com/${count}`);
      save();
      await waitFor(() => expect(toast).toHaveBeenCalledTimes(count));
      expect(api.put).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ ...agreement, websiteUrl: `https://example.com/${count}` }));
    }
  });

  it("saves what a family is shown after an evaluation request and after the approval", async () => {
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    type(/message after a request/i, "Line one\nLine two");
    type(/link after a request/i, "https://example.com/form");
    type(/message after approval/i, "Pay to keep the time.");
    type(/payment link/i, "buy.example.com");
    save();
    expect(await screen.findByText(/paste the full link/i)).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
    type(/payment link/i, "https://example.com/pay");
    save();
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      messageAfterRequest: "Line one\nLine two", afterRequestUrl: "https://example.com/form", messageAfterApproval: "Pay to keep the time.", paymentUrl: "https://example.com/pay",
    })));
  });

  it("saves how long an approved time is held, within bounds, and whether to ask about injuries", async () => {
    renderCard();
    expect(await screen.findByLabelText(/hours to pay/i)).toHaveValue(72);
    expect(screen.getByRole("switch", { name: /injur/i })).toBeChecked();
    for (const [value, message] of [["23", /24 hours or more/], ["169", /168 hours or less/], ["", /number of hours/]] as const) {
      type(/hours to pay/i, value);
      save();
      expect(await screen.findByText(message)).toBeInTheDocument();
    }
    expect(api.put).not.toHaveBeenCalled();
    type(/hours to pay/i, "48");
    fireEvent.click(screen.getByRole("switch", { name: /injur/i }));
    save();
    await waitFor(() => expect(api.put).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ evaluationHoldHours: 48, evaluationAsksInjury: false })));
  });

  it("shows the error next to the field and does not save", async () => {
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    type(/website/i, "javascript:alert(1)");
    save();
    expect(await screen.findByText(/starts with http:\/\/ or https:\/\//i)).toBeInTheDocument();
    expect(screen.getByLabelText(/website/i)).toHaveAttribute("aria-invalid", "true");
    expect(api.put).not.toHaveBeenCalled();
  });

  it("asks for a time zone when Sessions is switched on without one", async () => {
    api.get.mockResolvedValue({ ...saved, timeZone: null });
    renderCard();
    fireEvent.click(await screen.findByRole("switch", { name: "Sessions" }));
    save();
    expect(await screen.findByText(/choose a time zone/i)).toBeInTheDocument();
    expect(api.put).not.toHaveBeenCalled();
  });

  it("puts a taken link name on the link name field", async () => {
    let fail!: (error: Error) => void;
    api.put.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    type(/link name/i, "taken");
    const input = screen.getByLabelText(/link name/i) as HTMLInputElement;
    const focusedWhileDisabled: boolean[] = [];
    const focus = input.focus.bind(input);
    input.focus = () => { focusedWhileDisabled.push(input.matches("fieldset[disabled] *")); focus(); };
    save();
    await waitFor(() => expect(input).toBeDisabled());
    fail(Object.assign(new Error("That link name is already in use"), { status: 409, details: {} }));
    expect(await screen.findByText("That link name is already in use")).toBeInTheDocument();
    expect(screen.getByLabelText(/link name/i)).toHaveAttribute("aria-invalid", "true");
    await waitFor(() => expect(screen.getByLabelText(/link name/i)).toBeEnabled());
    // Browsers ignore focus() on a disabled field, so it has to come after the fields are enabled again
    expect(focusedWhileDisabled).toEqual([false]);
    expect(screen.getByLabelText(/link name/i)).toHaveFocus();
  });

  it("publishes a waiver version only after the sign-again choice, and keeps unsaved edits", async () => {
    api.post.mockResolvedValue({ ...saved, waiverCurrentVersion: 3, waiverOldestAcceptedVersion: 3 });
    renderCard();
    expect(await screen.findByText(/current waiver version: 2/i)).toBeInTheDocument();
    type(/website/i, "https://unsaved.example.com");
    fireEvent.click(screen.getByRole("button", { name: /publish new waiver version/i }));

    const confirm = screen.getByRole("button", { name: "Publish version 3" });
    expect(confirm).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: /everyone must sign again/i }));
    fireEvent.click(confirm);

    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/session-settings/waiver-versions", { everyoneMustSignAgain: true, expectedCurrentVersion: 2 }));
    expect(await screen.findByText(/current waiver version: 3/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/website/i)).toHaveValue("https://unsaved.example.com");
  });

  it("says to reload when someone else saved first, and keeps what was typed", async () => {
    api.put.mockRejectedValue(Object.assign(new Error("Someone else changed these settings. Reload the page."), { status: 409, details: { code: "stale" } }));
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    type(/website/i, "https://mine.example.com");
    save();
    expect(await screen.findByRole("alert")).toHaveTextContent(/someone else changed these settings\. reload the page/i);
    expect(screen.getByLabelText(/website/i)).toHaveValue("https://mine.example.com");
    expect(screen.getByLabelText(/link name/i)).toHaveAttribute("aria-invalid", "false");
  });

  it("saves against the version the form was filled from, not one that arrived later", async () => {
    api.post.mockResolvedValue({ ...saved, introSentence: "Theirs", waiverCurrentVersion: 3, updatedAt: "2026-12-02T10:00:00.000Z" });
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /publish new waiver version/i }));
    fireEvent.click(screen.getByRole("radio", { name: /everyone must sign again/i }));
    fireEvent.click(screen.getByRole("button", { name: "Publish version 3" }));
    await screen.findByText(/current waiver version: 3/i);
    save();
    await waitFor(() => expect(api.put).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ updatedAt: saved.updatedAt })));
  });

  it("uses the time a save returned for the next save", async () => {
    api.put.mockImplementation(async (_url: string, body: object) => ({ ...saved, ...body, updatedAt: "2026-12-03T10:00:00.000Z" }));
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    save();
    await waitFor(() => expect(toast).toHaveBeenCalled());
    save();
    await waitFor(() => expect(api.put).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ updatedAt: "2026-12-03T10:00:00.000Z" })));
  });

  it("disables every field while saving, so nothing typed is lost", async () => {
    let finish!: (value: object) => void;
    api.put.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    save();
    await waitFor(() => expect(screen.getByLabelText(/website/i)).toBeDisabled());
    expect(screen.getByRole("switch", { name: "Sessions" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: /time zone/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /publish new waiver version/i })).toBeDisabled();
    finish(saved);
    await waitFor(() => expect(screen.getByLabelText(/website/i)).toBeEnabled());
  });

  it("closes the publish dialog and loads the new version when someone else published first", async () => {
    api.post.mockRejectedValue(Object.assign(new Error("A new waiver version was already published."), { status: 409, details: { code: "stale" } }));
    renderCard();
    fireEvent.click(await screen.findByRole("button", { name: /publish new waiver version/i }));
    fireEvent.click(screen.getByRole("radio", { name: /everyone must sign again/i }));
    api.get.mockResolvedValue({ ...saved, waiverCurrentVersion: 3 });
    fireEvent.click(screen.getByRole("button", { name: "Publish version 3" }));
    expect(await screen.findByText(/current waiver version: 3/i)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Someone else published a newer version", description: "A new waiver version was already published." }));
  });
});
