import { z } from "zod";
import { stripControlChars } from "./eval-report-config";
import { findMeaningViolation } from "./metric-meaning";

/** AM-FEAT-033: a coach's note on one metric of an individual report; it overrides the automatic note when there is one. */
export const RESULT_NOTE_MAX = 200;
export const RESULT_NOTE_BANDS = ["ahead", "near", "behind"] as const;

const metricCode = z.string().min(1).max(100);

const noteText = z
  .string()
  .transform(stripControlChars)
  .pipe(
    z.string().max(RESULT_NOTE_MAX, `The note must be ${RESULT_NOTE_MAX} characters or less`).superRefine((text, ctx) => {
      const violation = text ? findMeaningViolation(text, "The note") : null;
      if (violation) ctx.addIssue({ code: z.ZodIssueCode.custom, message: violation });
    }),
  );

/** What `reports.result_notes` holds. status = the band the coach saw when writing, null when the metric had none; editedBy = user id. */
export const resultNotesSchema = z.record(
  metricCode,
  z.object({
    text: noteText,
    status: z.enum(RESULT_NOTE_BANDS).nullable(),
    hidden: z.boolean().optional(),
    editedBy: z.string(),
    editedAt: z.string(),
  }).strict(),
);
export type StoredResultNotes = z.infer<typeof resultNotesSchema>;

/**
 * PATCH body: partial map; an entry sets text and/or hidden, null removes the coach's entry (back to the automatic note
 * when there is one). band = the status the coach saw (null: none); the save is refused when it has changed since.
 */
export const resultNotesPatchSchema = z
  .record(
    metricCode,
    // nullable, not a union with null: a union reports only "Invalid input", never the reason
    z.object({ text: noteText.optional(), hidden: z.boolean().optional(), band: z.enum(RESULT_NOTE_BANDS).nullable().optional() }).strict().nullable(),
  )
  .refine((m) => Object.keys(m).length > 0, "No changes");
export type ResultNotesPatch = z.infer<typeof resultNotesPatchSchema>;
