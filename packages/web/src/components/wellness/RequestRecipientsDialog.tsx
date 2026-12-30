import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useRequestCompletionRate } from '@/hooks/use-wellness-requests';
import { toCalendarDate } from '@/utils/date-utils';
import type { RequestCompletionRate } from '@shared/wellness-compliance';
import type { WellnessRequest } from '@shared/wellness-types';

export function answeredSummary({ completed, total }: { completed: number; total: number }) {
  return `${completed} of ${total} ${total === 1 ? 'athlete has' : 'athletes have'} answered`;
}

export function completionSummary({ completed, total }: { completed: number; total: number }) {
  return total === 0 ? 'No athletes' : `${completed}/${total} - ${Math.round((completed / total) * 100)}%`;
}

function intro(request: WellnessRequest) {
  if (request.status === 'scheduled') return 'Not sent yet. Will go to:';
  // A recurring request keeps status "active" after it expires
  if (request.status !== 'active' || (request.expiresAt && new Date(request.expiresAt) < new Date())) {
    return 'Closed. Athletes this request reached, based on current members:';
  }
  if (request.distributionMethod === 'qr_code' || request.distributionMethod === 'team_link') {
    return 'Shared by link. These athletes can answer:';
  }
  return 'Athletes this request reaches now:';
}

/** e.g. "3 of 7 days · 9 of 28 days"; the longer window only once it covers more days than the short one */
function daysAnswered(windows: NonNullable<RequestCompletionRate['windows']>, athleteId: string) {
  const { last7, last28 } = windows;
  const shown = last28.possibleDays > last7.possibleDays ? [last7, last28] : [last7];
  if (last7.possibleDays === 0) return 'No complete days yet';
  return shown
    .map(w => `${w.perAthlete.find(a => a.userId === athleteId)?.entryDays ?? 0} of ${w.possibleDays} days`)
    .join(' · ');
}

interface RequestRecipientsDialogProps {
  request: WellnessRequest;
  organizationId: string;
  onClose: () => void;
}

export default function RequestRecipientsDialog({ request, organizationId, onClose }: RequestRecipientsDialogProps) {
  const queryClient = useQueryClient();
  const { data, isLoading } = useRequestCompletionRate(request.id, organizationId);

  // So the row behind the dialog agrees with it
  useEffect(() => {
    queryClient.invalidateQueries({ queryKey: ['/api/wellness/requests', organizationId] });
  }, [queryClient, organizationId, request.id]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="request-detail-modal">
        <DialogHeader>
          <DialogTitle>{request.templateName || `Template #${request.templateId.slice(0, 8)}`}</DialogTitle>
          <DialogDescription>{intro(request)}</DialogDescription>
        </DialogHeader>
        {!!request.targetTeamIds?.length && (
          <p className="text-sm text-gray-500">Based on today's roster. Athletes who joined or left since may differ.</p>
        )}
        {isLoading ? (
          <p className="text-gray-500">Loading…</p>
        ) : !data?.athletes ? (
          <p className="text-gray-500">Could not load</p>
        ) : data.athletes.length === 0 ? (
          <p className="text-gray-500">No athletes</p>
        ) : (
          <>
            <p className="text-sm font-medium" data-testid="completion-rate">
              {request.isStanding ? answeredSummary(data) : completionSummary(data)}
            </p>
            <Table data-testid="target-athletes-list">
              <TableHeader>
                <TableRow>
                  <TableHead>Athlete</TableHead>
                  <TableHead>{request.isStanding ? 'Last entry' : 'Answered'}</TableHead>
                  {request.isStanding && <TableHead>Days answered</TableHead>}
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.athletes.map((athlete) => (
                  <TableRow key={athlete.id}>
                    <TableCell>{athlete.name}</TableCell>
                    <TableCell>
                      {athlete.lastResponseDate ? (
                        format(toCalendarDate(athlete.lastResponseDate)!, 'MMM d, yyyy')
                      ) : (
                        <span className="text-gray-500">
                          {request.isStanding ? 'No entries yet' : 'No response yet'}
                        </span>
                      )}
                    </TableCell>
                    {request.isStanding && (
                      <TableCell className="text-gray-500">
                        {data.windows ? daysAnswered(data.windows, athlete.id) : '—'}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {request.isStanding && <p className="text-sm text-gray-500">Days counted through yesterday</p>}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
