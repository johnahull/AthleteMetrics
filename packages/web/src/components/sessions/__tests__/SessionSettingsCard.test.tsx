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
  waiverCurrentVersion: 2, waiverOldestAcceptedVersion: 1,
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
    }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Session settings saved" })));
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
    api.put.mockRejectedValue(Object.assign(new Error("That link name is already in use"), { status: 409 }));
    renderCard();
    await screen.findByRole("switch", { name: "Sessions" });
    type(/link name/i, "taken");
    save();
    expect(await screen.findByText("That link name is already in use")).toBeInTheDocument();
    expect(screen.getByLabelText(/link name/i)).toHaveAttribute("aria-invalid", "true");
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

    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/organizations/o1/session-settings/waiver-versions", { everyoneMustSignAgain: true }));
    expect(await screen.findByText(/current waiver version: 3/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/website/i)).toHaveValue("https://unsaved.example.com");
  });
});
