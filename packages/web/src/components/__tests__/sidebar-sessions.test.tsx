import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Sidebar from "../sidebar";

const state = vi.hoisted(() => ({ role: "coach", organization: {} as object, hasLinkedChildren: false, available: false }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1", role: state.role, isSiteAdmin: false, hasLinkedChildren: state.hasLinkedChildren }, logout: vi.fn() }) }));
vi.mock("@/hooks/useContextualLabels", () => ({ useContextualLabels: () => ({ teams: "Teams", athletes: "Athletes" }) }));
vi.mock("@/hooks/use-my-reports", () => ({ useUnreadReportCount: () => ({ data: 0 }) }));
vi.mock("@/lib/events-api", () => ({ useMyPendingInvitations: () => ({ data: [] }) }));
vi.mock("../user-profile-display", () => ({ UserProfileDisplay: () => null }));
vi.mock("../organization-display", () => ({ OrganizationDisplay: () => null }));
vi.mock("../athlete/OrgSwitcher", () => ({ OrgSwitcher: () => null }));

const renderSidebar = () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["/api/auth/me/organizations"], [{ organizationId: "o1" }]);
  client.setQueryData(["/api/site-settings/public"], {});
  client.setQueryData(["family-session-access"], { available: state.available });
  client.setQueryData(["/api/organizations/o1"], state.organization);
  render(<QueryClientProvider client={client}><Sidebar /></QueryClientProvider>);
  return screen.getAllByRole("link").map((link) => link.textContent);
};

beforeEach(() => { Object.assign(state, { role: "coach", hasLinkedChildren: false, available: false }); });

describe("Sessions in the menu", () => {
  it.each(["coach", "org_admin"])("%s: right after Events", (role) => {
    state.role = role;
    state.organization = { sessionsEnabled: true, eventsEnabled: true };
    const names = renderSidebar();
    expect(names.indexOf("Sessions")).toBe(names.indexOf("Events") + 1);
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute("href", "/sessions");
  });

  it("does not depend on Events", () => {
    state.organization = { sessionsEnabled: true, eventsEnabled: false };
    expect(renderSidebar()).toContain("Sessions");
  });

  it("is not there while Sessions is off", () => {
    state.organization = { sessionsEnabled: false, eventsEnabled: true };
    expect(renderSidebar()).not.toContain("Sessions");
  });

  it("is not there for an athlete", () => {
    state.role = "athlete";
    state.organization = { sessionsEnabled: true, eventsEnabled: true };
    expect(renderSidebar()).not.toContain("Sessions");
  });
});

describe("the family's sessions in the menu", () => {
  beforeEach(() => { state.available = true; });

  it("an athlete: My Sessions, right after My Events, also while Events is off", () => {
    state.role = "athlete";
    state.organization = { sessionsEnabled: true, eventsEnabled: true };
    const names = renderSidebar();
    expect(names.indexOf("My Sessions")).toBe(names.indexOf("My Events") + 1);
    expect(screen.getByRole("link", { name: "My Sessions" })).toHaveAttribute("href", "/my-sessions");
  });

  it("a parent, who has no organization: Sessions", () => {
    state.role = "parent";
    state.organization = {};
    expect(renderSidebar()).toContain("Sessions");
    expect(screen.getByRole("link", { name: "Sessions" })).toHaveAttribute("href", "/my-sessions");
  });

  it("a coach who trains or is a parent: next to the coach's Sessions, once", () => {
    state.hasLinkedChildren = true;
    state.organization = { sessionsEnabled: true };
    const names = renderSidebar();
    expect(names.filter((n) => n === "Sessions" || n === "My Sessions")).toEqual(["Sessions", "My Sessions"]);
  });

  it.each(["athlete", "parent", "coach"])("%s: not there when no organization of the family has Sessions on", (role) => {
    Object.assign(state, { role, available: false, organization: { eventsEnabled: true } });
    expect(renderSidebar().filter((n) => /Sessions/.test(n ?? ""))).toEqual([]);
  });
});
