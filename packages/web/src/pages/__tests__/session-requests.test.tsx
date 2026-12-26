import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CoachEvaluationRequest, EvaluationRefundCheck } from "@shared/evaluation-requests";
import SessionRequests from "../session-requests";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));
const auth = vi.hoisted(() => ({ role: "coach" }));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ user: { id: "u1" }, organizationContext: "o1", userOrganizations: [{ organizationId: "o1", role: auth.role }] }) }));

const request = (over: Partial<CoachEvaluationRequest> = {}): CoachEvaluationRequest => ({
  id: "r1", sessionId: "s1", sessionName: "Evaluation", sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:05", timeZone: "America/Chicago", status: "requested",
  confirmedAt: "2027-01-02T15:00:00.000Z", holdUntil: null, payment: null, athleteId: null, consent: null, athleteName: "Sam Lee", birthDate: "2012-03-01", sport: "Soccer",
  parentName: "Pat Lee", contactEmail: "pat@example.com", contactPhone: "512-555-0100", injuryAnswer: "no", matches: [], ...over,
});
const PAYING = { status: "awaiting_payment", holdUntil: "2027-01-05T15:00:00.000Z" } as const;
const renderPage = (requests: CoachEvaluationRequest[] | Error, { holdHours = 72, refunds = [] }: { holdHours?: number; refunds?: EvaluationRefundCheck[] } = {}) => {
  api.get.mockImplementation(async (url: string) => {
    if (requests instanceof Error) throw requests;
    return url.endsWith("/evaluation-requests") ? { requests, refunds, holdHours } : { athletes: [{ athleteId: "a9", name: "Kim Doe", status: "cleared" }] };
  });
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><SessionRequests /></QueryClientProvider>);
};
const card = async (name = "Sam Lee") => (await screen.findByRole("heading", { name })).closest("li")!;
const press = async (name: string | RegExp, within_?: HTMLElement) => userEvent.click((within_ ? within(within_) : screen).getByRole("button", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  auth.role = "coach";
  api.post.mockResolvedValue({});
});

describe("Evaluation requests page", () => {
  it("shows who asks, for what time, and how to reach them", async () => {
    renderPage([request()]);
    const item = await card();
    for (const text of ["Tuesday, January 5, 5:00 PM", "Evaluation", "Soccer", "Mar 1, 2012", "Pat Lee"]) expect(item).toHaveTextContent(text);
    expect(within(item).getByRole("link", { name: "512-555-0100" })).toHaveAttribute("href", "tel:512-555-0100");
    expect(within(item).getByRole("link", { name: "pat@example.com" })).toHaveAttribute("href", "mailto:pat@example.com");
    expect(item).not.toHaveTextContent("Call first");
  });

  it.each([["yes", "Injured or not cleared by a doctor: Yes"], ["not_sure", "Injured or not cleared by a doctor: Not sure"]] as const)("flags the answer %s as call first", async (injuryAnswer, text) => {
    renderPage([request({ injuryAnswer })]);
    expect(await card()).toHaveTextContent("Call first");
    expect(await card()).toHaveTextContent(text);
  });

  it("without the right to see the injury answer, says nothing about it", async () => {
    renderPage([request({ injuryAnswer: null })]);
    expect(await card()).not.toHaveTextContent(/injur|call first/i);
  });

  it("approves after a question that says what happens", async () => {
    renderPage([request()], { holdHours: 48 });
    await press("Approve", await card());
    expect(screen.getByRole("dialog")).toHaveTextContent(/gets an email.*48 hours.*declined/);
    expect(api.post).not.toHaveBeenCalled();
    await press("Approve", screen.getByRole("dialog"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/evaluation-requests/r1/approve", {}));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Request approved" }));
  });

  it("declines, and shows why the server refused", async () => {
    api.post.mockRejectedValue(new Error("This request was already answered."));
    renderPage([request()]);
    await press("Decline", await card());
    await press("Decline request");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: "This request was already answered.", variant: "destructive" })));
    expect(api.post).toHaveBeenCalledWith("/evaluation-requests/r1/decline", {});
  });

  it("marks a payment for a new athlete; the coach chooses both, nothing is preselected", async () => {
    api.post.mockResolvedValue({ status: "booked", emailed: true });
    renderPage([request({ ...PAYING, matches: [{ athleteId: "a1", name: "Samuel Lee", birthDate: "2012-03-01" }] })]);
    expect(await card()).toHaveTextContent("Held until Jan 5, 9:00 AM");
    await press("Mark paid or waived", await card());
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("button", { name: "Book the evaluation" })).toBeDisabled();
    for (const radio of within(dialog).getAllByRole("radio")) expect(radio).not.toBeChecked();
    expect(within(dialog).getByRole("radio", { name: /Samuel Lee.*Mar 1, 2012/ })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("radio", { name: "Paid" }));
    await userEvent.click(within(dialog).getByRole("radio", { name: /New athlete/ }));
    await press("Book the evaluation", dialog);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/evaluation-requests/r1/complete", { payment: "paid", athleteId: null, accept: [] }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Evaluation booked", description: "The invitation was sent." }));
  });

  it("books a member the coach searched for, after the coach accepts the warning", async () => {
    api.post.mockRejectedValueOnce(Object.assign(new Error("Confirm"), { details: { code: "needs_confirmation", warnings: ["paused"] } })).mockResolvedValue({ status: "booked", emailed: null });
    renderPage([request(PAYING)]);
    await press("Mark paid or waived", await card());
    await userEvent.click(screen.getByRole("radio", { name: "Waived" }));
    await userEvent.click(screen.getByRole("radio", { name: /Another member/ }));
    expect(screen.getByRole("button", { name: "Book the evaluation" })).toBeDisabled();
    await userEvent.click(await screen.findByRole("button", { name: "Kim Doe" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Kim Doe");
    await press("Book the evaluation");
    expect(await screen.findByText("The athlete is paused.")).toBeInTheDocument();
    await press("Book anyway");
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/evaluation-requests/r1/complete", { payment: "waived", athleteId: "a9", accept: ["paused"] }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Evaluation booked" }));
  });

  it("says when an email did not go out", async () => {
    api.post.mockResolvedValue({ status: "awaiting_consent", emailed: false });
    renderPage([request(PAYING)]);
    await press("Mark paid or waived", await card());
    await userEvent.click(screen.getByRole("radio", { name: "Paid" }));
    await userEvent.click(screen.getByRole("radio", { name: /New athlete/ }));
    await press("Book the evaluation");
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Waiting for parental consent", description: expect.stringContaining("could not be sent"), variant: "destructive" })));
  });

  it("waits for parental consent, then books with one click", async () => {
    api.post.mockResolvedValue({ status: "booked", emailed: true });
    const waiting = { ...PAYING, status: "awaiting_consent", payment: "paid", athleteId: "a1" } as const;
    renderPage([
      request({ ...waiting, consent: "waiting" }), request({ ...waiting, id: "r2", athleteName: "Ana Doe", consent: "confirmed" }), request({ ...waiting, id: "r3", athleteName: "Ben Doe", consent: "refused" }),
    ]);
    expect(within(await card()).queryByRole("button", { name: "Book" })).not.toBeInTheDocument();
    expect(await card()).toHaveTextContent("Waiting for parental consent");
    expect(await card("Ben Doe")).toHaveTextContent("The parent refused consent");
    expect(within(await card("Ben Doe")).queryByRole("button", { name: /consent/ })).not.toBeInTheDocument();
    await press("Send consent email again", await card());
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/evaluation-requests/r1/send-consent", {}));
    await press("Book", await card("Ana Doe"));
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/evaluation-requests/r2/book", { accept: [] }));
  });

  it("a new athlete who no longer fits the level: shows the warning, and books after the coach accepts it", async () => {
    api.post.mockRejectedValueOnce(Object.assign(new Error("Confirm"), { details: { code: "needs_confirmation", warnings: ["wrong_level"] } })).mockResolvedValue({ status: "booked", emailed: true });
    renderPage([request(PAYING)]);
    await press("Mark paid or waived", await card());
    await userEvent.click(screen.getByRole("radio", { name: "Paid" }));
    await userEvent.click(screen.getByRole("radio", { name: /New athlete/ }));
    await press("Book the evaluation");
    expect(await screen.findByText(/fits none of the levels/)).toBeInTheDocument();
    await press("Book anyway");
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/evaluation-requests/r1/complete", { payment: "paid", athleteId: null, accept: ["wrong_level"] }));
  });

  it("booking after consent asks about the warnings, and sends them back only when the coach accepts", async () => {
    api.post.mockRejectedValueOnce(Object.assign(new Error("Confirm"), { details: { code: "needs_confirmation", warnings: ["wrong_level", "paused"] } })).mockResolvedValue({ status: "booked", emailed: true });
    renderPage([request({ ...PAYING, status: "awaiting_consent", payment: "paid", athleteId: "a1", consent: "confirmed" })]);
    await press("Book", await card());
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("The athlete fits none of the levels of this session on that date. The athlete is paused.");
    expect(toast).not.toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledTimes(1);
    await press("Book anyway", dialog);
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith("/evaluation-requests/r1/book", { accept: ["wrong_level", "paused"] }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Evaluation booked", description: "The invitation was sent." }));
  });

  it("shows an open invitation, which the coach can only withdraw", async () => {
    renderPage([request({ status: "invited", confirmedAt: null, holdUntil: "2027-01-05T15:00:00.000Z", contactPhone: null, sport: null, injuryAnswer: null })]);
    const item = await card();
    for (const text of ["Invited", "Can be accepted until Jan 5, 9:00 AM", "Born Mar 1, 2012", "injury question was not asked"]) expect(item).toHaveTextContent(text);
    expect(item).not.toHaveTextContent(/held until|null/i);
    expect(within(item).getAllByRole("button").map((b) => b.textContent)).toEqual(["Withdraw"]);
    await press("Withdraw", item);
    expect(screen.getByRole("dialog")).toHaveTextContent(/link stops working.*no email/);
    await press("Withdraw invitation");
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/evaluation-requests/r1/decline", {}));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: "Invitation withdrawn" }));
  });

  it("an accepted invitation with nothing to pay and a possible member: the coach only chooses the athlete", async () => {
    renderPage([request({ ...PAYING, payment: "waived", matches: [{ athleteId: "a1", name: "Sam Lee", birthDate: "2012-03-01" }] })]);
    expect(await card()).toHaveTextContent("A member may be the same athlete");
    expect(await card()).not.toHaveTextContent("Waiting for payment");
    await press("Choose the athlete", await card());
    const dialog = screen.getByRole("dialog");
    expect(dialog).not.toHaveTextContent("Check your payment page");
    expect(within(dialog).getByRole("radio", { name: "Waived" })).toBeChecked();
    await userEvent.click(within(dialog).getByRole("radio", { name: /Member: Sam Lee/ }));
    await press("Book the evaluation", dialog);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/evaluation-requests/r1/complete", { payment: "waived", athleteId: "a1", accept: [] }));
  });

  it("an accepted invitation with nothing to pay and an injury: the coach calls first", async () => {
    for (const injuryAnswer of ["yes", "not_sure"] as const) {
      const { unmount } = renderPage([request({ ...PAYING, payment: "waived", injuryAnswer })]);
      for (const text of ["Accepted", "Call first", "injured or may not be cleared"]) expect(await card()).toHaveTextContent(text);
      expect(await card()).not.toHaveTextContent("A member may be");
      expect(within(await card()).getByRole("button", { name: "Choose the athlete" })).toBeEnabled();
      unmount();
    }
  });

  it("after the hold, says so and still lets the coach book", async () => {
    renderPage([request({ ...PAYING, holdUntil: "2020-01-05T15:00:00.000Z" })]);
    expect(await card()).toHaveTextContent("The time for this family is over");
    expect(await card()).not.toHaveTextContent("Held until");
    expect(within(await card()).getByRole("button", { name: "Mark paid or waived" })).toBeEnabled();
  });

  it("keeps closed requests apart, without buttons", async () => {
    renderPage([request({ status: "declined" }), request({ id: "r2", athleteName: "Ana Doe", status: "expired", injuryAnswer: "yes" }), request({ id: "r3", athleteName: "Ben Doe", status: "booked", athleteId: "a1", payment: "waived" })]);
    expect(await screen.findByText("No requests wait for you.")).toBeInTheDocument();
    for (const [name, status] of [["Sam Lee", "Declined"], ["Ana Doe", "Expired"], ["Ben Doe", "Booked"]]) {
      expect(await card(name)).toHaveTextContent(status);
      expect(within(await card(name)).queryByRole("button")).not.toBeInTheDocument();
    }
    expect(within(await card("Ben Doe")).getByRole("link", { name: "Open profile" })).toHaveAttribute("href", "/athletes/a1");
  });

  it("lists payments of deleted accounts to refund, and dismisses one after a question", async () => {
    api.delete.mockResolvedValue({});
    renderPage([], { refunds: [
      { id: "k1", contactEmail: "pat@example.com", payment: "paid", markedAt: "2027-01-04T15:00:00.000Z" }, { id: "k2", contactEmail: "kim@example.com", payment: "waived", markedAt: "2027-01-05T15:00:00.000Z" },
    ] });
    const list = await screen.findByRole("region", { name: "Refunds to check" });
    expect(list).toHaveTextContent(/did not give consent/);
    expect(list).toHaveTextContent(/deleted 180 days after/);
    const [paid, waived] = within(list).getAllByRole("listitem");
    for (const text of ["pat@example.com", "Paid", "Jan 4, 2027"]) expect(paid).toHaveTextContent(text);
    expect(waived).toHaveTextContent("Waived");
    await press(/Dismiss.*pat@example.com/, paid);
    expect(api.delete).not.toHaveBeenCalled();
    await press("Dismiss", screen.getByRole("dialog"));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/evaluation-refunds/k1"));
  });

  it("says nothing about refunds when there are none", async () => {
    renderPage([request()]);
    await card();
    expect(screen.queryByText(/refund/i)).toBeNull();
  });

  it("is not for athletes", async () => {
    auth.role = "athlete";
    window.history.replaceState(null, "", "/sessions/requests");
    renderPage([request()]);
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(api.get).not.toHaveBeenCalled();
  });

  it("says when Sessions is off", async () => {
    renderPage(Object.assign(new Error("Not found"), { status: 404 }));
    expect(await screen.findByText(/Sessions is off for this organization/)).toBeInTheDocument();
  });
});
