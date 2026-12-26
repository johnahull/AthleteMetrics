import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Route } from "wouter";
import { SESSION_MESSAGE_DEFAULTS } from "@shared/session-settings";
import RequestEvaluation from "../request-evaluation";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api", () => ({ apiClient: api }));

const ID = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e";
const slot = { id: ID, name: "Evaluation", focus: null, levels: ["high_school"], sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:05", timeZone: "America/Chicago", area: "Austin", availability: "request" };
const open = (session: object = slot, evaluationAsksInjury = true) => {
  api.get.mockResolvedValue({ organization: { name: "Big Org", evaluationAsksInjury, ...SESSION_MESSAGE_DEFAULTS }, sessions: [session] });
  window.history.replaceState(null, "", `/schedule/big-org/request/${ID}`);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Route path="/schedule/:slug/request/:sessionId"><RequestEvaluation /></Route>
    </QueryClientProvider>,
  );
};
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const choose = (name: RegExp) => userEvent.click(screen.getByRole("radio", { name }));
const fill = async (injury = true) => {
  type(/athlete's first name/i, "Sam");
  type(/athlete's last name/i, "Lee");
  type(/date of birth/i, "2012-03-01");
  type(/^email/i, "pat@example.com");
  type(/^phone/i, "512-555-0100");
  await userEvent.click(screen.getByRole("combobox", { name: "Sport" }));
  await userEvent.click(await screen.findByRole("option", { name: "Soccer" }));
  if (injury) await choose(/not sure/i);
};
const send = () => userEvent.click(screen.getByRole("button", { name: "Send request" }));

beforeEach(() => {
  vi.clearAllMocks();
  api.post.mockResolvedValue({});
});

describe("evaluation request form", () => {
  it("a parent asks for their child, and is told to confirm by email", async () => {
    open();
    expect(await screen.findByText(/Tuesday, January 5/)).toBeInTheDocument();
    await choose(/my child/i);
    type(/your first name/i, "Pat");
    type(/your last name/i, "Lee");
    await fill();
    await send();
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/public/evaluation-requests", {
      sessionId: ID, relation: "parent", parentFirstName: "Pat", parentLastName: "Lee", contactEmail: "pat@example.com", contactPhone: "512-555-0100",
      athleteFirstName: "Sam", athleteLastName: "Lee", birthDate: "2012-03-01", sport: "Soccer", injuryAnswer: "not_sure",
    }));
    expect(await screen.findByRole("heading", { name: "Check your email" })).toBeInTheDocument();
    expect(screen.getByText(/not sent to .* until/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Send request" })).toBeNull();
  });

  it("an adult gives no parent name", async () => {
    open();
    await screen.findByText(/January 5/);
    await choose(/myself/i);
    expect(screen.queryByLabelText(/parent/i)).toBeNull();
    expect(screen.getByLabelText(/your first name/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/athlete's first name/i)).toBeNull();
  });

  it("does not ask about injuries when the organization turned that off", async () => {
    open(slot, false);
    await screen.findByText(/January 5/);
    await choose(/myself/i);
    expect(screen.queryByText(/injured/i)).toBeNull();
    await choose(/my child/i);
    expect(screen.queryByText(/injured/i)).toBeNull();
    type(/your first name/i, "Pat");
    type(/your last name/i, "Lee");
    await fill(false);
    await send();
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/public/evaluation-requests", expect.objectContaining({ athleteFirstName: "Sam", injuryAnswer: null })));
  });

  it("names what is missing, and asks for no medical details", async () => {
    open();
    await screen.findByText(/January 5/);
    await send();
    expect(await screen.findByText("Choose who the evaluation is for")).toBeInTheDocument();
    expect(screen.getByText("Choose an answer")).toBeInTheDocument();
    expect(document.querySelector("textarea")).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows why the server refused and keeps the form", async () => {
    api.post.mockRejectedValue(Object.assign(new Error("This time is no longer available. Choose another one."), { status: 409 }));
    open();
    await screen.findByText(/January 5/);
    await choose(/my child/i);
    type(/your first name/i, "Pat");
    type(/your last name/i, "Lee");
    await fill();
    await send();
    expect(await screen.findByRole("alert")).toHaveTextContent("no longer available");
    expect(screen.getByLabelText(/^email/i)).toHaveValue("pat@example.com");
  });

  it.each([["taken", { ...slot, availability: "unavailable" }], ["not in the schedule", { ...slot, id: "x" }], ["not by request", { ...slot, availability: "open" }]])("no form for a slot that is %s", async (_label, session) => {
    open(session);
    expect(await screen.findByText(/no longer available/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /other times/i })).toHaveAttribute("href", "/schedule/big-org");
    expect(screen.queryByRole("button", { name: "Send request" })).toBeNull();
  });
});
