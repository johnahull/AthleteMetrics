import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Profile from "../profile";

const auth = vi.hoisted(() => ({ role: "coach" }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1", firstName: "Cora", lastName: "Coach", email: "c@example.com", username: "cora", role: auth.role } }) }));
vi.mock("@/components/api-tokens/ApiTokensCard", () => ({ ApiTokensCard: () => null }));
vi.mock("@/components/sessions/AthleteSessionCard", () => ({ AthleteSessionCard: ({ athleteId }: { athleteId: string }) => <div data-testid="session-card">{athleteId}</div> }));

const renderFor = (role: string) => {
  auth.role = role;
  render(<QueryClientProvider client={new QueryClient()}><Profile /></QueryClientProvider>);
};

describe("Own session card on the profile page", () => {
  it.each(["coach", "org_admin"])("is there for a %s, who has no My Profile page", (role) => {
    renderFor(role);
    expect(screen.getByTestId("session-card")).toHaveTextContent("u1");
  });

  it("is not there for an athlete, who has it on My Profile", () => {
    renderFor("athlete");
    expect(screen.queryByTestId("session-card")).toBeNull();
  });
});
