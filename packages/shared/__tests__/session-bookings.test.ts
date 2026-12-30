import { describe, expect, it } from "vitest";
import { attendanceOutcome, bookingBlock, checkInOpensAt, currentReply, fitsLevels, hasParentEmail, levelsOn } from "../session-bookings";
import type { SessionLevel } from "../session-athletes";

const athlete = { birthDate: "2009-06-15" as string | null, coachSetGroup: null, birthYear: 2009, coppaStatus: "not_applicable", pausedAt: null };
const under13 = `${new Date().getFullYear() - 10}-01-01`;

describe("bookingBlock: what a coach can never skip (B5, B10, B13)", () => {
  it("needs a group only without a date of birth", () => {
    expect(bookingBlock(athlete)).toBeNull();
    const unknown = { ...athlete, birthDate: null, birthYear: 1990 };
    expect(bookingBlock(unknown)).toBe("needs_age_group");
    expect(bookingBlock({ ...unknown, coachSetGroup: "adult" })).toBeNull();
    expect(bookingBlock({ ...unknown, coachSetGroup: "youth" })).toBeNull();
  });

  it("needs consent under 13, also while the athlete is paused", () => {
    const child = { ...athlete, birthDate: under13, pausedAt: new Date() };
    expect(bookingBlock(child)).toBe("needs_consent");
    expect(bookingBlock({ ...child, coppaStatus: "consented" })).toBeNull();
    expect(bookingBlock({ ...athlete, coppaStatus: "consent_revoked" })).toBe("needs_consent");
  });
});

describe("levelsOn: the levels an athlete fits on a date, by age only", () => {
  const M = "middle_school", H = "high_school", A = "adult";
  const on = "2026-10-01";
  it.each<[string, string, SessionLevel[]]>([
    ["8", "2018-01-01", [M]],
    ["the day before 14", "2012-10-02", [M]],
    ["the 14th birthday, both school levels", "2012-10-01", [M, H]],
    ["the last day of 14", "2011-10-02", [M, H]],
    ["the 15th birthday", "2011-10-01", [H]],
    ["the last day of 17", "2008-10-02", [H]],
    ["the 18th birthday", "2008-10-01", [H, A]],
    ["the last day of 18", "2007-10-02", [H, A]],
    ["the 19th birthday", "2007-10-01", [A]],
    ["30", "1996-01-01", [A]],
  ])("%s", (_, birthDate, expected) => {
    expect(levelsOn({ birthDate, coachSetGroup: null }, on)).toEqual(expected);
  });

  it.each<["youth" | "adult" | null, SessionLevel[]]>([["adult", [A]], ["youth", [M, H]], [null, []]])("without a date of birth: %s", (coachSetGroup, expected) => {
    expect(levelsOn({ birthDate: null, coachSetGroup }, on)).toEqual(expected);
  });

  it("the group the coach set does not count with a date of birth", () => {
    expect(levelsOn({ birthDate: "2013-01-01", coachSetGroup: "adult" }, on)).toEqual([M]);
  });
});

it("a session takes everyone who fits one of its levels", () => {
  const eighteen = { birthDate: "2008-10-01", coachSetGroup: null };
  const fits = (...levels: SessionLevel[]) => fitsLevels(eighteen, { sessionDate: "2026-10-01", levels });
  expect(fits("high_school")).toBe(true);
  expect(fits("middle_school", "adult")).toBe(true);
  expect(fits("middle_school")).toBe(false);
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
    // The family said No and nobody checked the athlete in, whether or not attendance was taken
    ["said_no", { reply: "no" }],
    ["said_no", { reply: "no", attendanceTaken: false }],
    ["attended", { reply: "no", checkedIn: true }],
    ["session_cancelled", { reply: "no", endReason: "session_cancelled" }],
    ["upcoming", { reply: "no", sessionEnded: false }],
    ["not_checked_in", { reply: "yes" }],
  ] as const)("%s for %o", (expected, over) => {
    expect(attendanceOutcome({ ...facts, ...over })).toBe(expected);
  });
});

describe("currentReply", () => {
  const at = (iso: string) => new Date(iso);
  it("counts only for the start time it was given for", () => {
    const reply = { reply: "yes" as const, replyStartsAt: at("2027-01-05T23:00:00Z") };
    expect(currentReply(reply, at("2027-01-05T23:00:00Z"))).toBe("yes");
    expect(currentReply(reply, at("2027-01-06T23:00:00Z"))).toBeNull();
    expect(currentReply({ reply: null, replyStartsAt: null }, at("2027-01-05T23:00:00Z"))).toBeNull();
  });
});
