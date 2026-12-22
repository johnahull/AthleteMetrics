import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAdultOn, isWaiverOnFile, safetyInfoSchema, sessionClearance, todayIn } from "../session-athletes";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T18:00:00Z"));
});
afterEach(() => { vi.useRealTimers(); });

describe("isAdultOn", () => {
  it("is adult from the 18th birthday, on the given date", () => {
    expect(isAdultOn({ birthDate: "2008-06-15", coachSetGroup: null }, "2026-06-14")).toBe(false);
    expect(isAdultOn({ birthDate: "2008-06-15", coachSetGroup: null }, "2026-06-15")).toBe(true);
    expect(isAdultOn({ birthDate: "2008-02-29", coachSetGroup: null }, "2026-02-28")).toBe(false);
    expect(isAdultOn({ birthDate: "2008-02-29", coachSetGroup: null }, "2026-03-01")).toBe(true);
  });

  it("uses the coach-set group only without a date of birth, and an unknown age is not adult", () => {
    expect(isAdultOn({ birthDate: "2015-01-01", coachSetGroup: "adult" }, "2026-06-15")).toBe(false);
    expect(isAdultOn({ birthDate: null, coachSetGroup: "adult" }, "2026-06-15")).toBe(true);
    expect(isAdultOn({ birthDate: null, coachSetGroup: "youth" }, "2026-06-15")).toBe(false);
    expect(isAdultOn({ birthDate: null, coachSetGroup: null }, "2026-06-15")).toBe(false);
  });
});

describe("sessionClearance", () => {
  const athlete = { pausedAt: null, birthDate: "2010-01-01", coppaStatus: "not_applicable" };
  it.each([
    [{}, "cleared"],
    [{ pausedAt: new Date() }, "paused"],
    [{ birthDate: "2016-01-01" }, "needs_consent"],
    [{ birthDate: "2016-01-01", coppaStatus: "pending_consent" }, "needs_consent"],
    [{ birthDate: "2016-01-01", coppaStatus: "consented" }, "cleared"],
    [{ birthDate: "2016-01-01", coppaStatus: "consented", pausedAt: new Date() }, "paused"],
    [{ coppaStatus: "consent_revoked" }, "needs_consent"],
    [{ birthDate: null }, "cleared"],
    [{ birthDate: null, coppaStatus: "pending_consent" }, "needs_consent"],
  ])("%j is %s", (over, expected) => {
    expect(sessionClearance({ ...athlete, ...over })).toBe(expected);
  });
});

describe("isWaiverOnFile", () => {
  it("needs a record that is not voided and not older than the oldest accepted version", () => {
    expect(isWaiverOnFile([], 1)).toBe(false);
    expect(isWaiverOnFile([{ waiverVersion: 2, voidedAt: null }], 2)).toBe(true);
    expect(isWaiverOnFile([{ waiverVersion: 1, voidedAt: null }], 2)).toBe(false);
    expect(isWaiverOnFile([{ waiverVersion: 2, voidedAt: "2026-12-01T00:00:00Z" }], 2)).toBe(false);
  });
});

describe("safetyInfoSchema", () => {
  it("trims, turns blanks into null, and keeps line breaks in the medical notes", () => {
    expect(safetyInfoSchema.parse({ emergencyContactName: " Pat ", emergencyContactPhone: " 512-555-0100", medicalNotes: "Asthma\nInhaler in bag " }))
      .toEqual({ emergencyContactName: "Pat", emergencyContactPhone: "512-555-0100", medicalNotes: "Asthma\nInhaler in bag" });
    expect(safetyInfoSchema.parse({ emergencyContactName: "", emergencyContactPhone: " ", medicalNotes: null }))
      .toEqual({ emergencyContactName: null, emergencyContactPhone: null, medicalNotes: null });
  });

  it("needs the contact's name and phone together, and a real phone number", () => {
    const parse = (name: string | null, phone: string | null) =>
      safetyInfoSchema.safeParse({ emergencyContactName: name, emergencyContactPhone: phone, medicalNotes: null });
    expect(parse("Pat", null).error?.issues[0].path).toEqual(["emergencyContactPhone"]);
    expect(parse(null, "512-555-0100").error?.issues[0].path).toEqual(["emergencyContactName"]);
    expect(parse("Pat", "call me").success).toBe(false);
  });
});

it("todayIn gives the calendar date in the organization's time zone", () => {
  vi.setSystemTime(new Date("2026-12-22T03:00:00Z"));
  expect(todayIn("America/Chicago")).toBe("2026-12-21");
  expect(todayIn("UTC")).toBe("2026-12-22");
});
