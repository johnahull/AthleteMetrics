import { useState } from "react";
import { format } from "date-fns";
import { ExternalLink, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/lib/auth";
import { getOrgRole } from "@/lib/org-roles";
import { toCalendarDate } from "@/utils/date-utils";
import { formReviewImageUrl, useDeleteFormReview, useFormReviews, type FormReviewRow } from "@/lib/athlete-form-reviews-api";
import { AddFormReviewDialog, PHASE_LABEL } from "./AddFormReviewDialog";
import { KinogramButton } from "./KinogramButton";

interface Props {
  athleteId: string;
  athleteName: string;
  /** coach: Add / edit / delete. athlete: read-only. */
  mode: "coach" | "athlete";
  /** athlete mode: only the reviews posted in the last 14 days ("new", with a dot) or only the rest; none = no card */
  show?: "new" | "older";
  className?: string;
}

const NEW_FOR_MS = 14 * 24 * 60 * 60 * 1000;
const isRecent = (r: FormReviewRow) => Date.now() - Date.parse(r.createdAt) < NEW_FOR_MS;

function Thumbnail({ review }: { review: FormReviewRow }) {
  const [failed, setFailed] = useState(false);
  return (
    <a
      href={review.videoUrl ?? undefined}
      target="_blank"
      rel="noopener noreferrer"
      tabIndex={-1}
      aria-hidden="true"
      className="block aspect-video w-full shrink-0 overflow-hidden rounded-md border bg-muted sm:w-44 sm:self-start"
    >
      {failed ? (
        <span className="flex h-full w-full items-center justify-center text-muted-foreground" data-testid="thumb-fallback">
          <Play className="h-8 w-8" aria-hidden />
        </span>
      ) : (
        <img
          src={`https://i.ytimg.com/vi/${review.videoId}/mqdefault.jpg`}
          alt={`Thumbnail for ${review.title}`}
          referrerPolicy="no-referrer"
          loading="lazy"
          className="h-full w-full object-cover"
          onError={() => setFailed(true)}
        />
      )}
    </a>
  );
}

function ReviewRow({
  review, mode, manyOrgs, isNew, onEdit, onDelete,
}: {
  review: FormReviewRow;
  mode: "coach" | "athlete";
  manyOrgs: boolean;
  isNew: boolean;
  onEdit: (review: FormReviewRow) => void;
  onDelete: (id: string) => void;
}) {
  const { user, userOrganizations } = useAuth();
  const role = getOrgRole(user, userOrganizations, review.organizationId);
  const isAuthor = !!user && review.authorId === user.id;
  const canDelete = isAuthor || role === "org_admin" || role === "site_admin";
  const date = toCalendarDate(review.reviewedOn);
  const Title = mode === "athlete" ? "h3" : "h4";
  return (
    <li className="flex flex-col gap-3 py-4 sm:flex-row" data-testid="form-review">
      {review.videoId && <Thumbnail review={review} />}
      {review.hasImage && (
        <KinogramButton
          id={review.id}
          title={review.title}
          updatedAt={review.updatedAt}
          className="block aspect-video w-full shrink-0 overflow-hidden rounded-md border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:w-44 sm:self-start"
        >
          <img src={formReviewImageUrl(review.id, review.updatedAt)} alt="" loading="lazy" className="h-full w-full object-contain" />
        </KinogramButton>
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          {isNew && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-primary" data-testid="form-review-new">
              <span className="h-2 w-2 rounded-full bg-primary" aria-hidden /> New
            </span>
          )}
          <Title className="font-medium">{review.title}</Title>
          {review.sprintPhase && <Badge variant="secondary">{PHASE_LABEL[review.sprintPhase]}</Badge>}
          {mode === "coach" && (
            <span className="ml-auto flex gap-1">
              {isAuthor && (
                <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Edit form review" onClick={() => onEdit(review)}>
                  <Pencil className="h-4 w-4" />
                </Button>
              )}
              {canDelete && (
                <ConfirmationDialog
                  title="Delete this form review?"
                  description="This removes the review and its kinogram for the athlete. A video stays on YouTube."
                  confirmText="Delete"
                  onConfirm={() => onDelete(review.id)}
                >
                  <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Delete form review">
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </ConfirmationDialog>
              )}
            </span>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          <span>{date ? format(date, "MMM d, yyyy") : review.reviewedOn}</span>
          {review.authorName && ` · ${review.authorName}`}
          {manyOrgs && ` · ${review.organizationName}`}
          {review.eventName && ` · ${review.eventName}`}
        </p>
        {review.cue && <p className="text-sm"><span className="font-medium">Focus: </span>{review.cue}</p>}
        {review.drill && <p className="text-sm"><span className="font-medium">Drill: </span>{review.drill}</p>}
        {review.summary && <p className="whitespace-pre-wrap text-sm text-foreground">{review.summary}</p>}
        {review.videoUrl && (
          <a
            href={review.videoUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Watch on YouTube: ${review.title}`}
            className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary underline-offset-2 hover:underline"
          >
            Watch on YouTube <ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        )}
      </div>
    </li>
  );
}

/**
 * Sprint form reviews of one athlete (AM-FEAT-028). The server decides who sees them: the card renders only when
 * the list loads, so a parent, a teammate or a coach of another organization sees nothing (not even a placeholder).
 */
export function FormReviewsCard({ athleteId, athleteName, mode, show, className }: Props) {
  const { organizationContext } = useAuth();
  const { toast } = useToast();
  const { data } = useFormReviews(athleteId);
  const remove = useDeleteFormReview(athleteId);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<FormReviewRow | undefined>();
  const [editOpen, setEditOpen] = useState(false);

  const athleteMode = mode === "athlete";

  // A failed background refetch keeps the last data, so the card stays; no data (404, error) hides it
  if (!data) return null;
  const { reviews, writableOrganizations } = data;
  const manyOrgs = new Set(reviews.map((r) => r.organizationId)).size > 1;
  const shown = show ? reviews.filter((r) => isRecent(r) === (show === "new")) : reviews;
  if (athleteMode && shown.length === 0) return null;

  const handleDelete = async (id: string) => {
    try {
      await remove.mutateAsync(id);
      toast({ title: "Success", description: "Form review deleted" });
    } catch (error: any) {
      toast({ title: "Error", description: error.message || "Failed to delete the form review", variant: "destructive" });
    }
  };

  return (
    <Card className={className ?? "bg-card mb-8"} data-testid="form-reviews-card">
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          {athleteMode ? (
            <h2 className="text-lg font-semibold">{show === "older" ? "Earlier Form Reviews" : "Form Reviews"}</h2>
          ) : (
            <CardTitle>Form Reviews</CardTitle>
          )}
          {mode === "coach" && writableOrganizations.length > 0 && (
            <Button size="sm" className="min-h-11" onClick={() => setAdding(true)} data-testid="add-form-review-button">
              <Plus className="mr-1 h-4 w-4" /> Add review
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        {shown.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="no-form-reviews">
            No form reviews yet. The athlete sees every review you add.
          </p>
        ) : (
          <ul className="divide-y">
            {shown.map((r) => (
              <ReviewRow
                key={r.id}
                review={r}
                mode={mode}
                manyOrgs={manyOrgs}
                isNew={athleteMode && isRecent(r)}
                onEdit={(review) => { setEditing(review); setEditOpen(true); }}
                onDelete={handleDelete}
              />
            ))}
          </ul>
        )}
      </CardContent>

      {mode === "coach" && (
        <>
          <AddFormReviewDialog
            open={adding}
            onOpenChange={setAdding}
            athlete={{ id: athleteId, name: athleteName }}
            organizationOptions={writableOrganizations}
            defaultOrganizationId={organizationContext}
          />
          <AddFormReviewDialog open={editOpen} onOpenChange={setEditOpen} athlete={{ id: athleteId, name: athleteName }} review={editing} />
        </>
      )}
    </Card>
  );
}
