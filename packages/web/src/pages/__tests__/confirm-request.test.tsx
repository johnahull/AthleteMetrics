import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import ConfirmRequest from "../confirm-request";

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const refused = (status: number) => Object.assign(new Error("x"), { status });
const waiting = { confirmed: false, organization: "Big Org", session: "Evaluation", when: "Tuesday, January 5, 5:00 PM to 6:05 PM (Central Time)", next: null };
const done = { ...waiting, confirmed: true, next: { message: "Fill in the application.", url: "https://example.com/form" } };
const renderPage = (search = "?token=abc") => {
  window.history.replaceState(null, "", `/confirm-request${search}`);
  render(<QueryClientProvider client={new QueryClient()}><ConfirmRequest /></QueryClientProvider>);
};
const button = () => screen.findByRole("button", { name: "Confirm the request" });

beforeEach(() => {
  api.post.mockReset().mockImplementation(async (url: string) => (url.endsWith("/lookup") ? waiting : done));
});

describe("confirm link page", () => {
  it("opening it confirms nothing; the button does, then the next step is shown", async () => {
    renderPage();
    await button();
    expect(screen.getByText(waiting.when)).toBeInTheDocument();
    expect(api.post.mock.calls).toEqual([["/public/evaluation-requests/lookup", { token: "abc" }]]);
    await userEvent.click(await button());
    expect(await screen.findByRole("heading", { name: "Request sent" })).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith("/public/evaluation-requests/confirm", { token: "abc" });
    expect(screen.getByText("Fill in the application.")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Next step" });
    expect(link).toHaveAttribute("href", "https://example.com/form");
    expect(link.getAttribute("rel")).toContain("noreferrer"); // the token is in this page's address
    expect(screen.getByText(/not booked yet/i)).toBeInTheDocument();
  });

  it("opened again after confirming: the next step at once", async () => {
    api.post.mockResolvedValue({ ...done, next: { message: null, url: null } });
    renderPage();
    expect(await screen.findByRole("heading", { name: "Request sent" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each([[404, /link does not work/i], [409, /no longer available/i], [500, /try again/i]])("a %i is explained", async (status, text) => {
    api.post.mockRejectedValue(refused(status));
    renderPage();
    expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("without a token nothing is asked", async () => {
    renderPage("");
    expect(await screen.findByText(/link does not work/i)).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("a failure to confirm is not shown as sent, and can be tried again", async () => {
    renderPage();
    await button();
    api.post.mockRejectedValueOnce(refused(500));
    await userEvent.click(await button());
    expect(await screen.findByRole("alert")).toHaveTextContent(/not confirmed/i);
    await userEvent.click(await button());
    expect(await screen.findByRole("heading", { name: "Request sent" })).toBeInTheDocument();
  });
});
