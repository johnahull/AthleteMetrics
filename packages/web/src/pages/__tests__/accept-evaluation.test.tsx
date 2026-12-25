import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EvaluationInvitationView } from "@shared/evaluation-requests";
import AcceptEvaluation from "../accept-evaluation";

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const open: EvaluationInvitationView = {
  status: "invited", payment: "link", organization: "Big Org", session: "Evaluation", when: "Tuesday, January 5, 5:00 PM to 6:05 PM (Central Time)",
  until: "Monday, January 4 at 9:00 AM Central Time", next: null,
};
const paying: EvaluationInvitationView = { ...open, status: "awaiting_payment", next: { message: "Pay to keep the time.", url: "https://example.com/pay" } };
const refused = (status: number) => Object.assign(new Error("x"), { status });
const renderPage = (search = "?token=abc") => {
  window.history.replaceState(null, "", `/accept-evaluation${search}`);
  render(<QueryClientProvider client={new QueryClient()}><AcceptEvaluation /></QueryClientProvider>);
};
const button = () => screen.findByRole("button", { name: "Accept the invitation" });
const answers = (accepted: EvaluationInvitationView, first = open) => api.post.mockReset().mockImplementation(async (url: string) => (url.endsWith("/lookup") ? first : accepted));

beforeEach(() => { answers(paying); });

describe("invitation link page", () => {
  it("opening it accepts nothing; the button does, then the payment is next", async () => {
    renderPage();
    await button();
    for (const text of [open.when, /Monday, January 4 at 9:00 AM/, /You pay after you accept/]) expect(screen.getByText(text)).toBeInTheDocument();
    expect(api.post.mock.calls).toEqual([["/public/evaluation-invitations/lookup", { token: "abc" }]]);
    await userEvent.click(await button());
    expect(await screen.findByRole("heading", { name: "Invitation accepted" })).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith("/public/evaluation-invitations/accept", { token: "abc" });
    expect(screen.getByText("Pay to keep the time.")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Pay for the evaluation" });
    expect(link).toHaveAttribute("href", "https://example.com/pay");
    expect(link.getAttribute("rel")).toContain("noreferrer"); // the token is in this page's address
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("with nothing to pay it is booked at once", async () => {
    const waived = { ...open, payment: "waived" } as const;
    answers({ ...waived, status: "booked", until: null }, waived);
    renderPage();
    await button();
    expect(screen.getByText(/nothing to pay/i)).toBeInTheDocument();
    await userEvent.click(await button());
    expect(await screen.findByRole("heading", { name: "Your evaluation is booked" })).toBeInTheDocument();
  });

  it("under 13 it asks for the consent first", async () => {
    answers({ ...open, status: "awaiting_consent" });
    renderPage();
    await userEvent.click(await button());
    expect(await screen.findByText(/parental consent/i)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /booked/i })).toBeNull();
  });

  it.each([["booked", /set up your account could not be sent/i], ["awaiting_consent", /parental consent could not be sent/i]] as const)("%s: says that the email did not go out", async (status, text) => {
    answers({ ...open, payment: "waived", status, until: status === "booked" ? null : open.until, emailed: false });
    renderPage();
    await userEvent.click(await button());
    expect(await screen.findByText(text)).toHaveTextContent(/Contact Big Org/);
    expect(screen.queryByText(/sent you|and one to set up/)).toBeNull();
  });

  it("with nothing to pay, but the coach still has to book it, asks for no payment", async () => {
    answers({ ...open, payment: "waived", status: "awaiting_payment" });
    renderPage();
    await userEvent.click(await button());
    expect(await screen.findByText(/nothing to pay/i)).toHaveTextContent(/once Big Org confirms it/);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/your payment/)).toBeNull();
  });

  it.each(["awaiting_payment", "awaiting_consent"] as const)("%s after the hold: says that the time is no longer held", async (status) => {
    answers(paying, { ...paying, status, until: null, next: null });
    renderPage();
    expect(await screen.findByText(/no longer held for you/)).toHaveTextContent(/Contact Big Org/);
    expect(document.body).not.toHaveTextContent("null");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each([[404, /link does not work/i], [409, /no longer available/i], [500, /try again/i]])("a %i is explained", async (status, text) => {
    api.post.mockReset().mockRejectedValue(refused(status));
    renderPage();
    expect((await screen.findAllByText(text)).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("without a token nothing is asked", async () => {
    renderPage("");
    expect(await screen.findByText(/link does not work/i)).toBeInTheDocument();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("a failure to accept can be tried again; a place that was taken meanwhile cannot", async () => {
    renderPage();
    await button();
    api.post.mockRejectedValueOnce(refused(500));
    await userEvent.click(await button());
    expect(await screen.findByRole("alert")).toHaveTextContent(/not accepted/i);
    api.post.mockRejectedValueOnce(refused(409));
    await userEvent.click(await button());
    expect(await screen.findByRole("heading", { name: /no longer available/ })).toBeInTheDocument();
  });
});
