import { useEffect, useRef, useState } from "react";
import { useForm, Controller, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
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
import {
  deleteFormReviewImage,
  formReviewImageUrl,
  formReviewsKey,
  uploadFormReviewImage,
  useCreateFormReview,
  useDeleteFormReview,
  useUpdateFormReview,
  type FormReviewRow,
} from "@/lib/athlete-form-reviews-api";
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
const MEDIA_REQUIRED = "Add a YouTube link or a kinogram image.";
// Same limit as the server (MAX_KINOGRAM_FILE_SIZE default); the server still checks
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const IMAGE_TOO_LARGE = "That image is larger than 5 MB. Export a smaller JPEG and try again.";
const IMAGE_ACCEPT = "image/jpeg,image/png,image/webp";
const IMAGE_TYPE_ERROR = "Choose a JPEG, PNG or WebP image.";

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
  return {
    ...v, videoUrl: blankToNull(v.videoUrl), cue: blankToNull(v.cue), drill: blankToNull(v.drill), summary: blankToNull(v.summary),
    sessionDate, runId: sessionDate ? v.runId : null,
  };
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
  const removeReview = useDeleteFormReview(athlete.id);
  const queryClient = useQueryClient();
  const editing = !!review;
  const [chosenOrganizationId, setChosenOrganizationId] = useState("");
  // AM-FEAT-035 kinogram: a newly chosen file, whether to drop the stored one, and the inline errors
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const resolver: Resolver<FormValues> = (values, context, options) => {
    const { mediaReleaseConfirmed, ...rest } = normalize(values);
    // The edit schema is strict: the release flag is not part of an edit
    const input = editing ? rest : { ...rest, mediaReleaseConfirmed };
    return zodResolver(editing ? editFields : createFields)(input as any, context, options as any) as any;
  };
  const { register, control, handleSubmit, reset, watch, setValue, getValues, setError, formState: { errors, isSubmitting } } = useForm<FormValues>({
    defaultValues: emptyValues(),
    resolver,
  });

  useEffect(() => {
    if (!open) {
      // Closing forgets the chosen file; the preview effect then revokes its object URL
      setImageFile(null);
      return;
    }
    reset(review
      ? {
          videoUrl: review.videoUrl ?? "", title: review.title, reviewedOn: review.reviewedOn, sprintPhase: review.sprintPhase,
          cue: review.cue ?? "", drill: review.drill ?? "", summary: review.summary ?? "", eventId: review.eventId, mediaReleaseConfirmed: false,
          sessionDate: review.sessionDate ?? "", runId: review.runId, includeOnReports: review.includeOnReports,
        }
      : emptyValues(prefill));
    setChosenOrganizationId(defaultOrganizationId ?? "");
    setImageFile(null);
    setRemoveImage(false);
    setImageError(null);
    setMediaError(null);
    if (fileInput.current) fileInput.current.value = "";
  }, [open, review, prefill, defaultOrganizationId, reset]);

  useEffect(() => {
    if (!imageFile) return setPreviewUrl(null);
    const url = URL.createObjectURL(imageFile);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [imageFile]);

  const chooseImage = (file: File | undefined) => {
    setMediaError(null);
    const problem = !file ? null : !IMAGE_ACCEPT.split(",").includes(file.type) ? IMAGE_TYPE_ERROR : file.size > IMAGE_MAX_BYTES ? IMAGE_TOO_LARGE : null;
    if (problem) {
      setImageError(problem);
      setImageFile(null);
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    setImageError(null);
    setImageFile(file ?? null);
    if (file) setRemoveImage(false);
  };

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
  const saving = create.isPending || update.isPending || uploading;
  // The stored image is shown until the coach removes it or picks a replacement
  const storedImage = !!review?.hasImage && !removeImage;
  // The release is per item: a new review, or an image added to a review that had none, needs it confirmed
  const needsRelease = !editing || (!!imageFile && !review?.hasImage);
  // isSubmitting covers the async validation, before the mutation is pending
  const canSave = !!organizationId && !isSubmitting && !saving;

  const refreshList = () => queryClient.invalidateQueries({ queryKey: formReviewsKey(review?.athleteId ?? athlete.id) });

  const onSubmit = handleSubmit(async (values) => {
    if (!organizationId) return;
    // The resolver already normalized: blank text and dates are null, and a run id never outlives its date
    const videoUrl = values.videoUrl ?? null;
    // A review keeps a video or an image (the server refuses an empty one too)
    if (!videoUrl && !imageFile && !storedImage) return setMediaError(MEDIA_REQUIRED);
    // The edit schema has no release field, so check the checkbox here (a new review is checked by the schema)
    if (editing && needsRelease && !getValues("mediaReleaseConfirmed")) return setError("mediaReleaseConfirmed", { type: "required" });
    const fields = {
      sessionDate: values.sessionDate ?? null, runId: values.runId ?? null, includeOnReports: values.includeOnReports ?? false,
      title: values.title, reviewedOn: values.reviewedOn,
      sprintPhase: values.sprintPhase ?? null, cue: values.cue ?? null, drill: values.drill ?? null, summary: values.summary ?? null,
      eventId: values.eventId ?? null,
    };
    try {
      if (review) {
        // Upload first and remove last, so the row always has a video or an image when the server checks
        let imageChanged = false;
        try {
          if (imageFile) {
            setUploading(true);
            await uploadFormReviewImage(review.id, imageFile);
            imageChanged = true;
          }
          await update.mutateAsync({ id: review.id, ...fields, videoUrl });
          if (removeImage && review.hasImage && !imageFile) {
            await deleteFormReviewImage(review.id);
            imageChanged = true;
          }
        } finally {
          // The image may be on file even when saving the fields failed
          if (imageChanged) await refreshList();
        }
        toast({ title: "Success", description: "Form review updated" });
        return onOpenChange(false);
      }
      const media = videoUrl ? { videoUrl } : { withImage: true };
      const { review: created } = await create.mutateAsync({ athleteId: athlete.id, organizationId, ...fields, ...media, mediaReleaseConfirmed: true });
      if (imageFile) {
        setUploading(true);
        try {
          await uploadFormReviewImage(created.id, imageFile);
          await refreshList();
        } catch (error: any) {
          const message = error.message || "The image could not be uploaded";
          if (!videoUrl) {
            // An image-only review without its image is empty: take it back and let the coach try again
            await removeReview.mutateAsync(created.id).catch(() => undefined);
            return setImageError(message);
          }
          toast({ title: "Image not saved", description: `The review was saved, but the image was not: ${message}. Edit the review to try again.`, variant: "destructive" });
          return onOpenChange(false);
        }
      }
      toast({ title: "Success", description: "Form review added" });
      onOpenChange(false);
    } catch (error: any) {
      toast({
        title: "Error",
        description: error.status === 409 ? DUPLICATE_MESSAGE : error.message || "Failed to save the form review",
        variant: "destructive",
      });
    } finally {
      setUploading(false);
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="form-review-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? "Edit form review" : "Add form review"}</DialogTitle>
          <DialogDescription>A video or kinogram review for {athlete.name}. The athlete will see it.</DialogDescription>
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
            <Input id="review-url" type="url" inputMode="url" placeholder="https://youtu.be/..." aria-invalid={!!errors.videoUrl} {...register("videoUrl", { onChange: () => setMediaError(null) })} />
            {errors.videoUrl ? <p role="alert" className="text-xs text-destructive">{LINK_ERROR}</p> : <p className="text-xs text-muted-foreground">Optional when you add a kinogram image.</p>}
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
            <Label htmlFor="review-image">Kinogram image (optional)</Label>
            {storedImage && !imageFile && review && (
              <div className="space-y-2">
                <img
                  src={formReviewImageUrl(review.id, review.updatedAt)}
                  alt={`Kinogram: ${review.title}`}
                  className="max-h-40 rounded-md border object-contain"
                />
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}>Replace</Button>
                  <Button type="button" variant="outline" size="sm" disabled={!videoId} onClick={() => setRemoveImage(true)}>Remove image</Button>
                </div>
                {!videoId && <p className="text-xs text-muted-foreground">Add a YouTube link before removing the image, or delete the review.</p>}
              </div>
            )}
            <Input
              ref={fileInput}
              id="review-image"
              type="file"
              accept={IMAGE_ACCEPT}
              className={storedImage && !imageFile ? "sr-only" : undefined}
              aria-invalid={!!imageError}
              onChange={(e) => chooseImage(e.target.files?.[0])}
            />
            {previewUrl && (
              <img src={previewUrl} alt="Kinogram preview" className="mt-2 max-h-40 rounded-md border object-contain" data-testid="kinogram-preview" />
            )}
            {imageError && <p role="alert" className="text-xs text-destructive">{imageError}</p>}
            <p className="text-xs text-muted-foreground">Crop to this athlete only. Photos are re-saved without location data.</p>
          </div>

          {mediaError && <p role="alert" className="text-sm text-destructive">{mediaError}</p>}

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
            <p className="text-xs text-muted-foreground">Off by default. A report shows the title, focus cue, video link and kinogram, never the summary. Public report links show the video link too, to anyone with the link, including for a minor athlete. Unticking does not change links already created.</p>
          </div>

          <p className="rounded-md bg-muted p-2 text-xs text-muted-foreground">
            The athlete will see this review. Describe technique only: no injury, readiness, effort or attitude comments.
          </p>

          {needsRelease && (
            <div className="space-y-2">
              <div className="flex items-start gap-2">
                <Controller
                  control={control}
                  name="mediaReleaseConfirmed"
                  render={({ field }) => (
                    <Checkbox id="review-release" className="mt-0.5" checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} aria-invalid={!!errors.mediaReleaseConfirmed} />
                  )}
                />
                <Label htmlFor="review-release" className="leading-snug">I have a parent media release on file for this athlete, covering this video or image.</Label>
              </div>
              {errors.mediaReleaseConfirmed && (
                <p role="alert" className="text-xs text-destructive">Confirm you have a parent media release on file.</p>
              )}
              {!editing && (
                <p className="text-xs text-muted-foreground" data-testid="posting-guidance">
                  Post the video on YouTube as unlisted, not made for kids, with comments off, and keep the athlete's full name out of the YouTube title.
                </p>
              )}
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
