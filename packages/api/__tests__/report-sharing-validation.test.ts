import { describe, it, expect } from "vitest";
import { shareReportSchema, bulkShareReportSchema } from "../routes/report-routes";

const id = "123e4567-e89b-12d3-a456-426614174000";

describe("shareReportSchema", () => {
  it("accepts an athlete id with or without a message of up to 1000 characters", () => {
    expect(shareReportSchema.safeParse({ athleteId: id }).success).toBe(true);
    expect(shareReportSchema.safeParse({ athleteId: id, message: "a".repeat(1000) }).success).toBe(true);
  });

  it("rejects a longer message, a bad id and a missing id", () => {
    expect(shareReportSchema.safeParse({ athleteId: id, message: "a".repeat(1001) }).success).toBe(false);
    expect(shareReportSchema.safeParse({ athleteId: "nope" }).success).toBe(false);
    expect(shareReportSchema.safeParse({}).success).toBe(false);
  });
});

describe("bulkShareReportSchema", () => {
  it("accepts no, empty or valid athlete ids", () => {
    for (const body of [{}, { athleteIds: [] }, { athleteIds: [id], message: "hi" }]) {
      expect(bulkShareReportSchema.safeParse(body).success).toBe(true);
    }
  });

  it("rejects bad ids, a non-array and a long message", () => {
    expect(bulkShareReportSchema.safeParse({ athleteIds: ["nope"] }).success).toBe(false);
    expect(bulkShareReportSchema.safeParse({ athleteIds: id }).success).toBe(false);
    expect(bulkShareReportSchema.safeParse({ message: "a".repeat(1001) }).success).toBe(false);
  });
});
