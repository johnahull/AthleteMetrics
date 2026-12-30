import { describe, it, expect, vi, afterEach } from "vitest";
import { mutations } from "../api";

afterEach(() => vi.unstubAllGlobals());

describe("mutations.updateMeasurement", () => {
  // The server only has PUT /api/measurements/:id; anything else answers with the HTML page
  it("uses PUT", async () => {
    const fetchMock = vi.fn().mockImplementation(async () => Response.json({ csrfToken: "t" }));
    vi.stubGlobal("fetch", fetchMock);

    await mutations.updateMeasurement("m1", { value: 2 }).catch(() => {});

    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).includes("/measurements/m1"))!;
    expect(init.method).toBe("PUT");
  });
});
