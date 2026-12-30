import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { getCommandActions } from "../command-palette-actions";

const routes = [...readFileSync(resolve(__dirname, "../../App.tsx"), "utf8").matchAll(/<Route path="([^"]+)"/g)]
  .map((m) => new RegExp(`^${m[1].replace(/:[^/]+/g, "[^/]+")}$`));

describe("command palette links", () => {
  it("open pages that exist", () => {
    const navigate = vi.fn();
    getCommandActions(navigate, undefined, "/organizations/org-1/settings/admin").forEach((a) => a.action());
    getCommandActions(navigate).forEach((a) => a.action());
    const missing = navigate.mock.calls
      .map(([path]) => (path as string).split("?")[0])
      .filter((path) => !routes.some((route) => route.test(path)));
    expect(missing).toEqual([]);
  });
});
