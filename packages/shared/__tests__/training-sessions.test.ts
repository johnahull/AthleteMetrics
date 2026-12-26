import { describe, it, expect } from "vitest";
import { addDays, sessionCreateSchema, sessionLocationSchema, sessionUpdateSchema } from "../training-sessions";

const valid = {
  name: " Acceleration ", focus: "", levels: ["middle_school", "high_school"], locationId: "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e", sessionDate: "2027-03-14",
  startTime: "17:00", endTime: "18:00", spots: 6, bookingMode: "open", hidden: false, publish: true, weeks: 8,
};
const problems = (over: Record<string, unknown>) => {
  const result = sessionCreateSchema.safeParse({ ...valid, ...over });
  return result.success ? [] : result.error.issues.map((i) => i.path.join("."));
};

describe("session input", () => {
  it("trims the text, and a blank focus line becomes null", () => {
    expect(sessionCreateSchema.parse(valid)).toMatchObject({ name: "Acceleration", focus: null });
  });

  it.each([
    [{ name: "  " }, "name"],
    [{ name: "x".repeat(101) }, "name"],
    [{ focus: "x".repeat(201) }, "focus"],
    [{ levels: undefined }, "levels"],
    [{ levels: [] }, "levels"],
    [{ levels: ["youth"] }, "levels.0"],
    [{ locationId: "" }, "locationId"],
    [{ sessionDate: "2027-02-30" }, "sessionDate"],
    [{ sessionDate: "0027-03-01" }, "sessionDate"],
    [{ startTime: "24:00" }, "startTime"],
    [{ endTime: "17:00" }, "endTime"],
    [{ endTime: "09:00" }, "endTime"],
    [{ spots: 0 }, "spots"],
    [{ spots: 1.5 }, "spots"],
    [{ spots: 501 }, "spots"],
    [{ hidden: true }, "hidden"],
    [{ weeks: 0 }, "weeks"],
    [{ weeks: 53 }, "weeks"],
    [{ status: "cancelled" }, ""],
  ])("refuses %o", (over, path) => {
    expect(problems(over)).toContain(path);
  });

  it("levels are saved once each, in one order", () => {
    expect(sessionCreateSchema.parse({ ...valid, levels: ["adult", "middle_school", "adult"] }).levels).toEqual(["middle_school", "adult"]);
  });

  it("a hidden session is allowed when the coach assigns the athletes", () => {
    expect(problems({ hidden: true, bookingMode: "coach_assigned" })).toEqual([]);
  });

  it("a session can be booked by request, but then it cannot be hidden", () => {
    expect(problems({ bookingMode: "request" })).toEqual([]);
    expect(problems({ hidden: true, bookingMode: "request" })).toContain("hidden");
  });

  it("an edit takes no weekly copies and needs the time of the last save", () => {
    const { weeks, ...edit } = valid;
    expect(sessionUpdateSchema.safeParse({ ...edit, updatedAt: "2027-01-01T00:00:00.000Z" }).success).toBe(true);
    expect(sessionUpdateSchema.safeParse(edit).success).toBe(false);
    expect(sessionUpdateSchema.safeParse({ ...valid, updatedAt: "2027-01-01T00:00:00.000Z" }).success).toBe(false);
  });

  it("a location needs an area and an address", () => {
    expect(sessionLocationSchema.parse({ publicArea: " Austin ", address: " 1 Track Rd ", mapUrl: " " })).toEqual({ publicArea: "Austin", address: "1 Track Rd", mapUrl: null });
    expect(sessionLocationSchema.safeParse({ publicArea: "Austin", address: " ", mapUrl: "" }).error?.issues).toMatchObject([{ path: ["address"], message: "Enter an address, a map link, or both" }]);
  });

  const mapUrl = (value: string) => sessionLocationSchema.safeParse({ publicArea: "Austin", address: null, mapUrl: value });
  it("a map link is enough, and is stored as the browser reads it", () => {
    expect(mapUrl(" https://maps.app.goo.gl/AbC123 ").data).toEqual({ publicArea: "Austin", address: null, mapUrl: "https://maps.app.goo.gl/AbC123" });
    expect(mapUrl("http://example.com/field").success).toBe(true);
    expect(mapUrl('https://example.com/a "b"<c>').data?.mapUrl).toBe("https://example.com/a%20%22b%22%3Cc%3E");
  });
  it.each([
    "javascript:alert(1)", "data:text/html,x", "ftp://example.com/x", "//example.com/x", "maps.google.com", "https:example.com", "https://",
    "https://user:secret@example.com/", "https://google.com@example.com/", `https://example.com/${"a".repeat(2000)}`, `https://example.com/${"é".repeat(1000)}`,
  ])("refuses %s", (value) => expect(mapUrl(value).success).toBe(false));
});

it("addDays counts calendar days, also over a clock change and a year end", () => {
  expect(addDays("2027-03-13", 7)).toBe("2027-03-20");
  expect(addDays("2027-11-07", -7)).toBe("2027-10-31");
  expect(addDays("2026-12-28", 7)).toBe("2027-01-04");
});
