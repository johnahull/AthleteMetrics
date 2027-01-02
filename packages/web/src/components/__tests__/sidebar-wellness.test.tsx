import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Sidebar from "../sidebar";

vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1", role: "athlete", isSiteAdmin: false }, logout: vi.fn() }) }));
vi.mock("@/hooks/useContextualLabels", () => ({ useContextualLabels: () => ({ teams: "Teams", athletes: "Athletes" }) }));
vi.mock("@/hooks/use-my-reports", () => ({ useUnreadReportCount: () => ({ data: 0 }) }));
vi.mock("@/lib/events-api", () => ({ useMyPendingInvitations: () => ({ data: [] }) }));
vi.mock("../user-profile-display", () => ({ UserProfileDisplay: () => null }));
vi.mock("../organization-display", () => ({ OrganizationDisplay: () => null }));
vi.mock("../athlete/OrgSwitcher", () => ({ OrgSwitcher: () => null }));

const renderSidebar = (organizationIds: string[], { site = true, org = true, others = true } = {}) => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["/api/auth/me/organizations"], organizationIds.map((organizationId, i) => ({ organizationId, wellnessEnabled: i === 0 ? org : others })));
  client.setQueryData(["/api/site-settings/public"], { wellnessModuleEnabled: site });
  client.setQueryData(["family-session-access"], { available: false });
  client.setQueryData(["/api/organizations/o1"], { wellnessEnabled: org });
  render(<QueryClientProvider client={client}><Sidebar /></QueryClientProvider>);
  return screen.getAllByRole("link").map((link) => link.textContent);
};

describe("Wellness in the athlete menu", () => {
  it("is right after Dashboard and opens the athlete's requests", () => {
    const names = renderSidebar(["o1"]);
    expect(names.indexOf("Wellness")).toBe(names.indexOf("Dashboard") + 1);
    expect(screen.getByRole("link", { name: "Wellness" })).toHaveAttribute("href", "/wellness/my-requests");
  });

  it("is not there when the organization turned wellness off", () => {
    expect(renderSidebar(["o1"], { org: false })).not.toContain("Wellness");
  });

  it("is not there when the site turned wellness off", () => {
    expect(renderSidebar(["o1", "o2"], { site: false })).not.toContain("Wellness");
  });

  it("is not there when every organization of the athlete turned wellness off", () => {
    expect(renderSidebar(["o1", "o2"], { org: false, others: false })).not.toContain("Wellness");
  });

  it("stays for an athlete of several organizations when only the first one turned it off", () => {
    expect(renderSidebar(["o1", "o2"], { org: false })).toContain("Wellness");
  });
});
