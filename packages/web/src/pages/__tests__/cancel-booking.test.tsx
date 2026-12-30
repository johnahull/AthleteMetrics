import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { LinkedDate } from "@shared/family-sessions";
import CancelBooking from "../cancel-booking";

const api = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const refused = (status: number) => Object.assign(new Error("Not found"), { status });
const date = (over: Partial<LinkedDate> = {}): LinkedDate => ({
  bookingId: "b1", session: "Acceleration", when: "Thursday, January 7, 5:00 PM to 6:00 PM (Central Time)", startsAt: "2027-01-07T23:00:00.000Z",
  programDate: false, reply: null, canReply: true, ended: null, ...over,
});
const details = date();
let dates: LinkedDate[];
const renderPage = (search = "?token=abc", path = "/cancel-booking") => {
  window.history.replaceState(null, "", `${path}${search}`);
  render(<QueryClientProvider client={new QueryClient()}><CancelBooking /></QueryClientProvider>);
};
const button = () => screen.findByRole("button", { name: "Cancel this spot" });

beforeEach(() => {
  dates = [details];
  api.post.mockReset().mockImplementation(async (url: string) => (url.endsWith("/lookup") ? { athlete: "Sam", dates } : { cancelled: true }));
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
    expect(api.post).toHaveBeenLastCalledWith("/public/session-cancel", { token: "abc", bookingId: "b1" });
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

describe("answer page", () => {
  const block = async (name: string) => (await screen.findByText(name)).closest("li")!;
  const week = () => [
    date({ programDate: true }),
    date({ bookingId: "b2", session: "Speed", when: "Friday, January 8, 5:00 PM to 6:00 PM (Central Time)", startsAt: "2027-01-08T23:00:00.000Z", programDate: true, reply: "yes" }),
  ];

  it("one block per date; a tap saves only that date and says so in place", async () => {
    dates = week();
    renderPage("?token=abc", "/session-reply");
    expect(await screen.findByRole("heading", { level: 1, name: "Is Sam coming?" })).toBeInTheDocument();
    const [first, second] = [await block("Acceleration"), await block("Speed")];
    expect(within(second).getByRole("button", { name: /^Yes, coming/ })).toHaveAttribute("aria-pressed", "true");
    expect(api.post).toHaveBeenCalledTimes(1);
    await userEvent.click(within(first).getByRole("button", { name: /^No: / }));
    expect(api.post).toHaveBeenLastCalledWith("/public/session-cancel/reply", { token: "abc", bookingId: "b1", reply: "no", startsAt: "2027-01-07T23:00:00.000Z" });
    expect(await within(first).findByText("Saved")).toBeInTheDocument();
    expect(within(first).getByRole("button", { name: /^No: / })).toHaveAttribute("aria-pressed", "true");
    expect(second).not.toHaveTextContent("Saved");
  });

  it("a failed save keeps the old answer; a moved date shows the new time", async () => {
    dates = week();
    renderPage("?token=abc", "/session-reply");
    const second = await block("Speed");
    const refuse = (error: Error) => api.post.mockImplementation(async (url: string) => { if (url.endsWith("/lookup")) return { athlete: "Sam", dates }; throw error; });
    refuse(refused(500));
    await userEvent.click(within(second).getByRole("button", { name: /^No: / }));
    expect(await within(second).findByRole("alert")).toHaveTextContent("Not saved. Try again.");
    expect(within(second).getByRole("button", { name: /^Yes, coming/ })).toHaveAttribute("aria-pressed", "true");
    dates = [dates[0], { ...dates[1], when: "Friday, January 8, 4:00 PM to 5:00 PM (Central Time)", startsAt: "2027-01-08T22:00:00.000Z", reply: null }];
    refuse(Object.assign(refused(409), { details: { code: "time_changed" } }));
    await userEvent.click(within(second).getByRole("button", { name: /^No: / }));
    expect(await within(second).findByText(/This time changed/)).toBeInTheDocument();
    expect(second).toHaveTextContent("4:00 PM to 5:00 PM");
  });

  it("started and ended dates have text instead of buttons", async () => {
    dates = [date({ programDate: true, reply: "yes", canReply: false }), date({ bookingId: "b2", session: "Speed", canReply: false, ended: "no_longer_booked" }), date({ bookingId: "b3", session: "Agility", programDate: true })];
    renderPage("?token=abc", "/session-reply");
    expect(await block("Acceleration")).toHaveTextContent("Coming");
    expect(await block("Speed")).toHaveTextContent("No longer signed up");
    expect(within(await block("Acceleration")).queryByRole("button")).toBeNull();
    expect(within(await block("Speed")).queryByRole("button")).toBeNull();
  });

  it("an old cancel link of a program date shows Yes and No", async () => {
    dates = [date({ programDate: true })];
    renderPage();
    expect(await screen.findByRole("button", { name: /^No: / })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cancel/ })).toBeNull();
  });

  it("a single session: Yes, or cancel after a question", async () => {
    renderPage("?token=abc", "/session-reply");
    const row = await block("Acceleration");
    expect(within(row).queryByRole("button", { name: /^No/ })).toBeNull();
    await userEvent.click(within(row).getByRole("button", { name: /^Cancel my spot/ }));
    expect(api.post).toHaveBeenCalledTimes(1);
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel spot" }));
    expect(api.post).toHaveBeenLastCalledWith("/public/session-cancel", { token: "abc", bookingId: "b1" });
    expect(await within(row).findByText("Spot cancelled")).toBeInTheDocument();
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it.each([
    ["started", () => [date({ canReply: false })], "This can no longer be changed here."],
    ["became a program date", () => [date({ programDate: true })], "No"],
  ])("cancelling is refused because the session %s: the page shows what is true now", async (_why, now, text) => {
    renderPage("?token=abc", "/session-reply");
    const row = await block("Acceleration");
    await userEvent.click(within(row).getByRole("button", { name: /^Cancel my spot/ }));
    dates = now();
    api.post.mockImplementation(async (url: string) => { if (url.endsWith("/lookup")) return { athlete: "Sam", dates }; throw refused(404); });
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel spot" }));
    await waitFor(() => expect(row).toHaveTextContent(text));
    expect(within(row).queryByRole("button", { name: /^Cancel my spot/ })).toBeNull();
    expect(screen.queryByText(/not cancelled/i)).toBeNull();
  });

  it("the link died while the page was open", async () => {
    dates = week();
    renderPage("?token=abc", "/session-reply");
    const first = await block("Acceleration");
    api.post.mockRejectedValue(refused(404));
    await userEvent.click(within(first).getByRole("button", { name: /^No: / }));
    expect(await screen.findByText("This link does not work")).toBeInTheDocument();
  });
});
