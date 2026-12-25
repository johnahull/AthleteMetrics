import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Profile from "../profile";

const { apiRequest, toast, auth } = vi.hoisted(() => ({ apiRequest: vi.fn(), toast: vi.fn(), auth: { emailVerified: false } }));
vi.mock("@/lib/queryClient", () => ({ apiRequest, queryClient: { invalidateQueries: vi.fn() } }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1", firstName: "Pat", lastName: "Lee", email: "pat@example.com", role: "athlete", emailVerified: auth.emailVerified } }) }));

const send = async () => userEvent.click(await screen.findByRole("button", { name: "Send Verification Email" }));
const renderPage = () => render(<QueryClientProvider client={new QueryClient()}><Profile /></QueryClientProvider>);

beforeEach(() => vi.clearAllMocks());

describe("verify the email address from the profile", () => {
  // The account can be verified for an address it had before
  it.each([false, true])("asks for the email (account verified: %s)", async (verified) => {
    auth.emailVerified = verified;
    apiRequest.mockResolvedValue({ json: async () => ({ success: true }) });
    renderPage();
    await send();
    expect(apiRequest).toHaveBeenCalledWith("POST", "/api/enhanced-auth/request-email-verification", {});
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Success" })));
  });

  it("does not say it was sent when it was not", async () => {
    apiRequest.mockResolvedValue({ json: async () => ({ success: false, message: "Failed to send verification email" }) });
    renderPage();
    await send();
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Error" })));
  });
});
