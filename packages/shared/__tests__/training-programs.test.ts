import { describe, it, expect } from "vitest";
import { enrollmentCreateSchema, programCreateSchema, programFormSchema, weeklyDates } from "../training-programs";

const ID = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e";
const time = { dayOfWeek: 2, startTime: "17:00", endTime: "18:00", locationId: ID, spots: 1 };
const program = { name: "Founding 8-Week", weeks: 8, levels: ["middle_school", "high_school"], shownPublicly: false, weeklyTimes: [time] };

describe("weeklyDates (G3)", () => {
  it("starts on the start date itself or the first such day after it, with the Monday as week", () => {
    // 2027-01-05 is a Tuesday
    expect(weeklyDates(2, "2027-01-05", "2027-01-19")).toEqual([{ week: "2027-01-04", sessionDate: "2027-01-05" }, { week: "2027-01-11", sessionDate: "2027-01-12" }]);
    expect(weeklyDates(1, "2027-01-05", "2027-01-12")).toEqual([{ week: "2027-01-11", sessionDate: "2027-01-11" }]);
    expect(weeklyDates(0, "2027-01-05", "2027-01-12")).toEqual([{ week: "2027-01-04", sessionDate: "2027-01-10" }]);
  });

  it("a period that is no whole number of weeks, or empty (a joined enrollment, an early end)", () => {
    expect(weeklyDates(4, "2027-01-05", "2027-01-15").map((d) => d.sessionDate)).toEqual(["2027-01-07", "2027-01-14"]);
    expect(weeklyDates(4, "2027-01-05", "2027-01-07")).toEqual([]);
  });

  it.each([0, 1, 2, 3, 4, 5, 6])("day %i: N dates from the start up to, not including, start plus N weeks", (dayOfWeek) => {
    const dates = weeklyDates(dayOfWeek, "2027-01-20", "2027-03-17").map((d) => d.sessionDate);
    expect(dates).toHaveLength(8);
    expect(dates[0] >= "2027-01-20" && dates[7] < "2027-03-17").toBe(true);
    for (const date of dates) expect(new Date(`${date}T00:00:00Z`).getUTCDay()).toBe(dayOfWeek);
  });
});

describe("schemas", () => {
  it("a weekly time can have one spot; name, length, group and times are checked", () => {
    expect(programFormSchema.safeParse(program).success).toBe(true);
    for (const bad of [
      { name: " " }, { weeks: 0 }, { weeks: 53 }, { levels: undefined }, { levels: [] }, { levels: ["youth"] }, { weeklyTimes: [] }, { weeklyTimes: [{ ...time, spots: 0 }] },
      { weeklyTimes: [{ ...time, dayOfWeek: 7 }] }, { weeklyTimes: [{ ...time, endTime: "17:00" }] }, { weeklyTimes: Array(15).fill(time) }, { status: "retired" },
    ]) expect(programFormSchema.safeParse({ ...program, ...bad }).success, JSON.stringify(bad)).toBe(false);
    expect(programCreateSchema.safeParse(program).success).toBe(false);
  });

  it("refuses weekly times that are the same or overlap on one day, on the later row", () => {
    const parse = (...times: object[]) => programFormSchema.safeParse({ ...program, weeklyTimes: times.map((t) => ({ ...time, ...t })) });
    for (const second of [{}, { locationId: "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0f" }, { startTime: "17:30", endTime: "18:30" }, { startTime: "16:00", endTime: "19:00" }]) {
      const result = parse({}, { dayOfWeek: 4 }, second);
      expect(result.error?.issues.map((i) => i.path), JSON.stringify(second)).toEqual([["weeklyTimes", 2, "startTime"]]);
    }
    expect(parse({}, { startTime: "18:00", endTime: "19:00" }, { startTime: "16:00", endTime: "17:00" }, { dayOfWeek: 3 }).success).toBe(true);
    expect(programCreateSchema.safeParse({ ...program, publish: true, weeklyTimes: [time, time] }).success).toBe(false);
  });

  it("an enrollment names each full date's answer: add, skip or another weekly time", () => {
    const input = { athleteId: ID, startDate: "2027-01-05", weeklyTimeIds: [ID], planId: "x" };
    expect(enrollmentCreateSchema.parse(input).fullDates).toEqual({});
    expect(enrollmentCreateSchema.safeParse({ ...input, fullDates: { a: "add", b: "skip", c: ID } }).success).toBe(true);
    for (const bad of [{ fullDates: { a: "maybe" } }, { weeklyTimeIds: [] }, { startDate: "2027-02-30" }, { planId: undefined }]) {
      expect(enrollmentCreateSchema.safeParse({ ...input, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
});
