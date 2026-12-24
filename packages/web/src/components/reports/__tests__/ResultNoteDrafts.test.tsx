import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DraftResultNotesButton } from "../ResultNoteDraftButton";
import { ResultNoteEditor } from "../ResultNoteEditor";

const mockToast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: mockToast }) }));

const DRAFT = "Top speed is a strength we keep building.";
let fetchMock: ReturnType<typeof vi.fn>;

function setup(props: { aiEnabled: boolean; aiConsentGranted?: boolean }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <DraftResultNotesButton reportId="r1" {...props} />
      <ResultNoteEditor reportId="r1" metricCode="FLY10_TIME" result={{ band: "ahead", note: "Auto note." }} onUpdated={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ drafts: { FLY10_TIME: DRAFT } }) });
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Draft notes with AI", () => {
  it("is hidden when AI is disabled or consent is not granted", () => {
    setup({ aiEnabled: false });
    expect(screen.queryByRole("button", { name: /draft notes with ai/i })).toBeNull();
    cleanup();
    setup({ aiEnabled: true, aiConsentGranted: false });
    expect(screen.queryByRole("button", { name: /draft notes with ai/i })).toBeNull();
  });

  it("fills the row editor with a labelled draft and does not save it", async () => {
    setup({ aiEnabled: true });
    fireEvent.click(screen.getByRole("button", { name: /draft notes with ai/i }));
    const box = (await screen.findByLabelText(/result note for FLY10_TIME/i)) as HTMLTextAreaElement;
    expect(box.value).toBe(DRAFT);
    expect(screen.getByTestId("result-note-draft-label").textContent).toMatch(/AI draft.*not saved/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/reports/r1/result-notes/generate");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
  });

  it("lets the coach discard the draft", async () => {
    setup({ aiEnabled: true });
    fireEvent.click(screen.getByRole("button", { name: /draft notes with ai/i }));
    await screen.findByLabelText(/result note for FLY10_TIME/i);
    fireEvent.click(screen.getByRole("button", { name: /discard draft/i }));
    await waitFor(() => expect(screen.queryByLabelText(/result note for FLY10_TIME/i)).toBeNull());
    expect(screen.queryByTestId("result-note-draft-label")).toBeNull();
  });

  it("saving a draft sends the existing PATCH with the draft text", async () => {
    setup({ aiEnabled: true });
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ drafts: { FLY10_TIME: DRAFT } }) });
    fireEvent.click(screen.getByRole("button", { name: /draft notes with ai/i }));
    await screen.findByLabelText(/result note for FLY10_TIME/i);
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ stored: {}, resultNotes: {} }) });
    fireEvent.click(screen.getByRole("button", { name: /^save$/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][1].method).toBe("PATCH");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ FLY10_TIME: { text: DRAFT, hidden: false, band: "ahead" } });
  });

  it("says so when nothing could be drafted", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ drafts: {} }) });
    setup({ aiEnabled: true });
    fireEvent.click(screen.getByRole("button", { name: /draft notes with ai/i }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringMatching(/no draft/i) })));
  });
});
