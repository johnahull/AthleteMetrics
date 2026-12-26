import { describe, it, expect } from "vitest";
import { REPEAT_DATES_MAX, repeatChangeSchema, repeatCreateSchema, repeatDates, repeatPatternSchema, type RepeatPattern } from "../session-repeats";

const LOCATION = "7b1f7b36-6d4c-4d3e-9b8a-3f0f0b0c0d0e";
const time = (dayOfWeek: number, startTime = "17:00", endTime = "18:00") => ({ dayOfWeek, startTime, endTime, locationId: LOCATION, spots: 6 });
const pattern = (over: Partial<RepeatPattern> = {}): RepeatPattern => ({ weeklyTimes: [time(2)], startsOn: "2027-01-05", everyWeeks: 1, ends: "count", count: 3, ...over });
const days = (over: Partial<RepeatPattern>) => repeatDates(pattern(over)).map((d) => d.sessionDate);

describe("repeatDates", () => {
  it("gives every weekly time its own time, in time order", () => {
    const list = repeatDates(pattern({ weeklyTimes: [time(6, "09:00", "10:00"), time(2)], count: 4 }));
    expect(list.map((d) => [d.slot, d.sessionDate, d.startTime])).toEqual([
      [1, "2027-01-05", "17:00"], [0, "2027-01-09", "09:00"], [1, "2027-01-12", "17:00"], [0, "2027-01-16", "09:00"],
    ]);
    expect(list[0]).toEqual({ slot: 1, sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:00", locationId: LOCATION, spots: 6 });
  });

  it("every 2 weeks counts from the week of the first day, also over a year end", () => {
    expect(days({ startsOn: "2026-12-15", everyWeeks: 2 })).toEqual(["2026-12-15", "2026-12-29", "2027-01-12"]);
    // Tuesday is over in the first week, so it starts two weeks later; Friday is not
    expect(days({ weeklyTimes: [time(2), time(5)], startsOn: "2027-01-06", everyWeeks: 2, count: 4 })).toEqual(["2027-01-08", "2027-01-19", "2027-01-22", "2027-02-02"]);
  });

  it("a start in the middle of the week skips the days before it", () => {
    expect(days({ weeklyTimes: [time(1), time(4)], startsOn: "2027-01-06" })).toEqual(["2027-01-07", "2027-01-11", "2027-01-14"]);
  });

  it("ends on the last day, that day included", () => {
    expect(days({ ends: "until", until: "2027-01-19" })).toEqual(["2027-01-05", "2027-01-12", "2027-01-19"]);
    expect(days({ ends: "until", until: "2027-01-18" })).toHaveLength(2);
    expect(days({ ends: "until", until: "2027-01-05", startsOn: "2027-01-06" })).toEqual([]);
  });

  it("keeps Sunday in the week of the Monday before it", () => {
    expect(days({ weeklyTimes: [time(0)], startsOn: "2027-01-04", everyWeeks: 2, count: 2 })).toEqual(["2027-01-10", "2027-01-24"]);
  });

  it("gives the full count for every interval, and stops just past the limit", () => {
    for (const everyWeeks of [1, 3, 12]) expect(days({ weeklyTimes: [time(1), time(3), time(5)], startsOn: "2027-01-10", everyWeeks, count: REPEAT_DATES_MAX })).toHaveLength(REPEAT_DATES_MAX);
    expect(days({ ends: "until", until: "2099-12-31" })).toHaveLength(REPEAT_DATES_MAX + 1);
  });
});

describe("input", () => {
  const problems = (over: object) => repeatPatternSchema.safeParse({ ...pattern(), ...over }).error?.issues.map((i) => i.path.join(".")) ?? [];
  it("needs the end that was chosen, and only that one", () => {
    expect(problems({ until: "" })).toEqual([]);
    expect(problems({ count: undefined })).toEqual(["count"]);
    expect(problems({ ends: "until", count: undefined, until: "" })).toEqual(["until"]);
    expect(problems({ ends: "until", until: "2027-01-04" })).toEqual(["until"]);
    expect(problems({ everyWeeks: 0 })).toEqual(["everyWeeks"]);
    expect(problems({ weeklyTimes: [time(2), time(2, "17:30", "18:30")] })).toEqual(["weeklyTimes.1.startTime"]);
  });

  const date = { slot: 0, sessionDate: "2027-01-05", startTime: "17:00", endTime: "18:00", locationId: LOCATION, spots: 6 };
  const create = (dates: object[], over = {}) => repeatCreateSchema.safeParse({ name: "Speed", focus: null, levels: ["middle_school", "high_school"], bookingMode: "open", hidden: false, publish: true, dates, ...over }).success;
  it("refuses no dates, too many, overlapping ones, and a bad time or slot", () => {
    expect(create([date, { ...date, startTime: "18:00", endTime: "19:00" }])).toBe(true);
    expect(create([])).toBe(false);
    expect(create(Array.from({ length: REPEAT_DATES_MAX + 1 }, (_, i) => ({ ...date, sessionDate: `20${10 + Math.floor(i / 28)}-01-${String((i % 28) + 1).padStart(2, "0")}` })))).toBe(false);
    expect(create([date, { ...date, startTime: "17:30", endTime: "18:30" }])).toBe(false);
    expect(create([{ ...date, endTime: "16:00" }])).toBe(false);
    expect(create([{ ...date, slot: 14 }])).toBe(false);
    expect(create([date], { hidden: true })).toBe(false);
    expect(create([date], { repeatId: LOCATION })).toBe(false);
  });

  it("a change keeps the rules of an edit", () => {
    const { slot, ...one } = date;
    const change = { ...one, name: "Speed", focus: null, levels: ["middle_school", "high_school"], bookingMode: "open", hidden: false, publish: false, updatedAt: "2027-01-01T00:00:00.000Z", scope: "later", includeChanged: false };
    expect(repeatChangeSchema.safeParse(change).success).toBe(true);
    for (const over of [{ hidden: true }, { endTime: "16:00" }, { scope: "one" }, { extra: 1 }]) expect(repeatChangeSchema.safeParse({ ...change, ...over }).success, JSON.stringify(over)).toBe(false);
  });
});
