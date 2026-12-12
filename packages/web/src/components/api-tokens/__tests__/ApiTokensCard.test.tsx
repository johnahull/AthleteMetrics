import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ApiTokensCard } from "../ApiTokensCard";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

let mockOrgs: any[];
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1" }, userOrganizations: mockOrgs }) }));

let tokens: any[];
let query: { isLoading: boolean; isError: boolean };
const create = vi.fn();
const resetCreate = vi.fn();
const revoke = vi.fn();
vi.mock("@/lib/api-tokens-api", () => ({
  useApiTokens: () => ({ data: query.isError || query.isLoading ? undefined : { tokens }, ...query }),
  useCreateApiToken: () => ({ mutateAsync: create, reset: resetCreate, isPending: false }),
  useRevokeApiToken: () => ({ mutateAsync: revoke, isPending: false }),
  errorMessage: (e: Error) => e.message,
}));

const token = (over = {}) => ({
  id: "t1", name: "Laptop", tokenPrefix: "am_pat_ab12", scope: "read",
  lastUsedAt: null, expiresAt: "2027-03-01T00:00:00.000Z", createdAt: "2026-12-01T00:00:00.000Z", ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockOrgs = [{ organizationId: "o1", organizationName: "Org", role: "coach" }];
  tokens = [token()];
  query = { isLoading: false, isError: false };
});

describe("ApiTokensCard", () => {
  it("renders nothing for a user who is neither coach nor org admin", () => {
    mockOrgs = [{ organizationId: "o1", organizationName: "Org", role: "athlete" }];
    const { container } = render(<ApiTokensCard />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists tokens with prefix, scope and last used", () => {
    render(<ApiTokensCard />);
    expect(screen.getByText("Laptop")).toBeInTheDocument();
    expect(screen.getByText(/am_pat_ab12/)).toBeInTheDocument();
    expect(screen.getByText("Read only")).toBeInTheDocument();
    expect(screen.getByText(/never used/i)).toBeInTheDocument();
  });

  it("creates a token with defaults, shows it once with the claude command", async () => {
    create.mockResolvedValue({ token: "am_pat_secret_value", apiToken: token() });
    render(<ApiTokensCard />);
    fireEvent.click(screen.getByTestId("create-api-token"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Laptop" } });
    fireEvent.change(screen.getByLabelText("Account password"), { target: { value: "pw" } });
    fireEvent.click(screen.getByTestId("submit-api-token"));

    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({ name: "Laptop", scope: "read", expiresInDays: 90, password: "pw" })
    );
    expect(await screen.findByTestId("new-token-value")).toHaveTextContent("am_pat_secret_value");
    expect(screen.getByTestId("mcp-command")).toHaveTextContent(
      `claude mcp add --transport http athletemetrics ${window.location.origin}/mcp --header "Authorization: Bearer am_pat_secret_value"`
    );

    // Closing the dialog discards the secret
    // Escape does not close it while the secret is shown
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByTestId("new-token-value")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByTestId("new-token-value")).not.toBeInTheDocument());
    expect(resetCreate).toHaveBeenCalled();
  });

  it("does not claim there are no tokens while loading or after an error", () => {
    query = { isLoading: true, isError: false };
    const { unmount } = render(<ApiTokensCard />);
    expect(screen.getByText(/loading tokens/i)).toBeInTheDocument();
    expect(screen.queryByTestId("no-api-tokens")).not.toBeInTheDocument();
    unmount();
    query = { isLoading: false, isError: true };
    render(<ApiTokensCard />);
    expect(screen.getByRole("alert")).toHaveTextContent(/could not load/i);
    expect(screen.queryByTestId("no-api-tokens")).not.toBeInTheDocument();
  });

  it("shows the server error and keeps the form when the password is wrong", async () => {
    create.mockRejectedValue(new Error("Password is incorrect"));
    render(<ApiTokensCard />);
    fireEvent.click(screen.getByTestId("create-api-token"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Laptop" } });
    fireEvent.change(screen.getByLabelText("Account password"), { target: { value: "bad" } });
    fireEvent.click(screen.getByTestId("submit-api-token"));
    expect(await screen.findByText("Password is incorrect")).toBeInTheDocument();
    expect(screen.queryByTestId("new-token-value")).not.toBeInTheDocument();
  });

  it("revokes only after confirmation", async () => {
    revoke.mockResolvedValue(undefined);
    render(<ApiTokensCard />);
    fireEvent.click(screen.getByRole("button", { name: "Revoke Laptop" }));
    expect(revoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("t1"));
  });
});
