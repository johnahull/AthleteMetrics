import { describe, expect, it, vi } from "vitest";
vi.mock("../../db", () => ({ db: {} }));
import { afterNight } from "../session-email-service";

/** E7: from 21:00 to 7:00 an athlete's copy waits until 7:00 */
describe("afterNight", () => {
  it.each([
    ["by day: now", "America/Chicago", "2027-01-04T15:00:00Z", "2027-01-04T15:00:00.000Z"],
    ["20:59: now", "America/Chicago", "2027-01-05T02:59:59Z", "2027-01-05T02:59:59.000Z"],
    ["21:00: tomorrow", "America/Chicago", "2027-01-05T03:00:00Z", "2027-01-05T13:00:00.000Z"],
    ["6:59: today", "America/Chicago", "2027-01-05T12:59:00Z", "2027-01-05T13:00:00.000Z"],
    ["7:00: now", "America/Chicago", "2027-01-05T13:00:00Z", "2027-01-05T13:00:00.000Z"],
    ["the clocks go forward that night", "America/Chicago", "2027-03-14T04:00:00Z", "2027-03-14T12:00:00.000Z"],
    ["the clocks go back that night", "America/Chicago", "2027-11-07T03:00:00Z", "2027-11-07T13:00:00.000Z"],
    ["after the change, before 7:00", "America/Chicago", "2027-11-07T08:30:00Z", "2027-11-07T13:00:00.000Z"],
    ["the last night of the year", "America/New_York", "2027-01-01T03:30:00Z", "2027-01-01T12:00:00.000Z"],
    ["ahead of UTC", "Asia/Kolkata", "2027-01-04T18:00:00Z", "2027-01-05T01:30:00.000Z"],
  ])("%s", (_name, timeZone, now, expected) => {
    expect(afterNight(new Date(now), timeZone).toISOString()).toBe(expected);
  });
});
