import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@testing-library/jest-dom";
import { NotificationPreferencesCard } from "../notification-preferences-card";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/use-push-notifications", () => ({
  usePushNotifications: () => ({
    isSupported: true, permission: "granted", isSubscribed: true, isLoading: false,
    subscribe: vi.fn(), unsubscribeById: vi.fn(), sendTestNotification: vi.fn(), subscriptions: [], refreshSubscriptions: vi.fn(),
  }),
}));
const apiRequest = vi.fn();
vi.mock("@/lib/queryClient", () => ({ apiRequest: (...a: any[]) => apiRequest(...a) }));

const prefs = {
  pushEnabled: true, emailEnabled: true, pushFormReviews: true, emailFormReviews: false,
  pushWellnessSurveys: true, pushWellnessDigest: true, pushNewMeasurements: true, pushTeamAnnouncements: true,
  emailWellnessSurveys: true, emailWellnessDigest: true, emailNewMeasurements: false, emailTeamAnnouncements: true,
  quietHoursEnabled: false, quietHoursStart: null, quietHoursEnd: null, quietHoursTimezone: null,
};

describe("NotificationPreferencesCard form review toggles", () => {
  it("renders push and email Form reviews toggles wired to the saved values and saves changes", async () => {
    apiRequest.mockImplementation(async () => ({ json: async () => prefs }));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NotificationPreferencesCard />
      </QueryClientProvider>,
    );
    const push = await screen.findByRole("switch", { name: "Form reviews (push)" });
    const email = screen.getByRole("switch", { name: "Form reviews (email)" });
    expect(push).toBeChecked();
    expect(email).not.toBeChecked();
    fireEvent.click(email);
    await waitFor(() => expect(apiRequest).toHaveBeenCalledWith("PUT", "/api/notifications/preferences", { emailFormReviews: true }));
  });
});
