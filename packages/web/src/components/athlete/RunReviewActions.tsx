import { Plus, Video } from 'lucide-react';
import { toCalendarDate } from '@/utils/date-utils';
import type { PlaceableReview } from '@/utils/run-reviews';
import { KinogramButton } from './KinogramButton';

const formatDate = (date: string) =>
  toCalendarDate(date)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) ?? date;

/**
 * Form review video links and kinogram buttons of one run row (AM-FEAT-035), and for a coach the button that adds a review
 * for that run. Links open the unlisted YouTube video in a new tab (no embedded player); a kinogram opens in a dialog.
 */
export function RunReviewActions({ reviews, date, onAdd }: { reviews: PlaceableReview[]; date: string; onAdd?: () => void }) {
  if (reviews.length === 0 && !onAdd) return null;
  return (
    <span className="ml-2 inline-flex items-center gap-1 align-middle">
      {reviews.filter(r => r.videoUrl).map(r => (
        <a
          key={r.id}
          href={r.videoUrl!}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`Form review video: ${r.title}`}
          title={r.title}
          className="inline-flex h-6 w-6 items-center justify-center rounded text-blue-700 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Video className="h-4 w-4" aria-hidden />
        </a>
      ))}
      {reviews.filter(r => r.hasImage).map(r => (
        <KinogramButton key={`image-${r.id}`} id={r.id} title={r.title} updatedAt={r.updatedAt} />
      ))}
      {onAdd && (
        <button
          type="button"
          onClick={onAdd}
          aria-label={`Add form review for the run on ${formatDate(date)}`}
          title="Add form review"
          className="inline-flex h-6 w-6 items-center justify-center rounded text-gray-600 hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="h-4 w-4" aria-hidden />
        </button>
      )}
    </span>
  );
}
