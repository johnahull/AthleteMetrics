import { z } from "zod";

/** The edit dialog of the athlete profile and analytics pages. No age: the server works it out from the birth date and the result date. */
export const editMeasurementSchema = z.object({
  value: z.string().min(1, "Value is required").refine(
    (val) => !isNaN(Number(val)) && Number(val) > 0,
    "Value must be a positive number"
  ),
  date: z.string().min(1, "Date is required"),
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
