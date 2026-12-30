import { describe, it, expect } from "vitest";
import { insertMeasurementSchema } from "@shared/schema";
import { editMeasurementSchema, toMeasurementUpdate } from "../edit-measurement-schema";

const row = { value: "31.5", date: "2026-01-01", notes: "" };

describe("editMeasurementSchema", () => {
  it.each(["8", "31", "47"])("lets a result at age %s be edited", (age) => {
    expect(editMeasurementSchema.safeParse({ ...row, age }).success).toBe(true);
  });

  it.each(["0", "121", "x"])("refuses age %s", (age) => {
    expect(editMeasurementSchema.safeParse({ ...row, age }).success).toBe(false);
  });
});

describe("toMeasurementUpdate", () => {
  it("is accepted by the server's update schema when there are no notes", () => {
    const update = toMeasurementUpdate({ ...row, age: "31" });
    expect(insertMeasurementSchema.partial().safeParse(update).success).toBe(true);
  });
});
