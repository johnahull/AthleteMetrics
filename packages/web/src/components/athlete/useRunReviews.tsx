import { useState, type ReactNode } from 'react';
import { useAuth } from '@/lib/auth';
import { useFormReviews } from '@/lib/athlete-form-reviews-api';
import type { ReviewTarget, RunReviews } from '@/utils/run-reviews';
import { AddFormReviewDialog } from './AddFormReviewDialog';

/**
 * The form review links for the Sprint / Flying runs cards of one athlete (AM-FEAT-035). The list is the same query the
 * Form Reviews card uses (one request). The server decides who may see reviews: no data (404, error) means no links.
 * With `canAdd` (coach view), the run rows get an add button and `dialog` must be rendered once next to the cards.
 */
export function useRunReviews(athleteId: string | undefined, athleteName: string, canAdd: boolean): { runReviews: RunReviews | undefined; dialog: ReactNode } {
  const { organizationContext } = useAuth();
  const { data } = useFormReviews(athleteId);
  const [target, setTarget] = useState<ReviewTarget | null>(null);
  if (!data || !athleteId) return { runReviews: undefined, dialog: null };

  const writable = data.writableOrganizations;
  const addable = canAdd && writable.length > 0;
  return {
    runReviews: { reviews: data.reviews, onAdd: addable ? setTarget : undefined },
    dialog: addable ? (
      <AddFormReviewDialog
        open={target !== null}
        onOpenChange={(open) => { if (!open) setTarget(null); }}
        athlete={{ id: athleteId, name: athleteName }}
        organizationOptions={writable}
        defaultOrganizationId={target?.organizationId ?? organizationContext}
        prefill={target ?? undefined}
      />
    ) : null,
  };
}
