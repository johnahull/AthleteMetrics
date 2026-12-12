import { describe, it, expect } from "vitest";
import { apiTokenCreateSchema } from "../api-tokens";

describe("apiTokenCreateSchema", () => {
  const ok = { name: "agent", password: "x" };
  it("defaults to read scope and 90 days", () => {
    expect(apiTokenCreateSchema.parse(ok)).toMatchObject({ scope: "read", expiresInDays: 90 });
  });
  it("accepts only 30, 90 and 365 days", () => {
    for (const d of [30, 90, 365]) expect(apiTokenCreateSchema.safeParse({ ...ok, expiresInDays: d }).success).toBe(true);
    for (const d of [0, 7, 400, "30"]) expect(apiTokenCreateSchema.safeParse({ ...ok, expiresInDays: d }).success).toBe(false);
  });
  it("rejects unknown scopes, unknown keys, blank names and a missing password", () => {
    expect(apiTokenCreateSchema.safeParse({ ...ok, scope: "admin" }).success).toBe(false);
    expect(apiTokenCreateSchema.safeParse({ ...ok, userId: "x" }).success).toBe(false);
    expect(apiTokenCreateSchema.safeParse({ ...ok, name: "   " }).success).toBe(false);
    expect(apiTokenCreateSchema.safeParse({ name: "agent" }).success).toBe(false);
  });
});
