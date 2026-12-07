import { useEffect, useState } from "react";
import { useForm, Controller, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { apiClient } from "@/lib/api";
import { localDateString } from "@/utils/sprint-runs";
import { toCalendarDate } from "@/utils/date-utils";
import type { ReviewTarget } from "@/utils/run-reviews";
import { useCreateFormReview, useUpdateFormReview, type FormReviewRow } from "@/lib/athlete-form-reviews-api";
import {
  FORM_REVIEW_CUE_MAX,
  FORM_REVIEW_DRILL_MAX,
  FORM_REVIEW_SUMMARY_MAX,
  FORM_REVIEW_TITLE_MAX,
  SPRINT_PHASES,
  formReviewCreateSchema,
  youtubeVideoId,
  type SprintPhase,
} from "@shared/athlete-form-reviews";

export const PHASE_LABEL: Record<SprintPhase, string> = {
  start: "Start",
  acceleration: "Acceleration",
  transition: "Transition",
  max_velocity: "Max velocity",
  other: "Other",
};

const NONE = "none";
export const LINK_ERROR = "Enter a YouTube link (youtube.com or youtu.be).";
const DUPLICATE_MESSAGE = "This video is already added for this athlete.";

// The organization is chosen outside the form, and the release flag exists only when adding
const createFields = formReviewCreateSchema.omit({ organizationId: true });
const editFields = createFields.omit({ mediaReleaseConfirmed: true });

interface FormValues {
  videoUrl: string;
  title: string;
  reviewedOn: string;
  sprintPhase: SprintPhase | null;
  cue: string;
  drill: string;
  summary: string;
  eventId: string | null;
  mediaReleaseConfirmed: boolean;
  /** AM-FEAT-035: blank = no session. A run id only exists with a session date. */
  sessionDate: string;
  runId: string | null;
  includeOnReports: boolean;
}

const emptyValues = (prefill?: ReviewTarget): FormValues => ({
  videoUrl: "", title: "", reviewedOn: localDateString(), sprintPhase: null, cue: "", drill: "", summary: "", eventId: null, mediaReleaseConfirmed: false,
  sessionDate: prefill?.sessionDate ?? "", runId: prefill?.runId ?? null, includeOnReports: false,
});

/** Blank optional text is "not set" (null), which is what the server expects */
const blankToNull = (v: string) => (v.trim() === "" ? null : v);
const normalize = (v: FormValues) => {
  const sessionDate = blankToNull(v.sessionDate);
  return { ...v, cue: blankToNull(v.cue), drill: blankToNull(v.drill), summary: blankToNull(v.summary), sessionDate, runId: sessionDate ? v.runId : null };
};

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  athlete: { id: string; name: string };
  /** Edit this review instead of adding one. Its organization never changes. */
  review?: FormReviewRow;
  defaultOrganizationId?: string | null;
  /** Where this athlete can get a review (from the server) */
  organizationOptions?: Array<{ id: string; name: string }>;
  /** Adding from a run row: the session date and device run to link */
  prefill?: ReviewTarget;
}

export function AddFormReviewDialog({ open, onOpenChange, athlete, review, defaultOrganizationId, organizationOptions = [], prefill }: Props) {
  const { toast } = useToast();
  const create = useCreateFormReview();
  const update = useUpdateFormReview(review?.athleteId ?? athlete.id);
  const editing = !!review;
  const [chosenOrganizationId, setChosenOrganizationId] = useState("");

  const resolver: Resolver<FormValues> = (values, context, options) => {
    const { mediaReleaseConfirmed, ...rest } = normalize(values);
    // The edit schema is strict: the release flag is not part of an edit
    const input = editing ? rest : { ...rest, mediaReleaseConfirmed };
    return zodResolver(editing ? editFields : createFields)(input as any, context, options as any) as any;
  };
  const { register, control, handleSubmit, reset, watch, setValue, formState: { errors, isSubmitting } } = useForm<FormValues>({
    defaultValues: emptyValues(),
    resolver,
  });

  useEffect(() => {
    if (!open) return;
    reset(review
      ? {
          videoUrl: review.videoUrl ?? "", title: review.title, reviewedOn: review.reviewedOn, sprintPhase: review.sprintPhase,
          cue: review.cue ?? "", drill: review.drill ?? "", summary: review.summary ?? "", eventId: review.eventId, mediaReleaseConfirmed: true,
          sessionDate: review.sessionDate ?? "", runId: review.runId, includeOnReports: review.includeOnReports,
        }
      : emptyValues(prefill));
    setChosenOrganizationId(defaultOrganizationId ?? "");
  }, [open, review, prefill, defaultOrganizationId, reset]);

  // A review never moves. A new one goes to the chosen organization if offered, else to the only one offered, else none.
  const organizationId = review
    ? review.organizationId
    : organizationOptions.some((o) => o.id === chosenOrganizationId)
      ? chosenOrganizationId
      : organizationOptions.length === 1
        ? organizationOptions[0].id
        : "";

  // An event belongs to one organization: drop the linked event whenever the organization changes
  useEffect(() => {
    if (!review) setValue("eventId", null);
  }, [organizationId, review, setValue]);

  const { data: events } = useQuery({
    queryKey: ["form-review-events", organizationId],
    queryFn: () => apiClient.get<Array<{ id: string; name: string }>>("/events", { organizationId }),
    enabled: open && !!organizationId,
  });

  const videoId = youtubeVideoId(watch("videoUrl"));
  const saving = create.isPending || update.isPending;
  // isSubmitting covers the async validation, before the mutation is pending
  const canSave = !!organizationId && !isSubmitting && !saving;

  const onSubmit = handleSubmit(async (values) => {
    if (!organizationId) return;
    // The resolver already normalized: blank date is null, and a run id never outlives its date
    const fields = {
      sessionDate: values.sessionDate ?? null, runId: values.runId ?? null, includeOnReports: values.includeOnReports ?? false,
      videoUrl: values.videoUrl, title: values.title, reviewedOn: values.reviewedOn,
      sprintPhase: values.sprintPhase ?? null, cue: values.cue ?? null, drill: values.drill ?? null, summary: values.summary ?? null,
      eventId: values.eventId ?? null,
    };
    try {
      if (review) await update.mutateAsync({ id: review.id, ...fields });
      else await create.mutateAsync({ athleteId: athlete.id, organizationId, ...fields, mediaReleaseConfirmed: true });
      toast({ title: "Success", description: review ? "Form review updated" : "Form review added" });
      onOpenChange(false);
    } catch (error: any) {
      toast({
        title: "Error",
        description: error.status === 409 ? DUPLICATE_MESSAGE : error.message || "Failed to save the form review",
        variant: "destructive",
      });
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="form-review-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit form review" : "Add form review"}</DialogTitle>
          <DialogDescription>A video review for {athlete.name}. The athlete will see it.</DialogDescription>
        </DialogHeader>

        <form onSubmit={onSubmit} noValidate className="space-y-4">
          {!editing && organizationOptions.length > 1 && (
            <div className="space-y-1">
              <Label htmlFor="review-org">Organization</Label>
              <Select value={organizationId} onValueChange={setChosenOrganizationId}>
                <SelectTrigger id="review-org" data-testid="form-review-org-select"><SelectValue placeholder="Choose an organization" /></SelectTrigger>
                <SelectContent>
                  {organizationOptions.map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}

          {!editing && organizationOptions.length === 0 && (
            <p role="alert" className="text-sm text-destructive" data-testid="no-writable-org">
              This athlete is not in an organization where you can add form reviews.
            </p>
          )}

          <div className="space-y-1">
            <Label htmlFor="review-url">YouTube link</Label>
            <Input id="review-url" type="url" inputMode="url" placeholder="https://youtu.be/..." aria-invalid={!!errors.videoUrl} {...register("videoUrl")} />
            {errors.videoUrl && <p role="alert" className="text-xs text-destructive">{LINK_ERROR}</p>}
            {videoId && (
              <img
                src={`https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`}
                alt="Video preview"
                referrerPolicy="no-referrer"
                className="mt-2 aspect-video w-40 rounded-md border object-cover"
                data-testid="video-preview"
              />
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor="review-title">Title</Label>
            <Input id="review-title" maxLength={FORM_REVIEW_TITLE_MAX} placeholder="30m acceleration, rep 3" aria-invalid={!!errors.title} {...register("title")} />
            {errors.title && <p role="alert" className="text-xs text-destructive">Enter a title (up to {FORM_REVIEW_TITLE_MAX} characters)</p>}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="review-date">Review date</Label>
              <Input id="review-date" type="date" aria-invalid={!!errors.reviewedOn} {...register("reviewedOn")} />
              {errors.reviewedOn && <p role="alert" className="text-xs text-destructive">Enter a valid date</p>}
            </div>
            <div className="space-y-1">
              <Label htmlFor="review-phase">Sprint phase</Label>
              <Controller
                control={control}
                name="sprintPhase"
                render={({ field }) => (
                  <Select value={field.value ?? NONE} onValueChange={(v) => field.onChange(v === NONE ? null : v)}>
                    <SelectTrigger id="review-phase" data-testid="form-review-phase-select"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>No phase</SelectItem>
                      {SPRINT_PHASES.map((p) => <SelectItem key={p} value={p}>{PHASE_LABEL[p]}</SelectItem>)}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
          </div>

          <div className="space-y-1">
            <Label htmlFor="review-session">Session date (optional)</Label>
            <Input id="review-session" type="date" {...register("sessionDate", { onChange: () => setValue("runId", null) })} />
            {watch("runId") && watch("sessionDate") ? (
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                <span>{`Linked to the run on ${toCalendarDate(watch("sessionDate"))?.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) ?? watch("sessionDate")}.`}</span>
                <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setValue("runId", null)}>Remove run link</Button>
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">The training day the clip shows. It appears next to that day's runs.</p>
            )}
          </div>

          {!!organizationId && (
            <div className="space-y-1">
              <Label htmlFor="review-event">Event (optional)</Label>
              <Controller
                control={control}
                name="eventId"
                render={({ field }) => (
                  <Select value={field.value ?? NONE} onValueChange={(v) => field.onChange(v === NONE ? null : v)}>
                    <SelectTrigger id="review-event"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>No event</SelectItem>
                      {(events ?? []).map((e) => <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                )}
              />
            </div>
          )}

          <div className="space-y-1">
            <Label htmlFor="review-cue">Focus cue</Label>
            <Input id="review-cue" maxLength={FORM_REVIEW_CUE_MAX} placeholder="Push the floor away" {...register("cue")} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="review-drill">Drill</Label>
            <Input id="review-drill" maxLength={FORM_REVIEW_DRILL_MAX} placeholder="Wall drives 3x10" {...register("drill")} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="review-summary">Summary</Label>
            <Textarea id="review-summary" rows={4} maxLength={FORM_REVIEW_SUMMARY_MAX} placeholder="What to look for in the video" {...register("summary")} />
          </div>

          <div className="space-y-1">
            <div className="flex items-start gap-2">
              <Controller
                control={control}
                name="includeOnReports"
                render={({ field }) => (
                  <Checkbox id="review-include" className="mt-0.5" checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} />
                )}
              />
              <Label htmlFor="review-include" className="leading-snug">Include on individual reports</Label>
            </div>
            <p className="text-xs text-muted-foreground">Off by default. A report shows the title, focus cue and video link, never the summary.</p>
          </div>

          <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">
            The athlete will see this review. Describe technique only: no injury, readiness, effort or attitude comments.
          </p>

          {!editing && (
            <div className="space-y-2">
              <div className="flex items-start gap-2">
                <Controller
                  control={control}
                  name="mediaReleaseConfirmed"
                  render={({ field }) => (
                    <Checkbox id="review-release" className="mt-0.5" checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} aria-invalid={!!errors.mediaReleaseConfirmed} />
                  )}
                />
                <Label htmlFor="review-release" className="leading-snug">I have a parent media release on file for this athlete.</Label>
              </div>
              {errors.mediaReleaseConfirmed && (
                <p role="alert" className="text-xs text-destructive">Confirm you have a parent media release on file.</p>
              )}
              <p className="text-xs text-muted-foreground" data-testid="posting-guidance">
                Post the video on YouTube as unlisted, not made for kids, with comments off, and keep the athlete's full name out of the YouTube title.
              </p>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={!canSave} data-testid="save-form-review">
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {editing ? "Save changes" : "Add review"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
