import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import PendingAiEntries from "../pending-ai-entries";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

let mockOrgs: any[];
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1" }, userOrganizations: mockOrgs, organizationContext: null }) }));

let rows: any[];
const orgSeen = vi.fn();
const verify = vi.fn();
vi.mock("@/lib/api-tokens-api", () => ({
  usePendingAiEntries: (orgId: string) => {
    orgSeen(orgId);
    return { data: rows, isSuccess: true };
  },
  useBulkVerify: () => ({ mutateAsync: verify, isPending: false }),
  errorMessage: (e: Error) => e.message,
}));

const row = (id: string, name: string, over = {}) => ({
  id, date: "2026-12-01", metric: "VERTICAL_JUMP", value: 24.5, units: "in",
  createdAt: "2026-12-02T10:00:00.000Z", user: { id: `a-${id}`, fullName: name }, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockOrgs = [{ organizationId: "o1", organizationName: "Org One", role: "coach" }];
  rows = [row("m1", "Ann Athlete"), row("m2", "Bob Athlete")];
});

describe("PendingAiEntries page", () => {
  it("shows the empty state", () => {
    rows = [];
    render(<PendingAiEntries />);
    expect(screen.getByText(/no entries waiting for review/i)).toBeInTheDocument();
  });

  it("lists rows and verifies the selected ones", async () => {
    verify.mockResolvedValue({ verified: 2, failed: 0 });
    render(<PendingAiEntries />);
    expect(screen.getByText("Ann Athlete")).toBeInTheDocument();
    expect(screen.getAllByText(/24\.5 in/)).toHaveLength(2);

    const verifyButton = screen.getByRole("button", { name: /Verify selected/ });
    expect(verifyButton).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(verifyButton);
    await waitFor(() => expect(verify).toHaveBeenCalledWith(["m1", "m2"]));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Verified" })));
  });

  it("toasts a partial failure", async () => {
    verify.mockResolvedValue({ verified: 1, failed: 1, errors: [{ message: "Already verified" }] });
    render(<PendingAiEntries />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: /Verify selected/ }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Partly verified", variant: "destructive" }))
    );
  });

  it("offers an organization picker only with several coach organizations", () => {
    const { unmount } = render(<PendingAiEntries />);
    expect(screen.queryByLabelText("Organization")).not.toBeInTheDocument();
    unmount();
    mockOrgs = [...mockOrgs, { organizationId: "o2", organizationName: "Org Two", role: "org_admin" }, { organizationId: "o3", organizationName: "Kid Org", role: "athlete" }];
    render(<PendingAiEntries />);
    expect(screen.getByLabelText("Organization")).toBeInTheDocument();
  });
});
