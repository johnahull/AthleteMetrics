import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { McpAccessCard } from "../McpAccessCard";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const update = vi.fn();
vi.mock("@/lib/organization-api", () => ({ useUpdateOrgAdminSettings: () => ({ mutateAsync: update, isPending: false }) }));

const revoke = vi.fn();
let orgTokens: any[];
let query: { isLoading: boolean; isError: boolean };
vi.mock("@/lib/api-tokens-api", () => ({
  useOrgApiTokens: () => ({ data: query.isError || query.isLoading ? undefined : { tokens: orgTokens }, ...query }),
  useRevokeOrgApiToken: () => ({ mutateAsync: revoke, isPending: false }),
  errorMessage: (e: Error) => e.message,
}));

beforeEach(() => {
  vi.clearAllMocks();
  query = { isLoading: false, isError: false };
  update.mockResolvedValue({});
  revoke.mockResolvedValue(undefined);
  orgTokens = [
    { id: "t1", name: "Coach laptop", ownerName: "Jo Coach", tokenPrefix: "am_pat_zz99", scope: "read_write",
      lastUsedAt: null, expiresAt: "2027-03-01T00:00:00.000Z", createdAt: "2026-12-01T00:00:00.000Z" },
  ];
});

describe("McpAccessCard", () => {
  it("is off by default and turning it on needs the accepted notice", async () => {
    render(<McpAccessCard organizationId="o1" mcpEnabled={false} />);
    const toggle = screen.getByRole("switch", { name: /AI agent access/i });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByText(/coaching notes including injury and readiness notes, some about minors/i)).toBeInTheDocument();
    expect(screen.getByText(/no per-athlete AI or parental-consent check applies/i)).toBeInTheDocument();
    expect(screen.getByText(/responsible for informing parents and guardians/i)).toBeInTheDocument();
    expect(screen.getByText(/time of it are recorded/i)).toBeInTheDocument();

    const enable = screen.getByRole("button", { name: "Enable AI agent access" });
    expect(enable).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(enable);
    await waitFor(() => expect(update).toHaveBeenCalledWith({ mcpEnabled: true, mcpNoticeAccepted: true }));
  });

  it("turns off without a notice, and lists members' tokens with revoke", async () => {
    render(<McpAccessCard organizationId="o1" mcpEnabled={true} />);
    fireEvent.click(screen.getByRole("switch", { name: /AI agent access/i }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ mcpEnabled: false }));

    expect(screen.getByText("Jo Coach")).toBeInTheDocument();
    expect(screen.getByText("Coach laptop")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Revoke Coach laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("t1"));
  });

  it("does not claim there are no tokens while loading or after an error", () => {
    query = { isLoading: true, isError: false };
    const { unmount } = render(<McpAccessCard organizationId="o1" mcpEnabled={true} />);
    expect(screen.getByText(/loading tokens/i)).toBeInTheDocument();
    expect(screen.queryByText("No active tokens.")).not.toBeInTheDocument();
    unmount();
    query = { isLoading: false, isError: true };
    render(<McpAccessCard organizationId="o1" mcpEnabled={true} />);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not load/i);
    expect(screen.queryByText("No active tokens.")).not.toBeInTheDocument();
  });
});
