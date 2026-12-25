import { describe, expect, it } from "vitest";
import { attendanceOutcome, bookingBlock, checkInOpensAt, hasParentEmail } from "../session-bookings";

const athlete = { birthDate: "2009-06-15" as string | null, coachSetGroup: null, birthYear: 2009, coppaStatus: "not_applicable", pausedAt: null };
const under13 = `${new Date().getFullYear() - 10}-01-01`;

describe("bookingBlock: what a coach can never skip (B2, B5, B10, B13)", () => {
  it.each([
    ["the day before the 18th birthday", "2027-06-14", "youth", null],
    ["the day before the 18th birthday", "2027-06-14", "adult", "wrong_age_group"],
    ["the 18th birthday", "2027-06-15", "youth", "wrong_age_group"],
    ["the 18th birthday", "2027-06-15", "adult", null],
  ] as const)("%s, %s, %s", (_, sessionDate, ageGroup, expected) => {
    expect(bookingBlock(athlete, { sessionDate, ageGroup })).toBe(expected);
  });

  it("uses the coach-set group only without a date of birth", () => {
    const unknown = { ...athlete, birthDate: null, birthYear: 1990 };
    const session = { sessionDate: "2027-06-15", ageGroup: "adult" } as const;
    expect(bookingBlock(unknown, session)).toBe("needs_age_group");
    expect(bookingBlock({ ...unknown, coachSetGroup: "adult" }, session)).toBeNull();
    expect(bookingBlock({ ...unknown, coachSetGroup: "youth" }, session)).toBe("wrong_age_group");
  });

  it("needs consent under 13, also while the athlete is paused", () => {
    const child = { ...athlete, birthDate: under13, pausedAt: new Date() };
    const session = { sessionDate: "2027-06-15", ageGroup: "youth" } as const;
    expect(bookingBlock(child, session)).toBe("needs_consent");
    expect(bookingBlock({ ...child, coppaStatus: "consented" }, session)).toBeNull();
    expect(bookingBlock({ ...athlete, coppaStatus: "consent_revoked" }, { ...session, sessionDate: "2027-01-01" })).toBe("needs_consent");
  });
});

it("a parent email counts only when it is not the athlete's own (B4)", () => {
  expect(hasParentEmail({ parentEmail: "p@example.com", emails: ["a@example.com"] })).toBe(true);
  expect(hasParentEmail({ parentEmail: " A@Example.com", emails: ["a@example.com"] })).toBe(false);
  expect(hasParentEmail({ parentEmail: " ", emails: null })).toBe(false);
  expect(hasParentEmail({ parentEmail: null, emails: [] })).toBe(false);
});

it("check-in opens 60 minutes before the start (A1)", () => {
  expect(checkInOpensAt(new Date("2027-01-05T23:00:00Z")).toISOString()).toBe("2027-01-05T22:00:00.000Z");
});

describe("attendanceOutcome (A5, A6)", () => {
  const facts = { endReason: null, checkedIn: false, sessionEnded: true, attendanceTaken: true };
  it.each([
    ["attended", { checkedIn: true }],
    ["attended", { checkedIn: true, sessionEnded: false }],
    ["not_checked_in", {}],
    ["attendance_not_taken", { attendanceTaken: false }],
    ["upcoming", { sessionEnded: false }],
    ["cancelled_by_family", { endReason: "cancelled_by_family" }],
    // Never an absence, also when others were checked in, and even after this athlete was
    ["session_cancelled", { endReason: "session_cancelled", checkedIn: true }],
    ["removed_by_coach", { endReason: "removed_by_coach" }],
  ] as const)("%s for %o", (expected, over) => {
    expect(attendanceOutcome({ ...facts, ...over })).toBe(expected);
  });
});
