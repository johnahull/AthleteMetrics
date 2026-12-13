import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import PendingAiEntries from "../pending-ai-entries";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

let mockOrgs: any[] | null;
let orgsLoading = false;
vi.mock("@/lib/auth", () => ({
  useAuth: () => ({ user: { id: "u1" }, userOrganizations: mockOrgs, organizationContext: null, isLoading: false, organizationsLoading: orgsLoading }),
}));

let rows: any[];
let loadingState = false;
let failed = false;
const refetch = vi.fn();
const orgSeen = vi.fn();
const verify = vi.fn();
vi.mock("@/lib/api-tokens-api", () => ({
  usePendingAiEntries: (orgId: string) => {
    orgSeen(orgId);
    if (loadingState) return { data: undefined, isSuccess: false, isError: false, refetch };
    return failed ? { data: undefined, isSuccess: false, isError: true, refetch } : { data: rows, isSuccess: true, isError: false, refetch };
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
  failed = false;
  loadingState = false;
  orgsLoading = false;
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
    mockOrgs = [...(mockOrgs ?? []), { organizationId: "o2", organizationName: "Org Two", role: "org_admin" }, { organizationId: "o3", organizationName: "Kid Org", role: "athlete" }];
    render(<PendingAiEntries />);
    expect(screen.getByLabelText("Organization")).toBeInTheDocument();
  });

  it("shows a message, not an empty review page, to a user with no coach organization", () => {
    mockOrgs = [{ organizationId: "o3", organizationName: "Kid Org", role: "athlete" }];
    render(<PendingAiEntries />);
    expect(screen.getByTestId("not-a-coach")).toBeInTheDocument();
    expect(orgSeen).not.toHaveBeenCalledWith("o3");
  });

  it("shows a loading line, not an empty table, while the list loads", () => {
    loadingState = true;
    render(<PendingAiEntries />);
    expect(screen.getByTestId("pending-entries-loading")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows an error with retry when the list fails to load", () => {
    failed = true;
    render(<PendingAiEntries />);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not load/i);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalled();
    expect(screen.queryByText("Loading...")).not.toBeInTheDocument();
  });

  it("waits for the memberships before deciding the user is not a coach", () => {
    mockOrgs = null;
    orgsLoading = true;
    render(<PendingAiEntries />);
    expect(screen.queryByTestId("not-a-coach")).not.toBeInTheDocument();
  });

  it("passes every selected id to the verify call (the hook splits them into batches)", async () => {
    rows = Array.from({ length: 150 }, (_, i) => row(`m${i}`, `Athlete ${i}`));
    verify.mockResolvedValue({ verified: 150, failed: 0 });
    render(<PendingAiEntries />);
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: /Verify selected \(150\)/ }));
    await waitFor(() => expect(verify.mock.calls[0][0]).toHaveLength(150));
  });
});
