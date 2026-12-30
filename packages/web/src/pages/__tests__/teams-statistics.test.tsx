/** Athletes get 403 on team statistics: the page must not claim their teams have 0 athletes. */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Teams from "../teams";

vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/hooks/useContextualLabels", () => ({ useContextualLabels: () => ({ team: "Team", teams: "Teams", athlete: "Athlete", athletes: "Athletes" }) }));
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { id: "u1" }, organizationContext: "o1", userOrganizations: [{ organizationId: "o1", role: "athlete" }] }),
}));

const renderPage = (stats: { ok: boolean; body: unknown }) => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) =>
    url.includes("/teams/stats")
      ? { ok: stats.ok, json: async () => stats.body }
      : { ok: true, json: async () => [{ id: "t1", name: "Varsity", organizationId: "o1" }] }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Teams /></QueryClientProvider>);
};

describe("Teams page statistics", () => {
  it("shows the athlete count when statistics load", async () => {
    renderPage({ ok: true, body: [{ teamId: "t1", athleteCount: 7 }] });
    expect(await screen.findByText("7")).toBeInTheDocument();
    expect(screen.getByText("Athletes")).toBeInTheDocument();
  });

  it("omits the count row when statistics are refused", async () => {
    renderPage({ ok: false, body: { message: "Access denied" } });
    await screen.findByText("Varsity");
    await vi.waitFor(() => expect(screen.queryByText("Athletes")).not.toBeInTheDocument());
    expect(screen.queryByText("0")).not.toBeInTheDocument();
  });
});
