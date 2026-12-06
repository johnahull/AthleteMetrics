import { z } from "zod";
import { stripControlChars } from "./eval-report-config";
import { findMeaningViolation } from "./metric-meaning";

/** AM-FEAT-033: a coach's override of the automatic result note of one metric on an individual report. */
export const RESULT_NOTE_MAX = 200;
export const RESULT_NOTE_BANDS = ["ahead", "near", "behind"] as const;

const metricCode = z.string().min(1).max(100);

const noteText = z
  .string()
  .transform(stripControlChars)
  .pipe(
    z.string().max(RESULT_NOTE_MAX).superRefine((text, ctx) => {
      const violation = text ? findMeaningViolation(text) : null;
      if (violation) ctx.addIssue({ code: z.ZodIssueCode.custom, message: violation });
    }),
  );

/** What `reports.result_notes` holds. status = the band the coach saw when writing; editedBy = user id. */
export const resultNotesSchema = z.record(
  metricCode,
  z.object({
    text: noteText,
    status: z.enum(RESULT_NOTE_BANDS),
    hidden: z.boolean().optional(),
    editedBy: z.string(),
    editedAt: z.string(),
  }).strict(),
);
export type StoredResultNotes = z.infer<typeof resultNotesSchema>;

/** PATCH body: partial map; an entry sets text and/or hidden, null resets that metric to the automatic note. */
export const resultNotesPatchSchema = z
  .record(
    metricCode,
    z.union([z.object({ text: noteText.optional(), hidden: z.boolean().optional() }).strict(), z.null()]),
  )
  .refine((m) => Object.keys(m).length > 0, "No changes");
export type ResultNotesPatch = z.infer<typeof resultNotesPatchSchema>;
