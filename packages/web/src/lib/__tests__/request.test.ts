import { beforeEach, describe, expect, it, vi } from "vitest";
import { request } from "../request";

const fetchMock = vi.fn();
const reply = (status: number, body?: unknown) => ({ ok: status < 400, status, json: async () => body });

describe("request", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("returns the JSON body and sends credentials", async () => {
    fetchMock.mockResolvedValue(reply(200, { id: "1" }));
    await expect(request("/api/x")).resolves.toEqual({ id: "1" });
    expect(fetchMock).toHaveBeenCalledWith("/api/x", { credentials: "include", headers: undefined });
  });

  it("marks a string body as JSON and leaves FormData to the browser", async () => {
    fetchMock.mockResolvedValue(reply(200, {}));
    await request("/api/x", { method: "POST", body: "{}", fallback: "Failed" });
    expect(fetchMock).toHaveBeenLastCalledWith("/api/x", {
      credentials: "include", method: "POST", body: "{}", headers: { "Content-Type": "application/json" },
    });
    await request("/api/x", { method: "POST", body: new FormData() });
    expect(fetchMock.mock.lastCall![1].headers).toBeUndefined();
  });

  it("resolves to undefined on 204", async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 204, json: async () => { throw new SyntaxError("empty"); } });
    await expect(request("/api/x", { method: "DELETE" })).resolves.toBeUndefined();
  });

  it("rejects with the server message and the status", async () => {
    fetchMock.mockResolvedValue(reply(409, { message: "Already exists" }));
    await expect(request("/api/x", { fallback: "Failed" })).rejects.toMatchObject({ message: "Already exists", status: 409 });
  });

  it("uses the fallback when the server sends no message or no JSON", async () => {
    fetchMock.mockResolvedValueOnce(reply(500, {}));
    await expect(request("/api/x", { fallback: "Failed to load" })).rejects.toThrow("Failed to load");
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502, json: async () => { throw new SyntaxError("<html>"); } });
    await expect(request("/api/x")).rejects.toThrow("Request failed");
  });
});
