import { describe, it, expect } from "vitest";
import { resultNotesPatchSchema, resultNotesSchema } from "../result-notes";

describe("resultNotesPatchSchema", () => {
  it("accepts text, hidden and null resets", () => {
    const r = resultNotesPatchSchema.parse({ FLY10_TIME: { text: " Great day " }, VERTICAL_JUMP: { hidden: true }, AGILITY_505_M: null });
    expect(r.FLY10_TIME).toEqual({ text: "Great day" });
    expect(r.AGILITY_505_M).toBeNull();
  });
  it("strips control characters", () => {
    expect(resultNotesPatchSchema.parse({ A: { text: "ok\u0007" } }).A).toEqual({ text: "ok" });
  });
  it("rejects text over 200 chars, empty map, unknown fields", () => {
    expect(resultNotesPatchSchema.safeParse({ A: { text: "x".repeat(201) } }).success).toBe(false);
    expect(resultNotesPatchSchema.safeParse({ A: { text: "x".repeat(200) } }).success).toBe(true);
    expect(resultNotesPatchSchema.safeParse({}).success).toBe(false);
    expect(resultNotesPatchSchema.safeParse({ A: { text: "x", status: "near" } }).success).toBe(false);
  });
  it("rejects meaning violations", () => {
    expect(resultNotesPatchSchema.safeParse({ A: { text: "Watch the hamstring injury" } }).success).toBe(false);
  });
  it("names the problem in the first issue, worded for a note", () => {
    const wording = resultNotesPatchSchema.safeParse({ A: { text: "Weight is up 4 lbs" } });
    expect(wording.error?.issues[0].message).toMatch(/^The note must not contain body weight/);
    const long = resultNotesPatchSchema.safeParse({ A: { text: "x".repeat(201) } });
    expect(long.error?.issues[0].message).toBe("The note must be 200 characters or less");
  });
  it("accepts the band the coach saw, null when the metric has no status", () => {
    expect(resultNotesPatchSchema.parse({ A: { text: "x", band: null }, B: { hidden: true, band: "near" } })).toEqual({ A: { text: "x", band: null }, B: { hidden: true, band: "near" } });
    expect(resultNotesPatchSchema.safeParse({ A: { text: "x", band: "great" } }).success).toBe(false);
  });
});

describe("resultNotesSchema", () => {
  it("validates stored entries", () => {
    const ok = { A: { text: "hi", status: "near", editedBy: "u", editedAt: "2026-01-01T00:00:00.000Z" } };
    expect(resultNotesSchema.safeParse(ok).success).toBe(true);
    expect(resultNotesSchema.safeParse({ A: { ...ok.A, status: "great" } }).success).toBe(false);
    expect(resultNotesSchema.safeParse({ A: { ...ok.A, status: null } }).success).toBe(true);
  });
});
