import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import CancelBooking from "../cancel-booking";

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const refused = (status: number) => Object.assign(new Error("Not found"), { status });
const details = { athlete: "Sam", session: "Acceleration", when: "Thursday, January 7, 5:00 PM to 6:00 PM (Central Time)" };
const renderPage = (search = "?token=abc") => {
  window.history.replaceState(null, "", `/cancel-booking${search}`);
  render(<QueryClientProvider client={new QueryClient()}><CancelBooking /></QueryClientProvider>);
};
const button = () => screen.findByRole("button", { name: "Cancel this spot" });

beforeEach(() => {
  api.post.mockReset().mockImplementation(async (url: string) => (url.endsWith("/lookup") ? details : { cancelled: true }));
});

describe("cancel link page (F3)", () => {
  it("shows whose spot it is; only the button cancels, with one tap", async () => {
    renderPage();
    await button();
    expect(screen.getByText(/Sam/)).toBeInTheDocument();
    expect(screen.getByText("Acceleration")).toBeInTheDocument();
    expect(screen.getByText(details.when)).toBeInTheDocument();
    expect(api.post.mock.calls).toEqual([["/public/session-cancel/lookup", { token: "abc" }]]);
    await userEvent.click(await button());
    expect(await screen.findByText("Spot cancelled")).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith("/public/session-cancel", { token: "abc" });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a link that does not work says so, without a button", async () => {
    api.post.mockRejectedValue(refused(404));
    renderPage();
    expect(await screen.findByText("This link does not work")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("without a token nothing is asked", async () => {
    renderPage("");
    expect(await screen.findByText("This link does not work")).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("the session started while the page was open", async () => {
    renderPage();
    await button();
    api.post.mockRejectedValue(refused(404));
    await userEvent.click(await button());
    expect(await screen.findByText("This link does not work")).toBeInTheDocument();
  });

  it("a failure is not shown as cancelled, and can be tried again", async () => {
    renderPage();
    await button();
    api.post.mockRejectedValueOnce(refused(500));
    await userEvent.click(await button());
    expect(await screen.findByRole("alert")).toHaveTextContent(/not cancelled/i);
    await userEvent.click(await button());
    await waitFor(() => expect(screen.getByText("Spot cancelled")).toBeInTheDocument());
  });

  it("too many requests or no connection is not called a dead link", async () => {
    api.post.mockRejectedValue(refused(429));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(/try again/i);
    expect(screen.queryByText("This link does not work")).toBeNull();
  });
});
