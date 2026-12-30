import { z } from "zod";

/** The edit dialog of the athlete profile and analytics pages. */
export const editMeasurementSchema = z.object({
  value: z.string().min(1, "Value is required").refine(
    (val) => !isNaN(Number(val)) && Number(val) > 0,
    "Value must be a positive number"
  ),
  date: z.string().min(1, "Date is required"),
  // Adults and young children have results too; a narrow range would lock their rows
  age: z.string().min(1, "Age is required").refine(
    (val) => !isNaN(Number(val)) && Number(val) >= 1 && Number(val) <= 120,
    "Age must be between 1 and 120"
  ),
  notes: z.string().optional(),
});

export function toMeasurementUpdate(values: z.infer<typeof editMeasurementSchema>) {
  return {
    value: parseFloat(values.value),
    date: values.date,
    // An empty string clears the notes; the server refuses null
    notes: values.notes ?? "",
  };
}
