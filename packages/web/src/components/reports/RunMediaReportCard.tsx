import { Video } from 'lucide-react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { toCalendarDate } from '@/utils/date-utils';
import { PHASE_LABEL } from '@/components/athlete/AddFormReviewDialog';
import type { ReportRunMedia } from '@shared/report-run-media-types';

/** Items per PDF capture block: a block taller than a page is cut off, so a long list is several blocks */
const ITEMS_PER_BLOCK = 6;

const formatDate = (date: string) =>
  toCalendarDate(date)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) ?? date;

/** The address as text, so a printed report carries it (the PDF capture is an image, links in it do not click) */
const shown = (url: string) => url.replace(/^https?:\/\/(www\.)?/, '');

/**
 * Form reviews the coach opted into this report (AM-FEAT-035): date, run or session, title, focus cue, phase and the
 * link to the unlisted video. The review's summary and drill are never in the payload. One capture block for the PDF.
 * Not rendered on public links: the snapshot never carries these items.
 */
export function RunMediaReportCard({ items, className }: { items: ReportRunMedia[]; className?: string }) {
  if (items.length === 0) return null;
  return (
    <Card className={cn('bg-white', className)}>
      <CardHeader>
        <h2 id="run-media-heading" className="text-xl font-semibold text-gray-900">Form reviews</h2>
      </CardHeader>
      <CardContent>
        {Array.from({ length: Math.ceil(items.length / ITEMS_PER_BLOCK) }, (_, i) => i * ITEMS_PER_BLOCK).map(start => (
        <div key={start} data-report-chart={`runMedia:list:${start / ITEMS_PER_BLOCK}`} data-report-chart-title="Form reviews" className="bg-white">
          <ul aria-labelledby="run-media-heading" className="divide-y">
            {items.slice(start, start + ITEMS_PER_BLOCK).map(item => (
              <li key={item.id} className="flex flex-col gap-1 py-3">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-gray-700">
                  <span className="font-medium tabular-nums">{formatDate(item.sessionDate)}</span>
                  <span>{item.runLinked ? 'Run' : 'Session'}</span>
                  {item.sprintPhase && <span>{PHASE_LABEL[item.sprintPhase]}</span>}
                </div>
                {item.videoUrl ? (
                  <a
                    href={item.videoUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 font-medium text-blue-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Video className="h-4 w-4 shrink-0" aria-hidden />
                    {item.title}
                  </a>
                ) : (
                  <span className="font-medium text-gray-900">{item.title}</span>
                )}
                {item.cue && <div className="text-sm text-gray-800">{`Focus: ${item.cue}`}</div>}
                {item.videoUrl && <div className="break-all text-xs text-gray-600">{shown(item.videoUrl)}</div>}
                {item.hasImage && <div className="text-xs text-gray-600">Kinogram on file</div>}
              </li>
            ))}
          </ul>
        </div>
        ))}
      </CardContent>
    </Card>
  );
}
