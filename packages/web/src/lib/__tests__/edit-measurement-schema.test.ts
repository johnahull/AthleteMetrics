import { describe, it, expect } from "vitest";
import { insertMeasurementSchema } from "@shared/schema";
import { editMeasurementSchema, toMeasurementUpdate } from "../edit-measurement-schema";

const row = { value: "31.5", date: "2026-01-01", notes: "" };

describe("editMeasurementSchema", () => {
  it("needs a positive value and a date", () => {
    expect(editMeasurementSchema.safeParse(row).success).toBe(true);
    expect(editMeasurementSchema.safeParse({ ...row, value: "0" }).success).toBe(false);
    expect(editMeasurementSchema.safeParse({ ...row, date: "" }).success).toBe(false);
  });
});

describe("toMeasurementUpdate", () => {
  it("is accepted by the server's update schema when there are no notes", () => {
    const update = toMeasurementUpdate(row);
    expect(insertMeasurementSchema.partial().safeParse(update).success).toBe(true);
  });
});
